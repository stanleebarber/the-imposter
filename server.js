import express from "express";
import http from "http";
import { Server } from "socket.io";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { QUESTION_PAIRS } from "./questions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const io = new Server(server);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const rooms = {};        // code -> room
const socketIndex = {};  // socket.id -> { code, playerId }

const MIN_PLAYERS = 3;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no O/0/I/1 ambiguity
const CLEANUP_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function genCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
  } while (rooms[code]);
  return code;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const players = (room) => Object.values(room.players);
const connected = (room) => players(room).filter((p) => p.connected);

function pickPair(room) {
  if (room.usedPairs.size >= QUESTION_PAIRS.length) room.usedPairs.clear();
  let idx;
  do { idx = Math.floor(Math.random() * QUESTION_PAIRS.length); } while (room.usedPairs.has(idx));
  room.usedPairs.add(idx);
  return QUESTION_PAIRS[idx];
}

const DEFAULT_ROUNDS = 5;
const MAX_ROUNDS = 20;

function newRoom(code, host) {
  return {
    code,
    hostId: host.id,
    players: { [host.id]: host },
    phase: "lobby",
    round: 0,
    totalRounds: DEFAULT_ROUNDS, // null = unlimited
    pair: null,
    imposterId: null,
    imposterUsed: new Set(),     // players who've been imposter this "cycle"
    lastImposterId: null,        // to forbid back-to-back repeats
    answers: {},          // playerId -> text
    answerOrder: [],       // shuffled playerIds for reveal
    votes: {},            // voterId -> targetId
    chat: [],
    lastResults: null,
    usedPairs: new Set(),
    cleanupTimer: null,
  };
}

function newPlayer(name, socketId) {
  return { id: uid(), name, score: 0, timesImposter: 0, connected: true, socketId };
}

// Pick the next imposter fairly: never the same player two rounds running,
// and nobody repeats until everyone connected has had a turn.
function pickImposter(room) {
  const pool = connected(room).map((p) => p.id);
  let notYetUsed = pool.filter((id) => !room.imposterUsed.has(id));
  if (notYetUsed.length === 0) {
    room.imposterUsed = new Set();
    notYetUsed = pool.slice();
  }
  let eligible = notYetUsed;
  if (eligible.length > 1 && room.lastImposterId) {
    const withoutLast = eligible.filter((id) => id !== room.lastImposterId);
    if (withoutLast.length > 0) eligible = withoutLast;
  }
  const chosen = eligible[Math.floor(Math.random() * eligible.length)];
  room.imposterUsed.add(chosen);
  room.lastImposterId = chosen;
  if (room.players[chosen]) room.players[chosen].timesImposter += 1;
  return chosen;
}

// ---------------------------------------------------------------------------
// Per-player state view (what each client is allowed to see)
// ---------------------------------------------------------------------------
function viewFor(room, playerId) {
  const me = room.players[playerId];
  const roster = players(room).map((p) => ({
    id: p.id,
    name: p.name,
    score: p.score,
    timesImposter: p.timesImposter,
    connected: p.connected,
    isHost: p.id === room.hostId,
    isYou: p.id === playerId,
    hasAnswered: room.answers[p.id] != null,
    hasVoted: room.votes[p.id] != null,
  }));

  const v = {
    code: room.code,
    phase: room.phase,
    round: room.round,
    totalRounds: room.totalRounds,
    isFinalRound: room.totalRounds != null && room.round >= room.totalRounds,
    youId: playerId,
    isHost: playerId === room.hostId,
    minPlayers: MIN_PLAYERS,
    maxRounds: MAX_ROUNDS,
    players: roster,
    chat: room.chat.slice(-60),
  };

  if (room.phase === "answer" || room.phase === "reveal" || room.phase === "vote" || room.phase === "results") {
    v.amImposter = playerId === room.imposterId;
    v.myQuestion = v.amImposter ? room.pair.imposter : room.pair.normal;
  }

  if (room.phase === "answer") {
    v.iAnswered = room.answers[playerId] != null;
    v.answeredCount = Object.keys(room.answers).length;
    v.connectedCount = connected(room).length;
  }

  if (room.phase === "reveal" || room.phase === "vote" || room.phase === "results") {
    v.realQuestion = room.pair.normal;
    v.answers = room.answerOrder.map((pid) => ({
      id: pid,
      name: room.players[pid]?.name ?? "—",
      text: room.answers[pid] ?? "(no answer)",
    }));
  }

  if (room.phase === "vote") {
    v.iVoted = room.votes[playerId] != null;
    v.myVote = room.votes[playerId] ?? null;
    v.votedCount = Object.keys(room.votes).length;
    v.connectedCount = connected(room).length;
  }

  if (room.phase === "results") {
    v.imposterId = room.imposterId;
    v.imposterName = room.players[room.imposterId]?.name ?? "—";
    v.imposterQuestion = room.pair.imposter;
    v.results = room.lastResults;
  }

  return v;
}

function broadcast(room) {
  for (const p of players(room)) {
    if (p.connected && p.socketId) io.to(p.socketId).emit("state", viewFor(room, p.id));
  }
}

