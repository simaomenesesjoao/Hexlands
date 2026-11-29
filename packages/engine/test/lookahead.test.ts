import { describe, expect, it } from 'vitest';
import { determinize } from '../src/lookahead.ts';
import { Ledger } from '../src/ledger.ts';
import { runGame } from '../src/selfplay.ts';
import { mulberry32 } from '../src/rng.ts';
import { viewFor } from '../src/views.ts';
import { decide } from '../src/decide.ts';
import { legalCommands, playersToAct } from '../src/legal.ts';

describe('lookahead worlds', () => {
  it('a sampled world matches every public fact and is playable', () => {
    let res = runGame({ seed: 21, strategies: ['greedy', 'planner', 'greedy', 'greedy'], maxSteps: 150 });
    for (let n = 151; (res.state.turn?.step !== 'main' || res.state.phase !== 'playing') && n < 200; n++) res = runGame({ seed: 21, strategies: ['greedy', 'planner', 'greedy', 'greedy'], maxSteps: n });
    const s = res.state;
    const me = 'p2';
    const view = viewFor(s, me);
    const ledger = new Ledger(me);
    ledger.sync(res.events);
    const w = determinize(view, ledger, mulberry32(5));
    expect(w.buildings).toEqual(s.buildings);
    expect(w.roads).toEqual(s.roads);
    expect(w.devDeck.length).toBe(s.devDeck.length);
    for (const p of s.players) {
      const q = w.players.find((x) => x.id === p.id)!;
      expect(Object.values(q.hand).reduce((a, n) => a + n, 0)).toBe(Object.values(p.hand).reduce((a, n) => a + n, 0));
      expect(q.dev.length).toBe(p.dev.length);
    }
    expect(w.players.find((x) => x.id === me)!.hand).toEqual(s.players.find((x) => x.id === me)!.hand);
    // it can be played: the current player has legal moves and one of them is accepted
    const cmd = playersToAct(w).flatMap((a) => legalCommands(w, a).commands)[0];
    expect(cmd).toBeTruthy();
    expect(decide(w, cmd, { rng: mulberry32(1) }).ok).toBe(true);
  });
});
