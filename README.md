# 🕵️ The Imposter

A funny multiplayer party game. Everyone answers a question — but one secret
**Imposter** is answering a *slightly different* question. Once the real question
and all the answers are revealed, the group has to sniff out the odd one out…
and the Imposter has to bluff their way to survival.

Play together on the same Wi-Fi, or anywhere — just share the 4-letter room code.

## How a round works

1. **Lobby** — one person creates a room and shares the code. Everyone joins with a name. (3–12 players.)
2. **Answer** — everyone gets a question and types an answer. The Imposter's question is *similar but different*, so their honest answer sticks out just enough. Nobody knows who the Imposter is yet — not even the Imposter.
3. **Reveal** — the real question and everybody's answers are shown. The Imposter is secretly told they're the Imposter. Now… **discuss!** (There's a built-in table-talk chat.)
4. **Vote** — everyone votes for who they think the Imposter is.
5. **Results** — the Imposter is revealed along with their secret question.
   - Imposter gets the **most votes** → they're **caught**, the crew wins the round.
   - Otherwise → the Imposter **escapes** and wins big.

## Scoring

- **🔎 Detective (+1):** each player who voted for the real Imposter.
- **🎭 Escape (+3):** the Imposter, if they dodge the vote.

Scores carry across rounds. Host can reset them from the lobby.

## Run it

```bash
npm install
npm start
```

Then open the printed URL. To play with friends on the same network, share the
`Network:` URL (e.g. `http://192.168.0.103:3000`). Set a custom port with
`PORT=8080 npm start`.

### Test

```bash
npm test   # boots the server and drives a full 3-player round
```

## Tech

- **Server:** Node + Express + Socket.IO — in-memory rooms, roles, phases, voting, scoring.
- **Client:** vanilla HTML/CSS/JS, mobile-first, no build step.
- Reconnect-friendly: refresh your phone mid-game and you rejoin automatically.

Edit [questions.js](questions.js) to add your own question pairs — keep the two
questions the same *type* of answer (a food, a place, a person) so the Imposter blends in.
