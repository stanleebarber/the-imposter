// End-to-end smoke test: boots the server and drives full games through the
// socket API, asserting: core round loop, immediate Imposter self-awareness,
// configurable round counts + game-over flow, and fair Imposter rotation
// (no back-to-back repeats, nobody repeats until everyone's had a turn).
// Run: npm test
import { io } from "socket.io-client";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4599;
const URL = `http://localhost:${PORT}`;

let failures = 0;
function assert(cond, msg) {
  if (cond) console.log(`  ✓ ${msg}`);
  else { console.error(`  ✗ ${msg}`); failures++; }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const emitCb = (sock, ev, arg) => new Promise((res) => sock.emit(ev, arg, res));

function makeTrio(prefix) {
  const names = [`${prefix}A`, `${prefix}B`, `${prefix}C`];
  const socks = names.map(() => io(URL));
  const last = new Map();
  names.forEach((name, i) => socks[i].on("state", (st) => last.set(name, st)));
  return { trio: names.map((name, i) => ({ name, sock: socks[i] })), last, close: () => socks.forEach((s) => s.close()) };
}

// Plays one round to completion using fixed ring voting (i votes for i+1) —
// this never accidentally elects a majority (a 3-way tie every time), so the
// Imposter always escapes and exactly one honest voter always lands on them.
// That keeps outcomes deterministic without caring who the Imposter is.
async function playOneRound(trio, last, hostName, idOf) {
  await wait(150);
  const states = trio.map((t) => last.get(t.name));
  assert(states.every((s) => s.phase === "answer"), `round ${states[0].round} begins in the answer phase for everyone`);

  const flagged = trio.filter((t) => last.get(t.name).amImposter).map((t) => t.name);
  assert(flagged.length === 1, "exactly one player is told they're the Imposter as soon as the round starts");
  const imposterName = flagged[0];

  for (const { name, sock } of trio) sock.emit("submitAnswer", { text: `ans-${name}-${Math.floor(Math.random() * 1e6)}` });
  await wait(220);

  const hostSock = trio.find((t) => t.name === hostName).sock;
  hostSock.emit("startVote");
  await wait(150);

  trio.forEach(({ sock }, i) => {
    const targetName = trio[(i + 1) % trio.length].name;
    sock.emit("castVote", { targetId: idOf[targetName] });
  });
  await wait(250);

  const res = last.get(hostName);
  assert(res.phase === "results", `round ${res.round} reaches the results phase`);
  assert(res.imposterId === idOf[imposterName], `results correctly name the same player (${imposterName}) flagged earlier as the Imposter`);
  return { imposterId: res.imposterId, isFinalRound: res.isFinalRound, round: res.round, results: res.results, players: res.players };
}

// Verifies: no back-to-back repeat, and every consecutive block of N rounds
// (N = connected player count) covers every player exactly once before
// anybody repeats. (A stricter "since MY OWN last turn, everyone else must
// have gone" rule is mathematically impossible to combine with any
// randomness — it forces one fixed repeating order — so we don't assert it.)
function assertFairRotation(sequence, allIds) {
  let backToBackOk = true;
  for (let i = 1; i < sequence.length; i++) {
    if (sequence[i] === sequence[i - 1]) backToBackOk = false;
  }
  assert(backToBackOk, "the Imposter is never the same player two rounds in a row");

  const n = allIds.length;
  let fullCoverageOk = true;
  for (let start = 0; start + n <= sequence.length; start += n) {
    const chunk = new Set(sequence.slice(start, start + n));
    if (chunk.size !== n || !allIds.every((id) => chunk.has(id))) fullCoverageOk = false;
  }
  assert(fullCoverageOk, "every block of N rounds (N = player count) gives everyone exactly one turn as Imposter before anybody repeats");
}

async function main() {
  const server = spawn("node", [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  });
  await wait(700); // let it boot

  // ===========================================================================
  // Scenario 1: core loop + round settings + fair rotation across many rounds
  // ===========================================================================
  const s1 = makeTrio("s1");
  const { trio, last } = s1;
  const [A, B, C] = trio;

  try {
    const created = await emitCb(A.sock, "createRoom", { name: "Alice" });
    assert(created.ok && /^[A-Z0-9]{4}$/.test(created.code), "host creates a room with a 4-char code");
    const code = created.code;

    const jb = await emitCb(B.sock, "joinRoom", { name: "Bob", code });
    const jc = await emitCb(C.sock, "joinRoom", { name: "Cara", code });
    assert(jb.ok && jc.ok, "two more players join with the code");

    const badJoin = await emitCb(B.sock, "joinRoom", { name: "X", code: "ZZZZ" });
    assert(!badJoin.ok, "joining a bogus code is rejected");

    await wait(150);
    assert(last.get(A.name)?.players.length === 3, "lobby shows all 3 players");
    assert(last.get(A.name)?.isHost === true && last.get(B.name)?.isHost === false, "creator is host, others are not");
    assert(last.get(A.name)?.totalRounds === 5, "a new room defaults to 5 rounds");

    const idOf = Object.fromEntries(trio.map((t) => [t.name, last.get(t.name).youId]));

    // --- round-count controls ---
    B.sock.emit("setRounds", { rounds: 3 }); // non-host attempt — should be ignored
    await wait(120);
    assert(last.get(A.name).totalRounds === 5, "a non-host cannot change the round count");

    A.sock.emit("setRounds", { rounds: 999 });
    await wait(120);
    assert(last.get(A.name).totalRounds === last.get(A.name).maxRounds, "round count is clamped to the max allowed");

    A.sock.emit("setRounds", { rounds: -5 });
    await wait(120);
    assert(last.get(A.name).totalRounds === 1, "round count is clamped to a minimum of 1");

    A.sock.emit("setRounds", { rounds: null });
    await wait(120);
    assert(last.get(A.name).totalRounds === null, "host can switch to unlimited rounds");

    A.sock.emit("setRounds", { rounds: 12 });
    await wait(120);
    assert(last.get(A.name).totalRounds === 12, "host sets a fixed round count for the game");

    // --- start game, play round 1 with deliberate votes to check scoring ---
    A.sock.emit("startGame");
    await wait(200);
    let st = last.get(A.name);
    assert(st.phase === "answer", "game advances to the answer phase");
    assert(st.round === 1 && st.isFinalRound === false, "round counter starts at 1 and is not the final round");

    const flagged1 = trio.filter((t) => last.get(t.name).amImposter).map((t) => t.name);
    assert(flagged1.length === 1, "exactly one player sees the Imposter framing on round 1");
    const imposter1 = flagged1[0];

    A.sock.emit("submitAnswer", { text: "Pineapple" });
    B.sock.emit("submitAnswer", { text: "Mushroom" });
    C.sock.emit("submitAnswer", { text: "Pepperoni" });
    await wait(250);
    assert(last.get(A.name).phase === "reveal", "reveal happens automatically once all answers are in");
    assert(last.get(A.name).answers.length === 3, "reveal shows all three answers");
    assert(typeof last.get(A.name).realQuestion === "string", "the real question is revealed");

    B.sock.emit("chat", { text: "It's definitely the imposter" });
    await wait(150);
    assert(last.get(A.name).chat.some((m) => m.text.includes("imposter")), "table-talk chat is broadcast to the room");

    A.sock.emit("startVote");
    await wait(150);
    assert(last.get(A.name).phase === "vote", "host starts the voting phase");

    const impId1 = idOf[imposter1];
    for (const { name, sock } of trio) {
      if (name === imposter1) {
        const other = last.get(name).players.find((p) => !p.isYou);
        sock.emit("castVote", { targetId: other.id });
      } else {
        sock.emit("castVote", { targetId: impId1 });
      }
    }
    await wait(250);
    let res = last.get(A.name);
    assert(res.phase === "results", "results appear once everyone has voted");
    assert(res.imposterId === impId1, "results reveal the correct imposter");
    assert(res.results.caught === true, "imposter voted out by majority is marked caught");

    const scoreByName = {};
    res.players.forEach((p) => (scoreByName[p.name] = p.score));
    const detectivePoints = Object.entries(scoreByName)
      .filter(([n]) => n !== last.get(imposter1).players.find((p) => p.isYou).name)
      .reduce((a, [, v]) => a + v, 0);
    assert(detectivePoints === 2, "both correct voters scored a detective point");
    assert(res.players.find((p) => p.id === impId1).timesImposter === 1, "the imposter's times-imposter counter increments");

    // --- rounds 2-6: ring voting, collecting the imposter sequence for fairness checks ---
    const sequence = [impId1];
    for (let i = 0; i < 5; i++) {
      A.sock.emit("nextRound");
      const r = await playOneRound(trio, last, A.name, idOf);
      sequence.push(r.imposterId);
    }
    assert(sequence.length === 6, "played 6 rounds total");

    const allIds = trio.map((t) => idOf[t.name]);
    assertFairRotation(sequence, allIds);

    const finalPlayers = last.get(A.name).players;
    const timesImposterSum = finalPlayers.reduce((a, p) => a + p.timesImposter, 0);
    assert(timesImposterSum === 6, "times-imposter counters sum to the number of rounds played");
    assert(finalPlayers.every((p) => p.timesImposter === 2), "over 2 full cycles (6 rounds, 3 players) everyone was imposter exactly twice");

    // --- end the game early (host choice, not yet the final configured round) ---
    const scoresBeforeGameover = Object.fromEntries(last.get(A.name).players.map((p) => [p.id, p.score]));
    A.sock.emit("finishGame");
    await wait(200);
    assert(last.get(A.name).phase === "gameover", "host can end the game early from the results screen");
    const scoresAtGameover = Object.fromEntries(last.get(A.name).players.map((p) => [p.id, p.score]));
    assert(JSON.stringify(scoresBeforeGameover) === JSON.stringify(scoresAtGameover), "final standings match the last round's scores");

    // --- play again: round counter and fairness state reset ---
    A.sock.emit("backToLobby");
    await wait(150);
    assert(last.get(A.name).phase === "lobby" && last.get(A.name).round === 0, "back to lobby resets the round counter");

    A.sock.emit("startGame");
    await wait(200);
    assert(last.get(A.name).phase === "answer" && last.get(A.name).round === 1, "a new game restarts round numbering from 1");
    const flaggedAgain = trio.filter((t) => last.get(t.name).amImposter).map((t) => t.name);
    assert(flaggedAgain.length === 1, "the new game still assigns exactly one Imposter");
  } catch (err) {
    console.error("  ✗ scenario 1 threw:", err);
    failures++;
  } finally {
    s1.close();
  }

  // ===========================================================================
  // Scenario 2: fixed round count -> final round flag -> finishGame -> gameover
  // ===========================================================================
  const s2 = makeTrio("s2");
  try {
    const { trio: trio2, last: last2 } = s2;
    const [D, E, F] = trio2;

    const created2 = await emitCb(D.sock, "createRoom", { name: "Dee" });
    await emitCb(E.sock, "joinRoom", { name: "Eve", code: created2.code });
    await emitCb(F.sock, "joinRoom", { name: "Finn", code: created2.code });
    await wait(150);

    const idOf2 = Object.fromEntries(trio2.map((t) => [t.name, last2.get(t.name).youId]));
    D.sock.emit("setRounds", { rounds: 2 });
    await wait(120);
    assert(last2.get(D.name).totalRounds === 2, "second room is configured for a short 2-round game");

    D.sock.emit("startGame");
    await wait(200);

    const r1 = await playOneRound(trio2, last2, D.name, idOf2);
    assert(r1.round === 1 && r1.isFinalRound === false, "round 1 of 2 is not flagged as the final round");

    D.sock.emit("nextRound");
    const r2 = await playOneRound(trio2, last2, D.name, idOf2);
    assert(r2.round === 2 && r2.isFinalRound === true, "round 2 of 2 is correctly flagged as the final round");

    D.sock.emit("nextRound"); // should be ignored — already completed the configured rounds
    await wait(150);
    assert(last2.get(D.name).phase === "results" && last2.get(D.name).round === 2, "the server refuses to start a round beyond the configured limit");

    D.sock.emit("finishGame");
    await wait(200);
    const go = last2.get(D.name);
    assert(go.phase === "gameover", "finishing the final round moves everyone to the game-over screen");
    assert(go.players.length === 3 && go.players.every((p) => typeof p.score === "number"), "game-over screen carries final scores for every player");
    const totalPoints = go.players.reduce((a, p) => a + p.score, 0);
    assert(totalPoints === 8, "point total matches the deterministic outcome of 2 rounds of ring-voting (4 pts/round)");
  } catch (err) {
    console.error("  ✗ scenario 2 threw:", err);
    failures++;
  } finally {
    s2.close();
  }

  // ===========================================================================
  // Scenario 3: exit room mid-game (soft), then rejoin, then leave for good
  // ===========================================================================
  const s3 = makeTrio("s3");
  try {
    const { trio: trio3, last: last3 } = s3;
    const [G, H, I] = trio3;

    const created3 = await emitCb(G.sock, "createRoom", { name: "Gia" });
    await emitCb(H.sock, "joinRoom", { name: "Hank", code: created3.code });
    await emitCb(I.sock, "joinRoom", { name: "Ivy", code: created3.code });
    await wait(150);
    const idOf3 = Object.fromEntries(trio3.map((t) => [t.name, last3.get(t.name).youId]));

    G.sock.emit("startGame");
    await wait(200);
    assert(last3.get(H.name).phase === "answer", "round starts for everyone, including the soon-to-exit player");

    // Hank exits mid-round without submitting an answer.
    H.sock.emit("exitRoom");
    await wait(200);
    assert(last3.get(G.name).players.find((p) => p.name === "Hank").connected === false, "an exited player shows as disconnected to the rest of the room");
    const staleHankState = last3.get(H.name);
    assert(staleHankState.phase === "answer", "sanity: captured Hank's last state before he stops receiving updates");

    // The other two finish the round without him — the game shouldn't wait on an exited player.
    G.sock.emit("submitAnswer", { text: "Gia's answer" });
    I.sock.emit("submitAnswer", { text: "Ivy's answer" });
    await wait(250);
    assert(last3.get(G.name).phase === "reveal", "reveal happens with just the 2 remaining connected players — an exited player doesn't block it");

    G.sock.emit("startVote");
    await wait(150);
    G.sock.emit("castVote", { targetId: idOf3[I.name] });
    I.sock.emit("castVote", { targetId: idOf3[G.name] });
    await wait(250);
    assert(last3.get(G.name).phase === "results", "voting also completes without the exited player");
    assert(last3.get(H.name).phase === "answer", "the exited player received no further state updates while away (still shows his stale, pre-exit view)");

    // Hank rejoins using his remembered code + player id (exactly what the client's "Rejoin" button does).
    const resumeRes = await emitCb(H.sock, "resume", { code: created3.code, playerId: idOf3[H.name] });
    assert(resumeRes.ok === true, "the exited player can resume with his saved code + player id");
    await wait(150);
    assert(last3.get(H.name).phase === "results", "after resuming, the player is caught back up to the room's current phase");
    assert(last3.get(G.name).players.find((p) => p.name === "Hank").connected === true, "the rest of the room sees him as reconnected");

    // Now test the permanent "leave for good" path — this normally fires right
    // after an exitRoom, so the socket is already un-indexed server-side and
    // the client must fall back to sending {code, playerId} explicitly.
    H.sock.emit("exitRoom");
    await wait(150);
    H.sock.emit("leaveRoom", { code: created3.code, playerId: idOf3[H.name] });
    await wait(200);
    assert(!last3.get(G.name).players.some((p) => p.name === "Hank"), "leaving for good (via the explicit-payload fallback) fully removes the player from the roster");
  } catch (err) {
    console.error("  ✗ scenario 3 threw:", err);
    failures++;
  } finally {
    s3.close();
    server.kill();
  }

  await wait(150);
  console.log(failures === 0 ? "\n✅ All smoke tests passed.\n" : `\n❌ ${failures} assertion(s) failed.\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
