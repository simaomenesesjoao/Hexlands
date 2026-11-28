import { describe, expect, it } from 'vitest';
import { MAPS, applyEvent, decide, generateBoard, initialState, hexId, legalCommands, mulberry32, replay, stateHash, topologyFor, viewFor, vpToWin } from '../src/index.ts';
import { checkInvariants, checkReplay, runGame } from '../src/selfplay.ts';
import { current, edit, expectReject, give, lobby, roll, run } from './helpers.ts';

describe('lobby settings', () => {
  it('only the host can change them, only in the lobby, and only within range', () => {
    const g = lobby(3);
    expect(expectReject(g, { type: 'SetSettings', player: 'p2', victoryPoints: 8 })).toMatch(/host/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', victoryPoints: 99 })).toMatch(/from 5 to 20/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', discardLimit: 2 })).toMatch(/from 4 to 20/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', discardLimit: 7.5 })).toMatch(/whole number/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', map: 'nowhere' })).toMatch(/unknown map/);
    expect(expectReject(g, { type: 'SetSettings', player: 'p1' })).toMatch(/nothing/);
    run(g, { type: 'SetSettings', player: 'p1', victoryPoints: 12, discardLimit: 9, map: 'atoll' });
    expect(viewFor(g.state, 'p2').settings).toEqual({ discardLimit: 9, turnSeconds: 60, victoryPoints: 12, map: 'atoll', vpToWin: 12, expansions: [] });
    run(g, { type: 'StartGame', player: 'p1' });
    expect(expectReject(g, { type: 'SetSettings', player: 'p1', victoryPoints: 8 })).toMatch(/lobby/);
  });

  it('the short-game rule still caps the target at 8', () => {
    const g = lobby(3);
    run(g, { type: 'SetSettings', player: 'p1', victoryPoints: 12 });
    run(g, { type: 'SetRule', player: 'p1', rule: 'short-game', enabled: true });
    expect(vpToWin(g.state)).toBe(8);
  });

  it('the settings survive a replay of the log', () => {
    const g = lobby(3);
    run(g, { type: 'SetSettings', player: 'p1', victoryPoints: 6, discardLimit: 5 });
    expect(replay(g.events).settings).toMatchObject({ victoryPoints: 6, discardLimit: 5 });
  });

  const playSetup = (g: ReturnType<typeof lobby>) => {
    for (let guard = 0; g.state.phase === 'setup' && guard < 100; guard++) {
      const who = g.state.setup!.order[g.state.setup!.index];
      run(g, legalCommands(g.state, who).commands[0]);
    }
  };

  for (const [limit, cards, expected] of [[4, 5, 2], [9, 8, undefined], [7, 8, 4]] as const) {
    it(`discard limit ${limit}: holding ${cards} cards on a 7 ${expected ? `means discarding ${expected}` : 'is fine'}`, () => {
      const g = lobby(3);
      run(g, { type: 'SetSettings', player: 'p1', discardLimit: limit });
      run(g, { type: 'StartGame', player: 'p1' });
      playSetup(g);
      const other = g.state.players.find((p) => p.id !== current(g))!.id;
      edit(g, (st) => {
        for (const p of st.players) for (const r of Object.keys(p.hand) as (keyof typeof p.hand)[]) p.hand[r] = 0;
      });
      give(g, other, { wood: cards });
      roll(g, 3, 4);
      expect(g.state.turn!.discards[other]).toBe(expected);
    });
  }

  it('replaying events as stored in the log (with seq/ts/v) gives the same state as the live game', () => {
    const g = lobby(3);
    run(g, { type: 'SetSettings', player: 'p1', victoryPoints: 6, discardLimit: 5, map: 'atoll' });
    const logged = g.events.map((e, i) => ({ ...e, seq: i + 1, ts: 1700000000000 + i, v: 1 }));
    const replayed = replay(logged);
    expect(replayed.settings).toEqual(g.state.settings);
    expect(stateHash(replayed)).toBe(stateHash(g.state));
  });

  it('a game ends at the configured number of points', () => {
    const res = runGame({ seed: 11, strategies: ['greedy', 'greedy', 'greedy'], settings: { victoryPoints: 5 }, maxSteps: 30000 });
    expect(res.finished).toBe(true);
    expect(res.state.players.some((p) => p.id === res.state.winner)).toBe(true);
    const winner = res.state.winner!;
    const pts = viewFor(res.state, winner).players.find((p) => p.id === winner)!.points;
    expect(pts).toBeGreaterThanOrEqual(5);
    expect(pts).toBeLessThan(10);
  });
});

