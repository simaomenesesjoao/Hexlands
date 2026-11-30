import { PROGRESS_DECK } from './board.ts';
import { COST, canAfford, compact, isValidBundle, total } from './resources.ts';
import { pick, type Rng } from './rng.ts';
import {
  BARBARIAN_STEPS,
  IMPROVE_MAX,
  KNIGHTS_PER_LEVEL,
  METROPOLIS_LEVEL,
  MIGHTY_KNIGHT_POLITICS,
  PROGRESS_HAND_LIMIT,
  activeStrength,
  citiesKnights,
  cityCount,
  hiddenAround,
  improveCost,
  improvementLevel,
  isSeaHex,
  knightCount,
  knightReach,
  knightsOf,
  knightsOfPlayer,
  networkVertices,
  openEnds,
  placeSpots,
  player,
  publicVictoryPoints,
  roadError,
  shipError,
  shipMoveError,
  shipsOf,
  tileOf,
  topo,
  validEdges,
  validShipEdges,
  vertexFree,
} from './rules.ts';
import { Work, cancelTrade, fail, hooks, me, requireTurn, resumeStep } from './work.ts';
import {
  CARDS,
  COMMODITIES,
  RESOURCES,
  TRACKS,
  type Card,
  type Command,
  type EventDie,
  type GameState,
  type KnightLevel,
  type Pending,
  type PlayerId,
  type ProgressCard,
  type Res,
  type Resource,
  type Track,
  type TreasureKind,
  type VertexId,
} from './types.ts';

interface Ctx {
  rng: Rng;
}

const trackOf = (card: ProgressCard): Track => TRACKS.find((t) => PROGRESS_DECK[t].some(([c]) => c === card))!;
const levelOf = (n: number) => n as KnightLevel;

/** True when a free road or ship can still be placed (used to end Road Building early). */
export function placementsLeft(s: GameState, id: PlayerId): boolean {
  const p = player(s, id);
  if (!p) return false;
  const kind = s.turn?.freeKind;
  const roads = kind !== 'ship' && p.pieces.road > 0 && validEdges(s, id, false).length > 0;
  const ships = kind !== 'road' && p.pieces.ship > 0 && validShipEdges(s, id).length > 0;
  return roads || ships;
}
/** Kept for the legal-move code: can a ship still go anywhere? */
export const shipEdgesLeft = (s: GameState, id: PlayerId) => validShipEdges(s, id).length > 0 && (player(s, id)?.pieces.ship ?? 0) > 0;

// ---------------------------------------------------------------- pending decisions

function addPending(w: Work, list: Pending[], roll?: number) {
  if (list.length === 0) return;
  w.emit({ type: 'PendingAdded', pending: list, ...(roll !== undefined ? { roll } : {}) });
}

/** Called whenever a decision was made or a command might have cleared the queue: carries play on to wherever it was heading. */
export function finishPending(w: Work, ctx: Ctx) {
  // a pick from the progress decks that finds every deck empty has nothing left to decide
  while (w.state.turn?.pending?.[0]?.kind === 'progressPick' && TRACKS.every((tr) => w.state.progressDecks[tr].length === 0)) w.emit({ type: 'PendingResolved' });
  const t = w.state.turn;
  if (!t || t.step !== 'choice' || (t.pending && t.pending.length > 0)) return;
  if (t.rollPending !== undefined) {
    hooks.finishRoll(w, ctx, t.rollPending);
    return;
  }
  const id = t.player;
  let next = t.after && t.after !== 'choice' && t.after !== 'gold' ? t.after : resumeStep(w.state);
  if (next === 'roadBuilding' && t.freeRoads <= 0) next = resumeStep(w.state);
  if (t.freeRoads > 0 && placementsLeft(w.state, id)) next = 'roadBuilding';
  w.emit({ type: 'StepChanged', step: next });
}
function resolve(w: Work, ctx: Ctx) {
  w.emit({ type: 'PendingResolved' });
  finishPending(w, ctx);
}

function takePending<K extends Pending['kind']>(s: GameState, id: PlayerId, kind: K): Extract<Pending, { kind: K }> {
  if (s.phase !== 'playing' || !s.turn || s.turn.step !== 'choice') fail('nothing to decide right now');
  const p = s.turn!.pending?.[0];
  if (!p || p.kind !== kind || p.player !== id) fail('that is not what the game is waiting for from you');
  return p as Extract<Pending, { kind: K }>;
}

// ---------------------------------------------------------- discovery and treasure

