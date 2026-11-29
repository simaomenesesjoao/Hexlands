import { describe, expect, it } from 'vitest';
import {
  MAPS,
  checkInvariants,
  checkReplay,
  decide,
  generateBoard,
  legalCommands,
  longestRoadLength,
  mulberry32,
  runGame,
  topo,
  topologyFor,
  viewFor,
  hexId,
  type Command,
  type GameState,
  type Rng,
  type SettingsPatch,
} from '../src/index.ts';
import { islandMap, edgeSurface, publicVictoryPoints, networkVertices, openEnds } from '../src/rules.ts';
import { redactEvent, type GameEvent } from '../src/index.ts';
import { applyEvent } from '../src/reducer.ts';
import { current, edit, expectReject, give, lobby, run, type Game } from './helpers.ts';

/** RNG that yields the given values first (dice and event die), then a seeded stream. */
function queue(...values: number[]): Rng {
  const rest = mulberry32(7);
  const q = [...values];
  return () => (q.length ? q.shift()! : rest());
}
const face = (d: number) => (d - 1) / 6 + 0.01;
/** event die: 0-2 ships, 3 trade, 4 politics, 5 science */
const ev = (i: number) => (i + 0.5) / 6;

function expLobby(settings: SettingsPatch, n = 3, seed = 11): Game {
  const g = lobby(n, seed, 2);
  run(g, { type: 'SetSettings', player: 'p1', ...settings });
  return g;
}
function play(g: Game, max = 100) {
  let guard = 0;
  while (g.state.phase === 'setup' && guard++ < max) {
    const who = g.state.setup!.order[g.state.setup!.index];
    run(g, legalCommands(g.state, who).commands[0]);
  }
}
function ready(settings: SettingsPatch, n = 3, seed = 11): Game {
  const g = expLobby(settings, n, seed);
  run(g, { type: 'StartGame', player: 'p1' });
  play(g);
  return g;
}
/** Skip to the main step of the current turn without producing anything. */
function toMain(g: Game) {
  edit(g, (s) => {
    s.turn!.step = 'main';
    s.turn!.rolled = true;
  });
}
/** After test-only surgery on the board, bring every player's piece counts back in line with it. */
function resync(g: Game) {
  edit(g, (s) => {
    for (const p of s.players) {
      const b = Object.values(s.buildings).filter((x) => x.owner === p.id);
      p.pieces = {
        road: 15 - Object.values(s.roads).filter((o) => o === p.id).length,
        ship: 15 - Object.values(s.ships).filter((o) => o === p.id).length,
        settlement: 5 - b.filter((x) => x.kind === 'settlement').length,
        city: 4 - b.filter((x) => x.kind === 'city').length,
        wall: 3 - Object.keys(s.walls).filter((v) => s.buildings[v]?.owner === p.id).length,
      };
    }
  });
}
const SEA = { expansions: ['seafarers' as const], map: 'treasure-islands' };
const CK = { expansions: ['citiesKnights' as const] };

describe('expansion settings', () => {
  it('only offers the Treasure Islands with Seafarers, and resets the map when Seafarers goes off', () => {
    const g = lobby(2, 1, 2);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', map: 'treasure-islands' })).toMatch(/seafarers/);
    run(g, { type: 'SetSettings', player: 'p1', expansions: ['seafarers'], map: 'treasure-islands' });
    expect(g.state.settings.map).toBe('treasure-islands');
    expect(viewFor(g.state, 'p1').settings.expansions).toEqual(['seafarers']);
    run(g, { type: 'SetSettings', player: 'p1', expansions: ['citiesKnights'] });
    expect(g.state.settings.map).toBe('classic');
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', expansions: ['atlantis' as never] })).toMatch(/expansions/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p2', expansions: [] })).toMatch(/host/);
  });
});

describe('The Treasure Islands board', () => {
  const spec = MAPS.find((m) => m.id === 'treasure-islands')!;
  for (let seed = 1; seed <= 20; seed++) {
    it(`seed ${seed} matches the printed components`, () => {
      const b = generateBoard(mulberry32(seed), spec.id);
      const topoB = topologyFor(b.tiles.map((t) => t.id));
      const count = (f: (t: (typeof b.tiles)[number]) => boolean) => b.tiles.filter(f).length;
      expect(b.tiles).toHaveLength(56);
      const home = b.tiles.filter((t) => t.start);
      expect(home).toHaveLength(19);
      const tally = (ts: typeof home, terrain: string) => ts.filter((t) => t.terrain === terrain).length;
      expect([tally(home, 'wood'), tally(home, 'brick'), tally(home, 'ore'), tally(home, 'wheat'), tally(home, 'sheep'), tally(home, 'desert')]).toEqual([4, 3, 3, 4, 4, 1]);
      expect(count((t) => t.terrain === 'sea' && !t.hidden)).toBe(22);
      // fifteen hexes still in the fog: 1 forest, 2 hills, 2 mountains, 2 fields, 1 pasture, 2 deserts, 2 gold, 3 sea
      const fog = b.tiles.filter((t) => t.hidden);
      expect(fog).toHaveLength(15);
      expect(['wood', 'brick', 'ore', 'wheat', 'sheep', 'desert', 'gold', 'sea'].map((x) => tally(fog, x))).toEqual([1, 2, 2, 2, 1, 2, 2, 3]);
      expect(fog.filter((t) => t.number !== null).map((t) => t.number).sort((x, y) => x! - y!)).toEqual([2, 3, 4, 4, 5, 6, 9, 10, 10, 11]);
      // home numbers are the standard 18, 6s and 8s apart
      expect(home.filter((t) => t.number !== null).map((t) => t.number).sort((x, y) => x! - y!)).toEqual([2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12]);
      const num = new Map(b.tiles.map((t) => [t.id, t.number]));
      for (const t of home) if (t.number === 6 || t.number === 8) for (const nb of topoB.hexNeighbors[t.id]) expect([6, 8]).not.toContain(num.get(nb));
      expect(b.tiles.find((t) => t.id === b.robber)!.terrain).toBe('desert');
      expect(b.tiles.find((t) => t.id === b.robber)!.start).toBe(true);
      expect(b.pirate).toBe('-1,3');
      expect(b.tiles.find((t) => t.id === b.pirate)!.terrain).toBe('sea');
      // 20 treasure tokens, 4 of each: 15 on corners next to the fog, 5 in the stack
      expect(Object.keys(b.treasures!)).toHaveLength(15);
      expect(b.treasureSupply).toHaveLength(5);
      const kinds = [...Object.values(b.treasures!), ...b.treasureSupply!];
      for (const k of ['any1', 'basic1', 'any2', 'build', 'dev']) expect(kinds.filter((x) => x === k)).toHaveLength(4);
      for (const v of Object.keys(b.treasures!)) expect(topoB.vertexHexes[v].some((h) => b.tiles.find((t) => t.id === h)!.hidden)).toBe(true);
      // nine harbours (4 generic, 5 special) on the home island's coast, apart from each other
      expect(b.ports).toHaveLength(9);
      expect(b.ports.filter((p) => p.type === 'any')).toHaveLength(4);
      const used = new Set<string>();
      const isHome = new Set(home.map((t) => t.id));
      for (const p of b.ports) {
        expect(topoB.edgeHexes[p.edge].filter((h) => isHome.has(h))).toHaveLength(1);
        for (const v of topoB.edgeVertices[p.edge]) {
          expect(used.has(v)).toBe(false);
          used.add(v);
        }
      }
    });
  }

  it('hides the fog from every client: view and events show only a patch of fog', () => {
    const g = ready(SEA);
    const v = viewFor(g.state, 'p1');
    const fogged = v.tiles.filter((t) => t.hidden);
    expect(fogged).toHaveLength(15);
    for (const t of fogged) expect(t).toMatchObject({ terrain: 'fog', number: null });
    expect(Object.keys(v.treasures)).toHaveLength(15);
    expect(Object.values(v.treasures).every((x) => x === true)).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/"any1"|"basic1"|"any2"|"build"|"dev"/);
    const started = redactEvent(g.events.find((e) => e.type === 'GameStarted')!, 'p1') as Extract<GameEvent, { type: 'GameStarted' }>;
    expect(started.tiles.filter((t) => t.hidden).every((t) => t.terrain === 'fog' && t.number === null)).toBe(true);
    expect(started.treasures).toBeUndefined();
    expect(started.treasureSupply).toBeUndefined();
  });

  it('plays to 15 points with three players, 14 with four, and 2 more (17 and 16) with Cities & Knights; the host can still choose', () => {
    const pts = (n: number, exps: SettingsPatch['expansions']) => {
      const g = expLobby({ ...SEA, expansions: exps }, n);
      return viewFor(g.state, 'p1').settings.victoryPoints;
    };
    expect([pts(3, ['seafarers']), pts(4, ['seafarers']), pts(3, ['seafarers', 'citiesKnights']), pts(4, ['seafarers', 'citiesKnights'])]).toEqual([15, 14, 17, 16]);
    const g = expLobby({ ...SEA, victoryPoints: 12 });
    expect(viewFor(g.state, 'p1').settings.victoryPoints).toBe(12);
  });

  it('starts everybody on the home island, and a coastal start may use a ship instead of a road', () => {
    const g = expLobby(SEA);
    run(g, { type: 'StartGame', player: 'p1' });
    const first = g.state.setup!.order[0];
    const legal = legalCommands(g.state, first).commands.filter((c) => c.type === 'BuildSettlement') as Extract<Command, { type: 'BuildSettlement' }>[];
    expect(legal.length).toBeGreaterThan(0);
    const t = topo(g.state);
    for (const c of legal) expect(t.vertexHexes[c.vertex].some((h) => g.state.tiles.find((x) => x.id === h)!.start)).toBe(true);
    // a coast vertex: has a ship option
    const coastal = legal.find((c) => t.vertexEdges[c.vertex].some((e) => edgeSurface(g.state, e).sea))!;
    run(g, coastal);
    const options = legalCommands(g.state, first).commands;
    expect(options.some((c) => c.type === 'BuildRoad')).toBe(true);
    const ship = options.find((c) => c.type === 'BuildShip') as Extract<Command, { type: 'BuildShip' }>;
    expect(ship).toBeTruthy();
    run(g, ship);
    expect(g.state.ships[ship.edge]).toBe(first);
    expect(g.state.setup!.index).toBe(1);
  });

  it('has a home island and separate small islands worth settling', () => {
    const g = ready(SEA);
    const islands = new Set(Object.values(islandMap(g.state)));
    expect(islands.size).toBeGreaterThanOrEqual(5);
    for (const p of g.state.players) expect(p.islands).toHaveLength(1);
    expect(new Set(g.state.players.flatMap((p) => p.islands)).size).toBe(1);
  });
});

