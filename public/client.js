/* The Imposter — client */
(() => {
  const socket = io();
  const app = document.getElementById("app");
  const toastEl = document.getElementById("toast");

  let state = null;          // latest server view
  let view = null;           // current mounted view key
  let answerDraft = "";      // preserved across re-renders
  let exited = false;        // true after an intentional "Exit Room" click

  const LS = {
    get code() { return localStorage.getItem("imp.code"); },
    get pid() { return localStorage.getItem("imp.pid"); },
    get name() { return localStorage.getItem("imp.name"); },
    save(code, pid, name) {
      localStorage.setItem("imp.code", code);
      localStorage.setItem("imp.pid", pid);
      localStorage.setItem("imp.name", name);
    },
    clear() {
      localStorage.removeItem("imp.code");
      localStorage.removeItem("imp.pid");
    },
  };

  // ---------- utils ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const AV_COLORS = ["#7c5cff", "#ff8fa3", "#35d6a4", "#ffd166", "#5cc8ff", "#c084fc", "#ff9e64", "#4ade80", "#f472b6", "#38bdf8", "#facc15", "#a78bfa"];
  function avatarColor(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return AV_COLORS[h % AV_COLORS.length];
  }
  const initials = (name) => name.trim().slice(0, 2).toUpperCase() || "??";
  const avatar = (name) =>
    `<span class="avatar" style="background:${avatarColor(name)}">${esc(initials(name))}</span>`;

  let toastTimer;
  function toast(msg, type = "") {
    toastEl.className = "toast show " + type;
    toastEl.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.className = "toast " + type), 2600);
  }

  const $ = (sel) => app.querySelector(sel);
  const on = (sel, ev, fn) => { const e = $(sel); if (e) e.addEventListener(ev, fn); };

  // Mount `html` only if the view key changed; return true when freshly mounted.
  function mount(key, html) {
    if (view === key) return false;
    app.innerHTML = html;
    view = key;
    return true;
  }

  // ---------- socket wiring ----------
  socket.on("connect", () => {
    if (!exited && !state && LS.code && LS.pid) {
      socket.emit("resume", { code: LS.code, playerId: LS.pid }, (res) => {
        if (!res?.ok) { LS.clear(); render(); }
      });
    }
  });
  socket.on("state", (s) => { state = s; render(); });
  socket.on("toast", ({ msg, type }) => toast(msg, type));
  socket.on("disconnect", () => { if (!exited) toast("Disconnected — reconnecting…", "error"); });

  // Soft exit: keeps your seat, score, and history server-side (identical to
  // a disconnect) — just stop rendering the game until asked to rejoin.
  function exitRoom() {
    socket.emit("exitRoom");
    exited = true;
    state = null;
    view = null;
    answerDraft = "";
    render();
  }

  function rejoinRoom() {
    if (!LS.code || !LS.pid) { exited = false; render(); return; }
    socket.emit("resume", { code: LS.code, playerId: LS.pid }, (res) => {
      if (!res?.ok) {
        toast("Couldn't rejoin automatically — ask the host for the room code and join fresh.", "error");
        LS.clear();
      }
      exited = false;
      render(); // if resume succeeded, the "state" event will already have re-rendered too
    });
  }

  function forgetForGood() {
    socket.emit("leaveRoom", { code: LS.code, playerId: LS.pid });
    LS.clear();
    exited = false;
    state = null;
    view = null;
    render();
  }

  // The Exit button lives inside roomHeader(), which many different mount()
  // templates splice in — delegate from the stable #app container so it
  // keeps working no matter which template is currently mounted.
  app.addEventListener("click", (e) => {
    if (e.target.closest("#exitRoomBtn")) exitRoom();
  });

  // =====================================================================
  //  RENDER
  // =====================================================================
  function render() {
    if (exited) return showExited();
    if (!state) return showHome();
    switch (state.phase) {
      case "lobby": return showLobby();
      case "answer": return showAnswer();
      case "reveal": return showReveal();
      case "vote": return showVote();
      case "results": return showResults();
      case "gameover": return showGameover();
      default: return showHome();
    }
  }

  const roundLabel = () => state.totalRounds ? `Round ${state.round} of ${state.totalRounds}` : `Round ${state.round}`;

  // ---------- HOME ----------
  function showHome() {
    if (mount("home", `
      <div class="brand"><span class="logo">🕵️</span><span class="title">The Imposter</span></div>
      <p class="tag">One of you answered a <b>different</b> question. Everyone else has to figure out who.</p>

      <div class="card">
        <h2>Start a new game</h2>
        <p class="sub">Create a room and share the code with your friends.</p>
        <label for="hostName">Your name</label>
        <input id="hostName" maxlength="20" placeholder="e.g. Alex" autocomplete="off" value="${esc(LS.name || "")}" />
        <div class="spacer"></div>
        <button id="createBtn" class="btn-primary btn-full btn-lg">Create room</button>
      </div>

      <div class="divider">or</div>

      <div class="card">
        <h2>Join a game</h2>
        <p class="sub">Got a 4-letter code? Hop in.</p>
        <label for="joinName">Your name</label>
        <input id="joinName" maxlength="20" placeholder="e.g. Sam" autocomplete="off" value="${esc(LS.name || "")}" />
        <label for="joinCode">Room code</label>
        <input id="joinCode" class="code-input" maxlength="4" placeholder="----" autocomplete="off" autocapitalize="characters" />
        <div class="spacer"></div>
        <button id="joinBtn" class="btn-accent btn-full btn-lg">Join room</button>
      </div>

      <div class="card">
        <h2>How to play</h2>
        <p class="sub" style="line-height:1.7">
          🎭 Everyone gets a question — the secret <b>Imposter</b> (who knows it's them!) gets a sneaky, similar one.<br>
          🔎 The real question is revealed along with everyone's answers.<br>
          🗣️ Talk it out — the Imposter has to bluff their way through.<br>
          🗳️ Vote for who you think the Imposter is. Catch them, or watch them escape!<br>
          🔁 Pick how many rounds to play — everyone gets a fair turn as the Imposter.
        </p>
      </div>
      <p class="footer-note">Play on the same Wi-Fi, or wherever — just share the room code.</p>
    `)) {
      const create = () => {
        const name = $("#hostName").value.trim();
        if (!name) return toast("Enter your name first.", "error");
        socket.emit("createRoom", { name }, onJoined(name));
      };
      const join = () => {
        const name = $("#joinName").value.trim();
        const code = $("#joinCode").value.trim().toUpperCase();
        if (!name) return toast("Enter your name first.", "error");
        if (code.length !== 4) return toast("Room code is 4 letters.", "error");
        socket.emit("joinRoom", { name, code }, onJoined(name));
      };
      on("#createBtn", "click", create);
      on("#joinBtn", "click", join);
      on("#joinCode", "keydown", (e) => { if (e.key === "Enter") join(); });
      on("#hostName", "keydown", (e) => { if (e.key === "Enter") create(); });
    }
  }

  const onJoined = (name) => (res) => {
    if (!res?.ok) return toast(res?.error || "Could not join.", "error");
    LS.save(res.code, res.playerId, res.name || name);
  };

  // ---------- shared bits ----------
  function playersStrip(opts = {}) {
    const showAnswered = opts.answered;
    const showVoted = opts.voted;
    return `<div class="players">` + state.players.map((p) => {
      let mark = "";
      if (showAnswered && p.hasAnswered) mark = `<span class="check">✓</span>`;
      if (showVoted && p.hasVoted) mark = `<span class="check">✓</span>`;
      return `<span class="pill ${p.isYou ? "you" : ""} ${p.connected ? "" : "off"}">
        ${avatar(p.name)}<span>${esc(p.name)}</span>
        ${p.isHost ? '<span class="crown">👑</span>' : ""}${mark}
      </span>`;
    }).join("") + `</div>`;
  }

  function roomHeader(subtitle) {
    return `<div class="brand-row" style="margin-bottom:${subtitle ? "2px" : "14px"}">
      <div class="brand" style="margin:0"><span class="logo">🕵️</span><span class="title">The Imposter</span></div>
      <button id="exitRoomBtn" class="exit-link" title="Exit room">🚪 Exit</button>
    </div>${subtitle ? `<p class="tag" style="margin-bottom:20px">${esc(subtitle)}</p>` : ""}`;
  }

  // ---------- EXITED ----------
  function showExited() {
    if (mount("exited", `
      <div class="brand"><span class="logo">🕵️</span><span class="title">The Imposter</span></div>
      <div class="card center">
        <h2>You've left the room 👋</h2>
        <p class="sub">${LS.code ? `Your spot in room <b>${esc(LS.code)}</b> is saved.` : "Your spot is saved."} Hop back in whenever you're ready — the game carries on without you until then.</p>
        <div class="spacer"></div>
        <button id="rejoinBtn" class="btn-primary btn-full btn-lg">Rejoin room 🔁</button>
        <div class="spacer"></div>
        <button id="forgetBtn" class="btn-ghost btn-full">Leave for good</button>
      </div>
    `)) {
      on("#rejoinBtn", "click", rejoinRoom);
      on("#forgetBtn", "click", forgetForGood);
    }
  }

  // ---------- LOBBY ----------
  function showLobby() {
    mount("lobby-shell", `
      ${roomHeader()}
      <div class="codebox" id="codebox">
        <div class="label">Room code — tap to copy</div>
        <div class="code">${esc(state.code)}</div>
        <div class="hint">Share it so friends can join</div>
      </div>
      <div class="card">
        <h2>Rounds</h2>
        <p class="sub">How many rounds should this game run for?</p>
        <div id="roundsControl"></div>
      </div>
      <div class="card">
        <h2>Players <span class="badge" id="pcount"></span></h2>
        <div id="lobbyPlayers"></div>
        <div class="spacer"></div>
        <div id="lobbyControls"></div>
      </div>
      <p class="footer-note" id="lobbyNote"></p>
    `);
    // dynamic
    $("#pcount").textContent = `${state.players.length}`;
    $("#lobbyPlayers").innerHTML = playersStrip();

    const rc = $("#roundsControl");
    const unlimited = state.totalRounds == null;
    if (state.isHost) {
      rc.innerHTML = unlimited
        ? `<p class="sub center">Playing <b>unlimited</b> rounds — end it whenever you like.</p>
           <div class="spacer"></div>
           <button id="roundsToggle" class="btn-ghost btn-full">Switch to a fixed number of rounds</button>`
        : `<div class="row" style="align-items:center;gap:10px">
             <button id="roundsMinus" class="btn-ghost" style="flex:0 0 auto;padding:10px 18px;font-size:18px" ${state.totalRounds <= 1 ? "disabled" : ""}>−</button>
             <div style="flex:1;text-align:center;font-size:26px;font-weight:900">${state.totalRounds}</div>
             <button id="roundsPlus" class="btn-ghost" style="flex:0 0 auto;padding:10px 18px;font-size:18px" ${state.totalRounds >= state.maxRounds ? "disabled" : ""}>+</button>
           </div>
           <div class="spacer"></div>
           <button id="roundsToggle" class="btn-ghost btn-full">Switch to unlimited rounds</button>`;
      on("#roundsMinus", "click", () => socket.emit("setRounds", { rounds: state.totalRounds - 1 }));
      on("#roundsPlus", "click", () => socket.emit("setRounds", { rounds: state.totalRounds + 1 }));
      on("#roundsToggle", "click", () => socket.emit("setRounds", { rounds: unlimited ? 5 : null }));
    } else {
      rc.innerHTML = `<p class="sub center">${unlimited ? "Playing <b>unlimited</b> rounds" : `Playing <b>${state.totalRounds}</b> rounds`}</p>`;
    }

    const enough = state.players.filter((p) => p.connected).length >= state.minPlayers;
    const ctrls = $("#lobbyControls");
    if (state.isHost) {
      ctrls.innerHTML = `
        <button id="startBtn" class="btn-primary btn-full btn-lg" ${enough ? "" : "disabled"}>
          ${enough ? "Start game 🎬" : `Waiting for ${state.minPlayers}+ players…`}
        </button>
        <div class="spacer"></div>
        <button id="resetScores" class="btn-ghost btn-full">Reset scores</button>`;
      on("#startBtn", "click", () => socket.emit("startGame"));
      on("#resetScores", "click", () => { socket.emit("resetScores"); toast("Scores reset.", "success"); });
    } else {
      ctrls.innerHTML = `<div class="waiting">Waiting for the host to start <span class="dots"><i></i><i></i><i></i></span></div>`;
    }
    $("#lobbyNote").textContent = enough
      ? "Everybody in? Let the host press start."
      : `Need at least ${state.minPlayers} players to begin.`;

    // copy code (attach once per mount is fine; codebox persists)
    const box = $("#codebox");
    if (box && !box.dataset.bound) {
      box.dataset.bound = "1";
      box.addEventListener("click", () => {
        navigator.clipboard?.writeText(state.code).then(
          () => toast("Room code copied!", "success"),
          () => toast(state.code, "")
        );
      });
    }
  }

  // ---------- ANSWER ----------
  function showAnswer() {
    const key = "answer:" + (state.iAnswered ? "wait" : "form");
    if (mount(key, state.iAnswered ? answerWaitHTML() : answerFormHTML())) {
      if (!state.iAnswered) {
        const ta = $("#answerInput");
        ta.value = answerDraft;
        ta.focus();
        ta.addEventListener("input", () => (answerDraft = ta.value));
        const submit = () => {
          const text = ta.value.trim();
          if (!text) return toast("Type an answer first!", "error");
          answerDraft = "";
          socket.emit("submitAnswer", { text });
        };
        on("#submitAnswer", "click", submit);
        ta.addEventListener("keydown", (e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
        });
      } else if (state.isHost) {
        on("#forceReveal", "click", () => socket.emit("forceReveal"));
      }
    }
    // dynamic progress
    const done = state.answeredCount, total = state.connectedCount;
    const bar = $("#ansProgress");
    if (bar) bar.style.width = `${total ? (done / total) * 100 : 0}%`;
    const cnt = $("#ansCount");
    if (cnt) cnt.textContent = `${done} / ${total} answered`;
    const strip = $("#ansPlayers");
    if (strip) strip.innerHTML = playersStrip({ answered: true });
  }

  function answerFormHTML() {
    const imp = state.amImposter;
    return `
      ${roomHeader()}
      ${imp
        ? `<div class="banner imposter"><span class="big">🎭 You're the Imposter!</span>
             <span class="small">Everyone else has a different, real question. Answer yours naturally so you blend in at the reveal.</span></div>`
        : `<div class="banner crew"><span class="big">🔎 You've got the normal question</span>
             <span class="small">Somewhere in this room the Imposter is answering something slightly different. Just answer honestly!</span></div>`}
      <div class="qcard ${imp ? "secret" : ""}">
        <div class="eyebrow">${imp ? "Your secret question" : "Your question"} — ${roundLabel()}</div>
        <div class="q">${esc(state.myQuestion)}</div>
      </div>
      <div class="spacer"></div>
      <div class="card">
        <p class="sub">${imp ? "Keep it short and confident — don't overthink it. 😏" : "Answer honestly and keep it short. 😉"}</p>
        <label for="answerInput">Your answer</label>
        <textarea id="answerInput" maxlength="200" placeholder="Type your answer…"></textarea>
        <div class="spacer"></div>
        <button id="submitAnswer" class="btn-primary btn-full btn-lg">Lock it in 🔒</button>
      </div>
      <div class="card">
        <div class="row" style="align-items:center">
          <span class="sub" id="ansCount"></span>
        </div>
        <div class="progress"><div class="p" id="ansProgress"></div></div>
        <div id="ansPlayers"></div>
      </div>`;
  }

  function answerWaitHTML() {
    const imp = state.amImposter;
    return `
      ${roomHeader()}
      <div class="qcard secret">
        <div class="eyebrow">Answer locked in ✅${imp ? " — shh, you're the Imposter 🎭" : ""}</div>
        <div class="q">Waiting for everyone else…</div>
      </div>
      <div class="card">
        <div class="waiting">Hang tight <span class="dots"><i></i><i></i><i></i></span></div>
        <div class="sub center" id="ansCount"></div>
        <div class="progress"><div class="p" id="ansProgress"></div></div>
        <div id="ansPlayers"></div>
      </div>
      ${state.isHost ? `<button id="forceReveal" class="btn-ghost btn-full">Reveal now (skip stragglers)</button>` : ""}`;
  }

  // ---------- REVEAL ----------
  function showReveal() {
    if (mount("reveal", `
      ${roomHeader(roundLabel())}
      <div id="roleBanner"></div>
      <div class="qcard">
        <div class="eyebrow">The real question was…</div>
        <div class="q">${esc(state.realQuestion)}</div>
      </div>
      <div class="spacer"></div>
      <div class="card">
        <h2>Everyone's answers</h2>
        <p class="sub">One of these was answering a different question. 👀 Discuss!</p>
        <div class="spacer"></div>
        <div id="answerList"></div>
      </div>
      ${chatHTML()}
      <div class="card">
        <div id="revealControls"></div>
      </div>
    `)) {
      bindChat();
    }

    $("#roleBanner").innerHTML = state.amImposter
      ? `<div class="banner imposter"><span class="big">🎭 You're the Imposter!</span>
           <span class="small">Your question was: “${esc(state.myQuestion)}”. Blend in and survive the vote.</span></div>`
      : `<div class="banner crew"><span class="big">🔎 You're one of the crew</span>
           <span class="small">One answer here was to a <b>different</b> question. Find the Imposter.</span></div>`;

    $("#answerList").innerHTML = state.answers.map((a) => `
      <div class="answer">
        ${avatar(a.name)}
        <div><div class="txt">${esc(a.text)}</div><div class="who">${esc(a.name)}</div></div>
      </div>`).join("");

    $("#revealControls").innerHTML = state.isHost
      ? `<p class="sub">Give everyone a moment to accuse each other, then…</p><div class="spacer"></div>
         <button id="startVote" class="btn-accent btn-full btn-lg">Start voting 🗳️</button>`
      : `<div class="waiting">Discuss! Waiting for host to start the vote <span class="dots"><i></i><i></i><i></i></span></div>`;
    if (state.isHost) on("#startVote", "click", () => socket.emit("startVote"));

    renderChatLog();
  }

  // ---------- VOTE ----------
  function showVote() {
    if (mount("vote", `
      ${roomHeader(roundLabel())}
      <div class="card">
        <h2>Who's the Imposter? 🕵️</h2>
        <p class="sub">Tap your suspect. You can change your vote until everyone's in.</p>
        <div class="spacer"></div>
        <div id="voteOptions"></div>
        <div class="progress"><div class="p" id="voteProgress"></div></div>
        <div class="sub center" id="voteCount"></div>
      </div>
      ${chatHTML()}
      ${state.isHost ? `<button id="forceResults" class="btn-ghost btn-full">Reveal results now</button>` : ""}
    `)) {
      bindChat();
      if (state.isHost) on("#forceResults", "click", () => socket.emit("forceResults"));
    }

    $("#voteOptions").innerHTML = state.players
      .filter((p) => !p.isYou)
      .map((p) => `
        <button class="vote-opt ${state.myVote === p.id ? "picked" : ""}" data-id="${p.id}" ${p.connected ? "" : "disabled"}>
          ${avatar(p.name)}<span class="name">${esc(p.name)}</span>
          ${state.myVote === p.id ? '<span class="tick">✓ your vote</span>' : ""}
        </button>`).join("");
    app.querySelectorAll(".vote-opt").forEach((b) =>
      b.addEventListener("click", () => socket.emit("castVote", { targetId: b.dataset.id })));

    const done = state.votedCount, total = state.connectedCount;
    $("#voteProgress").style.width = `${total ? (done / total) * 100 : 0}%`;
    $("#voteCount").textContent = `${done} / ${total} voted`;

    renderChatLog();
  }

  // ---------- RESULTS ----------
  function showResults() {
    const r = state.results;
    const caught = r.caught;
    const youWon = state.amImposter ? !caught : caught;

    if (mount("results", `
      ${roomHeader(roundLabel())}
      <div class="banner ${youWon ? "win" : "lose"}">
        <span class="big">${youWon ? "🎉 You won this round!" : "😬 You lost this round"}</span>
        <span class="small">${caught ? "The Imposter was caught." : "The Imposter escaped!"}</span>
      </div>
      <div class="card center">
        <p class="sub">The Imposter was…</p>
        <div class="reveal-name">${avatar(state.imposterName)} ${esc(state.imposterName)}</div>
        <div class="spacer"></div>
        <div class="qcard secret" style="padding:16px">
          <div class="eyebrow">Their secret question</div>
          <div class="q" style="font-size:19px">${esc(state.imposterQuestion)}</div>
        </div>
      </div>
      <div class="card">
        <h2>The vote</h2>
        <div class="tally" id="tally"></div>
      </div>
      <div class="card">
        <h2>Scoreboard</h2>
        <div class="scoreboard" id="scoreboard"></div>
      </div>
      ${chatHTML(true)}
      <div class="card">
        <div id="resultControls"></div>
      </div>
    `)) {
      bindChat();
    }

    // Tally bars
    const maxVotes = Math.max(1, ...Object.values(r.tally || {}));
    $("#tally").innerHTML = state.players.map((p) => {
      const n = (r.tally && r.tally[p.id]) || 0;
      const isImp = p.id === state.imposterId;
      return `<div class="tally-row">
        ${avatar(p.name)}
        <span style="min-width:70px">${esc(p.name)}${isImp ? " 🎭" : ""}</span>
        <span class="bar"><span class="fill ${isImp ? "imp" : ""}" style="width:${(n / maxVotes) * 100}%"></span></span>
        <span class="n">${n}</span>
      </div>`;
    }).join("");

    // Scoreboard (sorted)
    const sorted = state.players.slice().sort((a, b) => b.score - a.score);
    const top = sorted[0]?.score ?? 0;
    $("#scoreboard").innerHTML = sorted.map((p) => `
      <div class="score-row ${p.score === top && top > 0 ? "lead" : ""}">
        ${avatar(p.name)}<span>${esc(p.name)}${p.id === state.imposterId ? " 🎭" : ""}${r.detectives?.includes(p.id) ? " 🔎" : ""}</span>
        <span class="pts">${p.score}</span>
      </div>`).join("");

    const finalRound = state.isFinalRound;
    $("#resultControls").innerHTML = state.isHost
      ? `<div class="stack">
           ${finalRound
              ? `<button id="finishGame" class="btn-accent btn-full btn-lg">See final results 🏆</button>`
              : `<button id="nextRound" class="btn-primary btn-full btn-lg">Next round 🔄</button>`}
           <button id="toLobby" class="btn-ghost btn-full">Back to lobby</button>
           ${!finalRound ? `<button id="endEarly" class="btn-ghost btn-full">End game now &amp; show final results</button>` : ""}
         </div>`
      : `<div class="waiting">Waiting for host to ${finalRound ? "finish the game" : "start the next round"} <span class="dots"><i></i><i></i><i></i></span></div>`;
    if (state.isHost) {
      on("#nextRound", "click", () => socket.emit("nextRound"));
      on("#toLobby", "click", () => socket.emit("backToLobby"));
      on("#finishGame", "click", () => socket.emit("finishGame"));
      on("#endEarly", "click", () => socket.emit("finishGame"));
    }

    renderChatLog();
  }

  // ---------- GAME OVER ----------
  function showGameover() {
    if (mount("gameover", `
      ${roomHeader()}
      <div class="banner win">
        <span class="big">🏆 Game over!</span>
        <span class="small" id="goSubtitle"></span>
      </div>
      <div class="card">
        <h2>Final standings</h2>
        <div class="scoreboard" id="goScoreboard"></div>
      </div>
      <div class="card">
        <div id="goControls"></div>
      </div>
    `)) {
      // static
    }

    const sorted = state.players.slice().sort((a, b) => b.score - a.score);
    const top = sorted[0]?.score ?? 0;
    const winners = sorted.filter((p) => p.score === top && top > 0);
    $("#goSubtitle").textContent = winners.length === 0
      ? "Nobody scored a single point. Impressive, in a way."
      : winners.length === 1
        ? `${winners[0].name} takes it! 🎉`
        : `It's a tie between ${winners.map((w) => w.name).join(" & ")}! 🎉`;

    $("#goScoreboard").innerHTML = sorted.map((p, i) => `
      <div class="score-row ${p.score === top && top > 0 ? "lead" : ""}">
        <span style="width:20px;font-weight:800;color:var(--muted)">${i + 1}</span>
        ${avatar(p.name)}<span>${esc(p.name)}</span>
        ${p.timesImposter ? `<span class="badge">🎭×${p.timesImposter}</span>` : ""}
        <span class="pts">${p.score}</span>
      </div>`).join("");

    $("#goControls").innerHTML = state.isHost
      ? `<button id="playAgain" class="btn-primary btn-full btn-lg">Play again 🔁</button>`
      : `<div class="waiting">Waiting for host to start a new game <span class="dots"><i></i><i></i><i></i></span></div>`;
    if (state.isHost) on("#playAgain", "click", () => socket.emit("backToLobby"));
  }

  // ---------- CHAT (shared, reveal/vote/results) ----------
  function chatHTML(compact = false) {
    return `
      <div class="card chat">
        <h2>${compact ? "Table talk" : "🗣️ Table talk"}</h2>
        <p class="sub">${state.amImposter ? "Defend yourself — you're the Imposter!" : "Accuse, defend, deflect. Anything goes."}</p>
        <div class="chat-log" id="chatLog"></div>
        <div class="chat-form">
          <input id="chatInput" maxlength="240" placeholder="Say something…" autocomplete="off" />
          <button id="chatSend" class="btn-primary">Send</button>
        </div>
      </div>`;
  }

  function bindChat() {
    const send = () => {
      const inp = $("#chatInput");
      const text = inp.value.trim();
      if (!text) return;
      socket.emit("chat", { text });
      inp.value = "";
      inp.focus();
    };
    on("#chatSend", "click", send);
    on("#chatInput", "keydown", (e) => { if (e.key === "Enter") send(); });
  }

  function renderChatLog() {
    const log = $("#chatLog");
    if (!log) return;
    const msgs = state.chat || [];
    if (!msgs.length) {
      log.innerHTML = `<div class="chat-empty">No messages yet — start the trash talk.</div>`;
      return;
    }
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.innerHTML = msgs.map((m) => `<div class="chat-msg"><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join("");
    if (nearBottom) log.scrollTop = log.scrollHeight;
  }

  render();
})();
