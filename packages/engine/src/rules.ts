import { MAPS } from './board.ts';
import { edgeIdOf, parseHex, topologyFor, type Topology } from './geometry.ts';
import { COST, canAfford, total } from './resources.ts';
import {
  TRACKS,
  TRACK_COMMODITY,
  type Card,
  type Res,
  type DevCard,
  type EdgeId,
  type Expansion,
  type GameState,
  type HexId,
  type Knight,
  type KnightLevel,
  type PlayerId,
  type PlayerState,
  type Track,
  type VertexId,
} from './types.ts';

export interface RuleInfo {
  id: string;
  description: string;
  /** Listed in the lobby's Rules card (default true). Hidden rules can still be toggled by the host or in tests. */
  lobby?: boolean;
}
/** Experimental rules that can be toggled by the host, including mid-game. */
export const KNOWN_RULES: RuleInfo[] = [
  { id: 'short-game', description: 'First to 8 victory points wins instead of 10.', lobby: false },
  { id: 'balanced-dice', description: 'Balanced dice: every 36 rolls each of the 36 dice outcomes comes up exactly once (in random order), so no number stays cold or hot for long.' },
];

/** The lobby's points target; unless the host set one, a map may bring its own (the Treasure Islands: 15 or 14, 16 or 17 with Cities & Knights). */
export function victoryPointsOf(s: GameState): number {
  if (s.settings.victoryPoints !== undefined) return s.settings.victoryPoints;
  const spec = MAPS.find((m) => m.id === (s.settings.map ?? 'classic'));
  const fromMap = spec?.victoryPoints?.(Math.max(s.players.length, 3) >= 4 ? 4 : 3, citiesKnights(s));
  // Cities & Knights is played to 13 points (the Seafarers scenarios add 2 to their own target)
  return fromMap ?? (citiesKnights(s) ? CITIES_KNIGHTS_VICTORY_POINTS : DEFAULT_VICTORY_POINTS);
}
export const hasRule = (s: GameState, id: string) => s.rules.includes(id);
export const DEFAULT_DISCARD_LIMIT = 7;
export const DEFAULT_VICTORY_POINTS = 10;
export const CITIES_KNIGHTS_VICTORY_POINTS = 13;
export const DISCARD_LIMIT_RANGE = [4, 20] as const;
export const VICTORY_POINTS_RANGE = [5, 20] as const;
export const DEFAULT_TURN_SECONDS = 60;
/** Turn clock choices: 0 (no limit) or a whole number of seconds in this range. */
export const TURN_SECONDS_RANGE = [15, 600] as const;
export const turnSecondsOf = (s: GameState) => s.settings.turnSeconds ?? DEFAULT_TURN_SECONDS;
export const discardLimitOf = (s: GameState) => s.settings.discardLimit ?? DEFAULT_DISCARD_LIMIT;

// -------------------------------------------------------------- expansions

export const hasExpansion = (s: GameState, x: Expansion) => !!s.settings.expansions?.includes(x);
export const seafarers = (s: GameState) => hasExpansion(s, 'seafarers');
export const citiesKnights = (s: GameState) => hasExpansion(s, 'citiesKnights');

/** Pieces and constants of Cities & Knights. */
export const KNIGHTS_PER_LEVEL = 2;
export const MAX_WALLS = 3;
export const BARBARIAN_STEPS = 7;
export const IMPROVE_MAX = 5;
export const PROGRESS_HAND_LIMIT = 4;
/** Improvement level at which a track's special ability starts. */
export const MIGHTY_KNIGHT_POLITICS = 3;
export const AQUEDUCT_SCIENCE = 3;
export const TRADE_HOUSE_TRADE = 3;
export const METROPOLIS_LEVEL = 4;

