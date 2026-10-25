# Hexlands — plan (source of truth)

A Catan-style game ("Hexlands": same mechanics, original name/art). LAN multiplayer hosted on the
host's machine, with server-managed bots, external (API) bots, full event-sourced persistence, and
the ability to change rules mid-game. Built so that the agent can test it without manual play.

Status legend: `[ ]` todo, `[~]` in progress, `[x]` done. Update this file as work proceeds.

## 1. Decisions (settled with the user)

- **Platform:** TypeScript monorepo (npm workspaces): `engine` (shared, pure), `server`, `client`.
- **Players:** 2–4 players, any mix of humans, built-in bots and external bots. 5–6 player
  extension is not built now but nothing should preclude it.
- **Hosting:** one Node process on the host's machine serves static client + WebSocket on
  `0.0.0.0`. Plain `http`/`ws`, no HTTPS. Prints LAN address (and QR code) on start.
- **Server is authoritative.** Clients/bots send *commands*; server validates and emits *events*.
- **Event sourcing.** State = fold(events). Every game event is appended to a per-game JSONL log
  that is the source of truth; the state can always be reconstructed from it.
- **Events record outcomes, not inputs.** Dice results, shuffled deck order, stolen card, costs
  paid, resources produced are all stored explicitly. Replay never uses RNG or bots, so replays are
  deterministic even after rules code changes.
- **Mid-game changes:** additive events/fields preferred; rule toggles are events
  (`RuleToggled`); old events keep replaying. Breaking event changes need an upgrader (`v`
  field). Server restart + replay is the "hot reload" (clients auto-reconnect).
- **Snapshots** every N events with a state hash; on load replay and compare. On mismatch the
  server stops and asks the host (accept replay vs. append correction event).
- **Hidden info:** every client gets a per-player filtered view; events are redacted per viewer.
  The log itself (server side) contains everything.
- **Bots** are participants using the same command interface and the same filtered view as humans.
  Strategy interface `decide(view, legal) -> Command`. Fall back to a random legal command for
  anything a strategy does not understand, so new mechanics never wedge a game.
- **External bots:** WebSocket only (for now). Bots self-register by joining a room by code into an
  open seat; seat gets a secret token for reconnect. No spectators. Per-update payload includes
  `view`, `legal` commands, protocol and rules versions. Optional per-seat turn timeout with a
  logged fallback. Command rate limiting.
- **Trading:** bank/port trades and player trades (propose → others accept/decline → proposer
  confirms with an accepter or cancels). No counter-offers in v1.
- **Reconnection:** per-seat token in `localStorage`/bot config; game continues while a seat is
  disconnected.
- **No turn timers by default.**
- **Host admin tool:** toggle rules, inject events (logged), rewind/fork to event N, replay and
  verify hash.
- **Rules plumbing:** plain code + rule toggles as events first; extract hooks only when real
  mechanics need them. Sample toggle: `short-game` (win at 8 VP) to exercise the mechanism.

## 2. Architecture

```
packages/
  engine/   pure rules: types, board, validators, decide(), applyEvent(), legalCommands(),
            viewFor(), redactEvent(), stateHash(), protocol schemas, seeded RNG
  server/   http+ws, rooms, sessions, event log + snapshots, bots, admin
  client/   Vite + TS, SVG board, lobby, game UI
data/games/<gameId>/{events.jsonl, snapshot.json, ops.log}
```

- `decide(state, command, ctx{rng, now}) -> {ok, events, state} | {ok:false, error}`;
  validators are pure functions shared by `decide` and `legalCommands`.
- `applyEvent(state, event) -> state` (immer). Tolerant of unknown event types. No validation.
- Flow is explicit in events (`TurnStarted`, `StepChanged`, `SetupStepStarted`, …) so that changing
  flow rules later does not change how old logs replay.
- Derived awards (longest road, largest army) and win are emitted as events after the core events.
- Event envelope in log: `{seq, ts, v, type, ...payload}`; seq contiguous; torn last line truncated.
- `legalCommands` returns concrete commands where enumerable and `parameterized` specs for
  `Discard` and `ProposeTrade`.

### Rules implemented (base game)

Hex board (19 tiles, random layout, no adjacent 6/8, 9 ports), setup snake order with second
settlement giving resources, dice + production with bank limits (19 per resource, shortage rules),
7 → discard half if >7 → robber → steal, build road/settlement/city (distance rule, connectivity,
piece limits), dev cards (14 knight, 5 VP, 2 road building, 2 year of plenty, 2 monopoly; one per
turn, not on purchase turn, VP counted hidden), longest road (≥5, cycles, broken by opponents'
buildings), largest army (≥3), bank/port trades (4:1, 3:1, 2:1), player trades, win at 10 VP
checked on the current player's turn.

