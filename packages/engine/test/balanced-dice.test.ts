import { describe, expect, it } from 'vitest';
import { checkInvariants, checkReplay, runGame } from '../src/selfplay.ts';

describe('balanced dice', () => {
  it('every block of 36 rolls holds each of the 36 outcomes exactly once', () => {
    const res = runGame({ seed: 7, strategies: ['greedy', 'greedy', 'greedy'], rules: ['balanced-dice'], maxSteps: 30000, onStep: (s) => checkInvariants(s) });
    checkReplay(res.events, res.state);
    const rolls = res.events.flatMap((e) => (e.type === 'DiceRolled' ? [(e.d1 - 1) * 6 + (e.d2 - 1)] : []));
    expect(rolls.length).toBeGreaterThanOrEqual(72);
    for (let i = 0; i + 36 <= rolls.length; i += 36) expect(new Set(rolls.slice(i, i + 36)).size).toBe(36);
  });
  it('plain games still use ordinary dice (no bag in the state)', () => {
    const res = runGame({ seed: 7, strategies: ['greedy', 'greedy', 'greedy'], maxSteps: 400 });
    expect(res.state.diceBag).toBeUndefined();
  });
});