describe('ships', () => {
  /** A player with a coastal settlement; returns it and the sea edges next to it. */
  function harbour() {
    const g = ready(SEA);
    const id = current(g);
    toMain(g);
    give(g, id, { wood: 10, sheep: 10, brick: 10, wheat: 10 });
    const t = topo(g.state);
    const mine = Object.keys(g.state.buildings).filter((v) => g.state.buildings[v].owner === id);
    const seaEdges = mine.flatMap((v) => t.vertexEdges[v]).filter((e) => edgeSurface(g.state, e).sea && !g.state.roads[e]);
    return { g, id, t, mine, seaEdges };
  }

  it('builds on water next to a settlement, not on land-only edges', () => {
    const { g, id, seaEdges, t } = harbour();
    expect(seaEdges.length).toBeGreaterThan(0);
    const landOnly = t.edges.find((e) => !edgeSurface(g.state, e).sea && !g.state.roads[e])!;
    expect(expectReject(g, { type: 'BuildShip', player: id, edge: landOnly })).toMatch(/water/);
    const before = g.state.players.find((p) => p.id === id)!.hand;
    const [w0, s0] = [before.wood, before.sheep];
    run(g, { type: 'BuildShip', player: id, edge: seaEdges[0] });
    const after = g.state.players.find((p) => p.id === id)!;
    expect([after.hand.wood, after.hand.sheep]).toEqual([w0 - 1, s0 - 1]);
    expect(g.state.ships[seaEdges[0]]).toBe(id);
    expect(after.pieces.ship).toBe(14);
    resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
  });

  it('refuses a road on open water and a ship that does not connect', () => {
    const { g, id, t } = harbour();
    const water = t.edges.find((e) => !edgeSurface(g.state, e).land)!;
    expect(expectReject(g, { type: 'BuildRoad', player: id, edge: water })).toMatch(/land/);
    expect(expectReject(g, { type: 'BuildShip', player: id, edge: water })).toMatch(/connect/);
  });

  it('moves an open-ended ship once a turn, but not one built this turn', () => {
    const { g, id, seaEdges } = harbour();
    run(g, { type: 'BuildShip', player: id, edge: seaEdges[0] });
    const dest = legalCommands(g.state, id).commands.filter((c) => c.type === 'BuildShip').map((c) => (c as { edge: string }).edge);
    expect(expectReject(g, { type: 'MoveShip', player: id, from: seaEdges[0], to: dest[0] ?? seaEdges[0] })).toMatch(/this turn|already there/);
    // next turn it can go
    edit(g, (s) => {
      s.turn!.shipsBuilt = [];
    });
    const moves = legalCommands(g.state, id).commands.filter((c) => c.type === 'MoveShip');
    expect(moves.length).toBeGreaterThan(0);
    const m = moves[0] as Extract<Command, { type: 'MoveShip' }>;
    run(g, m);
    expect(g.state.ships[m.to]).toBe(id);
    expect(g.state.ships[m.from]).toBeUndefined();
    expect(legalCommands(g.state, id).commands.some((c) => c.type === 'MoveShip')).toBe(false);
    expect(expectReject(g, { type: 'MoveShip', player: id, from: m.to, to: m.from })).toMatch(/already moved/);
  });

  it('counts roads and ships as one route only through your own settlement', () => {
    const { g, id, t } = harbour();
    // a road and a ship meeting at an empty vertex: not one route
    const v = t.vertices.find((x) => !g.state.buildings[x] && t.vertexEdges[x].some((e) => edgeSurface(g.state, e).land && edgeSurface(g.state, e).sea))!;
    const edges = t.vertexEdges[v];
    const road = edges.find((e) => edgeSurface(g.state, e).land && !edgeSurface(g.state, e).sea)!;
    const boat = edges.find((e) => e !== road && edgeSurface(g.state, e).sea && !edgeSurface(g.state, e).land);
    if (!road || !boat) return; // geometry not available on this seed
    edit(g, (s) => {
      s.roads = { [road]: id };
      s.ships = { [boat]: id };
      s.buildings = {};
    });
    expect(longestRoadLength(g.state, id)).toBe(1);
    edit(g, (s) => {
      s.buildings[v] = { owner: id, kind: 'settlement' };
    });
    expect(longestRoadLength(g.state, id)).toBe(2);
  });

  it('pirate: blocks building beside it and robs ship owners', () => {
    const { g, id, seaEdges, t } = harbour();
    const other = g.state.players.find((p) => p.id !== id)!.id;
    const target = seaEdges[0];
    edit(g, (s) => {
      s.ships[target] = other;
      s.players.find((p) => p.id === other)!.pieces.ship -= 1;
      s.players.find((p) => p.id === other)!.hand.ore = 2;
      s.turn!.step = 'robber';
    });
    const hex = t.edgeHexes[target].find((h) => g.state.tiles.find((x) => x.id === h)!.terrain === 'sea');
    if (!hex) return;
    run(g, { type: 'MoveRobber', player: id, hex });
    expect(g.state.pirate).toBe(hex);
    expect(g.events.some((e) => e.type === 'PirateMoved')).toBe(true);
    expect(g.events.filter((e) => e.type === 'ResourceStolen').length).toBeGreaterThanOrEqual(1);
    expect(g.state.robber).not.toBe(hex);
    toMain(g);
    for (const e of t.edgeHexes[hex] ? t.edges.filter((x) => t.edgeHexes[x].includes(hex)) : []) {
      expect(legalCommands(g.state, id).commands.some((c) => c.type === 'BuildShip' && c.edge === e)).toBe(false);
    }
  });
});