// ---------------------------------------------------------------------------
// Phase transitions
// ---------------------------------------------------------------------------
function startRound(room) {
  room.pair = pickPair(room);
  room.imposterId = pickImposter(room);
  room.answers = {};
  room.votes = {};
  room.answerOrder = [];
  room.chat = [];
  room.lastResults = null;
  room.round += 1;
  room.phase = "answer";
  broadcast(room);
}

function toReveal(room) {
  room.answerOrder = shuffle(players(room).map((p) => p.id));
  room.phase = "reveal";
  broadcast(room);
}

function maybeReveal(room) {
  const conn = connected(room);
  if (conn.length >= 2 && conn.every((p) => room.answers[p.id] != null)) toReveal(room);
}

function toResults(room) {
  const tally = {};
  for (const voter in room.votes) {
    const t = room.votes[voter];
    tally[t] = (tally[t] || 0) + 1;
  }
  let max = 0;
  for (const t in tally) max = Math.max(max, tally[t]);
  const topIds = Object.keys(tally).filter((t) => tally[t] === max);
  const imposterVotes = tally[room.imposterId] || 0;
  const caught = max > 0 && topIds.length === 1 && topIds[0] === room.imposterId;

  // Scoring: correct detectives always earn a point; an escaped imposter cashes in big.
  const detectives = [];
  for (const voter in room.votes) {
    if (voter !== room.imposterId && room.votes[voter] === room.imposterId) {
      if (room.players[voter]) room.players[voter].score += 1;
      detectives.push(voter);
    }
  }
  if (!caught && room.players[room.imposterId]) room.players[room.imposterId].score += 3;

  room.lastResults = {
    caught,
    imposterVotes,
    detectives,
    tally, // targetId -> count
    voteList: Object.entries(room.votes).map(([voter, target]) => ({
      voter,
      voterName: room.players[voter]?.name ?? "—",
      target,
      targetName: room.players[target]?.name ?? "—",
    })),
  };
  room.phase = "results";
  broadcast(room);
}

function maybeResults(room) {
  const conn = connected(room);
  if (conn.length >= 2 && conn.every((p) => room.votes[p.id] != null)) toResults(room);
}

function reassignHostIfNeeded(room) {
  const host = room.players[room.hostId];
  if (host && host.connected) return;
  const next = connected(room)[0];
  if (next) room.hostId = next.id;
}

function scheduleCleanup(room) {
  if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  room.cleanupTimer = setTimeout(() => {
    if (connected(room).length === 0) delete rooms[room.code];
  }, CLEANUP_MS);
}

