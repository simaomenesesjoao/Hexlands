import { describe, expect, it } from 'vitest';
import { Ledger } from '../src/ledger.ts';
import { applyEvent, initialState } from '../src/reducer.ts';
import { runGame } from '../src/selfplay.ts';
import type { SettingsPatch } from '../src/types.ts';

/**
 * Replays a game event by event and checks the ledger against the real hands after every event:
 * the card count is exact, and for every kind the real count never exceeds what the ledger allows
 * (its known count plus the cards whose kind it never saw).
 */
function audit(seed: number, settings?: SettingsPatch): { checks: number } {
  const res = runGame({ seed, strategies: ['planner', 'greedy', 'careful', 'greedy'], settings, maxSteps: 60000 });
  const ledger = new Ledger('p1');
  let s = initialState();
  let checks = 0;
  for (let i = 0; i < res.events.length; i++) {
    s = applyEvent(s, res.events[i]);
    ledger.sync(res.events.slice(0, i + 1));
    for (const p of s.players) {
      if (p.id === 'p1') continue;
      const real = Object.values(p.hand).reduce((a, n) => a + n, 0);
      expect(ledger.count(p.id), `seed ${seed} event ${i} (${res.events[i].type}) ${p.id}`).toBe(real);
      const h = ledger.hand(p.id);
      for (const [k, n] of Object.entries(p.hand)) expect(n, `seed ${seed} event ${i} ${p.id} ${k}`).toBeLessThanOrEqual(Math.max(0, h.known[k] ?? 0) + h.unknown);
      checks++;
    }
  }
  expect(ledger.mismatches).toBe(0);
  return { checks };
}

describe('card ledger', () => {
  it('counts every other hand exactly, all game long (base game)', () => {
    for (let seed = 1; seed <= 4; seed++) expect(audit(seed).checks).toBeGreaterThan(100);
  }, 60_000);

  it('counts every other hand exactly with Seafarers and Cities & Knights (commodities, progress cards)', () => {
    for (let seed = 1; seed <= 3; seed++) audit(seed, { expansions: ['seafarers', 'citiesKnights'] });
  }, 60_000);
});