/** Gives the discoverer what a lifted fog or a treasure token is worth. Choices are queued in `queue`. */
function reward(w: Work, ctx: Ctx, id: PlayerId, kind: TreasureKind, queue: Pending[]) {
  const bank = w.state.bank;
  const room = (allowed: readonly Resource[]) => allowed.reduce((a, r) => a + bank[r], 0);
  const pickOf = (count: number, allowed: Resource[]) => {
    const n = Math.min(count, room(allowed));
    if (n > 0) queue.push({ kind: 'pick', player: id, count: n, allowed });
  };
  switch (kind) {
    case 'any1':
      return pickOf(1, [...RESOURCES]);
    case 'basic1':
      return pickOf(1, ['wheat', 'sheep', 'brick']);
    case 'any2':
      return pickOf(2, [...RESOURCES]);
    case 'build':
      w.emit({ type: 'FreeBuilds', player: id, count: 2 });
      return;
    case 'dev':
      if (citiesKnights(w.state)) {
        // with Cities & Knights: the top progress card of any one of the three decks
        if (TRACKS.some((t) => w.state.progressDecks[t].length > 0)) queue.push({ kind: 'progressPick', player: id });
      } else if (w.state.devDeck.length > 0) {
        w.emit({ type: 'DevCardBought', player: id, card: w.state.devDeck[0], paid: {} });
      }
      return;
  }
}
function drawTreasure(w: Work, ctx: Ctx, id: PlayerId, queue: Pending[]) {
  const kind = w.state.treasureSupply[0];
  if (!kind) return;
  w.emit({ type: 'TreasureTaken', player: id, kind });
  reward(w, ctx, id, kind, queue);
}

/**
 * The Treasure Islands: a ship or road next to fogged hexes lifts the fog (a land hex pays one of its resource, a gold
 * field any one, a desert or sea hex a treasure token from the stack), and one next to a treasure token claims it.
 */
export function discover(w: Work, ctx: Ctx, id: PlayerId, edge: string, queue: Pending[]) {
  for (const hex of hiddenAround(w.state, edge)) {
    const tile = tileOf(w.state, hex)!;
    w.emit({ type: 'HexDiscovered', player: id, hex, terrain: tile.terrain, number: tile.number });
    if (tile.terrain === 'desert' || tile.terrain === 'sea') drawTreasure(w, ctx, id, queue);
    else if (tile.terrain === 'gold') reward(w, ctx, id, 'any1', queue);
    else if (w.state.bank[tile.terrain as Resource] > 0) w.emit({ type: 'CardsGained', player: id, gains: { [tile.terrain]: 1 }, reason: 'discovery' });
  }
  for (const v of topo(w.state).edgeVertices[edge]) {
    const kind = w.state.treasures[v];
    if (!kind) continue;
    w.emit({ type: 'TreasureTaken', player: id, kind, vertex: v });
    reward(w, ctx, id, kind, queue);
  }
}
/** After a ship or road went down in the main game: discoveries, then wherever play goes next. */
export function afterPlacing(w: Work, ctx: Ctx, id: PlayerId, edge: string) {
  if (w.state.phase !== 'playing' || !w.state.turn) return;
  const queue: Pending[] = [];
  discover(w, ctx, id, edge, queue);
  // a find that leaves the main step (a choice to make, free roads to place) ends any open trade offer
  if (queue.length > 0) cancelTrade(w);
  addPending(w, queue);
  const t = w.state.turn!;
  if (t.step !== 'choice' && t.freeRoads > 0 && t.step !== 'roadBuilding' && placementsLeft(w.state, id)) {
    cancelTrade(w);
    w.emit({ type: 'StepChanged', step: 'roadBuilding' });
  }
}

// ---------------------------------------------------------------- event die

/** Cities & Knights: resolve the event die (barbarian ship, or progress cards for one gate colour). Decisions go into `queue`. */
export function resolveEvent(w: Work, ctx: Ctx, ev: EventDie, red: number, queue: Pending[]) {
  if (ev === 'ship') {
    const pos = w.state.barbarians.pos + 1;
    if (pos < BARBARIAN_STEPS) w.emit({ type: 'BarbarianAdvanced', pos });
    else barbarianAttack(w, ctx, queue);
    return;
  }
  // cards are drawn in turn order, starting with the player whose turn it is
  const players = w.state.players;
  const from = Math.max(0, players.findIndex((p) => p.id === w.state.turn?.player));
  for (const p of [...players.slice(from), ...players.slice(0, from)]) {
    // a track's window shows the red-die faces 1..level+1 (nothing before the first improvement)
    const level = improvementLevel(p, ev);
    if (level >= 1 && red <= level + 1) drawProgress(w, p.id, ev, queue);
  }
}

function drawProgress(w: Work, id: PlayerId, track: Track, queue: Pending[]) {
  const deck = w.state.progressDecks[track];
  if (deck.length === 0) return;
  w.emit({ type: 'ProgressDrawn', player: id, track, card: deck[0] });
  // a fifth card must be discarded at once, except on your own turn: then you have until the end of your action phase
  if (id !== w.state.turn?.player && player(w.state, id)!.progress.length > PROGRESS_HAND_LIMIT) queue.push({ kind: 'progressOverflow', player: id });
}

