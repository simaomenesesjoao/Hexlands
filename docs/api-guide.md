# Hexlands API guide

Complete reference for playing through the WebSocket API. The formal protocol spec is `protocol.md`; this guide adds the view shape, the game flow and a working client loop.

## 1. Transport

- **URL:** `ws://<host>:3000/ws`, or `wss://` if you go through an HTTPS proxy.
- **Framing:** one JSON object per text frame. Every message has a `t` field.
- **Hosts for the URL:**
  - `localhost`
  - the Hamachi address
  - the LAN address
  - the VPS address, if you use a tunnel
- **Server info:** `GET /api/info` returns `{protocol:1, addresses:[...], strategies:["random","greedy"]}`.
- **Open rooms:** `GET /api/rooms` returns the code, phase, players and host of each room.
- **Limits:** 50 messages per second sustained, with a burst of 100. Extra messages are dropped. Only one connection per seat is allowed.

## 2. Session flow

1. Open the socket and send a `hello`.
2. The server replies with `welcome` and then an `update`.
3. After that you get an `update` after every change, and you send `command` messages.

### `hello` variants

```json
{"t":"hello","protocol":1,"kind":"external","name":"Me","room":"ABCD"}
{"t":"hello","protocol":1,"name":"Me","create":true}
{"t":"hello","protocol":1,"token":"<token>"}
```

- **Join:** you join an existing room as a player.
- **Create:** you create a room and become its host.
- **Reconnect:** you take your seat back, for example after a dropped connection or a server restart.

Optional fields:
- `strategy`: a label shown to other players.
- `turnTimeoutSec` (1-3600): if you don't act in time, the server plays a move for you.

Rules for joining:
- You can only join while the room is in the lobby.
- The maximum is 4 players per room.
- A mismatched `protocol` gets an `error` with code `protocol`, and the socket closes with code 4001.
- Connecting again with the same token closes the older connection with code 4000.

### `welcome`

```json
{"t":"welcome","protocol":1,"room":"ABCD","playerId":"p2","token":"...","host":false}
```

**Save the token.** It is the only credential for your seat.

## 2b. Ask the server what you can do

```json
{"t":"describe"}
```

The reply is `{"t":"api", ...}` and depends on who you are (not joined, player, host). It contains:
- `you`: role, player id, room and phase.
- `messages`: the messages you may send, with parameters and an example.
- `commands`: each command with `summary`, `when`, `params`, `example`, plus `legalNow` and `parameterizedNow` for this moment.
- `admin`: the host admin actions (host only).
- `enums`: resources, maps, rules, bot strategies and development cards.
- `legalNow`: the command types you can send right now.

`GET /api/describe` returns the same catalogue without the personal parts. Call `describe` again after a `notice` with `kind: "reload"`, because the rules or commands may have changed.

## 2c. Notices (game changed, reload)

The server may send `{"t":"notice","kind":"reload"|"restart"|"info","message":"...","build":"..."}` at any time.
- `reload`: the game was changed. Browsers reload by themselves. A bot should re-run `describe`.
- `restart`: the server is going down. Reconnect with your token (retry every second or so).
- `info`: just a message.

`welcome.build` is the build id of the running code. If it differs from the one you saw on an earlier connection, the game changed while you were away.

The host can send one with `{"t":"admin","request":{"action":"announce","message":"New rule on","reload":true}}`, or use Host tools in the browser. The server operator can run `npm run announce -- "message"` (add `--info` for no reload).

## 3. The `update` message

```json
{"t":"update","seq":42,"history":false,"events":[],"view":{},"legal":{},"rules":[],"status":"ok"}
```

- `seq` is the number of events in the log so far.
- `history` is `true` on your first update after connecting. Then `events` holds recent history. Otherwise `events` holds what just happened.
- `events` are redacted for you. Other players' stolen, bought and discarded cards are hidden.
- `status` is `"ok"` or `"diverged"`. Diverged means the host must resolve a log problem, and the game is paused until then.

### `view`