export const shipsOf = (s: GameState) => s.ships ?? {};
export const knightsOf = (s: GameState) => s.knights ?? {};
export const wallsOf = (s: GameState) => s.walls ?? {};
export const tileOf = (s: GameState, id: HexId) => s.tiles.find((t) => t.id === id);
/** Land as far as the rules are concerned: fogged hexes count as water until they are discovered. */
const isLandTile = (t: { terrain: string; hidden?: boolean }) => t.terrain !== 'sea' && !t.hidden;
export const isSeaHex = (s: GameState, id: HexId) => {
  const t = tileOf(s, id);
  return !!t && !isLandTile(t);
};
/** Fogged hexes touching either end of an edge (they lift when a ship or road is built there). */
export function hiddenAround(s: GameState, e: EdgeId): HexId[] {
  const t = topo(s);
  const out = new Set<HexId>();
  for (const v of t.edgeVertices[e]) for (const h of t.vertexHexes[v]) if (tileOf(s, h)?.hidden) out.add(h);
  return [...out];
}

/** Cards a player may keep through a 7: the setting, plus 2 per city wall. */
export function discardLimitFor(s: GameState, id: PlayerId): number {
  let walls = 0;
  for (const v of Object.keys(wallsOf(s))) if (s.buildings[v]?.owner === id) walls++;
  return discardLimitOf(s) + 2 * walls;
}

const islandCache = new WeakMap<object, Record<HexId, string>>();
/** Land hex -> island id (the smallest hex id of its connected group of land tiles). */
export function islandMap(s: GameState): Record<HexId, string> {
  const hit = islandCache.get(s.tiles);
  if (hit) return hit;
  const t = topo(s);
  const land = new Set(s.tiles.filter((x) => x.terrain !== 'sea').map((x) => x.id)); // the truth, fog or not
  const out: Record<HexId, string> = {};
  for (const start of [...land].sort()) {
    if (out[start]) continue;
    const stack = [start];
    out[start] = start;
    while (stack.length) {
      const h = stack.pop()!;
      for (const n of t.hexNeighbors[h]) if (land.has(n) && !out[n]) (out[n] = start), stack.push(n);
    }
  }
  islandCache.set(s.tiles, out);
  return out;
}
export function islandOfVertex(s: GameState, v: VertexId): string | null {
  const m = islandMap(s);
  for (const h of topo(s).vertexHexes[v] ?? []) if (m[h]) return m[h];
  return null;
}

/** An edge can carry a road when a land hex touches it, and a ship when water does (the board's rim counts as water). */
export function edgeSurface(s: GameState, e: EdgeId): { land: boolean; sea: boolean } {
  const t = topo(s);
  const hexes = t.edgeHexes[e] ?? [];
  let land = false;
  let sea = hexes.length === 1;
  for (const h of hexes) {
    if (isSeaHex(s, h)) sea = true;
    else land = true;
  }
  return { land, sea };
}
/** The six edges around a hex. */
export const hexEdges = (id: HexId): EdgeId[] => {
  const [q, r] = parseHex(id);
  return [0, 1, 2, 3, 4, 5].map((i) => edgeIdOf(q, r, i));
};
/** Points needed to win: the lobby setting, capped at 8 by the `short-game` rule. */
export const vpToWin = (s: GameState) => {
  const base = victoryPointsOf(s);
  return hasRule(s, 'short-game') ? Math.min(base, 8) : base;
};

export function topo(s: GameState): Topology {
  return topologyFor(s.tiles.map((t) => t.id));
}

export const player = (s: GameState, id: PlayerId): PlayerState | undefined =>
  s.players.find((p) => p.id === id);

// ------------------------------------------------------------ victory points

export function publicVictoryPoints(s: GameState, id: PlayerId): number {
  let vp = 0;
  for (const b of Object.values(s.buildings)) {
    if (b.owner === id) vp += b.kind === 'city' ? 2 : 1;
  }
  if (s.longestRoad.player === id) vp += 2;
  if (s.largestArmy.player === id) vp += 2;
  const p = player(s, id);
  if (p) vp += p.bonusVp ?? 0;
  for (const t of TRACKS) if (s.metropolis?.[t]?.player === id) vp += 2;
  if (s.merchant?.player === id) vp += 1;
  return vp;
}
export function hiddenVictoryPoints(p: PlayerState): number {
  return p.dev.filter((d) => d.card === 'victoryPoint').length;
}
export function totalVictoryPoints(s: GameState, id: PlayerId): number {
  const p = player(s, id);
  return publicVictoryPoints(s, id) + (p ? hiddenVictoryPoints(p) : 0);
}

