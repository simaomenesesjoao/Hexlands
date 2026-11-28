import { describe, expect, it } from 'vitest';
import { longestRoadLength, topo, type GameState } from '../src/index.ts';
import { afterSetup, current, edit, findPath, give, giveDev, placeBuilding, placeRoads, roll, run } from './helpers.ts';

/** Clean board: no pre-placed pieces, desert robber, current player on step "main". */
function blank(seed = 31) {
  const g = afterSetup(3, seed);
  edit(g, (s) => {
    s.buildings = {};
    s.roads = {};
    s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    for (const p of s.players) p.pieces = { road: 15, settlement: 5, city: 4, ship: 15, wall: 3 };
  });
  roll(g, 1, 1);
  return g;
}
const len = (s: GameState, id: string) => longestRoadLength(s, id);
const others = (g: ReturnType<typeof blank>) => g.state.players.map((p) => p.id).filter((id) => id !== current(g));

describe('longest road', () => {
  it('counts a simple chain', () => {
    const g = blank();
    const { edges } = findPath(g, 6);
    placeRoads(g, current(g), edges);
    expect(len(g.state, current(g))).toBe(6);
  });

  it('awards at 5 roads (not 4) and the award is worth 2 points', () => {
    const g = blank();
    const me = current(g);
    const { vertices, edges } = findPath(g, 5);
    placeBuilding(g, me, vertices[0]);
    placeRoads(g, me, edges.slice(0, 4));
    give(g, me, { wood: 1, brick: 1 });
    run(g, { type: 'Chat', player: me, text: 'hi' });
    expect(g.state.longestRoad.player).toBeNull();
    run(g, { type: 'BuildRoad', player: me, edge: edges[4] });
    expect(g.state.longestRoad).toEqual({ player: me, length: 5 });
    expect(g.events.some((e) => e.type === 'LongestRoadChanged')).toBe(true);
  });

  it('counts a ring of six hex edges as a six-road loop', () => {
    const g = blank();
    const t = topo(g.state);
    const hex = '0,0';
    const ring = t.hexVertices[hex];
    const edges = t.edges.filter((e) => t.edgeVertices[e].every((v) => ring.includes(v)));
    expect(edges).toHaveLength(6);
    placeRoads(g, current(g), edges);
    expect(len(g.state, current(g))).toBe(6);
  });

  it('a branching network counts the longest trail only', () => {
    const g = blank();
    const me = current(g);
    const t = topo(g.state);
    const { vertices, edges } = findPath(g, 3);
    placeRoads(g, me, edges);
    // add two spurs at the middle vertex
    const mid = vertices[1];
    const spur = t.vertexEdges[mid].filter((e) => !edges.includes(e));
    placeRoads(g, me, spur);
    expect(spur.length).toBeGreaterThan(0);
    // a trail cannot use two edges that meet at the branch vertex and still continue through it
    expect(len(g.state, me)).toBe(3);
  });

  it('an opponent settlement in the middle breaks the road', () => {
    const g = blank();
    const me = current(g);
    const [rival] = others(g);
    const { vertices, edges } = findPath(g, 6);
    placeBuilding(g, me, vertices[0]);
    placeRoads(g, me, edges.slice(0, 5));
    give(g, me, { wood: 1, brick: 1 });
    run(g, { type: 'BuildRoad', player: me, edge: edges[5] });
    expect(g.state.longestRoad.player).toBe(me);
    // rival settles in the middle
    placeBuilding(g, rival, vertices[3]);
    expect(len(g.state, me)).toBe(3);
    run(g, { type: 'Chat', player: me, text: 'ouch' });
    expect(g.state.longestRoad).toEqual({ player: null, length: 0 });
  });

  it('a tie keeps the current holder; a strictly longer road takes it', () => {
    const g = blank();
    const me = current(g);
    const [rival] = others(g);
    const a = findPath(g, 5);
    placeBuilding(g, me, a.vertices[0]);
    placeRoads(g, me, a.edges.slice(0, 4));
    give(g, me, { wood: 1, brick: 1 });
    run(g, { type: 'BuildRoad', player: me, edge: a.edges[4] });
    expect(g.state.longestRoad.player).toBe(me);

    const b = findPath(g, 6, new Set(a.edges));
    // avoid sharing vertices with the first chain
    placeBuilding(g, rival, b.vertices[0]);
    placeRoads(g, rival, b.edges.slice(0, 4));
    edit(g, (s) => {
      s.players.find((p) => p.id === rival)!.hand = { wood: 1, brick: 1, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 };
    });
    // rival has 5 as well -> tie, holder keeps
    placeRoads(g, rival, [b.edges[4]]);
    run(g, { type: 'Chat', player: me, text: 'tie' });
    expect(len(g.state, rival)).toBe(5);
    expect(g.state.longestRoad.player).toBe(me);
    placeRoads(g, rival, [b.edges[5]]);
    run(g, { type: 'Chat', player: me, text: 'longer' });
    expect(g.state.longestRoad).toEqual({ player: rival, length: 6 });
  });
});

