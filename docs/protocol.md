# Hexlands wire protocol (version 1)

Everything is JSON over a single WebSocket at `ws://<host>:<port>/ws`, one message per text frame.
The browser client and external bots use exactly the same protocol.

## Connecting

1. Open the WebSocket and send a `hello` as your first message.
2. The server answers with `welcome` and then an `update` containing your current view.
3. From then on you receive an `update` after **every** change to the game, and you send `command`s.

```jsonc
// Join an existing room (shown on the host's screen / GET /api/rooms) as an external bot
{ "t": "hello", "protocol": 1, "kind": "external", "name": "MyBot", "strategy": "my-bot-v1", "room": "ABCD" }

// Create a room and become the host
{ "t": "hello", "protocol": 1, "name": "Alice", "create": true }

// Reconnect to your seat (after a dropped connection, a refresh or a server restart)
{ "t": "hello", "protocol": 1, "token": "<token from welcome>" }
```

Optional `hello` fields: `turnTimeoutSec` (1–3600): if your seat has something to do and does not
act within this time, the server plays a move for you and logs it. Leave it out for no timeout.

You can only join while the room is in the lobby. A seat is yours for the rest of the game, and
the `token` in `welcome` is the only credential, so keep it. Bots self-register simply by joining a
room with `kind: "external"`; the host does not have to create seats.

## Server → client

| `t` | Meaning |
|-----|---------|
| `welcome` | `{protocol, room, playerId, token, host, build}` after a successful hello |
| `update` | `{seq, history, events, view, legal, rules, status}` — see below |
| `ack` / `reject` | Reply to a `command` that carried an `id`: `{id}` / `{id, error}` |
| `adminResult` | Reply to an `admin` request |
| `error` | `{code, message}` — bad input, rate limiting, protocol mismatch, kicked… |
| `pong` | Reply to `ping` |
| `api` | Reply to `describe`: every call you can make, with parameters (see below) |
| `notice` | `{kind, message, build?}` announcement; see **Updates and notices** |
| `rematch` | `{room, by}`: someone started a rematch of this finished game; join `room` with a normal `hello` |

### `update`

- `seq`: number of events in the game log so far.
- `history`: `true` on the first update after connecting (then `events` are recent history for a
  log panel), `false` afterwards (`events` are what just happened).
- `events`: log events **redacted for you** (other players' stolen/bought/discarded cards are
  hidden). Event types are listed in `packages/engine/src/types.ts` (`GameEvent`).
- `view`: your complete picture of the game (`PlayerView` in `packages/engine/src/views.ts`):
  board (`tiles`, `ports`, `robber`, `buildings`, `roads`), `players` (public info and hand
  *counts*), `bank`, `turn`, `setup`, `trade`, awards, and your private `myHand` / `myDev`.
  Other players' hands and the development deck are never sent.
- `legal`: everything you may do right now:
  - `commands`: concrete commands. **Send any of these verbatim.** Includes every legal build
    location, robber destination, bank trade, and so on.
  - `parameterized`: commands you must fill in yourself: `{type:"Discard", count}` (choose exactly
    that many cards from `view.myHand`) and `{type:"ProposeTrade"}` (see commands below).
- `rules`: experimental rules currently enabled (the rules can change mid-game; see below).
- `status`: `"ok"`, or `"diverged"` if the host's server found the saved log inconsistent. The game
  is paused until the host resolves it.

A bot does not need to implement any Catan rules: it picks from `legal.commands`. If it has no
legal commands it simply waits for the next update.

## Client → server

```jsonc
{ "t": "command", "id": 7, "command": { "type": "BuildRoad", "edge": "0,0|1,0" } }
{ "t": "addBot", "strategy": "greedy" }     // host, lobby only
{ "t": "kick", "player": "p3" }             // host, lobby only
{ "t": "rematch" }                          // anyone, once the game is over: same settings, rules and bots in a new room
{ "t": "ping" }
{ "t": "describe" }                        // ask what you can call, and with which parameters
```

The server fills in the acting player from your seat; any `player` field you send is ignored.
Commands are validated against the live rules: a rejected command comes back as
`{"t":"reject","id":7,"error":"…"}` and changes nothing.

### Commands

