import { describe, expect, it } from 'vitest';
import { Ledger } from '../src/ledger.ts';
import { runGame } from '../src/selfplay.ts';
import { viewFor } from '../src/views.ts';

describe('card ledger', () => {
  it('tracks production, trades and builds against the real hands (never negative, within a card or two of the truth)', () => {
    const res = runGame({ seed: 11, strategies: ['greedy', 'greedy', 'planner', 'greedy'], maxSteps: 60000 });
    const ledger = new Ledger('p3');
    ledger.sync(res.events);
    let exact = 0, seats = 0;
    for (const p of res.state.players) {
      if (p.id === 'p3') continue;
      const h = ledger.hand(p.id);
      for (const n of Object.values(h.known)) expect(n).toBeGreaterThanOrEqual(0);
      const tracked = Object.values(h.known).reduce((a, n) => a + n, 0) + h.unknown;
      const real = Object.values(p.hand).reduce((a, n) => a + n, 0);
      seats++;
      if (Math.abs(tracked - real) <= 2) exact++;
    }
    expect(viewFor(res.state, 'p3').players.length).toBe(4);
    expect(exact).toBe(seats);
  });
});