| Field | Meaning |
|---|---|
| `phase` | `lobby`, `setup`, `playing` or `finished` |
| `me` | your player id |
| `hostId` | the host's player id |
| `rules` | experimental rules currently on |
| `settings` | `{discardLimit, victoryPoints, map, vpToWin}` |
| `players[]` | `{id, name, color, kind, strategy, handCount, devCount, knightsPlayed, roadLength, pieces:{road,settlement,city}, points}` |
| `tiles[]` | `{id, q, r, terrain, number}`. `terrain` is `wood`, `brick`, `sheep`, `wheat`, `ore` or `desert`. |
| `ports[]` | `{edge, type}`. `type` is a resource or `any`. |
| `robber` | the hex id the robber is on |
| `buildings` | map of vertex id to `{owner, kind}`. `kind` is `settlement` or `city`. |
| `roads` | map of edge id to the owner's player id |
| `bank` | resources left in the bank |
| `devDeckCount` | development cards left in the deck |
| `setup` | during setup: `{currentPlayer, expect:"settlement" or "road", round:1 or 2}`, otherwise `null` |
| `turn` | `{player, number, step, rolled, devPlayed, discards:{pid:n}, freeRoads}` |
| `trades[]` | open offers, each `{id, from, give, get, to, responses}` |
| `longestRoad`, `largestArmy` | `{player, length}` and `{player, size}` |
| `winner` | the winner's player id, or `null` |
| `myHand` | your cards, `{wood, brick, sheep, wheat, ore}` |
| `myDev` | your development cards, `[{card, turn}]`. A card is playable from the turn after it is bought. |
| `myPoints` | your total VP, including hidden VP cards |
| `myRatios` | cards you must give the bank per card, per resource (4, 3 or 2) |

`turn.step` is one of `roll`, `discard`, `robber`, `steal`, `roadBuilding`, `main`.

Dev card names are `knight`, `victoryPoint`, `roadBuilding`, `yearOfPlenty` and `monopoly`.

### `legal`

- `legal.commands` is a list of complete commands. **Send any of them verbatim.** It includes every legal build location, robber destination, bank trade and trade response.
- `legal.parameterized` is a list of commands where you choose the values:
  - `{"type":"Discard","count":N}`: choose exactly N cards from `myHand`.
  - `{"type":"ProposeTrade"}`: you fill in `give`, `get` and optionally `to`.
- If both lists are empty, it isn't your turn. Wait for the next `update`.

### Turn clock

`view.settings.turnSeconds` is the time each player gets for their turn (default 60, 0 = no limit). The `timer` field of every `update` is `{now, deadlines}`: `deadlines[playerId]` is when that player's clock runs out, in server time, so use `deadlines[id] - now` for the time left. When it runs out the server plays for the player and emits a `TurnTimedOut` event.

## 4. Sending commands

```json
{"t":"command","id":7,"command":{"type":"BuildRoad","edge":"0,0|1,0"}}
```

- The server fills in the acting player from your seat. Any `player` field you send is ignored.
- If you include an `id`, you get back `{"t":"ack","id":7}` or `{"t":"reject","id":7,"error":"..."}`. A rejected command changes nothing.
- Vertex ids look like `"0,0|1,-1|1,0"`, edge ids like `"0,0|1,0"`, and hex ids like `"1,-1"`. **Take them from `view` or `legal`.** Don't build them yourself.

### Command reference

| `type` | Fields | When |
|---|---|---|
| `StartGame` | | host, lobby, at least 2 players |
| `LeaveGame` | | any time. In a started game a bot takes your seat. |
| `SetRule` | `rule`, `enabled` | host, any time |
| `SetSettings` | any of `discardLimit` (4-20), `victoryPoints` (5-15), `turnSeconds` (0 or 15-600), `map` (`classic`, `atoll`, `longlands`, `treasure-islands`: The Treasure Islands), `expansions` (a list of `seafarers`, `citiesKnights`; the Treasure Islands map needs `seafarers`) | host, lobby only |
| `BuildSettlement` | `vertex` | setup or your main phase |
| `BuildRoad` | `edge` | setup, main phase, or road building |
| `BuildCity` | `vertex` | main phase |
| `RollDice` | | start of your turn |
| `Discard` | `resources:{wood?,brick?,sheep?,wheat?,ore?}` | after a 7, if you hold more than the limit |
| `MoveRobber` | `hex` | after a 7 or a knight |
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
| `PlayYearOfPlenty` | `resources:[r1,r2]` | |
| `PlayMonopoly` | `resource` | |
| `BankTrade` | `give`, `get` | main phase. The ratio is applied automatically. |
| `ProposeTrade` | `give`, `get`, `to?` (list of player ids) | main phase. You can have up to 4 open offers at once. |
| `RespondTrade` | `tradeId`, `accept` | anyone offered the trade, once |
| `ConfirmTrade` | `tradeId`, `with` | proposer, with someone who accepted |
| `CancelTrade` | `tradeId` | proposer |
| `EndTurn` | | main phase |
| `Chat` | `text` | any time |