| `type` | Fields | When |
|--------|--------|------|
| `StartGame` | | lobby, host |
| `LeaveGame` | | lobby |
| `SetRule` | `rule`, `enabled` | host, any time |
| `SetSettings` | any of `discardLimit` (4–20, default 7), `victoryPoints` (5–15, default 10), `turnSeconds` (0 = no limit, or 15–600, default 60), `map` (`classic`, `atoll`, `longlands`, `treasure-islands`: The Treasure Islands), `expansions` (a list of `seafarers`, `citiesKnights`; the Treasure Islands map needs `seafarers`) | host, lobby only |
| `BuildSettlement` / `BuildCity` | `vertex` | setup / your main phase |
| `BuildRoad` | `edge` | setup / main phase / road building |
| `RollDice` | | start of your turn |
| `Discard` | `resources: {wood?,brick?,sheep?,wheat?,ore?,cloth?,coin?,paper?}` | after a 7, if you hold more than 7 |
| `MoveRobber` | `hex` | after rolling a 7 or playing a knight |
| `StealFrom` | `victim` | when several players can be robbed |
| `BuildShip` | `edge` | Seafarers: main phase, or road building |
| `MoveShip` | `from`, `to` | Seafarers: main phase, one ship per turn |
| `ChooseGold` | `resources` | Seafarers: when `turn.gold` says you are owed some (gold fields, aqueduct) |
| `HireKnight` / `ActivateKnight` / `PromoteKnight` | `vertex` | Cities & Knights: main phase |
| `MoveKnight` | `from`, `to` | Cities & Knights: main phase, active knight |
| `ChaseRobber` | `vertex` | Cities & Knights: an active knight next to the robber |
| `BuildWall` | `vertex` | Cities & Knights: one of your cities |
| `Improve` | `track` (`trade`, `politics`, `science`) | Cities & Knights: main phase, needs a city |
| `PlaceKnight` / `GiveKnight` | `vertex` | Cities & Knights: when `turn.pending` asks you (a displaced knight, the Deserter) |
| `LoseCity` / `ChooseMetropolis` | `vertex` | Cities & Knights: when `turn.pending` asks you |
| `PickProgressDeck` | `track` | a progress card of your choice (tied barbarian defenders, a treasure) |
| `DiscardProgress` | `card` | a fifth progress card |
| `GiveCards` | `cards` | Wedding / Commercial Harbor: the cards you choose to give |
| `TakeProgress` | `card` | Spy |
| `PlayProgress` | `card`, plus `resource`, `victim`, `cards`, `hexes`, `edge`, `vertex` or `dice` as the card needs | Cities & Knights: main phase |
| `BuyDevCard` | | main phase |
| `PlayKnight`, `PlayRoadBuilding` | | before rolling or in the main phase |
| `PlayYearOfPlenty` | `resources: [r1, r2]` | |
| `PlayMonopoly` | `resource` | |
| `BankTrade` | `give`, `get` | main phase; the ratio (4/3/2:1) is automatic |
| `ProposeTrade` | `give`, `get`, `to?` (player ids) | main phase |
| `RespondTrade` | `tradeId`, `accept` | anyone offered the trade, once |
| `ConfirmTrade` | `tradeId`, `with` | proposer, with someone who accepted |
| `CancelTrade` | `tradeId` | proposer |
| `EndTurn` | | main phase |
| `Chat` | `text` | any time |

Expansions (switched on in the lobby with `SetSettings.expansions`): the `view` then also carries `ships`, `pirate`,
`knights`, `walls`, `barbarians`, `metropolis`, `merchant`, `treasures` (positions only), `myProgress`, `progressDecks`, `myHand` with the commodities
(`cloth`, `coin`, `paper`), and `turn` gains `gold`, `event`, `stealHex`, `pending` (decisions waiting, the first is active: its `player` must answer) and a few flags. Hexes still in the fog have `terrain: "fog"` in `view.tiles`; what is under them is not sent until they are discovered. `BankTrade` and
`ProposeTrade` accept commodities too. Every legal move, including the expansion ones, is listed in `legal` as usual.
`MoveRobber` with a sea hex moves the pirate. `GET /api/describe` lists every command with its parameters.

