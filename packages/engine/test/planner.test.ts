import { describe, expect, it } from 'vitest';
import { runGame, checkInvariants, checkReplay } from '../src/selfplay.ts';
import { STRATEGIES } from '../src/bots.ts';

describe('the planning bot', () => {
  it('is available to the lobby', () => {
    expect(Object.keys(STRATEGIES)).toContain('planner');
  });

  const configs: [string, string[]][] = [
    ['base game', []],
    ['Seafarers', ['seafarers']],
    ['Cities & Knights', ['citiesKnights']],
  ];
  for (const [name, expansions] of configs) {
    it(`finishes ${name} games against other bots with every invariant intact`, () => {
      for (let seed = 1; seed <= 3; seed++) {
        const r = runGame({
          seed: 7000 + seed,
          strategies: ['planner', 'greedy', 'planner', 'random'],
          settings: expansions.length ? { expansions: expansions as never } : undefined,
          maxSteps: 60000,
          onStep: (s) => checkInvariants(s, 'structural'),
        });
        expect(r.stuck).toBe(false);
        expect(r.finished).toBe(true);
        checkInvariants(r.state);
        checkReplay(r.events, r.state);
      }
    });
  }
});
