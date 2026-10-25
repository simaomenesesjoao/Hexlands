import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  initialState,
  redactEvent,
  replay,
  runGame,
  stateHash,
  viewFor,
  checkInvariants,
  type GameEvent,
} from '../src/index.ts';
import { afterSetup, current, edit, give, giveDev, roll, run } from './helpers.ts';

describe('hidden information', () => {
  it('a view never exposes other hands, dev cards or the deck order', () => {
    const g = afterSetup(4, 51);
    const me = 'p1';
    giveDev(g, 'p2', 'victoryPoint');
    give(g, 'p2', { ore: 3 });
    const v = viewFor(g.state, me);
    const json = JSON.stringify(v);
    expect(json).not.toContain('devDeck"');
    expect(v.devDeckCount).toBe(g.state.devDeck.length);
    const p2 = v.players.find((p) => p.id === 'p2')!;
    expect(p2).not.toHaveProperty('hand');
    expect(p2).not.toHaveProperty('dev');
    expect(p2.handCount).toBe(Object.values(g.state.players.find((p) => p.id === 'p2')!.hand).reduce((a, b) => a + b, 0));
    expect(v.myHand).toEqual(g.state.players.find((p) => p.id === me)!.hand);
    expect(v.players.find((p) => p.id === 'p2')!.points).toBe(2); // hidden VP card not counted
  });

  it('redacts events per viewer', () => {
    const buy: GameEvent = { type: 'DevCardBought', player: 'p1', card: 'knight', paid: {} };
    expect(redactEvent(buy, 'p1')).toHaveProperty('card', 'knight');
    expect(redactEvent(buy, 'p2')).not.toHaveProperty('card');
    const steal: GameEvent = { type: 'ResourceStolen', from: 'p1', to: 'p2', resource: 'ore' };
    expect(redactEvent(steal, 'p1')).toHaveProperty('resource');
    expect(redactEvent(steal, 'p2')).toHaveProperty('resource');
    expect(redactEvent(steal, 'p3')).not.toHaveProperty('resource');
    const disc: GameEvent = { type: 'Discarded', player: 'p1', count: 2, resources: { wood: 2 } };
    expect(redactEvent(disc, 'p2')).not.toHaveProperty('resources');
    expect(redactEvent(disc, 'p1')).toHaveProperty('resources');
    const start = g0().events.find((e) => e.type === 'GameStarted')!;
    expect(start).toHaveProperty('devDeck');
    expect(redactEvent(start, 'p1')).not.toHaveProperty('devDeck');
  });

  it('after the game ends, everyone sees the true scores', () => {
    const g = afterSetup(3, 52);
    const me = current(g);
    edit(g, (s) => {
      s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
    });
    roll(g, 1, 1);
    for (let i = 0; i < 8; i++) giveDev(g, me, 'victoryPoint');
    run(g, { type: 'Chat', player: me, text: 'win' });
    expect(g.state.phase).toBe('finished');
    const other = g.state.players.find((p) => p.id !== me)!.id;
    const v = viewFor(g.state, other);
    expect(v.players.find((p) => p.id === me)!.points).toBeGreaterThanOrEqual(10);
  });
});

function g0() {
  return afterSetup(3, 53);
}

describe('replay', () => {
  it('folding the log reproduces the live state, for many games', () => {
    for (let seed = 1; seed <= 15; seed++) {
      const r = runGame({ seed, strategies: ['greedy', 'greedy', 'random', 'greedy'], maxSteps: 4000 });
      expect(stateHash(replay(r.events))).toBe(stateHash(r.state));
    }
  });

  it('survives a JSON round trip of the log (what is stored on disk)', () => {
    const r = runGame({ seed: 7, strategies: ['greedy', 'greedy', 'greedy'], maxSteps: 3000 });
    const reloaded = r.events.map((e) => JSON.parse(JSON.stringify(e)) as GameEvent);
    expect(stateHash(replay(reloaded))).toBe(stateHash(r.state));
  });

  it('ignores unknown (future) event types and unknown fields', () => {
    const g = afterSetup(3, 54);
    const future = { type: 'SomethingNew', foo: 1 } as unknown as GameEvent;
    expect(stateHash(applyEvent(g.state, future))).toBe(stateHash(g.state));
    const extra = { ...g.events[1], futureField: 'x' } as unknown as GameEvent;
    const a = replay([g.events[0], extra]);
    const b = replay([g.events[0], g.events[1]]);
    expect(stateHash(a)).toBe(stateHash(b));
  });

  it('the replayed state of every prefix is valid (no invariant breaks mid-log)', () => {
    const r = runGame({ seed: 9, strategies: ['greedy', 'greedy', 'greedy'], maxSteps: 3000 });
    let s = initialState();
    for (const e of r.events) {
      s = applyEvent(s, e);
      checkInvariants(s, 'structural');
    }
    checkInvariants(s);
  });

  it('a rule enabled mid-game replays at the same point in history', () => {
    const r = runGame({
      seed: 11,
      strategies: ['greedy', 'greedy', 'greedy'],
      maxSteps: 3000,
      togglesAt: { 150: ['short-game'] },
    });
    const idx = r.events.findIndex((e) => e.type === 'RuleToggled');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(stateHash(replay(r.events))).toBe(stateHash(r.state));
    // before the toggle the rule is off, after it is on
    expect(replay(r.events.slice(0, idx)).rules).toEqual([]);
    expect(replay(r.events.slice(0, idx + 1)).rules).toEqual(['short-game']);
  });
});
