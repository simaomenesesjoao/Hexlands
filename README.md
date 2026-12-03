# Hexlands

A Catan-style game for your LAN. One Node process on your machine serves the web client and the
game; friends open a URL in their browser, built-in bots fill empty seats, and anyone can connect
their own bot over a WebSocket API. Every game event is saved to disk, so a game survives crashes,
restarts and code changes.

*(Original name and art; the mechanics follow the well-known base game. Rules as implemented are
in [RULES.md](RULES.md), the project plan in [plan.md](plan.md).)*

## Play

```bash
npm install
npm start            # builds the client and server, then serves on http://0.0.0.0:3000
```

The terminal prints the addresses to share (and a QR code). One person creates a room and gives
the 4-letter code to the others; the host adds bots and starts the game. Environment variables:

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | listening port |
| `DATA_DIR` | `./data` | where games are saved (`data/games/<ROOM>/`) |
| `BOT_DELAY_MS` | `1000` | how long built-in bots "think" |
| `HOST` | `0.0.0.0` | bind address |

If friends cannot connect, your firewall is probably blocking the port, e.g. `sudo ufw allow 3000/tcp`.

## Saved games

Each game lives in `data/games/<ROOM>/`:

- `events.jsonl` — **the source of truth**: one JSON event per line, `fsync`ed before a move is
  acknowledged. The whole game state can be rebuilt from it (torn last lines after a crash are
  dropped automatically).
- `snapshot.json` — state + hash every 25 events, and the version of the engine code that computed
  them. A room loads from its snapshot when the engine code is unchanged. After a code change it
  replays the whole log and checks it against the snapshot instead. If they disagree (typically
  because rules code changed what old events mean) the game is paused and the host decides in
  **Host tools**.
- `seats.json` — seat tokens so players and bots can reconnect.
- `ops.log` — operational notes (timeouts, admin actions, repairs).

On restart the server restores every unfinished game and clients reconnect automatically. Finished
games stay on disk until one of their players (or someone with the room code) opens them, and go back
to disk 10 minutes after the last one leaves. A room keeps only its newest events in memory; the
full log is read from disk when needed (forking, verifying, a bot catching up after a restart).

## Developing while playing

```bash
npm run dev                          # server with auto-restart on any code change
npm run dev -w @hexlands/client      # optional: client with hot reload on :5173 (proxies the server)
```

Edit rules in `packages/engine`; the server restarts, replays each game from its log, bots resume
and browsers rejoin their seats, so you can try a mechanic in the middle of a game. Prefer
additive changes (new events/fields): old events keep replaying. Experimental rules can be toggled
by the host at any time (`KNOWN_RULES` in `packages/engine/src/rules.ts`); toggles are logged
events, so history stays faithful. Host tools can also fork a game from any earlier event.

## Connect your own bot

See [docs/protocol.md](docs/protocol.md). Short version: open `ws://<host>:3000/ws`, send
`{"t":"hello","protocol":1,"kind":"external","name":"MyBot","room":"ABCD"}`, then pick any command
from `legal.commands` in each `update`. Working examples: `examples/ts-bot.ts` and
`examples/python_bot.py`.

## Tests

```bash
npm test             # engine, server, protocol, example bots (~15 s)
npm run e2e          # browser tests with Playwright against the real server and built client
npm run fuzz -- 500  # 500 seeded bot-vs-bot games with invariant checks after every move
npm run typecheck
```

## Layout

```
packages/engine   rules: pure functions (decide / applyEvent / legalCommands / views), bots, protocol
packages/server   HTTP + WebSocket, rooms, event log, snapshots, bot driver, admin tools
packages/client   Vite + TypeScript UI (SVG board)
docs/protocol.md  wire protocol    examples/  external bot examples    e2e/  Playwright tests
```
