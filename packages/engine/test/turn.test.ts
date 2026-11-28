import { describe, expect, it } from 'vitest';
import {
  RESOURCES,
  legalCommands,
  topo,
  total,
  victimsAt,
  type GameState,
  type Resources,
} from '../src/index.ts';
import { afterSetup, current, edit, expectReject, give, placeBuilding, placeRoads, roll, run } from './helpers.ts';

const hands = (s: GameState) => Object.fromEntries(s.players.map((p) => [p.id, { ...p.hand }]));

/** Independent re-computation of production for a roll. */
function expectedGains(s: GameState, n: number): Record<string, Partial<Resources>> {
  const t = topo(s);
  const out: Record<string, Partial<Resources>> = {};
  for (const tile of s.tiles) {
    if (tile.number !== n || tile.terrain === 'desert' || tile.terrain === 'sea' || tile.terrain === 'fog' || tile.terrain === 'gold' || s.robber === tile.id) continue;
    for (const v of t.hexVertices[tile.id]) {
      const b = s.buildings[v];
      if (!b) continue;
      const o = (out[b.owner] ??= {});
      o[tile.terrain] = (o[tile.terrain] ?? 0) + (b.kind === 'city' ? 2 : 1);
    }
  }
  return out;
}

function numberWithProducer(s: GameState): number {
  const t = topo(s);
  for (const v of Object.keys(s.buildings)) {
    for (const h of t.vertexHexes[v]) {
      const tile = s.tiles.find((x) => x.id === h)!;
      if (tile.number && tile.number !== 7) return tile.number;
    }
  }
  throw new Error('no producer');
}

describe('dice and production', () => {
  it('pays out exactly what the rules say', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const g = afterSetup(4, seed);
      const n = numberWithProducer(g.state);
      const before = hands(g.state);
      const exp = expectedGains(g.state, n);
      const d1 = Math.min(6, Math.max(1, n - 6 > 0 ? 6 : n - 1));
      roll(g, d1, n - d1);
      for (const p of g.state.players) {
        for (const r of RESOURCES) {
          expect(p.hand[r]).toBe(before[p.id][r] + (exp[p.id]?.[r] ?? 0));
        }
      }
      expect(g.state.turn!.step).toBe('main');
    }
  });

  it('the robber blocks production, cities pay double', () => {
    const g = afterSetup(4, 3);
    const n = numberWithProducer(g.state);
    const tiles = g.state.tiles.filter((t) => t.number === n);
    edit(g, (s) => {
      s.robber = tiles[0].id;
    });
    const before = hands(g.state);
    const exp = expectedGains(g.state, n);
    const d1 = n > 6 ? 6 : n - 1;
    roll(g, d1, n - d1);
    for (const p of g.state.players) {
      for (const r of RESOURCES) expect(p.hand[r]).toBe(before[p.id][r] + (exp[p.id]?.[r] ?? 0));
    }
  });

  it('city produces two cards', () => {
    const g = afterSetup(3, 4);
    const t = topo(g.state);
    const id = current(g);
    const v = Object.keys(g.state.buildings).find((x) => g.state.buildings[x].owner === id)!;
    const tile = t.vertexHexes[v].map((h) => g.state.tiles.find((x) => x.id === h)!).find((x) => x.number && x.number !== 7)!;
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    placeBuilding(g, id, v, 'city');
    const before = hands(g.state);
    const exp = expectedGains(g.state, tile.number!);
    expect(exp[id]![tile.terrain as 'wood']).toBeGreaterThanOrEqual(2);
    const n = tile.number!;
    const d1 = n > 6 ? 6 : n - 1;
    roll(g, d1, n - d1);
    for (const r of RESOURCES) expect(g.state.players.find((p) => p.id === id)!.hand[r]).toBe(before[id][r] + (exp[id]?.[r] ?? 0));
  });

  it('bank shortage: a lone claimant gets what is left, several claimants get nothing', () => {
    const g = afterSetup(3, 5);
    const t = topo(g.state);
    const n = numberWithProducer(g.state);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    const exp = expectedGains(g.state, n);
    const claimants = Object.keys(exp);
    // find a resource that all claimants would receive
    const res = RESOURCES.filter((r) => claimants.some((c) => (exp[c][r] ?? 0) > 0));
    const r = res[0];
    const who = claimants.filter((c) => (exp[c][r] ?? 0) > 0);
    const owed = who.reduce((a, c) => a + (exp[c][r] ?? 0), 0);
    edit(g, (s) => {
      // leave exactly owed-1 in the bank and keep conservation by moving the rest to a hand
      const rest = s.bank[r] - (owed - 1);
      s.bank[r] -= rest;
      s.players[0].hand[r] += rest;
    });
    const before = hands(g.state);
    const d1 = n > 6 ? 6 : n - 1;
    roll(g, d1, n - d1);
    const got = who.map((c) => g.state.players.find((p) => p.id === c)!.hand[r] - before[c][r]);
    if (who.length === 1) expect(got[0]).toBe(owed - 1);
    else expect(got.every((x) => x === 0)).toBe(true);
    void t;
  });
});