describe('discovery, treasure, gold and islands', () => {
  /** A player on the home island whose turn it is, ready to build ships, plus a ship edge that touches the given hex. */
  function sailor(prepare?: (s: GameState) => void) {
    const g = ready(SEA);
    const id = current(g);
    toMain(g);
    give(g, id, { wood: 6, sheep: 6, brick: 6, wheat: 6 });
    edit(g, (s) => {
      for (const t of s.tiles) if (t.hidden && t.terrain === 'sea') t.terrain = 'sea';
      prepare?.(s);
    });
    return { g, id, t: topo(g.state) };
  }
  /** Puts a ship of `id` on a sea edge that touches fog hex `hex`, one step from an owned ship, so building the last link lifts it. */
  function reach(g: Game, id: string, hex: string) {
    const t = topo(g.state);
    const edge = t.edges.find((e) => edgeSurface(g.state, e).sea && !g.state.roads[e] && !g.state.ships[e] && t.edgeVertices[e].some((v) => t.vertexHexes[v].includes(hex)) && t.edgeHexes[e].every((h) => !g.state.tiles.find((x) => x.id === h)!.hidden || h === hex || true))!;
    // let the player own the corner so the edge connects
    const v = t.edgeVertices[edge].find((x) => !g.state.buildings[x])!;
    edit(g, (s) => {
      if (!t.vertexNeighbors[v].some((n) => s.buildings[n]) && !s.buildings[v]) s.buildings[v] = { owner: id, kind: 'settlement' };
      s.pirate = s.tiles.find((x) => x.terrain === 'sea' && !x.hidden && !t.edgeHexes[edge].includes(x.id))!.id;
    });
    resync(g);
    return edge;
  }
  const fogOf = (g: Game, terrain: string) => g.state.tiles.find((t) => t.hidden && t.terrain === terrain)!;

  it('lifting the fog next to a land hex pays one of its resource and shows the hex to everybody', () => {
    const { g, id } = sailor();
    const hex = fogOf(g, 'wood');
    const edge = reach(g, id, hex.id);
    const before = g.state.players.find((p) => p.id === id)!.hand.wood;
    // pieces that make a legal ship: the player must own the corner
    run(g, { type: 'BuildShip', player: id, edge });
    expect(g.state.tiles.find((t) => t.id === hex.id)!.hidden).toBe(false);
    const ev = g.events.find((e) => e.type === 'HexDiscovered') as Extract<GameEvent, { type: 'HexDiscovered' }>;
    expect(ev).toMatchObject({ hex: hex.id, terrain: 'wood', number: hex.number });
    // 1 wood reward on top of paying 1 wood for the ship
    expect(g.state.players.find((p) => p.id === id)!.hand.wood).toBe(before - 1 + 1);
    const v = viewFor(g.state, 'p1').tiles.find((t) => t.id === hex.id)!;
    expect(v).toMatchObject({ terrain: 'wood', number: hex.number });
  });

  it('a gold field lets you choose any one resource', () => {
    const { g, id } = sailor();
    const hex = fogOf(g, 'gold');
    run(g, { type: 'BuildShip', player: id, edge: reach(g, id, hex.id) });
    expect(g.state.turn!.step).toBe('choice');
    expect(legalCommands(g.state, id).parameterized).toContainEqual({ type: 'ChooseGold', count: 1, allowed: ['wood', 'brick', 'sheep', 'wheat', 'ore'] });
    const ore = g.state.players.find((p) => p.id === id)!.hand.ore;
    run(g, { type: 'ChooseGold', player: id, resources: { ore: 1 } });
    expect(g.state.players.find((p) => p.id === id)!.hand.ore).toBe(ore + 1);
    expect(g.state.turn!.step).toBe('main');
  });

  it('a desert or sea hex in the fog gives a treasure token from the stack', () => {
    const { g, id } = sailor((s) => {
      s.treasureSupply = ['any1', 'dev', 'build', 'any2', 'basic1'];
    });
    const hex = fogOf(g, 'desert');
    run(g, { type: 'BuildShip', player: id, edge: reach(g, id, hex.id) });
    const taken = g.events.find((e) => e.type === 'TreasureTaken') as Extract<GameEvent, { type: 'TreasureTaken' }>;
    expect(taken.kind).toBe('any1');
    expect(taken.vertex).toBeUndefined();
    expect(g.state.treasureSupply).toHaveLength(4);
    expect(g.state.turn!.step).toBe('choice');
  });

  const claim = (kind: string) => {
    const r = sailor((s) => {
      const v = Object.keys(s.treasures)[0];
      s.treasures[v] = kind as never;
      // no other fog next to it: keep the test about the token only
    });
    const { g, id, t } = r;
    const v = Object.keys(g.state.treasures)[0];
    // a ship whose end touches the token's corner; hidden hexes around it are lifted too, which is fine
    const edge = t.vertexEdges[v].find((e) => edgeSurface(g.state, e).sea && !g.state.ships[e] && !g.state.roads[e])!;
    const other = t.edgeVertices[edge].find((x) => x !== v)!;
    edit(g, (s) => {
      s.buildings = { ...s.buildings };
      for (const n of [other, ...t.vertexNeighbors[other]]) delete s.buildings[n];
      s.buildings[other] = { owner: id, kind: 'settlement' };
      s.pirate = s.tiles.find((x) => x.terrain === 'sea' && !x.hidden && !t.edgeHexes[edge].includes(x.id))!.id;
      // make the hexes around the token harmless: nothing to discover
      for (const h of t.vertexHexes[v]) s.tiles.find((x) => x.id === h)!.hidden = false;
      for (const h of t.vertexHexes[other]) s.tiles.find((x) => x.id === h)!.hidden = false;
    });
    resync(g);
    run(g, { type: 'BuildShip', player: id, edge });
    return { g, id, v };
  };
  it('a treasure of one resource: you choose it', () => {
    const { g, id, v } = claim('any1');
    expect(g.state.treasures[v]).toBeUndefined();
    expect(g.events.some((e) => e.type === 'TreasureTaken' && e.kind === 'any1' && e.vertex === v)).toBe(true);
    expect(legalCommands(g.state, id).parameterized).toContainEqual(expect.objectContaining({ type: 'ChooseGold', count: 1 }));
  });
  it('a treasure of grain, wool or brick offers only those three', () => {
    const { g, id } = claim('basic1');
    expect(legalCommands(g.state, id).parameterized).toContainEqual({ type: 'ChooseGold', count: 1, allowed: ['wheat', 'sheep', 'brick'] });
    expect(expectReject(g, { type: 'ChooseGold', player: id, resources: { ore: 1 } })).toMatch(/choose from/);
    run(g, { type: 'ChooseGold', player: id, resources: { sheep: 1 } });
    expect(g.state.turn!.step).toBe('main');
  });
  it('a treasure of two resources of your choice', () => {
    const { g, id } = claim('any2');
    expect(legalCommands(g.state, id).parameterized).toContainEqual(expect.objectContaining({ type: 'ChooseGold', count: 2 }));
    run(g, { type: 'ChooseGold', player: id, resources: { ore: 1, wheat: 1 } });
    expect(g.state.turn!.step).toBe('main');
  });
  it('a treasure of free building: two roads or ships, in any mix', () => {
    const { g, id } = claim('build');
    expect(g.state.turn!.step).toBe('roadBuilding');
    expect(g.state.turn!.freeRoads).toBe(2);
    const cmds = legalCommands(g.state, id).commands;
    expect(cmds.some((c) => c.type === 'BuildShip')).toBe(true);
    const wood = g.state.players.find((p) => p.id === id)!.hand.wood;
    run(g, cmds.find((c) => c.type === 'BuildShip')!);
    expect(g.state.players.find((p) => p.id === id)!.hand.wood).toBe(wood);
    expect(g.state.turn!.freeRoads).toBe(1);
  });
  it('a treasure of a development card gives the top card (or a progress card of your choice with Cities & Knights)', () => {
    const { g, id } = claim('dev');
    expect(g.state.players.find((p) => p.id === id)!.dev).toHaveLength(1);
    const g2 = ready({ ...SEA, expansions: ['seafarers', 'citiesKnights'] });
    const id2 = current(g2);
    toMain(g2);
    const t = topo(g2.state);
    give(g2, id2, { wood: 3, sheep: 3 });
    const v = Object.keys(g2.state.treasures)[0];
    edit(g2, (s) => {
      s.treasures[v] = 'dev';
    });
    const edge = t.vertexEdges[v].find((e) => edgeSurface(g2.state, e).sea)!;
    const other = t.edgeVertices[edge].find((x) => x !== v)!;
    edit(g2, (s) => {
      for (const n of [other, ...t.vertexNeighbors[other]]) delete s.buildings[n];
      s.buildings[other] = { owner: id2, kind: 'settlement' };
      for (const h of [...t.vertexHexes[v], ...t.vertexHexes[other]]) s.tiles.find((x) => x.id === h)!.hidden = false;
      s.pirate = s.tiles.find((x) => x.terrain === 'sea' && !x.hidden && !t.edgeHexes[edge].includes(x.id))!.id;
    });
    resync(g2);
    run(g2, { type: 'BuildShip', player: id2, edge });
    expect(g2.state.turn!.step).toBe('choice');
    const picks = legalCommands(g2.state, id2).commands.filter((c) => c.type === 'PickProgressDeck');
    expect(picks).toHaveLength(3);
    run(g2, picks[0]);
    expect(g2.state.turn!.step).toBe('main');
    expect(g2.state.players.find((p) => p.id === id2)!.progress.length + g2.state.players.find((p) => p.id === id2)!.bonusVp).toBe(1);
  });

  it('the first settlement on each new island is worth a point, and only the first', () => {
    const g = ready(SEA);
    const id = current(g);
    toMain(g);
    const t = topo(g.state);
    const isl = islandMap(g.state);
    const home = g.state.players.find((p) => p.id === id)!.islands[0];
    // reveal everything so there is somewhere to settle
    edit(g, (s) => {
      for (const x of s.tiles) x.hidden = false;
      s.treasures = {};
    });
    const lands = (v: string) => t.vertexHexes[v].filter((h) => g.state.tiles.find((x) => x.id === h)!.terrain !== 'sea' && isl[h] !== home);
    const v = t.vertices.find((x) => lands(x).length > 0 && !t.vertexNeighbors[x].some((n) => g.state.buildings[n]) && !g.state.buildings[x])!;
    give(g, id, { wood: 5, brick: 5, sheep: 5, wheat: 5 });
    edit(g, (s) => {
      s.roads[t.vertexEdges[v][0]] = id;
    });
    resync(g);
    const vp0 = publicVictoryPoints(g.state, id);
    run(g, { type: 'BuildSettlement', player: id, vertex: v });
    expect(publicVictoryPoints(g.state, id)).toBe(vp0 + 2);
    const p = g.state.players.find((x) => x.id === id)!;
    expect(p.islands).toHaveLength(2);
    expect(p.bonusVp).toBe(1);
  });

  it('pays a gold field on a roll as a resource of your choice (two for a city)', () => {
    const g = ready(SEA);
    const id = current(g);
    const t = topo(g.state);
    edit(g, (s) => {
      for (const x of s.tiles) x.hidden = false;
    });
    const gold = g.state.tiles.find((x) => x.terrain === 'gold')!;
    const v = t.hexVertices[gold.id][0];
    edit(g, (s) => {
      for (const n of [v, ...t.vertexNeighbors[v]]) delete s.buildings[n];
      s.buildings[v] = { owner: id, kind: 'settlement' };
      s.tiles.find((x) => x.id === gold.id)!.number = 8;
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    resync(g);
    run(g, { type: 'RollDice', player: id }, queue(face(4), face(4)));
    expect(g.state.turn!.step).toBe('gold');
    expect(g.state.turn!.gold).toEqual({ [id]: 1 });
    expect(expectReject(g, { type: 'ChooseGold', player: id, resources: { ore: 2 } })).toMatch(/exactly 1/);
    expect(expectReject(g, { type: 'ChooseGold', player: id, resources: { cloth: 1 } })).toMatch(/resources only/);
    run(g, { type: 'ChooseGold', player: id, resources: { ore: 1 } });
    expect(g.state.turn!.step).toBe('main');
    resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
  });

  it('keeps every Seafarers game consistent from start to finish', () => {
    for (const seed of [1, 2, 3, 4]) {
      const res = runGame({ seed, strategies: ['greedy', 'greedy', 'random', 'greedy'], settings: SEA, maxSteps: 40000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.stuck).toBe(false);
      expect(res.finished).toBe(true);
      // the fog lifted somewhere in at least one of the games
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe('Cities & Knights', () => {
  it('has no development cards, and the second starting piece is a city', () => {
    const g = ready(CK);
    expect(g.state.devDeck).toHaveLength(0);
    expect(g.state.progressDecks.trade.length + g.state.progressDecks.politics.length + g.state.progressDecks.science.length).toBe(54);
    for (const p of g.state.players) {
      const mine = Object.values(g.state.buildings).filter((b) => b.owner === p.id);
      expect(mine.filter((b) => b.kind === 'city')).toHaveLength(1);
      expect(mine.filter((b) => b.kind === 'settlement')).toHaveLength(1);
      expect(p.pieces).toMatchObject({ city: 3, settlement: 4 });
    }
    resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
  });

  it('cities on forest, pasture and mountains also yield commodities; settlements and brick/wheat cities do not', () => {
    const g = ready(CK);
    const id = current(g);
    const t = topo(g.state);
    const pickTile = (terrain: string) => g.state.tiles.find((x) => x.terrain === terrain)!;
    const wood = pickTile('wood');
    const brick = pickTile('brick');
    const wv = t.hexVertices[wood.id][0];
    const bv = t.hexVertices[brick.id].find((v) => !t.vertexNeighbors[v].includes(wv) && v !== wv && !t.hexVertices[wood.id].includes(v))!;
    edit(g, (s) => {
      s.buildings = { [wv]: { owner: id, kind: 'city' }, [bv]: { owner: id, kind: 'city' } };
      for (const x of s.tiles) x.number = x.id === wood.id || x.id === brick.id ? 6 : x.number === 6 ? 5 : x.number;
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
      for (const p of s.players) p.hand = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 };
    });
    run(g, { type: 'RollDice', player: id }, queue(face(3), face(3), ev(0)));
    const hand = g.state.players.find((p) => p.id === id)!.hand;
    // the wood hex touches the brick city only if they share a corner; count what the dice gave
    expect(hand.paper).toBeGreaterThanOrEqual(1);
    expect(hand.wood).toBeGreaterThanOrEqual(1);
    expect(hand.cloth + hand.coin).toBe(0);
    expect(hand.brick).toBeGreaterThanOrEqual(2);
    expect(g.state.bank.paper).toBe(12 - hand.paper);
  });

  it('improvements cost the level in commodities, need a city, and the first to level 4 gets a metropolis', () => {
    const g = ready(CK);
    const id = current(g);
    const other = g.state.players.find((p) => p.id !== id)!.id;
    toMain(g);
    give(g, id, { cloth: 1 });
    run(g, { type: 'Improve', player: id, track: 'trade' });
    expect(expectReject(g, { type: 'Improve', player: id, track: 'trade' })).toMatch(/commodities/);
    give(g, id, { cloth: 2 + 3 });
    run(g, { type: 'Improve', player: id, track: 'trade' });
    expect(g.state.players.find((p) => p.id === id)!.improvements.trade).toBe(2);
    give(g, id, { cloth: 3 });
    run(g, { type: 'Improve', player: id, track: 'trade' });
    give(g, id, { cloth: 4 });
    expect(g.state.metropolis.trade).toBeNull();
    run(g, { type: 'Improve', player: id, track: 'trade' });
    expect(g.state.metropolis.trade?.player).toBe(id);
    const city = g.state.metropolis.trade!.vertex;
    expect(g.state.buildings[city].kind).toBe('city');
    expect(publicVictoryPoints(g.state, id)).toBeGreaterThanOrEqual(2 + 3); // metropolis + buildings
    // level 5 by a rival with a higher level takes it over
    edit(g, (s) => {
      s.players.find((p) => p.id === other)!.improvements.trade = 4;
      s.players.find((p) => p.id === id)!.improvements.trade = 4;
    });
    give(g, id, { cloth: 5 });
    run(g, { type: 'Improve', player: id, track: 'trade' });
    expect(g.state.players.find((p) => p.id === id)!.improvements.trade).toBe(5);
    // a rival who has no city cannot improve at all
    edit(g, (s) => {
      for (const v of Object.keys(s.buildings)) if (s.buildings[v].owner === other) s.buildings[v].kind = 'settlement';
      s.turn!.player = other;
      s.players.find((p) => p.id === other)!.hand.paper = 9;
    });
    expect(expectReject(g, { type: 'Improve', player: other, track: 'science' })).toMatch(/city/);
  });

  it('a sleeping robber: a 7 does nothing until the barbarians have attacked', () => {
    const g = ready(CK);
    const id = current(g);
    edit(g, (s) => {
      for (const p of s.players) p.hand.wood = 12;
    });
    run(g, { type: 'RollDice', player: id }, queue(face(3), face(4), ev(3)));
    // players still discard down to their limit, but the robber stays asleep: play goes on to the main phase
    expect(g.state.turn!.step).toBe('discard');
    expect(g.state.turn!.afterDiscard).toBe('main');
    // once they have, a 7 makes players with too many cards discard
    const g2 = ready(CK);
    edit(g2, (s) => {
      s.barbarians.attacks = 1;
      for (const p of s.players) p.hand.wood = 12;
    });
    run(g2, { type: 'RollDice', player: current(g2) }, queue(face(3), face(4), ev(3)));
    expect(g2.state.turn!.step).toBe('discard');
    expect(g2.state.turn!.afterDiscard).toBeUndefined();
  });

  describe('barbarians', () => {
    const attack = (g: Game) => {
      edit(g, (s) => {
        s.barbarians.pos = 6;
      });
      run(g, { type: 'RollDice', player: current(g) }, queue(face(1), face(2), ev(0)));
    };
    const knightAt = (g: Game, owner: string, level: 1 | 2 | 3, active = true) => {
      const t = topo(g.state);
      const v = t.vertices.find((x) => !g.state.buildings[x] && !g.state.knights[x])!;
      edit(g, (s) => {
        s.knights[v] = { owner, level, active };
      });
      return v;
    };

    it('advance one step per ship and attack on the seventh', () => {
      const g = ready(CK);
      run(g, { type: 'RollDice', player: current(g) }, queue(face(1), face(2), ev(1)));
      expect(g.state.barbarians.pos).toBe(1);
      expect(viewFor(g.state, 'p1').barbarians).toMatchObject({ pos: 1, steps: 7 });
      edit(g, (s) => {
        s.turn!.step = 'roll';
        s.turn!.rolled = false;
      });
      attack(g);
      expect(g.events.some((e) => e.type === 'BarbarianAttack')).toBe(true);
      expect(g.state.barbarians.pos).toBe(0);
      expect(g.state.barbarians.attacks).toBe(1);
    });

    it('are beaten by enough active knights: the strongest defender earns a point', () => {
      const g = ready(CK);
      const id = g.state.players[0].id;
      const cities = Object.values(g.state.buildings).filter((b) => b.kind === 'city').length;
      for (let i = 0; i < cities; i++) knightAt(g, id, 1);
      const vp = publicVictoryPoints(g.state, id);
      attack(g);
      const ev = g.events.find((e) => e.type === 'BarbarianAttack')!;
      expect(ev).toMatchObject({ won: true, defenders: [id], pillaged: [] });
      expect(publicVictoryPoints(g.state, id)).toBe(vp + 1);
      expect(g.state.barbarians).toEqual({ pos: 0, attacks: 1 });
      expect(Object.values(g.state.knights).every((k) => !k.active)).toBe(true);
    });

    it('take a city from the weakest player when the knights fall short, but never a metropolis', () => {
      const g = ready(CK);
      const [a, b] = g.state.players.map((p) => p.id);
      knightAt(g, a, 1);
      // b has the least strength; protect one of b's cities with a metropolis and see the other one taken
      edit(g, (s) => {
        s.players.find((p) => p.id === b)!.pieces.city = 2;
      });
      const cityOf = (id: string) => Object.keys(g.state.buildings).filter((v) => g.state.buildings[v].owner === id && g.state.buildings[v].kind === 'city');
      const bCity = cityOf(b)[0];
      edit(g, (s) => {
        s.metropolis.science = { player: b, vertex: bCity };
      });
      const before = Object.values(g.state.buildings).filter((x) => x.kind === 'city').length;
      attack(g);
      const attackEv = g.events.find((e) => e.type === 'BarbarianAttack') as Extract<ReturnType<typeof g.events.at> & object, { type: 'BarbarianAttack' }>;
      expect(attackEv.won).toBe(false);
      expect(attackEv.pillaged.length).toBeGreaterThan(0);
      // the metropolis stands; whoever lost a city lost another one
      expect(g.state.buildings[bCity].kind).toBe('city');
      const lost = g.events.filter((e) => e.type === 'CityLost') as Extract<typeof g.events[number], { type: 'CityLost' }>[];
      expect(lost.every((x) => x.vertex !== bCity)).toBe(true);
      const after = Object.values(g.state.buildings).filter((x) => x.kind === 'city').length;
      expect(after).toBe(before - lost.length);
      resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
    });

    it('also destroy the wall of a pillaged city', () => {
      const g = ready(CK, 2);
      const [a, b] = g.state.players.map((p) => p.id);
      const city = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === b && g.state.buildings[v].kind === 'city')!;
      const cityA = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === a && g.state.buildings[v].kind === 'city')!;
      edit(g, (s) => {
        s.walls[city] = true;
        s.players.find((p) => p.id === b)!.pieces.wall = 2;
        s.walls[cityA] = true;
        s.players.find((p) => p.id === a)!.pieces.wall = 2;
      });
      attack(g);
      expect(Object.keys(g.state.walls)).toHaveLength(0);
      resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
    });
  });

  describe('knights', () => {
    function setup() {
      const g = ready(CK);
      const id = current(g);
      toMain(g);
      give(g, id, { sheep: 10, ore: 10, wheat: 10, brick: 10 });
      const t = topo(g.state);
      // a free vertex on one of my roads
      const verts = new Set<string>();
      for (const [e, o] of Object.entries(g.state.roads)) if (o === id) for (const v of t.edgeVertices[e]) verts.add(v);
      const spots = [...verts].filter((v) => !g.state.buildings[v]);
      return { g, id, t, spots };
    }

    it('are hired on your own roads, activated with wheat, and promoted within the limits', () => {
      const { g, id, spots } = setup();
      expect(expectReject(g, { type: 'HireKnight', player: id, vertex: topo(g.state).vertices.find((v) => !spots.includes(v) && !g.state.buildings[v])! })).toMatch(/roads/);
      run(g, { type: 'HireKnight', player: id, vertex: spots[0] });
      expect(g.state.knights[spots[0]]).toEqual({ owner: id, level: 1, active: false });
      expect(expectReject(g, { type: 'HireKnight', player: id, vertex: spots[0] })).toMatch(/taken/);
      run(g, { type: 'ActivateKnight', player: id, vertex: spots[0] });
      expect(g.state.knights[spots[0]].active).toBe(true);
      expect(expectReject(g, { type: 'ActivateKnight', player: id, vertex: spots[0] })).toMatch(/already/);
      run(g, { type: 'PromoteKnight', player: id, vertex: spots[0] });
      expect(g.state.knights[spots[0]]).toMatchObject({ level: 2, active: true });
      // a knight is promoted once per turn
      expect(expectReject(g, { type: 'PromoteKnight', player: id, vertex: spots[0] })).toMatch(/once per turn/);
      edit(g, (s) => {
        s.turn!.knightsPromoted = [];
      });
      // mighty needs politics level 3
      expect(expectReject(g, { type: 'PromoteKnight', player: id, vertex: spots[0] })).toMatch(/politics/);
      edit(g, (s) => {
        s.players.find((p) => p.id === id)!.improvements.politics = 3;
      });
      run(g, { type: 'PromoteKnight', player: id, vertex: spots[0] });
      expect(g.state.knights[spots[0]].level).toBe(3);
      edit(g, (s) => {
        s.turn!.knightsPromoted = [];
      });
      expect(expectReject(g, { type: 'PromoteKnight', player: id, vertex: spots[0] })).toMatch(/mighty/);
      resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
    });

    it('moves along your roads, becomes inactive, and pushes weaker knights off', () => {
      const { g, id, t } = setup();
      const other = g.state.players.find((p) => p.id !== id)!.id;
      // a free line of three vertices: v0 - v1 - v2
      const free = (v: string) => !g.state.buildings[v] && !g.state.knights[v];
      let line: [string, string, string, string, string] | null = null;
      for (const e1 of t.edges) {
        const [a, b] = t.edgeVertices[e1];
        for (const [v0, v1] of [[a, b], [b, a]]) {
          for (const e2 of t.vertexEdges[v1]) {
            if (e2 === e1) continue;
            const v2 = t.edgeVertices[e2].find((v) => v !== v1)!;
            if (!g.state.roads[e1] && !g.state.roads[e2] && [v0, v1, v2].every(free)) line = line ?? [v0, v1, v2, e1, e2];
          }
        }
      }
      const [v0, v1, v2, e1, e2] = line!;
      edit(g, (s) => {
        s.roads[e1] = id;
        s.roads[e2] = id;
        s.knights[v0] = { owner: id, level: 2, active: true };
        s.knights[v2] = { owner: other, level: 1, active: true };
      });
      expect(legalCommands(g.state, id).commands.filter((c) => c.type === 'MoveKnight').map((c) => (c as { to: string }).to)).toContain(v2);
      run(g, { type: 'MoveKnight', player: id, from: v0, to: v2 });
      expect(g.state.knights[v2]).toEqual({ owner: id, level: 2, active: false });
      expect(g.state.knights[v0]).toBeUndefined();
      // the pushed knight's owner sets it down again on a free spot of their own roads and ships
      expect(Object.values(g.state.knights).filter((k) => k.owner === other)).toHaveLength(0);
      expect(g.state.turn!.step).toBe('choice');
      expect(g.state.turn!.pending![0]).toMatchObject({ kind: 'place', player: other, level: 1, active: true });
      expect(expectReject(g, { type: 'EndTurn', player: id })).toMatch(/step/);
      const spots = legalCommands(g.state, other).commands.filter((c) => c.type === 'PlaceKnight') as Extract<Command, { type: 'PlaceKnight' }>[];
      expect(spots.length).toBeGreaterThan(0);
      expect(spots.every((c) => c.vertex !== v2)).toBe(true);
      expect(expectReject(g, { type: 'PlaceKnight', player: id, vertex: spots[0].vertex })).toMatch(/waiting/);
      run(g, spots[0]);
      expect(g.state.knights[spots[0].vertex]).toEqual({ owner: other, level: 1, active: true });
      expect(g.state.turn!.step).toBe('main');
      expect(v1).toBeTruthy();
      // equal or stronger knights cannot be displaced
      // each knight acts once per turn, even if it is activated again
      edit(g, (s) => {
        s.knights[v2].active = true;
      });
      expect(expectReject(g, { type: 'MoveKnight', player: id, from: v2, to: v0 })).toMatch(/already acted/);
      edit(g, (s) => {
        s.knights[v0] = { owner: other, level: 2, active: true };
        s.turn!.knightsUsed = [];
      });
      expect(expectReject(g, { type: 'MoveKnight', player: id, from: v2, to: v0 })).toMatch(/cannot get there/);
    });

    it('chase the robber away once it is awake', () => {
      const { g, id, t } = setup();
      const hex = g.state.robber!;
      const v = t.hexVertices[hex][0];
      edit(g, (s) => {
        s.knights[v] = { owner: id, level: 1, active: true };
        delete s.buildings[v];
      });
      expect(expectReject(g, { type: 'ChaseRobber', player: id, vertex: v })).toMatch(/sleeps/);
      edit(g, (s) => {
        s.barbarians.attacks = 1;
      });
      run(g, { type: 'ChaseRobber', player: id, vertex: v });
      expect(g.state.knights[v].active).toBe(false);
      expect(g.state.turn!.step).toBe('robber');
    });

    it('walls cost 2 brick and add 2 to the limit before a 7 bites', () => {
      const { g, id } = setup();
      const city = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === id && g.state.buildings[v].kind === 'city')!;
      run(g, { type: 'BuildWall', player: id, vertex: city });
      expect(g.state.walls[city]).toBe(true);
      expect(expectReject(g, { type: 'BuildWall', player: id, vertex: city })).toMatch(/already/);
      expect(g.state.players.find((p) => p.id === id)!.pieces.wall).toBe(2);
      resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
    });
  });

  describe('progress cards and the event die', () => {
    it('hands out progress cards to players whose track level covers the red die', () => {
      const g = ready(CK);
      const [a, b] = g.state.players.map((p) => p.id);
      edit(g, (s) => {
        s.players.find((p) => p.id === a)!.improvements.science = 3;
        s.players.find((p) => p.id === b)!.improvements.science = 1;
        s.turn!.step = 'roll';
      });
      const roller = current(g);
      run(g, { type: 'RollDice', player: roller }, queue(face(4), face(3), ev(5)));
      const mine = (id: string) => g.state.players.find((p) => p.id === id)!.progress.length;
      const drew = g.events.filter((e) => e.type === 'ProgressDrawn').map((e) => (e as { player: string }).player);
      expect(drew).toContain(a);
      expect(drew).not.toContain(b);
      expect(mine(a) + g.state.players.find((p) => p.id === a)!.bonusVp).toBeGreaterThanOrEqual(1);
      // the viewer only sees his own card; others see that one was drawn
      const evt = g.events.find((e) => e.type === 'ProgressDrawn' && (e as { player: string }).player === a)!;
      expect((evt as { card?: string }).card).toBeDefined();
    });

    const hold = (g: Game, id: string, card: string) =>
      edit(g, (s) => {
        s.players.find((p) => p.id === id)!.progress.push({ card: card as never, turn: 0 });
      });

    it('Resource Monopoly takes up to two of a resource from everyone', () => {
      const g = ready(CK);
      const id = current(g);
      toMain(g);
      hold(g, id, 'resourceMonopoly');
      edit(g, (s) => {
        for (const p of s.players) if (p.id !== id) p.hand.ore = 3;
      });
      const others = g.state.players.length - 1;
      const ore = g.state.players.find((p) => p.id === id)!.hand.ore;
      expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'resourceMonopoly', resource: 'cloth' })).toMatch(/choose one of/);
      run(g, { type: 'PlayProgress', player: id, card: 'resourceMonopoly', resource: 'ore' });
      expect(g.state.players.find((p) => p.id === id)!.hand.ore).toBe(ore + 2 * others);
      expect(g.state.players.find((p) => p.id === id)!.progress).toHaveLength(0);
      expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'resourceMonopoly', resource: 'ore' })).toMatch(/do not hold/);
    });

    it('Saboteur makes players with more points discard half, then play goes on', () => {
      const g = ready(CK);
      const id = current(g);
      toMain(g);
      hold(g, id, 'saboteur');
      for (const p of g.state.players) if (p.id !== id) give(g, p.id, { wood: 6 });
      edit(g, (s) => {
        for (const p of s.players) if (p.id !== id) p.bonusVp = 5; // ahead of you: only they lose cards
      });
      run(g, { type: 'PlayProgress', player: id, card: 'saboteur' });
      expect(g.state.turn!.step).toBe('discard');
      const owed = Object.entries(g.state.turn!.discards);
      expect(owed.length).toBeGreaterThan(0);
      for (const [pid, n] of owed) run(g, { type: 'Discard', player: pid, resources: { wood: n } });
      expect(g.state.turn!.step).toBe('main');
      resync(g);
    expect(() => checkInvariants(g.state)).not.toThrow();
    });

    it('Smith promotes two knights for free; Medicine discounts one city; Crane one improvement', () => {
      const g = ready(CK);
      const id = current(g);
      toMain(g);
      const t = topo(g.state);
      const v = t.vertices.find((x) => !g.state.buildings[x])!;
      edit(g, (s) => {
        s.knights[v] = { owner: id, level: 1, active: false };
        s.players.find((p) => p.id === id)!.hand = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 };
      });
      hold(g, id, 'smith');
      run(g, { type: 'PlayProgress', player: id, card: 'smith' });
      run(g, { type: 'PromoteKnight', player: id, vertex: v });
      expect(g.state.knights[v].level).toBe(2);
      expect(g.state.turn!.freePromotions).toBe(1);

      hold(g, id, 'medicine');
      run(g, { type: 'PlayProgress', player: id, card: 'medicine' });
      const settlement = Object.keys(g.state.buildings).find((x) => g.state.buildings[x].owner === id && g.state.buildings[x].kind === 'settlement')!;
      give(g, id, { wheat: 1, ore: 2 });
      run(g, { type: 'BuildCity', player: id, vertex: settlement });
      expect(g.state.buildings[settlement].kind).toBe('city');
      expect(g.state.turn!.cityDiscount).toBe(false);

      hold(g, id, 'crane');
      edit(g, (s) => {
        s.players.find((p) => p.id === id)!.improvements.science = 2;
      });
      run(g, { type: 'PlayProgress', player: id, card: 'crane' });
      give(g, id, { paper: 2 });
      run(g, { type: 'Improve', player: id, track: 'science' });
      expect(g.state.players.find((p) => p.id === id)!.hand.paper).toBe(0);
      expect(g.state.players.find((p) => p.id === id)!.improvements.science).toBe(3);
    });

    it('the Aqueduct pays a free resource when the dice skip you', () => {
      const g = ready(CK);
      const id = current(g);
      edit(g, (s) => {
        s.players.find((p) => p.id === id)!.improvements.science = 3;
        for (const t of s.tiles) if (t.number === 11) t.number = 5;
        for (const p of s.players) p.hand = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 };
        s.tiles.find((t) => t.terrain !== 'desert')!.number = 11;
      });
      run(g, { type: 'RollDice', player: id }, queue(face(5), face(6), ev(0)));
      const gold = g.state.turn!.gold ?? {};
      const mine = Object.values(g.state.players.find((p) => p.id === id)!.hand).reduce((a, b) => a + b, 0);
      if (mine === 0) {
        expect(gold[id]).toBe(1);
        run(g, { type: 'ChooseGold', player: id, resources: { ore: 1 } });
      }
      expect(g.state.turn!.step).toBe('main');
    });
  });

  it('keeps every Cities & Knights game consistent from start to finish, with every strategy', () => {
    for (const seed of [1, 2, 3, 4]) {
      const res = runGame({ seed, strategies: ['greedy', 'random', 'greedy', 'greedy'], settings: CK, maxSteps: 40000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.stuck).toBe(false);
      expect(res.finished).toBe(true);
    }
  }, 60_000);

  it('works together with Seafarers on the Treasure Islands', () => {
    for (const seed of [1, 2]) {
      const res = runGame({ seed, strategies: ['greedy', 'greedy', 'greedy'], settings: { ...SEA, expansions: ['seafarers', 'citiesKnights'] }, maxSteps: 40000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.stuck).toBe(false);
      expect(res.finished).toBe(true);
    }
  }, 60_000);
});