// ------------------------------------------------------------------- roads

export function longestRoadLength(s: GameState, id: PlayerId): number {
  const t = topo(s);
  const ships = shipsOf(s);
  const roads = new Set(Object.keys(s.roads).filter((e) => s.roads[e] === id));
  const boats = new Set(Object.keys(ships).filter((e) => ships[e] === id));
  if (roads.size + boats.size === 0) return 0;
  const knights = knightsOf(s);
  const blocked = (v: VertexId) => {
    const b = s.buildings[v];
    if (b && b.owner !== id) return true;
    const k = knights[v];
    return !!k && k.owner !== id;
  };
  const mine = (v: VertexId) => s.buildings[v]?.owner === id;
  const used = new Set<EdgeId>();
  // `prev` is what the route arrived on: it can only switch between road and ship at one of our own buildings
  const dfs = (v: VertexId, prev: 'road' | 'ship' | null): number => {
    let best = 0;
    for (const e of t.vertexEdges[v]) {
      const kind = roads.has(e) ? 'road' : boats.has(e) ? 'ship' : null;
      if (!kind || used.has(e)) continue;
      if (prev && prev !== kind && !mine(v)) continue;
      const [a, b] = t.edgeVertices[e];
      const next = a === v ? b : a;
      used.add(e);
      const len = 1 + (blocked(next) ? 0 : dfs(next, kind));
      used.delete(e);
      if (len > best) best = len;
    }
    return best;
  };
  let best = 0;
  const starts = new Set<VertexId>();
  for (const e of [...roads, ...boats]) for (const v of t.edgeVertices[e]) starts.add(v);
  for (const v of starts) best = Math.max(best, dfs(v, null));
  return best;
}

// ------------------------------------------------------------------ ports

export function bankRatio(s: GameState, id: PlayerId, give: Card): number {
  const t = topo(s);
  let ratio = 4;
  for (const port of s.ports) {
    const owns = t.edgeVertices[port.edge].some((v) => s.buildings[v]?.owner === id);
    if (!owns) continue;
    if (port.type === 'any') ratio = Math.min(ratio, 3);
    else if (port.type === give) ratio = Math.min(ratio, 2);
  }
  const p = player(s, id);
  // Cities & Knights: a trade house (trade level 3) makes every commodity 2:1; Merchant Fleet does one card for the turn
  if (p && (give === 'cloth' || give === 'coin' || give === 'paper') && (p.improvements?.trade ?? 0) >= TRADE_HOUSE_TRADE) ratio = 2;
  if (s.turn?.player === id && s.turn.fleet === give) ratio = 2;
  // the merchant: the resource of its hex trades 2:1 for whoever holds the piece
  if (s.merchant?.player === id && tileOf(s, s.merchant.hex)?.terrain === give) ratio = 2;
  return ratio;
}

// --------------------------------------------------------------- placement

function ownsRoadAtVertex(s: GameState, id: PlayerId, v: VertexId, except?: EdgeId): boolean {
  return topo(s).vertexEdges[v].some((e) => e !== except && s.roads[e] === id);
}
function ownsShipAtVertex(s: GameState, id: PlayerId, v: VertexId, except?: EdgeId): boolean {
  const ships = shipsOf(s);
  return topo(s).vertexEdges[v].some((e) => e !== except && ships[e] === id);
}
const occupiedEdge = (s: GameState, e: EdgeId) => !!s.roads[e] || !!shipsOf(s)[e];