describe('largest army', () => {
  it('goes to the first player with three knights and moves only on a strictly larger army', () => {
    const g = blank(33);
    const me = current(g);
    const [rival] = others(g);
    // blank() already rolled; play knights in the main step
    edit(g, (s) => {
      s.players.find((p) => p.id === me)!.knightsPlayed = 2;
      s.players.find((p) => p.id === rival)!.knightsPlayed = 2;
    });
    giveDev(g, me, 'knight');
    run(g, { type: 'PlayKnight', player: me });
    expect(g.state.largestArmy).toEqual({ player: me, size: 3 });
    expect(g.state.turn!.step).toBe('robber');
    // rival reaches 3: tie, no change
    edit(g, (s) => {
      s.players.find((p) => p.id === rival)!.knightsPlayed = 3;
    });
    run(g, { type: 'Chat', player: me, text: 'x' });
    expect(g.state.largestArmy.player).toBe(me);
    edit(g, (s) => {
      s.players.find((p) => p.id === rival)!.knightsPlayed = 4;
    });
    run(g, { type: 'Chat', player: me, text: 'y' });
    expect(g.state.largestArmy).toEqual({ player: rival, size: 4 });
  });
});

describe('winning', () => {
  it('wins on own turn at 10 points, counting hidden VP cards', () => {
    const g = blank();
    const me = current(g);
    const { vertices } = findPath(g, 1);
    placeBuilding(g, me, vertices[0], 'city'); // 2 VP
    for (let i = 0; i < 7; i++) giveDev(g, me, 'victoryPoint');
    run(g, { type: 'Chat', player: me, text: 'a' });
    expect(g.state.phase).toBe('playing'); // 9
    giveDev(g, me, 'victoryPoint');
    run(g, { type: 'Chat', player: me, text: 'b' });
    expect(g.state.phase).toBe('finished');
    expect(g.state.winner).toBe(me);
  });

  it('the short-game rule can be switched on mid-game and replays correctly', () => {
    const g = blank();
    const me = current(g);
    edit(g, (s) => {
      s.hostId = me;
    });
    const { vertices } = findPath(g, 1);
    placeBuilding(g, me, vertices[0], 'city');
    for (let i = 0; i < 6; i++) giveDev(g, me, 'victoryPoint'); // 8 VP
    run(g, { type: 'Chat', player: me, text: 'a' });
    expect(g.state.phase).toBe('playing');
    run(g, { type: 'SetRule', player: me, rule: 'short-game', enabled: true });
    expect(g.state.rules).toContain('short-game');
    expect(g.state.phase).toBe('finished');
    expect(g.state.winner).toBe(me);
  });

  it('non-hosts cannot toggle rules and unknown rules are rejected', () => {
    const g = blank();
    const [other] = others(g);
    const me = current(g);
    edit(g, (s) => {
      s.hostId = me;
    });
    expect(() => run(g, { type: 'SetRule', player: other, rule: 'short-game', enabled: true })).toThrow(/host/);
    expect(() => run(g, { type: 'SetRule', player: me, rule: 'nope', enabled: true })).toThrow(/unknown rule/);
  });
});