Ids: vertices look like `"0,0|1,-1|1,0"` (the three hexes meeting there), edges like `"0,0|1,0"`,
hexes like `"1,-1"`. Always take them from `view` / `legal`; never construct them.

## Discovering the API

Send `{"t":"describe"}` (before or after `hello`) and the server answers with an `api` message
tailored to you: your role (`none`, `player`, `host`), the messages and commands you may use with
their parameters, an example for each, the allowed values (resources, maps, rules, bot strategies),
and `legalNow`, the command types that are legal at this moment. `commands[].legalNow` and
`parameterizedNow` flag them individually. Hosts also get the `admin` actions. The same document
without the personal parts is at `GET /api/describe`. It is generated from the same tables the
server validates against, and a test keeps the two in step.

## Updates and notices

- `welcome.build` identifies the code the server is running (a hash of the client bundle and the
  engine/server sources). The browser compares it with the build its page was served with and
  reloads on a mismatch, so a server restart with new code brings every client up to date.
- The server also sends `{t:"notice", kind, message, build?}`:
  - `reload`: the game was changed, reload. The browser client reloads after a short delay and shows
    the message afterwards. Bots can treat it as "refetch your rules/docs" (send `describe` again).
  - `restart`: the server is shutting down; reconnect with your token.
  - `info`: just a message.
- Who sends them: the host (`admin` action `announce`, to their own room), the server itself
  (when the client files change while it runs, and before a shutdown), and the operator with
  `npm run announce -- "message"` (add `--info` for no reload). The operator endpoint is
  `POST /api/announce` with `Authorization: Bearer <contents of DATA_DIR/announce.token>`.

## Turn clock

Each game has a `turnSeconds` setting (default 60, `view.settings.turnSeconds`; 0 means no clock). The
player whose turn it is (or who is placing pieces in setup, or who owes a discard) is on the clock,
and bots never are. When it runs out the server logs `{type:"TurnTimedOut", player}` and plays the
minimum for them: roll, handle anything forced (robber, discard, setup placement), then end the turn.
Every `update` carries `timer: {now, deadlines: {playerId: epochMs}}` (server clock; compare `deadlines`
with `now`, not with your own clock). The clock is server runtime state, not part of the game log, so
a server restart starts a fresh clock. It is separate from the per-seat `turnTimeoutSec` in `hello`.

## Reliability

- **Reconnect** with your token at any time; the seat keeps its state while you are away.
  The game waits for you (unless you set `turnTimeoutSec`).
- **Server restarts** are survivable: games are rebuilt from the on-disk event log, so just
  reconnect with the token (retry with a short delay while the server comes up).
- **Rate limit:** 50 messages/second sustained (burst 100). Excess messages are dropped; if they
  carried an `id` you get a `reject` for it.
- **Replaced connections:** connecting again with the same token closes the older connection with
  WebSocket close code 4000.
- **Protocol version:** a `hello` with a different `protocol` gets an `error` (`code:"protocol"`)
  and the socket is closed with code 4001.
- **Rules change while you play.** The host may enable experimental rules mid-game and the
  developers may add new command types. `legal.commands` always reflects the current rules, so a
  bot that sticks to it stays compatible; unknown command types can simply be ignored.

## Examples

- `examples/ts-bot.ts` — `npx tsx examples/ts-bot.ts ROOM [name] [ws://host:3000/ws]`
- `examples/python_bot.py` — `python3 examples/python_bot.py ROOM [name] [ws://host:3000/ws]`

## Host admin requests (`{t:"admin", id, request:{action, …}}`, host only)

| `action` | Effect |
|----------|--------|
| `status` | connection status of seats, log length, divergence info |
| `verify` | replay the log and compare with the live state |
| `inject` | append an arbitrary event to the log (logged in `ops.log`), e.g. `{type:"AdminGrant", player, resources}` |
| `fork` | `seq`: copy events 1..seq into a **new** room (same seat tokens) to try something from an earlier point |
| `botify` | `player`: hand a seat to a built-in bot |
| `acceptReplay` | after a divergence report, accept what the current code makes of the log |
| `announce` | `message`, `reload?`: send a notice to everyone in the room (`reload:true` makes browsers reload) |
