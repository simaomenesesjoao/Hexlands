import { expect } from 'vitest';
import type { TestClient } from './util.ts';

/** No update this client ever received may contain information it should not have. */
export function assertNoLeaks(c: TestClient): void {
  const me = c.welcome!.playerId;
  for (const u of c.updates) {
    expect(JSON.stringify(u)).not.toContain('"devDeck"');
    for (const p of u.view.players) {
      expect(p).not.toHaveProperty('hand');
      expect(p).not.toHaveProperty('dev');
    }
    expect(u.view.me).toBe(me);
    for (const e of u.events) {
      if (e.type === 'DevCardBought' && e.player !== me) expect(e).not.toHaveProperty('card');
      if (e.type === 'ResourceStolen' && e.from !== me && e.to !== me) expect(e).not.toHaveProperty('resource');
      if (e.type === 'Discarded' && e.player !== me) expect(e).not.toHaveProperty('resources');
      if (e.type === 'GameStarted') expect(e).not.toHaveProperty('devDeck');
    }
  }
}