export function settlementError(s: GameState, id: PlayerId, v: VertexId, setup: boolean): string | null {
  const t = topo(s);
  if (!t.vertexHexes[v]) return 'no such vertex';
  const hexes = t.vertexHexes[v].map((h) => tileOf(s, h)!);
  if (!hexes.some(isLandTile)) return 'no land there';
  if (s.buildings[v]) return 'vertex is occupied';
  if (knightsOf(s)[v]) return 'a knight is standing there';
  for (const n of t.vertexNeighbors[v]) if (s.buildings[n]) return 'too close to another building';
  const p = player(s, id);
  if (!p || p.pieces.settlement <= 0) return 'no settlements left';
  if (setup && s.tiles.some((x) => x.start) && !hexes.some((h) => h.start)) return 'start on the home island';
  if (!setup && !ownsRoadAtVertex(s, id, v) && !ownsShipAtVertex(s, id, v)) return 'must connect to your road or ship';
  return null;
}

export function cityError(s: GameState, id: PlayerId, v: VertexId): string | null {
  const b = s.buildings[v];
  if (!b || b.owner !== id || b.kind !== 'settlement') return 'you need a settlement there';
  // a pillaged city lying on its side is rebuilt first, and needs no new city piece
  if (b.fallen) return null;
  if (Object.values(s.buildings).some((x) => x.owner === id && x.fallen)) return 'rebuild your pillaged city first';
  const p = player(s, id);
  if (!p || p.pieces.city <= 0) return 'no cities left';
  return null;
}

export function roadError(s: GameState, id: PlayerId, e: EdgeId, setup: boolean): string | null {
  const t = topo(s);
  if (!t.edgeVertices[e]) return 'no such edge';
  if (occupiedEdge(s, e)) return 'edge is occupied';
  if (!edgeSurface(s, e).land) return 'a road needs land: build a ship on the water';
  const p = player(s, id);
  if (!p || p.pieces.road <= 0) return 'no roads left';
  const [a, b] = t.edgeVertices[e];
  if (setup) {
    const last = s.setup?.lastSettlement;
    if (!last || (a !== last && b !== last)) return 'must touch your new settlement';
    return null;
  }
  for (const v of [a, b]) {
    const bld = s.buildings[v];
    if (bld && bld.owner === id) return null;
    if (bld && bld.owner !== id) continue; // opponent building blocks continuation through v
    if (ownsRoadAtVertex(s, id, v, e)) return null;
  }
  return 'must connect to your network';
}

/** Seafarers: where `id` may put a ship (`ignore` pretends that ship is not on the board, for moving it). */
export function shipError(s: GameState, id: PlayerId, e: EdgeId, ignore?: EdgeId): string | null {
  const t = topo(s);
  if (!seafarers(s)) return 'ships are part of the Seafarers expansion';
  if (!t.edgeVertices[e]) return 'no such edge';
  if (e !== ignore && occupiedEdge(s, e)) return 'edge is occupied';
  if (ignore && e === ignore) return 'the ship is already there';
  if (!edgeSurface(s, e).sea) return 'a ship needs water';
  if (s.pirate && (t.edgeHexes[e] ?? []).includes(s.pirate)) return 'the pirate is there';
  const p = player(s, id);
  if (!p || (!ignore && p.pieces.ship <= 0)) return 'no ships left';
  for (const v of t.edgeVertices[e]) {
    const bld = s.buildings[v];
    if (bld && bld.owner === id) return null;
    if (bld && bld.owner !== id) continue;
    if (ownsShipAtVertex(s, id, v, ignore)) return null;
  }
  return 'must connect to your ship or settlement';
}

