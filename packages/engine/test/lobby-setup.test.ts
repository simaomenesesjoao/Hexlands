import { describe, expect, it } from 'vitest';
import { legalCommands, topo, type GameState } from '../src/index.ts';
import { afterSetup, expectReject, lobby, run, started } from './helpers.ts';

describe('lobby', () => {
  it('first human becomes host, colors are distinct', () => {
    const g = lobby(4);
    expect(g.state.hostId).toBe('p1');
    expect(new Set(g.state.players.map((p) => p.color)).size).toBe(4);
  });
  it('rejects a fifth player, duplicate ids and empty names', () => {
    const g = lobby(4);
    expect(expectReject(g, { type: 'JoinGame', player: 'p5', name: 'x', kind: 'human' })).toMatch(/full/);
    const h = lobby(2);
    expect(expectReject(h, { type: 'JoinGame', player: 'p1', name: 'x', kind: 'human' })).toMatch(/already/);
    expect(expectReject(h, { type: 'JoinGame', player: 'p9', name: '   ', kind: 'human' })).toMatch(/name/);
  });
  it('only the host can start, and only with enough players', () => {
    const g = lobby(1);
    expect(expectReject(g, { type: 'StartGame', player: 'p1' })).toMatch(/at least/);
    // two players are enough, even in rooms created when the stored minimum was 3
    const two = lobby(2);
    run(two, { type: 'StartGame', player: 'p1' });
    expect(two.state.phase).toBe('setup');
    const h = lobby(3);
    expect(expectReject(h, { type: 'StartGame', player: 'p2' })).toMatch(/host/);
    run(h, { type: 'StartGame', player: 'p1' });
    expect(h.state.phase).toBe('setup');
  });
  it('host passes to the next human when the host leaves', () => {
    const g = lobby(3);
    run(g, { type: 'LeaveGame', player: 'p1' });
    expect(g.state.hostId).toBe('p2');
  });
  it('cannot join after the game started', () => {
    const g = started(3);
    expect(expectReject(g, { type: 'JoinGame', player: 'p9', name: 'late', kind: 'human' })).toMatch(/started/);
  });
});

describe('setup phase', () => {
  it('uses snake order', () => {
    const g = started(4);
    const order = g.state.players.map((p) => p.id);
    const placed: string[] = [];
    while (g.state.phase === 'setup') {
      const st = g.state.setup!;
      const who = st.order[st.index];
      const legal = legalCommands(g.state, who).commands;
      if (st.expect === 'settlement') placed.push(who);
      run(g, legal[0]);
    }
    expect(placed).toEqual([...order, ...[...order].reverse()]);
    expect(g.state.phase).toBe('playing');
    expect(g.state.turn!.player).toBe(order[0]);
    expect(g.state.turn!.step).toBe('roll');
  });

  it('gives resources only for the second settlement', () => {
    const g = started(3);
    const t = topo(g.state);
    const first = g.state.setup!.order[0];
    const v = legalCommands(g.state, first).commands.find((c) => c.type === 'BuildSettlement')!;
    if (v.type !== 'BuildSettlement') throw new Error();
    run(g, v);
    const hand = g.state.players.find((p) => p.id === first)!.hand;
    expect(Object.values(hand).reduce((a, b) => a + b, 0)).toBe(0);

    // play to the second round for the last player
    let guard = 0;
    while (g.state.phase === 'setup' && g.state.setup!.index < 3 && guard++ < 50) {
      const st = g.state.setup!;
      run(g, legalCommands(g.state, st.order[st.index]).commands[0]);
    }
    const st = g.state.setup!;
    expect(st.index).toBe(3);
    const who = st.order[st.index];
    const cmd = legalCommands(g.state, who).commands[0];
    if (cmd.type !== 'BuildSettlement') throw new Error('expected settlement');
    const expected: Record<string, number> = {};
    for (const h of t.vertexHexes[cmd.vertex]) {
      const tile = g.state.tiles.find((x) => x.id === h)!;
      if (tile.terrain !== 'desert') expected[tile.terrain] = (expected[tile.terrain] ?? 0) + 1;
    }
    run(g, cmd);
    const after = g.state.players.find((p) => p.id === who)!.hand;
    for (const r of ['wood', 'brick', 'sheep', 'wheat', 'ore'] as const) {
      expect(after[r]).toBe(expected[r] ?? 0);
    }
  });

  it('enforces distance rule, turn order and road adjacency', () => {
    const g = started(3);
    const [a, b] = g.state.setup!.order;
    const t = topo(g.state);
    const v = t.vertices[0];
    expect(expectReject(g, { type: 'BuildSettlement', player: b, vertex: v })).toMatch(/not your turn/);
    run(g, { type: 'BuildSettlement', player: a, vertex: v });
    const nb = t.vertexNeighbors[v][0];
    // road must be next, and must touch the new settlement
    expect(expectReject(g, { type: 'BuildSettlement', player: a, vertex: nb })).toMatch(/road/);
    const far = t.edges.find((e) => !t.edgeVertices[e].includes(v))!;
    expect(expectReject(g, { type: 'BuildRoad', player: a, edge: far })).toMatch(/touch/);
    run(g, { type: 'BuildRoad', player: a, edge: t.vertexEdges[v][0] });
    // next player may not build adjacent to the first settlement
    expect(expectReject(g, { type: 'BuildSettlement', player: b, vertex: nb })).toMatch(/too close/);
  });

  it('after setup every player has two settlements and two roads', () => {
    const g = afterSetup(4);
    const s: GameState = g.state;
    for (const p of s.players) {
      expect(Object.values(s.buildings).filter((x) => x.owner === p.id)).toHaveLength(2);
      expect(Object.values(s.roads).filter((o) => o === p.id)).toHaveLength(2);
      expect(p.pieces.road).toBe(13);
      expect(p.pieces.settlement).toBe(3);
    }
  });
});
