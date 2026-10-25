import { produce } from 'immer';
import {
  applyEvent,
  decide,
  initialState,
  legalCommands,
  mulberry32,
  topo,
  type Command,
  type DevCard,
  type GameEvent,
  type GameState,
  type PlayerId,
  type Res,
  type Rng,
} from '../src/index.ts';

/** RNG that first yields the given dice, then falls back to a seeded RNG. */
export function diceRng(d1: number, d2: number, seed = 1): Rng {
  const queue = [(d1 - 1) / 6 + 0.01, (d2 - 1) / 6 + 0.01];
  const fallback = mulberry32(seed);
  return () => (queue.length ? queue.shift()! : fallback());
}

export interface Game {
  state: GameState;
  events: GameEvent[];
  rng: Rng;
}

export function run(g: Game, cmd: Command, rng: Rng = g.rng): GameState {
  const d = decide(g.state, cmd, { rng });
  if (!d.ok) throw new Error(`rejected ${cmd.type}: ${d.error}`);
  g.events.push(...d.events);
  g.state = d.state;
  return g.state;
}

export function expectReject(g: Game, cmd: Command, rng: Rng = g.rng): string {
  const d = decide(g.state, cmd, { rng });
  if (d.ok) throw new Error(`expected ${cmd.type} to be rejected`);
  return d.error;
}

export function lobby(n = 4, seed = 42, minPlayers = 3): Game {
  const g: Game = { state: initialState(), events: [], rng: mulberry32(seed) };
  const ev: GameEvent = { type: 'GameCreated', gameId: 'test', settings: { minPlayers, maxPlayers: 4 } };
  g.events.push(ev);
  g.state = applyEvent(g.state, ev);
  for (let i = 1; i <= n; i++) {
    run(g, { type: 'JoinGame', player: `p${i}`, name: `P${i}`, kind: 'human' });
  }
  return g;
}

/** Started game, still in setup. */
export function started(n = 4, seed = 42): Game {
  const g = lobby(n, seed);
  run(g, { type: 'StartGame', player: 'p1' });
  return g;
}

/** Plays the whole setup phase using the first legal command each time. */
export function afterSetup(n = 4, seed = 42): Game {
  const g = started(n, seed);
  let guard = 0;
  while (g.state.phase === 'setup' && guard++ < 100) {
    const who = g.state.setup!.order[g.state.setup!.index];
    const legal = legalCommands(g.state, who).commands;
    run(g, legal[0]);
  }
  return g;
}

/** Test-only state surgery. */
export function edit(g: Game, f: (s: GameState) => void): void {
  g.state = produce(g.state, f);
}

export function give(g: Game, id: PlayerId, res: Res): void {
  edit(g, (s) => {
    const p = s.players.find((x) => x.id === id)!;
    for (const [k, v] of Object.entries(res)) {
      p.hand[k as keyof typeof p.hand] += v;
      s.bank[k as keyof typeof s.bank] -= v;
    }
  });
}

export function giveDev(g: Game, id: PlayerId, card: DevCard, turn = 0): void {
  edit(g, (s) => {
    s.players.find((x) => x.id === id)!.dev.push({ card, turn });
  });
}

export const current = (g: Game): PlayerId => g.state.turn!.player;

/** Roll the given dice for the current player (must be on the roll step). */
export function roll(g: Game, d1: number, d2: number): void {
  run(g, { type: 'RollDice', player: current(g) }, diceRng(d1, d2));
}

/** Find a simple path of `len` connected edges starting anywhere; returns edges in order. */
export function findPath(g: Game, len: number, avoid: Set<string> = new Set()): { vertices: string[]; edges: string[] } {
  const t = topo(g.state);
  const dfs = (v: string, vs: string[], es: string[]): { vertices: string[]; edges: string[] } | null => {
    if (es.length === len) return { vertices: vs, edges: es };
    for (const e of t.vertexEdges[v]) {
      if (es.includes(e) || avoid.has(e) || g.state.roads[e]) continue;
      const [a, b] = t.edgeVertices[e];
      const next = a === v ? b : a;
      if (vs.includes(next)) continue;
      const r = dfs(next, [...vs, next], [...es, e]);
      if (r) return r;
    }
    return null;
  };
  for (const v of t.vertices) {
    const r = dfs(v, [v], []);
    if (r) return r;
  }
  throw new Error('no path found');
}

export function placeRoads(g: Game, id: PlayerId, edges: string[]): void {
  for (const e of edges) {
    g.state = applyEvent(g.state, { type: 'RoadBuilt', player: id, edge: e, paid: {} });
  }
}
export function placeBuilding(g: Game, id: PlayerId, v: string, kind: 'settlement' | 'city' = 'settlement'): void {
  g.state = applyEvent(g.state, { type: 'SettlementBuilt', player: id, vertex: v, paid: {} });
  if (kind === 'city') g.state = applyEvent(g.state, { type: 'CityBuilt', player: id, vertex: v, paid: {} });
}