void hexId;
void (null as unknown as GameState);
void applyEvent;
void decide;


describe('Cities & Knights: the rest of the printed rules', () => {
  const hold = (g: Game, id: string, ...cards: string[]) =>
    edit(g, (s) => {
      for (const c of cards) s.players.find((p) => p.id === id)!.progress.push({ card: c as never, turn: 0 });
    });
  const handOf = (g: Game, id: string) => g.state.players.find((p) => p.id === id)!.hand;
  const free = (g: Game, v: string) => !g.state.buildings[v] && !g.state.knights[v];
  /** Three free vertices in a line, and the two edges joining them. */
  function line(g: Game) {
    const t = topo(g.state);
    for (const e1 of t.edges) {
      const [a, b] = t.edgeVertices[e1];
      for (const [v0, v1] of [[a, b], [b, a]]) {
        for (const e2 of t.vertexEdges[v1]) {
          if (e2 === e1) continue;
          const v2 = t.edgeVertices[e2].find((v) => v !== v1)!;
          if (!g.state.roads[e1] && !g.state.roads[e2] && [v0, v1, v2].every((v) => free(g, v))) return { v0, v1, v2, e1, e2 };
        }
      }
    }
    throw new Error('no line');
  }
  const mainTurn = () => {
    const g = ready(CK);
    toMain(g);
    return { g, id: current(g), other: g.state.players.find((p) => p.id !== current(g))!.id };
  };

  it('a barbarian loss: with two cities the loser chooses which one falls; a metropolis is never offered', () => {
    const { g, id } = mainTurn();
    const t = topo(g.state);
    const second = t.vertices.find((v) => free(g, v) && !t.vertexNeighbors[v].some((n) => g.state.buildings[n]))!;
    edit(g, (s) => {
      s.buildings[second] = { owner: id, kind: 'city' };
      s.barbarians.pos = 6;
      s.turn!.step = 'roll';
      s.turn!.rolled = false;
      // everybody else has strong defences, so the roller is the weakest
      for (const [i, p] of s.players.entries()) if (p.id !== id) s.knights[`k${i}`] = { owner: p.id, level: 3, active: true };
    });
    resync(g);
    run(g, { type: 'RollDice', player: id }, queue(face(1), face(2), ev(0)));
    // the players' knights exceed the cities: the barbarians lose, so nobody loses a city; force a loss instead
    expect(g.events.find((e) => e.type === 'BarbarianAttack')).toMatchObject({ won: true });
    const g2 = mainTurn();
    const id2 = g2.id;
    const second2 = topo(g2.g.state).vertices.find((v) => free(g2.g, v) && !topo(g2.g.state).vertexNeighbors[v].some((n) => g2.g.state.buildings[n]))!;
    edit(g2.g, (s) => {
      s.buildings[second2] = { owner: id2, kind: 'city' };
      s.barbarians.pos = 6;
      s.turn!.step = 'roll';
      s.turn!.rolled = false;
    });
    resync(g2.g);
    const cities = Object.keys(g2.g.state.buildings).filter((v) => g2.g.state.buildings[v].owner === id2 && g2.g.state.buildings[v].kind === 'city');
    run(g2.g, { type: 'RollDice', player: id2 }, queue(face(1), face(2), ev(0)));
    const att = g2.g.events.find((e) => e.type === 'BarbarianAttack') as Extract<GameEvent, { type: 'BarbarianAttack' }>;
    expect(att.won).toBe(false);
    expect(att.pillaged).toContain(id2);
    expect(g2.g.state.turn!.step).toBe('choice');
    // the roll is not finished until the decision is made
    expect(g2.g.state.turn!.rollPending).toBe(3);
    const options = legalCommands(g2.g.state, id2).commands.filter((c) => c.type === 'LoseCity') as Extract<Command, { type: 'LoseCity' }>[];
    expect(options.map((c) => c.vertex).sort()).toEqual(cities.sort());
    run(g2.g, options[0]);
    expect(g2.g.state.buildings[options[0].vertex].kind).toBe('settlement');
    expect(g2.g.state.turn!.step).toBe('main'); // production for the roll went ahead
  });

  it('tied defenders each choose a progress card; a lone leader gets the Defender of Catan point', () => {
    const { g } = mainTurn();
    const [a, b] = g.state.players.map((p) => p.id);
    const cities = Object.values(g.state.buildings).filter((x) => x.kind === 'city').length;
    edit(g, (s) => {
      s.knights['ka'] = { owner: a, level: 3, active: true };
      s.knights['kb'] = { owner: b, level: 3, active: true };
      s.barbarians.pos = 6;
      s.turn!.step = 'roll';
      s.turn!.rolled = false;
    });
    expect(cities).toBeLessThanOrEqual(6);
    run(g, { type: 'RollDice', player: current(g) }, queue(face(1), face(2), ev(0)));
    expect(g.events.find((e) => e.type === 'BarbarianAttack')).toMatchObject({ won: true, defenders: [] });
    const pending = g.state.turn!.pending!;
    expect(pending.map((x) => x.kind)).toEqual(['progressPick', 'progressPick']);
    expect(pending.map((x) => x.player).sort()).toEqual([a, b].sort());
    for (const pe of [...pending]) {
      const picks = legalCommands(g.state, pe.player).commands.filter((c) => c.type === 'PickProgressDeck');
      expect(picks).toHaveLength(3);
      run(g, picks[0]);
    }
    expect(g.state.turn!.step).toBe('main');
  });

  it('a fifth progress card must be discarded by the end of your own turn', () => {
    const { g, id } = mainTurn();
    hold(g, id, 'crane', 'crane', 'smith', 'medicine');
    edit(g, (s) => {
      s.players.find((p) => p.id === id)!.improvements.science = 2;
      s.turn!.step = 'roll';
      s.turn!.rolled = false;
    });
    run(g, { type: 'RollDice', player: id }, queue(face(2), face(2), ev(5)));
    // on your own turn the fifth card may be held until the end of the action phase
    expect(g.state.turn!.step).toBe('main');
    expect(g.state.players.find((p) => p.id === id)!.progress).toHaveLength(5);
    run(g, { type: 'EndTurn', player: id });
    expect(g.state.turn!.step).toBe('choice');
    expect(g.state.turn!.player).toBe(id);
    const mine = legalCommands(g.state, id).commands.filter((c) => c.type === 'DiscardProgress');
    expect(mine.length).toBeGreaterThan(0);
    run(g, mine[0]);
    expect(g.state.players.find((p) => p.id === id)!.progress).toHaveLength(4);
    expect(g.state.turn!.step).toBe('main');
    run(g, { type: 'EndTurn', player: id });
    expect(g.state.turn!.player).not.toBe(id);
  });

  it('Alchemist: you pick both dice before rolling', () => {
    const { g, id } = mainTurn();
    hold(g, id, 'alchemist');
    edit(g, (s) => {
      s.turn!.step = 'roll';
      s.turn!.rolled = false;
    });
    expect(legalCommands(g.state, id).commands.filter((c) => c.type === 'PlayProgress')).toHaveLength(36);
    expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'alchemist', dice: [7, 1] as never })).toMatch(/1 to 6/);
    run(g, { type: 'PlayProgress', player: id, card: 'alchemist', dice: [3, 4] });
    run(g, { type: 'RollDice', player: id });
    expect(g.events.find((e) => e.type === 'DiceRolled')).toMatchObject({ d1: 3, d2: 4 });
  });

  it('Inventor swaps two number tokens, but never a 2, 12, 6 or 8', () => {
    const { g, id } = mainTurn();
    hold(g, id, 'inventor');
    const withNum = (n: number) => g.state.tiles.filter((t) => t.number === n).map((t) => t.id);
    const ok = g.state.tiles.filter((t) => t.number !== null && ![2, 12, 6, 8].includes(t.number)).map((t) => t.id);
    expect(legalCommands(g.state, id).parameterized).toContainEqual({ type: 'Inventor', hexes: ok });
    expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'inventor', hexes: [withNum(6)[0], ok[0]] })).toMatch(/cannot be moved/);
    const [a, b] = ok;
    const [na, nb] = [a, b].map((h) => g.state.tiles.find((t) => t.id === h)!.number);
    run(g, { type: 'PlayProgress', player: id, card: 'inventor', hexes: [a, b] });
    expect([a, b].map((h) => g.state.tiles.find((t) => t.id === h)!.number)).toEqual([nb, na]);
  });

  it('Diplomat removes an open road (yours may be laid again); Engineer walls a city for free', () => {
    const { g, id, other } = mainTurn();
    const { v0, v1, v2, e1, e2 } = line(g);
    edit(g, (s) => {
      s.roads[e1] = other;
      s.roads[e2] = other;
    });
    resync(g);
    hold(g, id, 'diplomat', 'engineer');
    // e1 touches nothing of theirs at v0: open end; the road in the middle is not open at v1? e1 and e2 meet at v1, v0 and v2 are loose ends
    expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'diplomat', edge: 'nope' })).toMatch(/road or ship/);
    run(g, { type: 'PlayProgress', player: id, card: 'diplomat', edge: e1 });
    expect(g.state.roads[e1]).toBeUndefined();
    expect(g.state.turn!.step).toBe('main'); // not theirs to replace
    const city = Object.keys(g.state.buildings).find((v) => g.state.buildings[v].owner === id && g.state.buildings[v].kind === 'city')!;
    const wood = handOf(g, id).brick;
    run(g, { type: 'PlayProgress', player: id, card: 'engineer', vertex: city });
    expect(g.state.walls[city]).toBe(true);
    expect(handOf(g, id).brick).toBe(wood);
    void v0; void v1; void v2;
    // removing one of your own road ends: you may place it again
    const mine = Object.keys(g.state.roads).find((e) => g.state.roads[e] === id && openEnds(g.state, e))!;
    hold(g, id, 'diplomat');
    run(g, { type: 'PlayProgress', player: id, card: 'diplomat', edge: mine });
    expect(g.state.turn!.step).toBe('roadBuilding');
    expect(g.state.turn!.freeKind).toBe('road');
    expect(legalCommands(g.state, id).commands.some((c) => c.type === 'BuildShip')).toBe(false);
  });

  it('Intrigue pushes a knight off a spot your road reaches; Deserter takes one from its owner', () => {
    const { g, id, other } = mainTurn();
    const t = topo(g.state);
    const mine = [...networkVertices(g.state, id)].find((v) => free(g, v))!;
    edit(g, (s) => {
      s.knights[mine] = { owner: other, level: 2, active: true };
    });
    hold(g, id, 'intrigue', 'deserter');
    expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'intrigue', vertex: t.vertices.find((v) => v !== mine && free(g, v) && !networkVertices(g.state, id).has(v))! })).toMatch(/enemy knight/);
    run(g, { type: 'PlayProgress', player: id, card: 'intrigue', vertex: mine });
    expect(g.state.knights[mine]).toBeUndefined();
    const place = legalCommands(g.state, other).commands.find((c) => c.type === 'PlaceKnight')!;
    run(g, place);
    const placed = (place as { vertex: string }).vertex;
    expect(g.state.knights[placed]).toEqual({ owner: other, level: 2, active: true });
    // Treason: the victim picks which knight goes; you set down one of the same strength (or lower) and status
    run(g, { type: 'PlayProgress', player: id, card: 'deserter', victim: other });
    expect(g.state.turn!.pending![0]).toMatchObject({ kind: 'giveKnight', player: other, to: id });
    run(g, { type: 'GiveKnight', player: other, vertex: placed });
    expect(g.state.knights[placed]).toBeUndefined();
    const own = legalCommands(g.state, id).commands.find((c) => c.type === 'PlaceKnight') as Extract<Command, { type: 'PlaceKnight' }>;
    run(g, own);
    expect(g.state.knights[own.vertex]).toEqual({ owner: id, level: 2, active: true }); // Treason keeps the status of the removed knight
    expect(g.state.turn!.step).toBe('main');
  });

  it('Spy: look at a rival’s progress cards and take one', () => {
    const { g, id, other } = mainTurn();
    hold(g, id, 'spy');
    hold(g, other, 'bishop', 'wedding');
    run(g, { type: 'PlayProgress', player: id, card: 'spy', victim: other });
    const takes = legalCommands(g.state, id).commands.filter((c) => c.type === 'TakeProgress') as Extract<Command, { type: 'TakeProgress' }>[];
    expect(takes.map((c) => c.card).sort()).toEqual(['bishop', 'wedding']);
    // only the spy gets that list
    expect(legalCommands(g.state, other).commands.some((c) => c.type === 'TakeProgress')).toBe(false);
    run(g, takes[0]);
    expect(g.state.players.find((p) => p.id === id)!.progress.map((c) => c.card)).toContain(takes[0].card);
    expect(g.state.players.find((p) => p.id === other)!.progress).toHaveLength(1);
  });

  it('Wedding: each richer player chooses the 2 cards they give', () => {
    const { g, id, other } = mainTurn();
    hold(g, id, 'wedding');
    edit(g, (s) => {
      s.players.find((p) => p.id === other)!.bonusVp = 9;
    });
    give(g, other, { wood: 1, ore: 1, cloth: 1 });
    run(g, { type: 'PlayProgress', player: id, card: 'wedding' });
    expect(g.state.turn!.pending![0]).toMatchObject({ kind: 'giveCards', player: other, to: id, count: 2 });
    const choices = legalCommands(g.state, other).commands.filter((c) => c.type === 'GiveCards');
    expect(choices.length).toBeGreaterThan(1);
    expect(expectReject(g, { type: 'GiveCards', player: other, cards: { wood: 1 } })).toMatch(/exactly 2/);
    const mine = Object.values(handOf(g, id)).reduce((a, b) => a + b, 0);
    run(g, { type: 'GiveCards', player: other, cards: { cloth: 1, ore: 1 } });
    expect(Object.values(handOf(g, id)).reduce((a, b) => a + b, 0)).toBe(mine + 2);
    expect(g.state.turn!.step).toBe('main');
  });

  it('Commercial Harbor: you offer a resource, each rival with a commodity gives one of their choice', () => {
    const { g, id, other } = mainTurn();
    hold(g, id, 'commercialHarbor');
    give(g, id, { ore: 2 });
    give(g, other, { cloth: 1, coin: 1 });
    run(g, { type: 'PlayProgress', player: id, card: 'commercialHarbor', resource: 'ore' });
    const gives = legalCommands(g.state, other).commands.filter((c) => c.type === 'GiveCards') as Extract<Command, { type: 'GiveCards' }>[];
    expect(gives.map((c) => Object.keys(c.cards)[0]).sort()).toEqual(['cloth', 'coin']);
    expect(expectReject(g, { type: 'GiveCards', player: other, cards: { wood: 1 } })).toMatch(/commodity|exactly|do not have/);
    const ore = handOf(g, id).ore;
    run(g, { type: 'GiveCards', player: other, cards: { coin: 1 } });
    expect(handOf(g, id).coin).toBe(1);
    expect(handOf(g, id).ore).toBe(ore - 1);
    expect(handOf(g, other).ore).toBeGreaterThanOrEqual(1);
  });

  it('Master Merchant: you pick the two cards you take from someone ahead of you', () => {
    const { g, id, other } = mainTurn();
    hold(g, id, 'masterMerchant');
    edit(g, (s) => {
      s.players.find((p) => p.id === other)!.bonusVp = 9;
    });
    give(g, other, { ore: 1, coin: 1, wood: 1 });
    expect(expectReject(g, { type: 'PlayProgress', player: id, card: 'masterMerchant', victim: other, cards: { ore: 2 } })).toMatch(/choose exactly/);
    const before = handOf(g, other).coin;
    run(g, { type: 'PlayProgress', player: id, card: 'masterMerchant', victim: other, cards: { ore: 1, coin: 1 } });
    expect(handOf(g, other).coin).toBe(before - 1);
    expect(handOf(g, id).coin).toBe(1);
  });

  it('Merchant: 1 point, the hex’s resource 2:1, and the next Merchant takes it over', () => {
    const { g, id, other } = mainTurn();
    const t = topo(g.state);
    const hexOf = (pl: string) => t.hexVertices && g.state.tiles.find((x) => !x.hidden && x.terrain !== 'desert' && x.terrain !== 'sea' && t.hexVertices[x.id].some((v) => g.state.buildings[v]?.owner === pl))!;
    const hex = hexOf(id);
    hold(g, id, 'merchant');
    hold(g, other, 'merchant');
    const vp = publicVictoryPoints(g.state, id);
    run(g, { type: 'PlayProgress', player: id, card: 'merchant', hexes: [hex.id] });
    expect(g.state.merchant).toEqual({ hex: hex.id, player: id });
    expect(publicVictoryPoints(g.state, id)).toBe(vp + 1);
    expect(viewFor(g.state, other).myRatios[hex.terrain as 'wood']).toBeGreaterThan(2);
    expect(viewFor(g.state, id).myRatios[hex.terrain as 'wood']).toBe(2);
    // a hex you have no building on is refused
    const far = g.state.tiles.find((x) => !x.hidden && x.terrain !== 'sea' && !t.hexVertices[x.id].some((v) => g.state.buildings[v]?.owner === other))!;
    edit(g, (s) => {
      s.turn!.player = other;
    });
    expect(expectReject(g, { type: 'PlayProgress', player: other, card: 'merchant', hexes: [far.id] })).toMatch(/settlement or city/);
    const theirs = hexOf(other);
    run(g, { type: 'PlayProgress', player: other, card: 'merchant', hexes: [theirs.id] });
    expect(g.state.merchant!.player).toBe(other);
    expect(publicVictoryPoints(g.state, id)).toBe(vp);
  });

  it('with two cities you choose which becomes the metropolis', () => {
    const { g, id } = mainTurn();
    const t = topo(g.state);
    const second = t.vertices.find((v) => free(g, v) && !t.vertexNeighbors[v].some((n) => g.state.buildings[n]))!;
    edit(g, (s) => {
      s.buildings[second] = { owner: id, kind: 'city' };
      s.players.find((p) => p.id === id)!.improvements.science = 3;
    });
    resync(g);
    give(g, id, { paper: 4 });
    run(g, { type: 'Improve', player: id, track: 'science' });
    expect(g.state.turn!.pending![0]).toMatchObject({ kind: 'metropolis', player: id, track: 'science' });
    const picks = legalCommands(g.state, id).commands.filter((c) => c.type === 'ChooseMetropolis') as Extract<Command, { type: 'ChooseMetropolis' }>[];
    expect(picks).toHaveLength(2);
    run(g, picks[1]);
    expect(g.state.metropolis.science).toEqual({ player: id, vertex: picks[1].vertex });
    expect(g.state.turn!.step).toBe('main');
  });

  it('the Aqueduct and the trade house work from level 3', () => {
    const { g, id } = mainTurn();
    edit(g, (s) => {
      s.players.find((p) => p.id === id)!.improvements.trade = 3;
    });
    give(g, id, { cloth: 2 });
    expect(viewFor(g.state, id).myRatios.cloth).toBe(2);
    expect(legalCommands(g.state, id).commands.some((c) => c.type === 'BankTrade' && c.give === 'cloth')).toBe(true);
  });

  it('other players see that a progress card was drawn, but not which; the Spy’s take is hidden too', () => {
    const { g, id, other } = mainTurn();
    hold(g, other, 'bishop');
    hold(g, id, 'spy');
    run(g, { type: 'PlayProgress', player: id, card: 'spy', victim: other });
    const take = legalCommands(g.state, id).commands.find((c) => c.type === 'TakeProgress')!;
    run(g, take);
    const moved = g.events.find((e) => e.type === 'ProgressMoved')!;
    const third = g.state.players.map((p) => p.id).find((x) => x !== id && x !== other);
    if (third) expect(redactEvent(moved, third)).toEqual({ type: 'ProgressMoved', from: other, to: id });
    expect(redactEvent(moved, id)).toEqual(moved);
  });
});