export const metropolisVertices = (s: GameState) => new Set(TRACKS.map((t) => s.metropolis[t]?.vertex));
/** Reaching level 4 first (or level 5 before the holder) wins a metropolis, which needs one of your cities without a metropolis. */
export const metropolisBlocked = (s: GameState, id: PlayerId, track: Track, level: number) => {
  const holder = s.metropolis[track];
  const wins = level >= METROPOLIS_LEVEL && (!holder || (holder.player !== id && level > improvementLevel(player(s, holder.player)!, track)));
  return wins && losableCities(s, id).length === 0;
};
/** The strongest knight (up to the pending level when `orLower`) the placer still has in their supply; 0 if none. */
export const placeLevel = (s: GameState, pend: { player: PlayerId; level: KnightLevel; orLower?: boolean }): 0 | KnightLevel => {
  if (!pend.orLower) return pend.level;
  for (let l = pend.level; l >= 1; l--) if (knightCount(s, pend.player, l as KnightLevel) < KNIGHTS_PER_LEVEL) return l as KnightLevel;
  return 0;
};
export const losableCities = (s: GameState, id: PlayerId) => {
  const safe = metropolisVertices(s);
  return Object.keys(s.buildings)
    .sort()
    .filter((v) => s.buildings[v].owner === id && s.buildings[v].kind === 'city' && !safe.has(v));
};

function barbarianAttack(w: Work, ctx: Ctx, queue: Pending[]) {
  const s = w.state;
  const strength = cityCount(s);
  const contribution: Record<PlayerId, number> = {};
  for (const p of s.players) contribution[p.id] = activeStrength(s, p.id);
  const defence = Object.values(contribution).reduce((a, b) => a + b, 0);
  const won = defence >= strength; // a tie goes to Catan
  const defenders: PlayerId[] = [];
  const ties: PlayerId[] = [];
  const losers: PlayerId[] = [];
  if (won) {
    const top = Math.max(0, ...Object.values(contribution));
    // tied players draw in turn order, starting with the player whose turn it is
    const from = Math.max(0, s.players.findIndex((p) => p.id === s.turn?.player));
    const inOrder = [...s.players.slice(from), ...s.players.slice(0, from)];
    const leaders = top > 0 ? inOrder.filter((p) => contribution[p.id] === top).map((p) => p.id) : [];
    if (leaders.length === 1) defenders.push(leaders[0]);
    else ties.push(...leaders);
  } else {
    // the weakest defenders lose a city; players with only metropolises lose nothing, so the next weakest pay instead
    const eligible = s.players.filter((p) => losableCities(s, p.id).length > 0);
    if (eligible.length > 0) {
      const low = Math.min(...eligible.map((p) => contribution[p.id]));
      losers.push(...eligible.filter((p) => contribution[p.id] === low).map((p) => p.id));
    }
  }
  w.emit({ type: 'BarbarianAttack', strength, defence, won, defenders, pillaged: losers });
  for (const id of losers) {
    const cities = losableCities(w.state, id);
    if (cities.length === 1) w.emit({ type: 'CityLost', player: id, vertex: cities[0] });
    else queue.push({ kind: 'loseCity', player: id });
  }
  // a tie for the top spot: each leader picks a progress card of their choice
  for (const id of ties) if (TRACKS.some((t) => w.state.progressDecks[t].length > 0)) queue.push({ kind: 'progressPick', player: id });
}

// ------------------------------------------------------------------- commands

function knightsOnly(s: GameState) {
  if (!citiesKnights(s)) fail('that is part of the Cities & Knights expansion');
}
const standsFree = (s: GameState, v: VertexId) => vertexFree(s, v);

/** Takes `knight` off the board at `vertex` and lets its owner put it somewhere else (a decision), or loses it when there is no room. */
function displace(w: Work, vertex: VertexId, queue: Pending[]) {
  const k = knightsOf(w.state)[vertex];
  w.emit({ type: 'KnightDisplaced', owner: k.owner, from: vertex, level: k.level, active: k.active });
  if (placeSpots(w.state, k.owner).length > 0) queue.push({ kind: 'place', player: k.owner, level: k.level, active: k.active });
}

