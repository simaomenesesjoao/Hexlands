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
- **Victory points to win** (5–20, default 10; the Treasure Islands bring their own target unless the host sets one).
- **Time per turn** (no limit, or 15–300 s on the slider; default 60 s). Humans and external bots are on the clock for their turn, for setup placements and for discards; built-in bots never are. When time runs out the server plays for them: it rolls, handles anything forced (robber, discard, setup placement) and ends the turn. The log shows ⏱ when this happens.
- **Map:** Classic (19 tiles), Atoll (ring of 18 around a lagoon, harbours on the outer coast only) or Longlands (5×4 strip, 20 tiles, two deserts). Larger or smaller maps keep the standard resource mix as closely as they can and drop the rarest number tokens when there are fewer tiles.

## Expansions (host picks them in the lobby; either, both, or neither)

Seafarers follows the Seafarers rules and the printed *Treasure Islands* scenario (Treasures, Dragons & Adventurers); Cities & Knights follows the Cities & Knights rules. Both were implemented from the published rule texts (the C&K user's guide and the scenario rulebook), including their wording on ties and choices. The harbormaster variant and other scenarios are not included.

### Seafarers
- **Ships** (🌲 🐑, 15 per player) go on water edges (the rim of the board counts as water). A road needs a land hex beside it, a ship a water hex. A ship connects to your settlements and cities and to your other ships; a road to those and to your roads. Roads and ships form one route (for Longest Road) only through a settlement or city of yours. Road Building (and Smith-style free builds) can place ships.
- A ship at the **end of a route** (an open end) can sail to another legal edge, one ship per turn, never one built that turn.
- **Robber and pirate:** on a 7 (or a knight) you move the robber to a land hex or the pirate to a sea hex. Ships on the edges of the pirate's hex cannot be built or moved; moving it there lets you steal from a ship owner.
- **New islands:** the first settlement on each island other than the ones you started on is worth 1 point. Starting pieces go on the home island (on the coast a ship may replace the road).
- **Gold fields** pay a resource of the owner's choice (2 for a city), limited by what the bank holds.
- **The Treasure Islands:** the printed board: a 19-hex home island with nine harbours (4 generic, 5 special), 22 sea hexes, and 15 treasure-island hexes lying face down (the clients are never told what is under the fog): 1 forest, 2 hills, 2 mountains, 2 fields, 1 pasture, 2 deserts, 2 gold fields, 3 sea, with the ten number tokens (2, 3, 4, 4, 5, 6, 9, 10, 10, 11). 20 treasure tokens (4 of each reward): 15 lie on corners around the fog, 5 form a stack. The robber starts on the home desert and the pirate on the sea hex at the left edge.
  - **Discovering:** building a ship or road (or sailing a ship) next to a fogged hex lifts it. A land hex pays 1 of its resource; a gold field any 1; a desert or sea hex gives you a treasure token from the stack.
  - **Treasure:** a ship or road built next to a token claims it; it must be used at once: any 1 resource; 1 grain, wool or brick; any 2 resources; 2 free roads/ships (or 1 and 1); or a development card (with Cities & Knights, the top progress card of a deck you choose).
  - **First settlement on a treasure island:** 1 point.
  - **Winning:** 15 points with three players, 14 with four (2 more with Cities & Knights: 17 with three players, 16 with four), unless the host sets the target.

### Cities & Knights
Implemented from the 6th-edition rulebook (CN3087). Card names follow it (Alchemy, Taxation, Encouragement, Espionage, Treason, Guild Dues, Printing, and so on).
- **Winning:** 13 points on your own turn (Seafarers scenarios add 2 to their own target).
- **Commodities** (cloth, coin, paper; 12 of each in the bank): a city on forest gives wood + paper, on pasture sheep + cloth, on mountains ore + coin; on hills and fields still 2 of the resource. Commodities count as cards for discarding, stealing and trading (bank 4:1, 3:1 at a generic harbour; a resource harbour does not help).
- **No development cards, no Largest Army.** The second starting piece is a city.
- **Improvements:** trade (cloth), politics (coin), science (paper), levels 1–5; level *n* costs *n*; you need a city. The level that wins a metropolis also needs one of your cities that has no metropolis. Level 3 trade: any 2 commodities of one kind trade for any resource or commodity. Level 3 politics: knights can be promoted to mighty. Level 3 science (aqueduct): a free resource of your choice when the dice give you nothing. The first to reach level 4 turns one of their cities into a **metropolis** (4 points in all, never destroyed; they choose which city); a player who reaches level 5 before the holder takes it over.
- **Knights** (🐑 ⛰️, two of each strength): basic 1, strong 2, mighty 3. Hired inactive on a free spot your roads or ships reach; activate with 🌾; promote for 🐑 ⛰️ (mighty needs politics 3). An active knight may move along your roads and ships to a free spot, **push a weaker enemy knight off** a spot (its owner sets it down again on a free spot of their own roads and ships, or loses it if there is none), or **chase the robber** off a hex beside it; it is inactive afterwards. Each knight does one such action a turn, and a knight activated this turn cannot act until your next turn (so: act, then activate again, but never activate, then act). A knight is promoted at most once per turn. With Seafarers a knight can chase the pirate, and a ship that connects a knight cannot be moved away. Knights also cut enemy roads (Longest Road).
- **Event die** (3 ships, 3 gates), resolved before the production roll. A ship moves the barbarians one step; at 7 they attack with strength = cities (metropolises included). Active knights' strength is compared: **a tie goes to Catan**. If Catan wins, the player whose knights contributed most (alone) gets a Defender of Catan point; players tied for most each take a progress card of their choice, in turn order from the player on turn. If the barbarians win, the player(s) who contributed least lose a city (their choice of which; a player with only metropolises loses nothing, the next-weakest pays instead). Walls go with the city. All knights go inactive afterwards.
- **A gate** gives a progress card of that colour to every player whose track has at least one improvement and whose level + 1 is at least the red die (level 1: red 1–2 … level 5: any). Hand limit 4: a player who is not on turn discards down to 4 at once; on your own turn you may hold a fifth until the end of your action phase (ending the turn asks you to discard). Cards are drawn in turn order, starting with the player whose turn it is. Victory-point cards are played at once and do not count.
- **The robber sleeps** until the first barbarian attack: a 7 before that makes players with too many cards discard but nobody moves the robber or steals, and Taxation and chasing the robber are not available. The Taxation card moves the robber only, never the pirate.
- **City walls** (🧱🧱, three per player): +2 cards before a 7 makes you discard, per wall.
- **Merchant:** the piece goes on a land hex where you have a settlement or city; that resource trades 2:1 for you and the piece scores a point, until another player's Merchant card takes it.
- **All 54 progress cards:** science (18): Alchemist 2, Crane 2, Mining 2, Irrigation 2, Printer 1, Inventor 2, Engineer 1, Medicine 2, Smith 2, Road Building 2. Politics (18): Bishop 2, Diplomat 2, Warlord 2, Wedding 2, Intrigue 2, Saboteur 2, Spy 3, Deserter 2, Constitution 1. Trade (18): Merchant 6, Commercial Harbor 2, Merchant Fleet 2, Master Merchant 2, Trade Monopoly 2, Resource Monopoly 4. Printer and Constitution score a point at once. Cards are played in your main phase (the Alchemist, before rolling):
  - *Alchemist* choose both dice (the event die is still rolled). *Crane* next improvement costs 1 less. *Mining / Irrigation* 2 ore / 2 wheat per Mountains / Fields hex beside you. *Inventor* swap two number tokens (never 2, 12, 6, 8). *Engineer* a free wall. *Medicine* your next city costs 2 ore + 1 wheat. *Smith* promote up to two knights one level each, free. *Road Building* two roads or ships.
  - *Bishop* move the robber, take a card from every player next to it. *Diplomat* remove any open road or ship (put your own back at once). *Warlord* activate all your knights. *Wedding* every player with more points gives you 2 cards of their choice. *Intrigue* push an enemy knight off a spot your road or ship reaches. *Sabotage* every player with as many or more points discards half. *Spy* look at a player's progress cards and take one. *Treason* a player removes a knight of their choice and you set down one of the same or a lower strength, with the same status, on your network (the plain move places your strongest one left; `level` picks another).
  - *Merchant* (above). *Commercial Harbor* offer one resource card to each player: each who holds a commodity swaps one of their choice for it. *Merchant Fleet* trade one card type 2:1 with the bank as often as you like this turn. *Master Merchant* take any 2 cards from a player with more points. *Trade Monopoly* every player gives you 1 of a commodity you name; *Resource Monopoly* up to 2 of a resource.
- Both expansions can be played together (and with the Treasure Islands).

## Not implemented yet
Counter-offers, 5–6 players, undo, the other Seafarers scenarios, the harbormaster variant.
