import { topologyFor, type GameEvent, type PlayerView } from '@hexlands/engine';
import { RES_ICON } from './format.ts';
import type { Card } from '@hexlands/engine';

export interface Flight { hex: string; player: string; res: Card }

/** Work out which tile paid which player what: producing tiles × the buildings around them, capped by what was actually paid. */
export function flightsFor(view: PlayerView, e: Extract<GameEvent, { type: 'ResourcesProduced' }>): Flight[] {
  const topo = topologyFor(view.tiles.map((t) => t.id));
  const left: Record<string, Record<string, number>> = {};
  for (const [p, g] of Object.entries(e.gains)) left[p] = { ...(g as Record<string, number>) };
  const out: Flight[] = [];
  const hexes = e.hexes ?? view.tiles.filter((t) => ['wood', 'brick', 'sheep', 'wheat', 'ore'].includes(t.terrain)).map((t) => t.id);
  for (const hex of hexes) {
    const tile = view.tiles.find((t) => t.id === hex);
    if (!tile || !['wood', 'brick', 'sheep', 'wheat', 'ore'].includes(tile.terrain)) continue;
    const res = tile.terrain as Card;
    for (const v of topo.hexVertices[hex] ?? []) {
      const b = view.buildings[v];
      if (!b) continue;
      const n = b.kind === 'city' ? 2 : 1;
      for (let i = 0; i < n; i++) {
        if ((left[b.owner]?.[res] ?? 0) <= 0) break;
        left[b.owner][res] -= 1;
        out.push({ hex, player: b.owner, res });
      }
    }
  }
  return out;
}

/** Fly little resource cards from their tile to the player's hand (you) or player card (others). */
export function playFlights(flights: Flight[], me: string, delayMs = 0): void {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  flights.slice(0, 40).forEach((f, i) => {
    window.setTimeout(() => {
      const from = document.querySelector(`[data-hex="${f.hex}"] .tile-poly`)?.getBoundingClientRect();
      const to = (f.player === me ? document.querySelector(`.res[data-res="${f.res}"]`) : document.querySelector(`.pl[data-player="${f.player}"]`))?.getBoundingClientRect();
      if (!from || !to) return;
      const el = document.createElement('div');
      el.className = 'flier';
      el.textContent = RES_ICON[f.res];
      const size = 26;
      const x0 = from.left + from.width / 2 - size / 2;
      const y0 = from.top + from.height / 2 - size / 2;
      const x1 = to.left + to.width / 2 - size / 2;
      const y1 = to.top + to.height / 2 - size / 2;
      el.style.cssText = `left:${x0}px;top:${y0}px;width:${size}px;height:${size}px`;
      document.body.appendChild(el);
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lift = -Math.min(60, Math.hypot(dx, dy) * 0.25);
      const anim = el.animate(
        [
          { transform: 'translate(0,0) scale(0.4)', opacity: 0 },
          { transform: 'translate(0,-14px) scale(1.25)', opacity: 1, offset: 0.2 },
          { transform: `translate(${dx * 0.55}px, ${dy * 0.55 + lift}px) scale(1)`, opacity: 1, offset: 0.65 },
          { transform: `translate(${dx}px, ${dy}px) scale(0.7)`, opacity: 0.9 },
        ],
        { duration: 900, easing: 'ease-in-out', fill: 'forwards' },
      );
      anim.onfinish = () => el.remove();
    }, delayMs + i * 90);
  });
}