## 3. Testing strategy (agent-run, no manual testing needed)

1. Engine unit tests (Vitest): each rule, longest-road edge cases, bank shortage, setup order.
2. Replay/golden-log tests: fold(events) == live state; finished-game fixtures.
3. Bot self-play fuzzing (seeded, thousands of games) with invariants after every event:
   resource conservation, piece limits, non-negative hands, VP recomputation, termination,
   replay hash equality, `legalCommands` ⊆ accepted by `decide`, illegal commands rejected.
4. Server integration tests: real server in-process, WebSocket clients: reconnection, restart +
   replay mid-game, hidden-information leak checks, illegal commands, concurrent actions,
   external bot protocol.
5. Browser e2e (Playwright): lobby, second page joins, setup, roll, build, trade, mobile
   viewport, screenshots checked by the agent.
6. Rule-toggle tests: enable mid-game, old events still replay, fuzz with toggle on.

`npm test` = layers 1–4 (<1 min). `npm run e2e` = layer 5. Run after every change; fix before
reporting.

Not verifiable by the agent: UI feel, real devices/firewall, rule disputes (rules written down in
`RULES.md` for the user to correct).

## 4. Work breakdown

### Stage 1 — Engine
- [x] Monorepo scaffold (workspaces, tsconfig, vitest, tsx)
- [x] Types: resources, state, commands, events, views
- [x] Seeded RNG + board generation (hex/vertex/edge geometry, ports, numbers)
- [x] Validators, `decide`, `applyEvent` (lobby, setup, turn flow, build, robber, dev cards,
      trades, awards, win, rule toggles)
- [x] `legalCommands`, `viewFor`, `redactEvent`, `stateHash`
- [x] Unit tests + replay tests (112 tests)
- [x] Self-play harness with random + greedy bots and invariants; fuzz script (`npm run fuzz`;
      500 games / 0 violations)
- [x] `RULES.md`

### Stage 2 — Server
- [x] Protocol schemas + versioning (shared, zod; `docs/protocol.md`)
- [x] Event log (JSONL append+fsync, torn-line recovery, corruption/gap detection), snapshots +
      hash check, divergence pauses the game until the host accepts the replay
- [x] Rooms, sessions, tokens, reconnection (newer connection replaces older), per-player views
- [x] Bot runner (random + greedy strategies, pacing), external bot seats (self-register by room
      code), per-seat timeouts with logged fallback, rate limit (rejects carry the request id)
- [x] Admin: inject event, fork at seq (non-destructive rewind), verify, botify, acceptReplay
- [x] Integration tests (full games over WS, concurrency + garbage commands, reconnect, restart
      mid-game, torn log, divergence, hidden-info leak checks, hygiene) + example external bots
      (TS + Python, both exercised in a test)

### Stage 3 — Client
- [x] Lobby (create/join room by code or list, add bot, kick, rules toggles, start, chat)
- [x] SVG board with clickable legal targets, robber, ports, number pips, production flash;
      hand, dice, log, player panel with awards, bank + player trade dialogs, dev cards,
      discard / steal / year-of-plenty / monopoly prompts, winner screen, host tools dialog
- [x] Reconnect overlay + automatic rejoin (page refresh and server restart), mobile layout
- [x] Playwright e2e (7 tests: setup + turns, two browsers, refresh rejoin, discard/robber UI via
      injected state, bank/player trade dialogs, phone viewport, server restart under a live page)

### Stage 4 — Polish
- [x] Lobby settings (discard limit, points to win, three maps with preview icons)
- [x] QR code + LAN addresses on startup, README
- [ ] Sounds / richer animations
- [ ] 5–6 player extension (optional; nothing in the engine precludes it)
- [ ] Counter-offers in player trades
- [ ] Client-side display of connection status per seat; host "replace with bot" button per seat
      in game UI (exists in host tools)

## 5. Implementation notes (engine)
- `SetRule` is intentionally absent from `legalCommands`: rule toggles are a host/admin action so
  bots never toggle rules by themselves; the host UI lists `KNOWN_RULES`.
- Invariants have two levels: `structural` (valid after every event) and `full` (valid at command
  boundaries, after derived award/win events).
- `Discarded`/`ResourceStolen`/`DevCardBought` carry optional secret fields that `redactEvent`
  strips per viewer; the log keeps them.

## 6. Open items
- Snapshot divergence policy: stop and ask host (decided).
- Revisit hook/plugin system after the first real mechanic is added.
