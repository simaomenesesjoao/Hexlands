import { describe, expect, it } from 'vitest';
import { runGame } from '../src/selfplay.ts';

/**
 * Guards for the self-play harness itself. Two bugs once made every bot look equally strong:
 * seat 1 (the host) silently lost its strategy and played randomly, and winners were matched
 * against turn order instead of seats. A random bot then "won" about a quarter of its games.
 */
const seatOf = (winner: string | null) => (winner ? Number(winner.slice(1)) - 1 : -1);

function share(bot: string, opp: string, games: number): number {
  let wins = 0;
  for (let seed = 1; seed <= games; seed++) {
    const seat = seed % 4;
    const strategies = [opp, opp, opp, opp];
    strategies[seat] = bot;
    const r = runGame({ seed: 8000 + seed, strategies, maxSteps: 60000 });
    expect(r.finished, `seed ${seed}`).toBe(true);
    if (seatOf(r.state.winner) === seat) wins++;
  }
  return wins / games;
}

describe('self-play harness', () => {
  it('every seat plays the strategy it was given, the host seat included', () => {
    const strategies = ['planner', 'greedy', 'random', 'careful'];
    const r = runGame({ seed: 3, strategies, maxSteps: 200 });
    for (const [i, strategy] of strategies.entries()) {
      expect(r.state.players.find((p) => p.id === `p${i + 1}`)?.strategy, `seat ${i + 1}`).toBe(strategy);
    }
  });

  it('a random bot (almost) never beats three greedy bots', () => {
    expect(share('random', 'greedy', 12)).toBeLessThanOrEqual(1 / 12);
  }, 60_000);

  it('the planner beats three greedy bots most of the time', () => {
    expect(share('planner', 'greedy', 12)).toBeGreaterThanOrEqual(0.6);
  }, 60_000);
});
