# Rules as implemented

Please skim this and tell me where it differs from how you play. Everything here is enforced by the
engine (`packages/engine`) and covered by tests.

## Setup
- 19 hexes in a random layout (4 wood, 4 sheep, 4 wheat, 3 brick, 3 ore, 1 desert) with number
  tokens shuffled so that **6 and 8 are never adjacent**. 9 ports: 4 generic 3:1 and one 2:1 per
  resource, spread around the coast.
- Turn order is random. Setup is a snake: 1→N, then N→1. Each placement is a settlement followed
  by a road that must touch that settlement. The **second** settlement pays one card per adjacent
  producing hex.
- Pieces per player: 15 roads, 5 settlements, 4 cities. Bank: 19 of each resource. Development
  deck: 14 knights, 5 victory points, 2 road building, 2 year of plenty, 2 monopoly.

## A turn
1. **Roll** (a development card may be played first, except it cannot be one bought this turn).
2. Production: every settlement gives 1 card, every city 2, for each hex showing the number,
   unless the robber sits on it.
   - **Bank shortage:** if the bank cannot pay everyone a resource in full, then if only one player
     is owed it they get what is left, otherwise nobody gets that resource.
3. A **7** moves the robber instead: every player with more than 7 cards discards half (rounded
   down), then the roller moves the robber to a different hex and steals one random card from a
   player with a building there (automatic if there is only one candidate, chosen if several,
   skipped if nobody has cards).
4. **Main phase**, in any order: build, trade, play one development card, then end turn.

## Building
| Item | Cost | Rules |
|------|------|-------|
| Road | wood + brick | Must connect to your roads/buildings; an opponent's building blocks continuing through that vertex |
| Settlement | wood + brick + sheep + wheat | Must connect to your road; **distance rule**: no building on an adjacent vertex |
| City | 2 wheat + 3 ore | Replaces your settlement (the settlement piece returns to your supply) |
| Development card | sheep + wheat + ore | Top card of the shuffled deck |

## Development cards
- At most **one per turn**, never on the turn it was bought. Victory point cards are never
  "played"; they count automatically (hidden until the game ends).
- Knight: move the robber and steal (also allowed before rolling).
- Road building: two free roads (fewer if you run out of pieces or places; forced if possible).
- Year of plenty: two resources from the bank (must be available).
- Monopoly: take every card of one resource from all opponents.

## Trading
- **Bank:** 4:1, or 3:1 with a generic port, or 2:1 with the matching resource port.
- **Players** (only on your own main phase): propose "I give X, I want Y", optionally to chosen
  players. Others accept or decline once; you confirm with one of the accepters or cancel. A new
  proposal replaces the old one. A proposal is cancelled when the turn ends or you play a
  development card. Both sides must still have the cards at confirmation. There are no
  counter-offers yet.

## Awards and winning
- **Longest road:** at least 5 connected roads (cycles allowed, a road can't use the same segment
  twice, opponent buildings break it). A tie never takes the award from the holder. If the holder
  is cut and several others tie for longest, nobody holds it. 2 VP.
- **Largest army:** at least 3 played knights; must be strictly more than the holder. 2 VP.
- Settlement 1 VP, city 2 VP, VP card 1 VP.
- You win when you have **10 VP on your own turn** (hidden VP cards count). Only the player whose
  turn it is can win.

## Experimental rules (host toggles, also mid-game)
- `short-game`: win at 8 VP instead of 10 (caps the lobby's victory-point setting at 8). No longer listed in the lobby, since the victory-point slider replaces it; the host/admin tools can still toggle it.

## Lobby settings (host)

- **Discard limit** (4–20, default 7): on a 7, anyone holding *more than* this many cards discards half (rounded down).
- **Victory points to win** (5–15, default 10).
- **Time per turn** (no limit, or 15–300 s on the slider; default 60 s). Humans and external bots are on the clock for their turn, for setup placements and for discards; built-in bots never are. When time runs out the server plays for them: it rolls, handles anything forced (robber, discard, setup placement) and ends the turn. The log shows ⏱ when this happens.
- **Map:** Classic (19 tiles), Atoll (ring of 18 around a lagoon, harbours on the outer coast only) or Longlands (5×4 strip, 20 tiles, two deserts). Larger or smaller maps keep the standard resource mix as closely as they can and drop the rarest number tokens when there are fewer tiles.

## Not implemented yet
Counter-offers, 5–6 players, Seafarers / Cities & Knights, turn timers, undo.