/** Handles the expansion commands. Returns false when `cmd` is not one of them. */
export function handleExt(w: Work, cmd: Command, ctx: Ctx): boolean {
  const s = w.state;
  switch (cmd.type) {
    case 'BuildShip': {
      requireTurn(s, cmd.player, 'main', 'roadBuilding');
      const p = me(s, cmd.player);
      const err = shipError(s, cmd.player, cmd.edge);
      if (err) fail(err);
      if (s.turn!.step === 'roadBuilding') {
        if (s.turn!.freeKind === 'road') fail('place a road');
        w.emit({ type: 'ShipBuilt', player: cmd.player, edge: cmd.edge, paid: {} });
        afterPlacing(w, ctx, cmd.player, cmd.edge);
        if (w.state.turn!.step === 'roadBuilding' && (w.state.turn!.freeRoads <= 0 || !placementsLeft(w.state, cmd.player))) w.emit({ type: 'StepChanged', step: resumeStep(w.state) });
        return true;
      }
      if (!canAfford(p.hand, COST.ship)) fail('not enough resources');
      w.emit({ type: 'ShipBuilt', player: cmd.player, edge: cmd.edge, paid: COST.ship });
      afterPlacing(w, ctx, cmd.player, cmd.edge);
      return true;
    }
    case 'MoveShip': {
      requireTurn(s, cmd.player, 'main');
      const err = shipMoveError(s, cmd.player, cmd.from, cmd.to);
      if (err) fail(err);
      w.emit({ type: 'ShipMoved', player: cmd.player, from: cmd.from, to: cmd.to });
      afterPlacing(w, ctx, cmd.player, cmd.to);
      return true;
    }
    case 'ChooseGold': {
      if (s.phase !== 'playing' || !s.turn) fail('no gold to choose');
      const res = cmd.resources ?? {};
      if (!isValidBundle(res) || COMMODITIES.some((k) => res[k])) fail('choose resources only');
      if (s.turn!.step === 'choice') {
        const pend = takePending(s, cmd.player, 'pick');
        if (total(res) !== pend.count) fail(`choose exactly ${pend.count} resource${pend.count === 1 ? '' : 's'}`);
        if (RESOURCES.some((r) => (res[r] ?? 0) > 0 && !pend.allowed.includes(r))) fail(`choose from: ${pend.allowed.join(', ')}`);
        if (!canAfford(s.bank, res)) fail('the bank does not have those');
        w.emit({ type: 'CardsGained', player: cmd.player, gains: compact(res), reason: 'treasure' });
        resolve(w, ctx);
        return true;
      }
      if (s.turn!.step !== 'gold') fail('no gold to choose');
      const need = s.turn!.gold?.[cmd.player];
      if (need === undefined) fail('you are not owed a resource');
      if (total(res) !== need) fail(`choose exactly ${need} resource${need === 1 ? '' : 's'}`);
      if (!canAfford(s.bank, res)) fail('the bank does not have those');
      w.emit({ type: 'CardsGained', player: cmd.player, gains: compact(res), reason: 'gold' });
      if (Object.keys(w.state.turn!.gold ?? {}).length === 0) w.emit({ type: 'StepChanged', step: w.state.turn!.after ?? 'main' });
      return true;
    }
    case 'HireKnight': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const p = me(s, cmd.player);
      const t = topo(s);
      if (!t.vertexHexes[cmd.vertex]) fail('no such vertex');
      if (t.vertexHexes[cmd.vertex].every((h) => isSeaHex(s, h))) fail('no land there');
      if (!standsFree(s, cmd.vertex)) fail('that spot is taken');
      if (!networkVertices(s, cmd.player).has(cmd.vertex)) fail('a knight must stand on your roads');
      if (knightCount(s, cmd.player, 1) >= KNIGHTS_PER_LEVEL) fail('you have no basic knights left to hire');
      if (!canAfford(p.hand, COST.knight)) fail('not enough resources');
      w.emit({ type: 'KnightHired', player: cmd.player, vertex: cmd.vertex, paid: COST.knight });
      return true;
    }
    case 'ActivateKnight': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const p = me(s, cmd.player);
      const k = knightsOf(s)[cmd.vertex];
      if (!k || k.owner !== cmd.player) fail('that is not your knight');
      if (k!.active) fail('that knight is already active');
      if (!canAfford(p.hand, COST.activate)) fail('activating costs a wheat');
      w.emit({ type: 'KnightActivated', player: cmd.player, vertex: cmd.vertex, paid: COST.activate });
      return true;
    }
    case 'PromoteKnight': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const p = me(s, cmd.player);
      const k = knightsOf(s)[cmd.vertex];
      if (!k || k.owner !== cmd.player) fail('that is not your knight');
      if (k!.level >= 3) fail('that knight is already mighty');
      if (s.turn!.knightsPromoted?.includes(cmd.vertex)) fail('a knight can be promoted only once per turn');
      const target = levelOf(k!.level + 1);
      if (knightCount(s, cmd.player, target) >= KNIGHTS_PER_LEVEL) fail(`you have no ${target === 2 ? 'strong' : 'mighty'} knights left`);
      if (target === 3 && improvementLevel(p, 'politics') < MIGHTY_KNIGHT_POLITICS) fail('mighty knights need politics level 3');
      const free = (s.turn!.freePromotions ?? 0) > 0;
      if (!free && !canAfford(p.hand, COST.knight)) fail('not enough resources');
      w.emit({ type: 'KnightPromoted', player: cmd.player, vertex: cmd.vertex, paid: free ? {} : COST.knight });
      return true;
    }
    case 'MoveKnight': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const k = knightsOf(s)[cmd.from];
      if (!k || k.owner !== cmd.player) fail('that is not your knight');
      if (!k!.active) fail('only an active knight can move');
      if (s.turn!.knightsUsed?.includes(cmd.from)) fail('that knight already acted this turn');
      if (s.turn!.knightsFresh?.includes(cmd.from)) fail('a knight activated this turn cannot act until your next turn');
      const reach = knightReach(s, cmd.player, cmd.from);
      const displacing = reach.displace.includes(cmd.to);
      if (!displacing && !reach.free.includes(cmd.to)) fail('the knight cannot get there');
      const queue: Pending[] = [];
      if (displacing) displace(w, cmd.to, queue);
      w.emit({ type: 'KnightMoved', player: cmd.player, from: cmd.from, to: cmd.to });
      addPending(w, queue);
      return true;
    }
    case 'ChaseRobber': {
      requireTurn(s, cmd.player, 'roll', 'main');
      knightsOnly(s);
      const k = knightsOf(s)[cmd.vertex];
      if (!k || k.owner !== cmd.player) fail('that is not your knight');
      if (!k!.active) fail('only an active knight can chase the robber');
      if (s.turn!.knightsUsed?.includes(cmd.vertex)) fail('that knight already acted this turn');
      if (s.turn!.knightsFresh?.includes(cmd.vertex)) fail('a knight activated this turn cannot act until your next turn');
      if (s.barbarians.attacks === 0) fail('the robber sleeps until the barbarians have attacked');
      const piece = cmd.pirate ? 'pirate' : 'robber';
      const at = piece === 'pirate' ? s.pirate : s.robber;
      if (!at || !(topo(s).hexVertices[at] ?? []).includes(cmd.vertex)) fail(`the knight must stand next to the ${piece}`);
      cancelTrade(w);
      w.emit({ type: 'RobberChased', player: cmd.player, vertex: cmd.vertex, piece });
      w.emit({ type: 'StepChanged', step: 'robber' });
      return true;
    }
    case 'BuildWall': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const p = me(s, cmd.player);
      const b = s.buildings[cmd.vertex];
      if (!b || b.owner !== cmd.player || b.kind !== 'city') fail('walls go around your cities');
      if (s.walls[cmd.vertex]) fail('that city already has a wall');
      if (p.pieces.wall <= 0) fail('no walls left');
      if (!canAfford(p.hand, COST.wall)) fail('not enough resources');
      w.emit({ type: 'WallBuilt', player: cmd.player, vertex: cmd.vertex, paid: COST.wall });
      return true;
    }
    case 'Improve': {
      requireTurn(s, cmd.player, 'main');
      knightsOnly(s);
      const p = me(s, cmd.player);
      if (!TRACKS.includes(cmd.track)) fail('unknown track');
      if (!Object.values(s.buildings).some((b) => b.owner === cmd.player && b.kind === 'city')) fail('improvements need a city');
      const level = improvementLevel(p, cmd.track) + 1;
      if (level > IMPROVE_MAX) fail('that track is complete');
      const cost = improveCost(s, p, cmd.track);
      if (!canAfford(p.hand, cost)) fail('not enough commodities');
      if (metropolisBlocked(s, cmd.player, cmd.track, level)) fail('you need a city without a metropolis to build this level');
      w.emit({ type: 'Improved', player: cmd.player, track: cmd.track, level, paid: cost });
      // the first to level 4 may turn a city into the metropolis; level 5 before the holder takes it over
      const holder = w.state.metropolis[cmd.track];
      if (level >= METROPOLIS_LEVEL && (!holder || (holder.player !== cmd.player && level > improvementLevel(player(w.state, holder.player)!, cmd.track)))) {
        const used = metropolisVertices(w.state);
        const cities = Object.keys(w.state.buildings)
          .sort()
          .filter((v) => w.state.buildings[v].owner === cmd.player && w.state.buildings[v].kind === 'city' && !used.has(v));
        if (cities.length === 1) w.emit({ type: 'MetropolisChanged', track: cmd.track, player: cmd.player, vertex: cities[0] });
        else if (cities.length > 1) addPending(w, [{ kind: 'metropolis', player: cmd.player, track: cmd.track }]);
      }
      return true;
    }
    // ---- decisions
    case 'PlaceKnight': {
      const pend = takePending(s, cmd.player, 'place');
      if (!placeSpots(s, pend.player).includes(cmd.vertex)) fail('the knight cannot stand there');
      const level = levelOf(cmd.level ?? placeLevel(s, pend));
      if (level !== pend.level && !(pend.orLower && level < pend.level)) fail('that strength is not allowed here');
      if (knightCount(s, cmd.player, level) >= KNIGHTS_PER_LEVEL && !(level === pend.level && !pend.orLower)) fail('you have no knight of that strength left');
      w.emit({ type: 'KnightPlaced', player: cmd.player, vertex: cmd.vertex, level, active: pend.active });
      resolve(w, ctx);
      return true;
    }
    case 'GiveKnight': {
      const pend = takePending(s, cmd.player, 'giveKnight');
      const k = knightsOf(s)[cmd.vertex];
      if (!k || k.owner !== cmd.player) fail('that is not your knight');
      w.emit({ type: 'KnightRemoved', owner: cmd.player, vertex: cmd.vertex });
      w.emit({ type: 'PendingResolved' });
      // the Deserter's player may put a knight of that strength (from their own supply, if they have one left) on a free spot of their network; it arrives inactive
      // Treason: the other player sets down a knight of the same strength or lower, with the same status, even if they could not yet afford that level
      const pl = { kind: 'place', player: pend.to, level: k!.level, active: k!.active, orLower: true } as const;
      if (placeLevel(w.state, pl) > 0 && placeSpots(w.state, pend.to).length > 0) addPending(w, [pl]);
      finishPending(w, ctx);
      return true;
    }
    case 'LoseCity': {
      takePending(s, cmd.player, 'loseCity');
      if (!losableCities(s, cmd.player).includes(cmd.vertex)) fail('choose one of your cities that is not a metropolis');
      w.emit({ type: 'CityLost', player: cmd.player, vertex: cmd.vertex });
      resolve(w, ctx);
      return true;
    }
    case 'PickProgressDeck': {
      takePending(s, cmd.player, 'progressPick');
      if (!TRACKS.includes(cmd.track)) fail('unknown deck');
      if (s.progressDecks[cmd.track].length === 0) fail('that deck is empty');
      w.emit({ type: 'PendingResolved' });
      const queue: Pending[] = [];
      drawProgress(w, cmd.player, cmd.track, queue);
      addPending(w, queue);
      finishPending(w, ctx);
      return true;
    }
    case 'DiscardProgress': {
      takePending(s, cmd.player, 'progressOverflow');
      if (!player(s, cmd.player)!.progress.some((c) => c.card === cmd.card)) fail('you do not hold that card');
      w.emit({ type: 'ProgressDiscarded', player: cmd.player, card: cmd.card });
      resolve(w, ctx);
      return true;
    }
    case 'GiveCards': {
      const pend = takePending(s, cmd.player, 'giveCards');
      const hand = player(s, cmd.player)!.hand;
      const cards = cmd.cards ?? {};
      if (!isValidBundle(cards)) fail('invalid cards');
      const need = pend.commodityOnly ? (COMMODITIES.some((c) => hand[c] > 0) ? 1 : 0) : Math.min(pend.count, total(hand));
      if (total(cards) !== need) fail(`give exactly ${need} card${need === 1 ? '' : 's'}`);
      if (!canAfford(hand, cards)) fail('you do not have those cards');
      if (pend.commodityOnly && RESOURCES.some((r) => cards[r])) fail('a commodity is asked for');
      if (need > 0) w.emit({ type: 'CardsTaken', from: cmd.player, to: pend.to, cards: compact(cards), count: need });
      // Commercial Harbor: the one who offered hands over the resource in exchange
      if (need > 0 && pend.offered && (player(w.state, pend.to)?.hand[pend.offered] ?? 0) > 0) {
        w.emit({ type: 'CardsTaken', from: pend.to, to: cmd.player, cards: { [pend.offered]: 1 }, count: 1 });
      }
      resolve(w, ctx);
      return true;
    }
    case 'TakeProgress': {
      const pend = takePending(s, cmd.player, 'spy');
      if (!player(s, pend.victim)!.progress.some((c) => c.card === cmd.card)) fail('they do not hold that card');
      w.emit({ type: 'ProgressMoved', from: pend.victim, to: cmd.player, card: cmd.card });
      w.emit({ type: 'PendingResolved' });
      if (cmd.player !== w.state.turn?.player && player(w.state, cmd.player)!.progress.length > PROGRESS_HAND_LIMIT) addPending(w, [{ kind: 'progressOverflow', player: cmd.player }]);
      finishPending(w, ctx);
      return true;
    }
    case 'ChooseMetropolis': {
      const pend = takePending(s, cmd.player, 'metropolis');
      const used = metropolisVertices(s);
      const b = s.buildings[cmd.vertex];
      if (!b || b.owner !== cmd.player || b.kind !== 'city' || used.has(cmd.vertex)) fail('choose one of your cities that is not a metropolis yet');
      w.emit({ type: 'MetropolisChanged', track: pend.track, player: cmd.player, vertex: cmd.vertex });
      resolve(w, ctx);
      return true;
    }
    case 'PlayProgress':
      playProgress(w, cmd, ctx);
      return true;
    default:
      return false;
  }
}

