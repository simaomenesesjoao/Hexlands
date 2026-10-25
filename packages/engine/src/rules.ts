import { topologyFor, type Topology } from './geometry.ts';
import { COST, canAfford, total } from './resources.ts';
import type {
  DevCard,
  EdgeId,
  GameState,
  HexId,
  PlayerId,
  PlayerState,
  Resource,
  VertexId,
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
];

export const hasRule = (s: GameState, id: string) => s.rules.includes(id);
export const DEFAULT_DISCARD_LIMIT = 7;
export const DEFAULT_VICTORY_POINTS = 10;
export const DISCARD_LIMIT_RANGE = [4, 20] as const;
export const VICTORY_POINTS_RANGE = [5, 15] as const;
export const DEFAULT_TURN_SECONDS = 60;
/** Turn clock choices: 0 (no limit) or a whole number of seconds in this range. */
export const TURN_SECONDS_RANGE = [15, 600] as const;
export const turnSecondsOf = (s: GameState) => s.settings.turnSeconds ?? DEFAULT_TURN_SECONDS;
export const discardLimitOf = (s: GameState) => s.settings.discardLimit ?? DEFAULT_DISCARD_LIMIT;
/** Points needed to win: the lobby setting, capped at 8 by the `short-game` rule. */
export const vpToWin = (s: GameState) => {
  const base = s.settings.victoryPoints ?? DEFAULT_VICTORY_POINTS;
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
  const mine = Object.keys(s.roads).filter((e) => s.roads[e] === id);
  if (mine.length === 0) return 0;
  const mineSet = new Set(mine);
  const blocked = (v: VertexId) => {
    const b = s.buildings[v];
    return !!b && b.owner !== id;
  };
  const used = new Set<EdgeId>();
  const dfs = (v: VertexId): number => {
    let best = 0;
    for (const e of t.vertexEdges[v]) {
      if (!mineSet.has(e) || used.has(e)) continue;
      const [a, b] = t.edgeVertices[e];
      const next = a === v ? b : a;
      used.add(e);
      const len = 1 + (blocked(next) ? 0 : dfs(next));
      used.delete(e);
      if (len > best) best = len;
    }
    return best;
  };
  let best = 0;
  const starts = new Set<VertexId>();
  for (const e of mine) for (const v of t.edgeVertices[e]) starts.add(v);
  for (const v of starts) best = Math.max(best, dfs(v));
  return best;
}

// ------------------------------------------------------------------ ports

export function bankRatio(s: GameState, id: PlayerId, give: Resource): number {
  const t = topo(s);
  let ratio = 4;
  for (const port of s.ports) {
    const owns = t.edgeVertices[port.edge].some((v) => s.buildings[v]?.owner === id);
    if (!owns) continue;
    if (port.type === 'any') ratio = Math.min(ratio, 3);
    else if (port.type === give) ratio = Math.min(ratio, 2);
  }
  return ratio;
}

// --------------------------------------------------------------- placement

function ownsRoadAtVertex(s: GameState, id: PlayerId, v: VertexId, except?: EdgeId): boolean {
  return topo(s).vertexEdges[v].some((e) => e !== except && s.roads[e] === id);
}

export function settlementError(s: GameState, id: PlayerId, v: VertexId, setup: boolean): string | null {
  const t = topo(s);
  if (!t.vertexHexes[v]) return 'no such vertex';
  if (s.buildings[v]) return 'vertex is occupied';
  for (const n of t.vertexNeighbors[v]) if (s.buildings[n]) return 'too close to another building';
  const p = player(s, id);
  if (!p || p.pieces.settlement <= 0) return 'no settlements left';
  if (!setup && !ownsRoadAtVertex(s, id, v)) return 'must connect to your road';
  return null;
}

export function cityError(s: GameState, id: PlayerId, v: VertexId): string | null {
  const b = s.buildings[v];
  if (!b || b.owner !== id || b.kind !== 'settlement') return 'you need a settlement there';
  const p = player(s, id);
  if (!p || p.pieces.city <= 0) return 'no cities left';
  return null;
}

export function roadError(s: GameState, id: PlayerId, e: EdgeId, setup: boolean): string | null {
  const t = topo(s);
  if (!t.edgeVertices[e]) return 'no such edge';
  if (s.roads[e]) return 'edge is occupied';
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

export const validVertices = (s: GameState, id: PlayerId, setup: boolean) =>
  topo(s).vertices.filter((v) => settlementError(s, id, v, setup) === null);
export const validEdges = (s: GameState, id: PlayerId, setup: boolean) =>
  topo(s).edges.filter((e) => roadError(s, id, e, setup) === null);
export const validCities = (s: GameState, id: PlayerId) =>
  Object.keys(s.buildings).filter((v) => cityError(s, id, v) === null);

// ---------------------------------------------------------------- robber

/** Players (other than `id`) with a building on `hex` and at least one card. */
export function victimsAt(s: GameState, hex: HexId, id: PlayerId): PlayerId[] {
  const t = topo(s);
  const out = new Set<PlayerId>();
  for (const v of t.hexVertices[hex] ?? []) {
    const b = s.buildings[v];
    if (b && b.owner !== id) {
      const p = player(s, b.owner);
      if (p && total(p.hand) > 0) out.add(b.owner);
    }
  }
  return [...out];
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
