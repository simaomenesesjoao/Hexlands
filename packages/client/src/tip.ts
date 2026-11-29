import type { Card, PlayerView } from '@hexlands/engine';
import { RES_ICON, RES_NAME, cardOrder } from './format.ts';
import { h } from './dom.ts';

/** What a hover tooltip shows: a title, the cards needed (one slot per card) and an optional reason. */
export interface CostTip {
  title: string;
  /** cards needed: [card, how many] */
  need: [Card, number][];
  /** cards you hold, by kind */
  have: Partial<Record<Card, number>>;
  /** shown under the slots when it is not simply a matter of cards */
  note?: string;
}

/** Build the data-tip attribute for a button; `cost` is what it costs now (discounts already applied). */
export function costTip(view: PlayerView, title: string, cost: Partial<Record<Card, number>>, available: boolean, note = 'Not available right now'): string {
  const enough = Object.entries(cost).every(([c, n]) => ((view.myHand as Record<string, number>)[c] ?? 0) >= (n ?? 0));
  const why = view.turn?.player !== view.me ? 'Not your turn' : note;
  const shown = available ? undefined : enough ? why : undefined;
  return costTipRaw(view, title, cost, shown);
}

function costTipRaw(view: PlayerView, title: string, cost: Partial<Record<Card, number>>, note?: string): string {
  const need = cardOrder(true).filter((c) => (cost[c] ?? 0) > 0).map((c) => [c, cost[c]!] as [Card, number]);
  const tip: CostTip = { title, need, have: { ...view.myHand }, ...(note ? { note } : {}) };
  return JSON.stringify(tip);
}

/** The row of slots: one per card needed, filled when you hold it. */
export function costSlots(need: [Card, number][], have: Partial<Record<Card, number>>): HTMLElement[] {
  return need.map(([card, n]) =>
    h('div', { class: 'tip-group' },
      Array.from({ length: n }, (_, i) => h('span', { class: `tip-slot${i < (have[card] ?? 0) ? ' have' : ' miss'}`, title: RES_NAME[card] }, RES_ICON[card]))));
}

function render(tip: CostTip): HTMLElement {
  const groups = costSlots(tip.need, tip.have);
  const enough = tip.need.every(([c, n]) => (tip.have[c] ?? 0) >= n);
  return h('div', { class: 'tip-box' },
    h('div', { class: 'tip-title' }, tip.title),
    groups.length > 0 && h('div', { class: 'tip-cost' }, groups),
    (tip.note || groups.length > 0) && h('div', { class: `tip-note ${tip.note ? 'bad' : enough ? 'ok' : 'bad'}` }, tip.note ? `✗ ${tip.note}` : enough ? '✓ Ready' : '✗ Not enough'));
}

/** One floating tooltip for every element carrying a data-tip attribute (works across re-renders). */
export function installTips(): void {
  let box: HTMLElement | null = null;
  let owner: Element | null = null;
  const hide = () => { box?.remove(); box = null; owner = null; };
  document.addEventListener('mouseover', (e) => {
    const el = (e.target as Element | null)?.closest?.('[data-tip]') ?? null;
    if (el === owner) return;
    hide();
    if (!el) return;
    let tip: CostTip;
    try { tip = JSON.parse(el.getAttribute('data-tip') ?? ''); } catch { return; }
    owner = el;
    box = h('div', { class: 'tip', role: 'tooltip' }, render(tip));
    document.body.appendChild(box);
    const r = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const left = Math.max(6, Math.min(window.innerWidth - b.width - 6, r.left + r.width / 2 - b.width / 2));
    const top = r.top - b.height - 8 >= 6 ? r.top - b.height - 8 : r.bottom + 8;
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });
  document.addEventListener('mousedown', hide);
  window.addEventListener('scroll', hide, true);
  setInterval(() => { if (owner && !owner.isConnected) hide(); }, 300);
}