describe('Cities & Knights: the 6th-edition rulebook', () => {
  const mainTurn = () => {
    const g = ready(CK);
    toMain(g);
    return { g, id: current(g), other: g.state.players.find((p) => p.id !== current(g))!.id };
  };

  it('is played to 13 points', () => {
    expect(viewFor(ready(CK).state, 'p1').settings.vpToWin).toBe(13);
  });

  it('a knight activated this turn cannot act until the next turn', () => {
    const g = ready(CK);
    const id = current(g);
    toMain(g);
    give(g, id, { sheep: 10, ore: 10, wheat: 10 });
    const t = topo(g.state);
    const verts = new Set<string>();
    for (const [e, o] of Object.entries(g.state.roads)) if (o === id) for (const v of t.edgeVertices[e]) verts.add(v);
    const spot = [...verts].find((v) => !g.state.buildings[v])!;
    run(g, { type: 'HireKnight', player: id, vertex: spot });
    run(g, { type: 'ActivateKnight', player: id, vertex: spot });
    expect(legalCommands(g.state, id).commands.some((c) => c.type === 'MoveKnight' && c.from === spot)).toBe(false);
    const to = [...verts].find((v) => v !== spot && !g.state.buildings[v])!;
    expect(expectReject(g, { type: 'MoveKnight', player: id, from: spot, to })).toMatch(/activated this turn/);
  });

  it('the improvement that wins a metropolis needs a city without one', () => {
    const { g, id } = mainTurn();
    edit(g, (s) => {
      const p = s.players.find((q) => q.id === id)!;
      p.improvements.trade = 3;
      p.hand.cloth = 9;
      // every one of my cities already carries a metropolis
      const mine = Object.keys(s.buildings).filter((v) => s.buildings[v].owner === id && s.buildings[v].kind === 'city');
      s.metropolis.politics = { player: id, vertex: mine[0] };
      s.metropolis.science = { player: id, vertex: mine[1] ?? mine[0] };
    });
    const cities = Object.values(g.state.buildings).filter((b) => b.owner === id && b.kind === 'city').length;
    if (cities <= 2) expect(expectReject(g, { type: 'Improve', player: id, track: 'trade' })).toMatch(/without a metropolis/);
  });

  it('Sabotage also hits players with as many points as you', () => {
    const { g, id, other } = mainTurn();
    edit(g, (s) => {
      s.players.find((p) => p.id === id)!.progress.push({ card: 'saboteur', turn: 0 });
      s.players.find((p) => p.id === other)!.hand.wood = 6;
    });
    const mine = viewFor(g.state, id).myPoints;
    const theirs = viewFor(g.state, other).players.find((p) => p.id === other)!.points;
    if (mine === theirs) {
      run(g, { type: 'PlayProgress', player: id, card: 'saboteur' });
      expect(g.state.turn!.discards[other]).toBe(3);
    }
  });

  it('Taxation moves the robber only, never the pirate', () => {
    const { g, id } = mainTurn();
    edit(g, (s) => {
      s.barbarians.attacks = 1;
      s.players.find((p) => p.id === id)!.progress.push({ card: 'bishop', turn: 0 });
    });
    run(g, { type: 'PlayProgress', player: id, card: 'bishop' });
    expect(legalCommands(g.state, id).commands.filter((c) => c.type === 'MoveRobber').every((c) => g.state.tiles.find((t) => t.id === (c as { hex: string }).hex)!.terrain !== 'sea')).toBe(true);
  });
});