/** A ship may be moved when one end is loose: no building of ours and no other ship of ours there. */
export function shipIsOpen(s: GameState, id: PlayerId, e: EdgeId): boolean {
  const t = topo(s);
  if (shipsOf(s)[e] !== id) return false;
  return t.edgeVertices[e].some((v) => s.buildings[v]?.owner !== id && !ownsShipAtVertex(s, id, v, e));
}
export function shipMoveError(s: GameState, id: PlayerId, from: EdgeId, to: EdgeId): string | null {
  const turn = s.turn;
  if (shipsOf(s)[from] !== id) return 'that is not your ship';
  if (turn?.shipMoved) return 'you already moved a ship this turn';
  if (turn?.shipsBuilt?.includes(from)) return 'a ship built this turn cannot move yet';
  if (s.pirate && (topo(s).edgeHexes[from] ?? []).includes(s.pirate)) return 'the pirate blocks that ship';
  if (!shipIsOpen(s, id, from)) return 'only a ship with an open end can move';
  const err = shipError(s, id, to, from);
  if (err) return err;
  // Cities & Knights: a knight must stay connected to a route of its owner's colour
  if (citiesKnights(s)) {
    const t = topo(s);
    const touched = new Set<VertexId>();
    const mine = [...Object.keys(s.roads).filter((e) => s.roads[e] === id), ...Object.keys(shipsOf(s)).filter((e) => shipsOf(s)[e] === id && e !== from), to];
    for (const e of mine) for (const v of t.edgeVertices[e]) touched.add(v);
    if (knightsOfPlayer(s, id).some(([v]) => !touched.has(v))) return 'a knight would lose its connection to your roads and ships';
  }
  return null;
}
export const movableShips = (s: GameState, id: PlayerId) =>
  Object.keys(shipsOf(s)).filter((e) => shipsOf(s)[e] === id && shipIsOpen(s, id, e));

export const validVertices = (s: GameState, id: PlayerId, setup: boolean) =>
  topo(s).vertices.filter((v) => settlementError(s, id, v, setup) === null);
export const validEdges = (s: GameState, id: PlayerId, setup: boolean) =>
  topo(s).edges.filter((e) => roadError(s, id, e, setup) === null);
export const validShipEdges = (s: GameState, id: PlayerId) =>
  seafarers(s) ? topo(s).edges.filter((e) => shipError(s, id, e) === null) : [];
export const validCities = (s: GameState, id: PlayerId) =>
  Object.keys(s.buildings).filter((v) => cityError(s, id, v) === null);

// ---------------------------------------------------------------- robber

/** Players (other than `id`) with a building on `hex` (or, for the pirate, a ship beside it) and at least one card. */
export function victimsAt(s: GameState, hex: HexId, id: PlayerId): PlayerId[] {
  const t = topo(s);
  const out = new Set<PlayerId>();
  const add = (owner: PlayerId) => {
    if (owner === id) return;
    const p = player(s, owner);
    if (p && total(p.hand) > 0) out.add(owner);
  };
  if (isSeaHex(s, hex)) {
    const ships = shipsOf(s);
    for (const e of hexEdges(hex)) if (ships[e]) add(ships[e]);
    return [...out];
  }
  for (const v of t.hexVertices[hex] ?? []) {
    const b = s.buildings[v];
    if (b) add(b.owner);
  }
  return [...out];
}

// ------------------------------------------------------------ knights

export const knightsOfPlayer = (s: GameState, id: PlayerId): [VertexId, Knight][] =>
  Object.entries(knightsOf(s)).filter(([, k]) => k.owner === id);
export const knightCount = (s: GameState, id: PlayerId, level: KnightLevel) =>
  knightsOfPlayer(s, id).filter(([, k]) => k.level === level).length;
/** Total strength of a player's active knights (what the barbarians have to get past). */
export const activeStrength = (s: GameState, id: PlayerId) =>
  knightsOfPlayer(s, id).reduce((a, [, k]) => a + (k.active ? k.level : 0), 0);
export const cityCount = (s: GameState) => Object.values(s.buildings).filter((b) => b.kind === 'city').length;
export const improvementLevel = (p: PlayerState, t: Track) => p.improvements?.[t] ?? 0;
/** What the next level of a track costs this player. */
export function improveCost(s: GameState, p: PlayerState, t: Track): Res {
  const level = improvementLevel(p, t) + 1;
  const n = Math.max(1, level - (s.turn?.player === p.id && s.turn.improveDiscount ? 1 : 0));
  return { [TRACK_COMMODITY[t]]: n };
}