// ---------------------------------------------------------------------------
// Socket handlers
// ---------------------------------------------------------------------------
io.on("connection", (socket) => {
  const ctx = () => {
    const idx = socketIndex[socket.id];
    if (!idx) return {};
    const room = rooms[idx.code];
    if (!room) return {};
    return { room, player: room.players[idx.playerId] };
  };
  const isHost = (room, player) => room && player && room.hostId === player.id;

  socket.on("createRoom", ({ name } = {}, cb) => {
    const nm = clean(name, 20) || "Player";
    const code = genCode();
    const host = newPlayer(nm, socket.id);
    const room = newRoom(code, host);
    rooms[code] = room;
    socketIndex[socket.id] = { code, playerId: host.id };
    cb?.({ ok: true, code, playerId: host.id, name: nm });
    broadcast(room);
  });

  socket.on("joinRoom", ({ code, name } = {}, cb) => {
    const c = clean(code, 4).toUpperCase();
    const room = rooms[c];
    if (!room) return cb?.({ ok: false, error: "No room with that code." });
    if (room.phase !== "lobby") return cb?.({ ok: false, error: "That game already started. Wait for the next round." });
    if (players(room).length >= 12) return cb?.({ ok: false, error: "That room is full (12 max)." });
    const nm = clean(name, 20) || "Player";
    const player = newPlayer(nm, socket.id);
    room.players[player.id] = player;
    socketIndex[socket.id] = { code: c, playerId: player.id };
    cb?.({ ok: true, code: c, playerId: player.id, name: nm });
    broadcast(room);
  });

  socket.on("resume", ({ code, playerId } = {}, cb) => {
    const room = rooms[clean(code, 4).toUpperCase()];
    const player = room?.players[playerId];
    if (!room || !player) return cb?.({ ok: false });
    player.connected = true;
    player.socketId = socket.id;
    socketIndex[socket.id] = { code: room.code, playerId };
    if (room.cleanupTimer) { clearTimeout(room.cleanupTimer); room.cleanupTimer = null; }
    cb?.({ ok: true, code: room.code, playerId, name: player.name });
    broadcast(room);
  });

  socket.on("setRounds", ({ rounds } = {}) => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "lobby") return;
    if (rounds === null) {
      room.totalRounds = null; // unlimited
    } else {
      const n = Math.round(Number(rounds));
      if (!Number.isFinite(n)) return;
      room.totalRounds = Math.min(MAX_ROUNDS, Math.max(1, n));
    }
    broadcast(room);
  });

  socket.on("startGame", () => {
    const { room, player } = ctx();
    if (!isHost(room, player)) return;
    if (room.phase !== "lobby") return;
    if (connected(room).length < MIN_PLAYERS) {
      return socket.emit("toast", { type: "error", msg: `Need at least ${MIN_PLAYERS} players to start.` });
    }
    startRound(room);
  });

  socket.on("submitAnswer", ({ text } = {}) => {
    const { room, player } = ctx();
    if (!room || !player || room.phase !== "answer") return;
    const t = clean(text, 200);
    if (!t) return;
    room.answers[player.id] = t;
    broadcast(room);
    maybeReveal(room);
  });

  socket.on("forceReveal", () => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "answer") return;
    toReveal(room);
  });

  socket.on("startVote", () => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "reveal") return;
    room.phase = "vote";
    broadcast(room);
  });

  socket.on("castVote", ({ targetId } = {}) => {
    const { room, player } = ctx();
    if (!room || !player || room.phase !== "vote") return;
    if (!room.players[targetId] || targetId === player.id) return;
    room.votes[player.id] = targetId;
    broadcast(room);
    maybeResults(room);
  });

  socket.on("forceResults", () => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "vote") return;
    toResults(room);
  });

  socket.on("nextRound", () => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "results") return;
    if (connected(room).length < MIN_PLAYERS) {
      room.phase = "lobby";
      broadcast(room);
      return socket.emit("toast", { type: "error", msg: `Need ${MIN_PLAYERS} players. Back to the lobby.` });
    }
    if (room.totalRounds != null && room.round >= room.totalRounds) return; // use finishGame instead
    startRound(room);
  });

  socket.on("finishGame", () => {
    const { room, player } = ctx();
    if (!isHost(room, player) || room.phase !== "results") return;
    room.phase = "gameover";
    broadcast(room);
  });

  socket.on("backToLobby", () => {
    const { room, player } = ctx();
    if (!isHost(room, player)) return;
    room.phase = "lobby";
    room.round = 0;
    room.imposterUsed = new Set();
    room.lastImposterId = null;
    broadcast(room);
  });

  socket.on("resetScores", () => {
    const { room, player } = ctx();
    if (!isHost(room, player)) return;
    for (const p of players(room)) p.score = 0;
    broadcast(room);
  });

  socket.on("chat", ({ text } = {}) => {
    const { room, player } = ctx();
    if (!room || !player) return;
    if (!["reveal", "vote", "results"].includes(room.phase)) return;
    const t = clean(text, 240);
    if (!t) return;
    room.chat.push({ id: uid(), name: player.name, text, imposter: false });
    broadcast(room);
  });

  // Soft exit: step away mid-game without losing your spot, score, or history.
  // Identical to a disconnect — the room keeps your seat and you can resume later.
  socket.on("exitRoom", () => {
    handleLeave(socket, false);
  });

  // Hard leave: forget this player entirely. Usually called right after an
  // exitRoom (so the socket is no longer indexed) — accepts an explicit
  // {code, playerId} fallback for that case, sourced from the client's
  // localStorage rather than the (by then stale) socket index.
  socket.on("leaveRoom", (payload) => {
    if (socketIndex[socket.id]) {
      handleLeave(socket, true);
      return;
    }
    const code = clean(payload?.code, 4).toUpperCase();
    const playerId = payload?.playerId;
    if (code && playerId) handleLeave(socket, true, { code, playerId });
  });

  socket.on("disconnect", () => {
    handleLeave(socket, false);
  });
});

function handleLeave(socket, permanent, explicit) {
  let code, playerId;
  if (explicit) {
    ({ code, playerId } = explicit);
  } else {
    const idx = socketIndex[socket.id];
    delete socketIndex[socket.id];
    if (!idx) return;
    ({ code, playerId } = idx);
  }
  const room = rooms[code];
  if (!room) return;
  const player = room.players[playerId];
  if (!player) return;

  if (permanent || room.phase === "lobby") {
    delete room.players[player.id];
  } else {
    player.connected = false;
    player.socketId = null;
  }

  if (players(room).length === 0) {
    delete rooms[room.code];
    return;
  }

  reassignHostIfNeeded(room);
  broadcast(room);

  // If people left mid-phase, a pending auto-advance may now be satisfiable.
  if (room.phase === "answer") maybeReveal(room);
  if (room.phase === "vote") maybeResults(room);
  if (connected(room).length === 0) scheduleCleanup(room);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function lanAddresses() {
  const out = [];
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const net of iface || []) {
      if (net.family === "IPv4" && !net.internal) out.push(net.address);
    }
  }
  return out;
}

server.listen(PORT, () => {
  console.log("\n  🕵️  The Imposter is running!\n");
  console.log(`     Local:    http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`     Network:  http://${ip}:${PORT}   (share this with players on your Wi-Fi)`);
  console.log("\n  Press Ctrl+C to stop.\n");
});