Example payloads for the commands you fill in yourself:

```json
{"type":"Discard","resources":{"wood":2,"ore":1}}
{"type":"ProposeTrade","give":{"wood":2},"get":{"ore":1}}
{"type":"ProposeTrade","give":{"wood":2},"get":{"ore":1},"to":["p3"]}
{"type":"PlayYearOfPlenty","resources":["ore","wheat"]}
{"type":"BankTrade","give":"wood","get":"ore"}
```

Leave `to` out of `ProposeTrade` to offer the trade to everyone.

## 5. Game flow as seen through the API

1. **Lobby**
   - The host optionally sends `SetSettings`, and `addBot` for each bot.
   - The host then sends `{"type":"StartGame"}`.
2. **Setup**
   - Check `view.setup.currentPlayer`. When it's you, `legal.commands` holds `BuildSettlement` options, then `BuildRoad` options.
   - Each player does this twice.
3. **Your turn**, following `turn.step`:
   - `roll`: send `RollDice`. You may also play a knight first.
   - `discard`: if you owe cards (`view.turn.discards[me]`), send `Discard`.
   - `robber`: send `MoveRobber`.
   - `steal`: send `StealFrom`.
   - `main`: trade, build, buy or play cards, then send `EndTurn`.
4. **Trades from others** show in `view.trades`. If you're offered one, `legal.commands` includes `RespondTrade` with `accept` true and false.
5. **End:** `phase` becomes `finished` and `winner` is set.

## 6. Host-only messages

```json
{"t":"addBot","strategy":"greedy"}
{"t":"kick","player":"p3"}
{"t":"ping"}
{"t":"admin","id":1,"request":{"action":"status"}}
```

- **`addBot`:** lobby only. Strategies are `greedy` and `random`.
- **`kick`:** lobby only.
- **`ping`:** the server replies with `pong`.
- **`admin` actions** (host only; replies come as `adminResult`):
  - `status`: seat connection status, log length, divergence info.
  - `verify`: replay the log and compare it with the live state.
  - `inject`: append an arbitrary event, for example `{type:"AdminGrant",player,resources}`.
  - `fork`: copy the events up to `seq` into a new room.
  - `botify`: hand a seat to a built-in bot.
  - `acceptReplay`: accept what the current code makes of the log after a divergence.

## 7. Minimal client loop

Needs `pip install websockets`. It picks the first legal command and ignores `Discard` and `ProposeTrade`. See `examples/python_bot.py` for a fuller version.

```python
import asyncio, json, websockets

async def main():
    async with websockets.connect("ws://localhost:3000/ws") as ws:
        await ws.send(json.dumps({"t":"hello","protocol":1,"kind":"external",
                                  "name":"Me","room":"ABCD"}))
        async for raw in ws:
            m = json.loads(raw)
            if m["t"] == "welcome":
                print("token:", m["token"])
            elif m["t"] == "update":
                cmds = m["legal"]["commands"]
                if cmds and m["view"]["phase"] in ("setup", "playing"):
                    await ws.send(json.dumps({"t":"command","id":1,"command":cmds[0]}))
            elif m["t"] in ("reject", "error"):
                print(m)

asyncio.run(main())
```

Known limits of that loop:
- The first legal command is usually a poor move such as `Chat` or `EndTurn`.
- Reusing `id` 1 is fine only if you wait for the `ack` before sending the next command.
- It never handles the entries in `legal.parameterized`.

## 8. Quick manual session

With `websocat` installed:

```bash
websocat ws://localhost:3000/ws
{"t":"hello","protocol":1,"kind":"external","name":"Me","room":"ABCD"}
{"t":"command","id":1,"command":{"type":"Chat","text":"hi"}}
```

Each `update` is a large JSON blob. `jq '.legal.commands'` helps for reading your options.

## 9. Ready-made bots

- `npx tsx examples/ts-bot.ts ROOM [name] [ws://host:3000/ws]`
- `python3 examples/python_bot.py ROOM [name] [ws://host:3000/ws]`