/** Vertices a player's own roads and ships touch (where a new knight may be hired or a knight may stand). */
export function networkVertices(s: GameState, id: PlayerId): Set<VertexId> {
  const t = topo(s);
  const out = new Set<VertexId>();
  const ships = shipsOf(s);
  for (const e of Object.keys(s.roads)) if (s.roads[e] === id) for (const v of t.edgeVertices[e]) out.add(v);
  for (const e of Object.keys(ships)) if (ships[e] === id) for (const v of t.edgeVertices[e]) out.add(v);
  return out;
}
export const vertexFree = (s: GameState, v: VertexId) => !s.buildings[v] && !knightsOf(s)[v];

/**
 * Where an active knight may go: vertices connected to it along its owner's roads and ships, passing only
 * through vertices that are free or hold the owner's own pieces. Opposing knights are listed separately
 * (weaker ones can be displaced).
 */
export function knightReach(s: GameState, id: PlayerId, from: VertexId, level?: number): { free: VertexId[]; displace: VertexId[] } {
  const t = topo(s);
  const ships = shipsOf(s);
  const mine = (e: EdgeId) => s.roads[e] === id || ships[e] === id;
  const strength = level ?? knightsOf(s)[from]?.level ?? 0;
  const seen = new Set<VertexId>([from]);
  const free: VertexId[] = [];
  const displace: VertexId[] = [];
  const stack = [from];
  while (stack.length) {
    const v = stack.pop()!;
    for (const e of t.vertexEdges[v]) {
      if (!mine(e)) continue;
      const [a, b] = t.edgeVertices[e];
      const n = a === v ? b : a;
      if (seen.has(n)) continue;
      seen.add(n);
      const bld = s.buildings[n];
      const k = knightsOf(s)[n];
      if (bld) {
        if (bld.owner === id) stack.push(n);
      } else if (k) {
        if (k.owner === id) stack.push(n);
        else if (strength > k.level) displace.push(n);
      } else {
        free.push(n);
        stack.push(n);
      }
    }
  }
  return { free, displace };
}

// ---------------------------------------------------------------- dev cards

export function playableDev(s: GameState, id: PlayerId, card: DevCard): boolean {
  const p = player(s, id);
  const turn = s.turn;
  if (!p || !turn || turn.player !== id || turn.devPlayed) return false;
  if (turn.step !== 'roll' && turn.step !== 'main') return false;
  return p.dev.some((d) => d.card === card && d.turn < turn.number);
}

export const canAffordCost = (p: PlayerState, kind: keyof typeof COST) => canAfford(p.hand, COST[kind]);

/** How many player-trade offers one player may have open at once. */
export const MAX_OPEN_TRADES = 4;

/** Fewest players a game can start with. Rooms created earlier stored 3 in their settings; this wins. */
export const MIN_PLAYERS = 2;
export const minPlayersOf = (s: { settings: { minPlayers: number } }) => Math.min(s.settings.minPlayers, MIN_PLAYERS);

/** Where a knight set down again may stand: any free spot on the placer's own roads and ships (its owner after a displacement, or the Deserter's player). */
export function placeSpots(s: GameState, player: PlayerId): VertexId[] {
  const t = topo(s);
  return [...networkVertices(s, player)].filter((v) => vertexFree(s, v) && t.vertexHexes[v].some((h) => !isSeaHex(s, h)));
}

/** Roads and ships with an open end: nothing of the owner's (building, or road/ship of the same kind) at one end. */
export function openEnds(s: GameState, e: EdgeId): boolean {
  const t = topo(s);
  const ships = shipsOf(s);
  const owner = s.roads[e] ?? ships[e];
  if (!owner) return false;
  const same = (x: EdgeId) => (s.roads[e] ? s.roads[x] === owner : ships[x] === owner);
  return t.edgeVertices[e].some((v) => s.buildings[v]?.owner !== owner && !t.vertexEdges[v].some((x) => x !== e && same(x)));
}
/** Pending decision the game is waiting on, if any. */
export const activePending = (s: GameState) => s.turn?.pending?.[0] ?? null;