describe('seven and the robber', () => {
  function victimScenario(seed: number) {
    const g = afterSetup(4, seed);
    const me = current(g);
    const t = topo(g.state);
    const other = g.state.players.find((p) => p.id !== me)!;
    const vertex = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === other.id)!;
    const hex = t.vertexHexes[vertex].find((h) => g.state.robber !== h)!;
    return { g, me, other, hex };
  }

  it('players with more than 7 cards must discard half, then the roller moves the robber', () => {
    const { g, me, other, hex } = victimScenario(7);
    give(g, other.id, { wood: 8 }); // 8 cards -> discard 4 (plus whatever they had)
    const owed = Math.floor(total(g.state.players.find((p) => p.id === other.id)!.hand) / 2);
    roll(g, 3, 4);
    expect(g.state.turn!.step).toBe('discard');
    expect(g.state.turn!.discards[other.id]).toBe(owed);
    expect(expectReject(g, { type: 'Discard', player: me, resources: { wood: 1 } })).toMatch(/not need/);
    expect(expectReject(g, { type: 'Discard', player: other.id, resources: { wood: 1 } })).toMatch(/exactly/);
    expect(expectReject(g, { type: 'MoveRobber', player: me, hex })).toMatch(/step/);
    const bankBefore = g.state.bank.wood;
    run(g, { type: 'Discard', player: other.id, resources: { wood: owed } });
    expect(g.state.bank.wood).toBe(bankBefore + owed);
    expect(g.state.turn!.step).toBe('robber');
    expect(legalCommands(g.state, me).commands.filter((c) => c.type === 'MoveRobber')).toHaveLength(18);
  });

  it('cannot discard cards you do not have', () => {
    const { g, other } = victimScenario(8);
    give(g, other.id, { wood: 8 });
    roll(g, 3, 4);
    const owed = g.state.turn!.discards[other.id];
    expect(expectReject(g, { type: 'Discard', player: other.id, resources: { ore: owed } })).toMatch(/do not have/);
  });

  it('robber must move, and stealing from the only victim is automatic', () => {
    const { g, me, other, hex } = victimScenario(9);
    give(g, other.id, { wood: 3 });
    roll(g, 3, 4);
    expect(g.state.turn!.step).toBe('robber');
    expect(expectReject(g, { type: 'MoveRobber', player: me, hex: g.state.robber! })).toMatch(/different/);
    const victims = victimsAt(g.state, hex, me);
    const myBefore = total(g.state.players.find((p) => p.id === me)!.hand);
    run(g, { type: 'MoveRobber', player: me, hex });
    expect(g.state.robber).toBe(hex);
    if (victims.length === 1) {
      expect(total(g.state.players.find((p) => p.id === me)!.hand)).toBe(myBefore + 1);
      expect(g.state.turn!.step).toBe('main');
    } else {
      expect(g.state.turn!.step).toBe(victims.length ? 'steal' : 'main');
    }
  });

  it('with several victims the roller picks one', () => {
    const g = afterSetup(4, 11);
    const me = current(g);
    const t = topo(g.state);
    // put buildings of two other players on one hex
    const others = g.state.players.filter((p) => p.id !== me).slice(0, 2);
    const hex = g.state.tiles.find((x) => x.terrain !== 'desert')!.id;
    const verts = t.hexVertices[hex];
    edit(g, (s) => {
      s.buildings = {};
      s.buildings[verts[0]] = { owner: others[0].id, kind: 'settlement' };
      s.buildings[verts[2]] = { owner: others[1].id, kind: 'settlement' };
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    give(g, others[0].id, { wood: 1 });
    give(g, others[1].id, { ore: 1 });
    roll(g, 3, 4);
    run(g, { type: 'MoveRobber', player: me, hex });
    expect(g.state.turn!.step).toBe('steal');
    expect(expectReject(g, { type: 'StealFrom', player: me, victim: me })).toMatch(/cannot steal/);
    const before = total(g.state.players.find((p) => p.id === others[1].id)!.hand);
    run(g, { type: 'StealFrom', player: me, victim: others[1].id });
    expect(total(g.state.players.find((p) => p.id === others[1].id)!.hand)).toBe(before - 1);
    expect(g.state.turn!.step).toBe('main');
  });
});

describe('building', () => {
  it('requires resources and connection, and pays the bank', () => {
    const g = afterSetup(3, 21);
    const me = current(g);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    roll(g, 1, 1);
    const p = () => g.state.players.find((x) => x.id === me)!;
    const edges = legalCommands(g.state, me).commands.filter((c) => c.type === 'BuildRoad');
    expect(edges).toHaveLength(0); // nothing affordable yet
    const t = topo(g.state);
    const mineEdge = Object.keys(g.state.roads).find((e) => g.state.roads[e] === me)!;
    const [a, b] = t.edgeVertices[mineEdge];
    const candidate = [...t.vertexEdges[a], ...t.vertexEdges[b]].find((e) => !g.state.roads[e])!;
    expect(expectReject(g, { type: 'BuildRoad', player: me, edge: candidate })).toMatch(/not enough/);
    give(g, me, { wood: 1, brick: 1 });
    const bankBrick = g.state.bank.brick;
    run(g, { type: 'BuildRoad', player: me, edge: candidate });
    expect(g.state.roads[candidate]).toBe(me);
    expect(g.state.bank.brick).toBe(bankBrick + 1);
    expect(p().pieces.road).toBe(12);
    const far = t.edges.find((e) => !g.state.roads[e] && !t.edgeVertices[e].some((v) => t.vertexEdges[v].some((x) => g.state.roads[x] === me)))!;
    give(g, me, { wood: 1, brick: 1 });
    expect(expectReject(g, { type: 'BuildRoad', player: me, edge: far })).toMatch(/connect/);
  });

  it('settlements need a road and distance; cities upgrade settlements', () => {
    const g = afterSetup(3, 22);
    const me = current(g);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    roll(g, 1, 1);
    give(g, me, { wood: 5, brick: 5, sheep: 5, wheat: 5, ore: 5 });
    const t = topo(g.state);
    const own = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === me)!;
    const nb = t.vertexNeighbors[own][0];
    expect(expectReject(g, { type: 'BuildSettlement', player: me, vertex: nb })).toMatch(/too close/);
    expect(expectReject(g, { type: 'BuildSettlement', player: me, vertex: own })).toMatch(/occupied/);
    run(g, { type: 'BuildCity', player: me, vertex: own });
    expect(g.state.buildings[own].kind).toBe('city');
    const p = g.state.players.find((x) => x.id === me)!;
    expect(p.pieces.city).toBe(3);
    expect(p.pieces.settlement).toBe(4);
    expect(expectReject(g, { type: 'BuildCity', player: me, vertex: own })).toMatch(/settlement/);
  });

  it('cannot act out of turn or out of step', () => {
    const g = afterSetup(3, 23);
    const me = current(g);
    const other = g.state.players.find((p) => p.id !== me)!.id;
    expect(expectReject(g, { type: 'RollDice', player: other })).toMatch(/not your turn/);
    expect(expectReject(g, { type: 'EndTurn', player: me })).toMatch(/step/);
    expect(expectReject(g, { type: 'BuyDevCard', player: me })).toMatch(/step/);
  });

  it('end turn passes to the next player in order and resets per-turn state', () => {
    const g = afterSetup(3, 24);
    const first = current(g);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    roll(g, 1, 1);
    run(g, { type: 'EndTurn', player: first });
    const order = g.state.players.map((p) => p.id);
    expect(current(g)).toBe(order[(order.indexOf(first) + 1) % order.length]);
    expect(g.state.turn!.step).toBe('roll');
    expect(g.state.turn!.number).toBe(2);
  });

  it('road pieces run out', () => {
    const g = afterSetup(3, 25);
    const me = current(g);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
      s.players.find((p) => p.id === me)!.pieces.road = 0;
    });
    roll(g, 1, 1);
    give(g, me, { wood: 1, brick: 1 });
    expect(legalCommands(g.state, me).commands.filter((c) => c.type === 'BuildRoad')).toHaveLength(0);
  });
});

void placeRoads;