describe('maps', () => {
  it('lists classic first, two more, and the Seafarers map', () => {
    expect(MAPS.map((m) => m.id)).toEqual(['classic', 'atoll', 'longlands', 'treasure-islands']);
  });

  for (const spec of MAPS.filter((m) => !m.cells)) {
    describe(spec.name, () => {
      for (let seed = 1; seed <= 25; seed++) {
        it(`seed ${seed} is a legal board`, () => {
          const b = generateBoard(mulberry32(seed), spec.id);
          const ids = spec.coords().map(([q, r]) => hexId(q, r));
          expect(b.tiles.map((t) => t.id)).toEqual(ids);
          expect(b.tiles.filter((t) => t.terrain === 'desert')).toHaveLength(spec.deserts);
          expect(b.tiles.find((t) => t.id === b.robber)!.terrain).toBe('desert');
          expect(b.tiles.filter((t) => t.number === 6)).toHaveLength(2);
          expect(b.tiles.filter((t) => t.number === 8)).toHaveLength(2);
          expect(b.tiles.filter((t) => t.number === 7)).toHaveLength(0);
          expect(b.tiles.every((t) => (t.terrain === 'desert') === (t.number === null))).toBe(true);
          for (const r of ['wood', 'sheep', 'wheat', 'brick', 'ore']) expect(b.tiles.filter((t) => t.terrain === r).length).toBeGreaterThanOrEqual(2);
          const topo = topologyFor(ids);
          const num = new Map(b.tiles.map((t) => [t.id, t.number]));
          for (const t of b.tiles) {
            if (t.number !== 6 && t.number !== 8) continue;
            for (const nb of topo.hexNeighbors[t.id]) expect([6, 8]).not.toContain(num.get(nb));
          }
          // harbours: on the coast, distinct, and no two share a corner
          expect(b.ports).toHaveLength(9);
          const used = new Set<string>();
          for (const p of b.ports) {
            expect(topo.edgeHexes[p.edge]).toHaveLength(1);
            for (const v of topo.edgeVertices[p.edge]) {
              expect(used.has(v)).toBe(false);
              used.add(v);
            }
          }
        });
      }

      it('plays to the end with every invariant intact', () => {
        for (const seed of [1, 2, 3]) {
          const res = runGame({ seed, strategies: ['greedy', 'greedy', 'greedy', 'greedy'], settings: { map: spec.id }, maxSteps: 30000, onStep: (s) => checkInvariants(s) });
          checkReplay(res.events, res.state);
          expect(res.stuck, `${spec.id} seed ${seed} stuck`).toBe(false);
          expect(res.finished, `${spec.id} seed ${seed} unfinished`).toBe(true);
          expect(res.state.tiles).toHaveLength(spec.coords().length);
        }
      }, 30_000);
    });
  }
});

describe('turn time setting', () => {
  const lob = () => {
    let s = initialState();
    s = applyEvent(s, { type: 'GameCreated', gameId: 'T', settings: { minPlayers: 2, maxPlayers: 4 } });
    s = applyEvent(s, { type: 'PlayerJoined', player: 'p1', name: 'A', color: 'red', kind: 'human' });
    return s;
  };
  const set = (turnSeconds: number) => decide(lob(), { type: 'SetSettings', player: 'p1', turnSeconds }, { rng: mulberry32(1) });

  it('defaults to 60 and accepts 0 (no limit) or 15-600 seconds', () => {
    expect(viewFor(lob(), 'p1').settings.turnSeconds).toBe(60);
    for (const ok of [0, 15, 60, 600]) expect(set(ok).ok, String(ok)).toBe(true);
    for (const bad of [-1, 1, 14, 601, 12.5, Number.NaN]) expect(set(bad).ok, String(bad)).toBe(false);
  });

  it('is stored through the event log and replays', () => {
    const d = set(90);
    if (!d.ok) throw new Error(d.error);
    expect(viewFor(d.state, 'p1').settings.turnSeconds).toBe(90);
    expect(viewFor(replay([{ type: 'GameCreated', gameId: 'T', settings: { minPlayers: 2, maxPlayers: 4 } }]), 'p1').settings.turnSeconds).toBe(60);
  });
});