/** Cards of a given kind in `hex` terrain next to the player's settlements and cities (each hex counted once). */
function adjacentHexes(s: GameState, id: PlayerId, terrain: string): number {
  const t = topo(s);
  const seen = new Set<string>();
  for (const [v, b] of Object.entries(s.buildings)) {
    if (b.owner !== id) continue;
    for (const h of t.vertexHexes[v]) if (tileOf(s, h)!.terrain === terrain && !tileOf(s, h)!.hidden) seen.add(h);
  }
  return seen.size;
}

function takeCards(w: Work, ctx: Ctx, from: PlayerId, to: PlayerId, n: number, only?: Card) {
  const v = player(w.state, from)!;
  const pool: Card[] = [];
  for (const c of CARDS) if (!only || c === only) for (let i = 0; i < v.hand[c]; i++) pool.push(c);
  const cards: Res = {};
  for (let i = 0; i < n && pool.length > 0; i++) {
    const [c] = pool.splice(Math.floor(ctx.rng() * pool.length), 1);
    cards[c] = (cards[c] ?? 0) + 1;
  }
  const count = total(cards);
  if (count > 0) w.emit({ type: 'CardsTaken', from, to, cards, count });
  return count;
}

const UNSWAPPABLE = [2, 12, 6, 8];

function playProgress(w: Work, cmd: Extract<Command, { type: 'PlayProgress' }>, ctx: Ctx) {
  const s = w.state;
  knightsOnly(s);
  // the Alchemist is the one card that is played before rolling
  requireTurn(s, cmd.player, cmd.card === 'alchemist' ? 'roll' : 'main');
  const p = me(s, cmd.player);
  if (!p.progress.some((c) => c.card === cmd.card)) fail('you do not hold that progress card');
  const others = s.players.filter((o) => o.id !== cmd.player);
  const myVp = publicVictoryPoints(s, cmd.player);
  const played = (extra: { resource?: Card; roads?: number; dice?: [number, number] } = {}) => {
    cancelTrade(w); // an open trade offer cannot outlive a card that changes the situation (or moves play out of the main phase)
    w.emit({ type: 'ProgressPlayed', player: cmd.player, card: cmd.card, ...extra });
  };
  const gain = (reason: 'irrigation' | 'mining', terrain: string, give: Resource) => {
    const n = Math.min(2 * adjacentHexes(s, cmd.player, terrain), s.bank[give]);
    cancelTrade(w);
    played();
    if (n > 0) w.emit({ type: 'CardsGained', player: cmd.player, gains: { [give]: n }, reason });
  };
  switch (cmd.card) {
    case 'alchemist': {
      const d = cmd.dice;
      if (!d || d.length !== 2 || d.some((x) => !Number.isInteger(x) || x < 1 || x > 6)) fail('choose both dice, 1 to 6');
      played({ dice: [d![0], d![1]] });
      return;
    }
    case 'irrigation':
      return gain('irrigation', 'wheat', 'wheat');
    case 'mining':
      return gain('mining', 'ore', 'ore');
    case 'medicine':
    case 'crane':
    case 'smith':
      played();
      return;
    case 'engineer': {
      const b = s.buildings[cmd.vertex ?? ''];
      if (!cmd.vertex || !b || b.owner !== cmd.player || b.kind !== 'city') fail('choose one of your cities');
      if (s.walls[cmd.vertex!]) fail('that city already has a wall');
      if (p.pieces.wall <= 0) fail('no walls left');
      played();
      w.emit({ type: 'WallBuilt', player: cmd.player, vertex: cmd.vertex!, paid: {} });
      return;
    }
    case 'inventor': {
      const [a, b] = cmd.hexes ?? [];
      const ta = tileOf(s, a ?? ''), tb = tileOf(s, b ?? '');
      if (!ta || !tb || a === b) fail('choose two different hexes');
      for (const t of [ta!, tb!]) {
        if (t.hidden || t.number === null) fail('both hexes need a number token');
        if (UNSWAPPABLE.includes(t.number!)) fail('the 2, 12, 6 and 8 cannot be moved');
      }
      played();
      w.emit({ type: 'NumbersSwapped', player: cmd.player, a: a!, b: b! });
      return;
    }
    case 'buildRoads': {
      const roads = Math.min(2, p.pieces.road + p.pieces.ship);
      if (roads <= 0 || !(validEdges(s, cmd.player, false).length > 0 || shipEdgesLeft(s, cmd.player))) fail('nowhere to build');
      cancelTrade(w);
      played({ roads });
      return;
    }
    case 'warlord':
      if (knightsOfPlayer(s, cmd.player).length === 0) fail('you have no knights');
      played();
      return;
    case 'saboteur': {
      const pending: Record<PlayerId, number> = {};
      for (const o of others) {
        const n = Math.floor(total(o.hand) / 2);
        if (n > 0 && publicVictoryPoints(s, o.id) >= myVp) pending[o.id] = n;
      }
      if (Object.keys(pending).length === 0) fail('nobody level with or ahead of you has cards to lose');
      cancelTrade(w);
      played();
      w.emit({ type: 'DiscardRequired', pending, then: 'main' });
      return;
    }
    case 'wedding': {
      const rich = others.filter((o) => publicVictoryPoints(s, o.id) > myVp && total(o.hand) > 0);
      if (rich.length === 0) fail('nobody ahead of you has cards to give');
      cancelTrade(w);
      played();
      addPending(w, rich.map((o) => ({ kind: 'giveCards' as const, player: o.id, to: cmd.player, count: 2 })));
      return;
    }
    case 'bishop': {
      if (s.barbarians.attacks === 0) fail('the robber sleeps until the barbarians have attacked');
      cancelTrade(w);
      played();
      w.emit({ type: 'StepChanged', step: 'robber' });
      return;
    }
    case 'diplomat': {
      const e = cmd.edge;
      const owner = e ? (s.roads[e] ?? shipsOf(s)[e]) : undefined;
      if (!e || !owner) fail('choose a road or ship');
      if (!openEnds(s, e!)) fail('only an open road or ship can be removed');
      cancelTrade(w);
      played();
      const ship = !s.roads[e!];
      w.emit({ type: 'RoadRemoved', player: owner!, edge: e!, ship });
      // your own may be laid again straight away
      if (owner === cmd.player) {
        w.emit({ type: 'FreeBuilds', player: cmd.player, count: 1, kind: ship ? 'ship' : 'road' });
        if (placementsLeft(w.state, cmd.player)) w.emit({ type: 'StepChanged', step: 'roadBuilding' });
      }
      return;
    }
    case 'intrigue': {
      const v = cmd.vertex;
      const k = v ? knightsOf(s)[v] : undefined;
      if (!v || !k || k.owner === cmd.player) fail('choose an enemy knight');
      if (!networkVertices(s, cmd.player).has(v!)) fail('one of your roads or ships must lead there');
      cancelTrade(w);
      played();
      const queue: Pending[] = [];
      displace(w, v!, queue);
      addPending(w, queue);
      return;
    }
    case 'spy': {
      const victim = others.find((o) => o.id === cmd.victim);
      if (!victim || victim.progress.length === 0) fail('choose a player who holds progress cards');
      played();
      addPending(w, [{ kind: 'spy', player: cmd.player, victim: victim!.id }]);
      return;
    }
    case 'deserter': {
      const victim = others.find((o) => o.id === cmd.victim);
      if (!victim || knightsOfPlayer(s, victim.id).length === 0) fail('choose a player who has knights');
      played();
      addPending(w, [{ kind: 'giveKnight', player: victim!.id, to: cmd.player }]);
      return;
    }
    case 'merchant': {
      const hex = tileOf(s, cmd.hexes?.[0] ?? '');
      if (!hex || hex.hidden || hex.terrain === 'sea') fail('choose a land hex');
      if (hex!.terrain === 'gold') fail('the merchant cannot stand on a gold field');
      const mine = topo(s).hexVertices[hex!.id].some((v) => s.buildings[v]?.owner === cmd.player);
      if (!mine) fail('you need a settlement or city on that hex');
      cancelTrade(w);
      played();
      w.emit({ type: 'MerchantPlaced', player: cmd.player, hex: hex!.id });
      return;
    }
    case 'commercialHarbor': {
      const offered = cmd.resource as Resource | undefined;
      if (!offered || !RESOURCES.includes(offered)) fail(`offer one of: ${RESOURCES.join(', ')}`);
      if (p.hand[offered!] < 1) fail('you do not hold that resource');
      const takers = others.filter((o) => COMMODITIES.some((c) => o.hand[c] > 0)).slice(0, p.hand[offered!]);
      if (takers.length === 0) fail('nobody holds a commodity');
      cancelTrade(w);
      played();
      addPending(w, takers.map((o) => ({ kind: 'giveCards' as const, player: o.id, to: cmd.player, count: 1, commodityOnly: true, offered: offered! })));
      return;
    }
    case 'masterMerchant': {
      const victim = others.find((o) => o.id === cmd.victim);
      if (!victim || publicVictoryPoints(s, victim.id) <= myVp) fail('pick someone with more points than you');
      const need = Math.min(2, total(victim!.hand));
      const cards = cmd.cards ?? {};
      if (need === 0) fail('that player has no cards');
      if (!isValidBundle(cards) || total(cards) !== need || !canAfford(victim!.hand, cards)) fail(`choose exactly ${need} of their cards`);
      cancelTrade(w);
      played();
      w.emit({ type: 'CardsTaken', from: victim!.id, to: cmd.player, cards: compact(cards), count: need });
      return;
    }
    case 'resourceMonopoly':
    case 'tradeMonopoly': {
      const resource = cmd.resource;
      const pool: readonly string[] = cmd.card === 'resourceMonopoly' ? RESOURCES : COMMODITIES;
      if (!resource || !pool.includes(resource)) fail(`choose one of: ${pool.join(', ')}`);
      cancelTrade(w);
      played({ resource });
      for (const o of others) takeCards(w, ctx, o.id, cmd.player, cmd.card === 'resourceMonopoly' ? 2 : 1, resource);
      return;
    }
    case 'merchantFleet': {
      if (!cmd.resource || !CARDS.includes(cmd.resource)) fail('choose a card type');
      played({ resource: cmd.resource });
      return;
    }
    default:
      fail('that card cannot be played');
  }
}

export { trackOf, roadError };
void pick;
void isSeaHex;
