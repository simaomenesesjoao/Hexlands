import { CARDS, COMMODITIES, type Card, type Res, type Resources } from './types.ts';

/** Commodities are scarcer than resources: 12 of each against 19. */
export const BANK_RESOURCES = 19;
export const BANK_COMMODITIES = 12;

export function zero(): Resources {
  return { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 };
}
export function fill(n: number): Resources {
  return { wood: n, brick: n, sheep: n, wheat: n, ore: n, cloth: n, coin: n, paper: n };
}
/** A full bank. */
export function newBank(): Resources {
  return { ...fill(BANK_RESOURCES), cloth: BANK_COMMODITIES, coin: BANK_COMMODITIES, paper: BANK_COMMODITIES };
}
export const bankSize = (k: Card) => ((COMMODITIES as readonly string[]).includes(k) ? BANK_COMMODITIES : BANK_RESOURCES);
export function total(r: Res): number {
  let t = 0;
  for (const k of CARDS) t += r[k] ?? 0;
  return t;
}
/** Mutates `target` by adding `delta` (negative to subtract). */
export function addTo(target: Resources, delta: Res, sign = 1): void {
  for (const k of CARDS) target[k] = (target[k] ?? 0) + sign * (delta[k] ?? 0);
}
export function canAfford(hand: Res, cost: Res): boolean {
  for (const k of CARDS) if ((hand[k] ?? 0) < (cost[k] ?? 0)) return false;
  return true;
}
export function isValidBundle(r: Res): boolean {
  for (const k of Object.keys(r)) {
    if (!(CARDS as readonly string[]).includes(k)) return false;
    const v = (r as Record<string, unknown>)[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return false;
  }
  return true;
}
/** True when the bundle holds only the five base resources (no commodities). */
export function onlyResources(r: Res): boolean {
  return COMMODITIES.every((k) => !r[k]);
}
export function bundle(entries: [Card, number][]): Res {
  const r: Res = {};
  for (const [k, n] of entries) if (n) r[k] = (r[k] ?? 0) + n;
  return r;
}
/** Strip zero entries. */
export function compact(r: Res): Res {
  const out: Res = {};
  for (const k of CARDS) if (r[k]) out[k] = r[k];
  return out;
}

export const COST = {
  road: { wood: 1, brick: 1 } as Res,
  ship: { wood: 1, sheep: 1 } as Res,
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 } as Res,
  city: { wheat: 2, ore: 3 } as Res,
  dev: { sheep: 1, wheat: 1, ore: 1 } as Res,
  knight: { sheep: 1, ore: 1 } as Res,
  activate: { wheat: 1 } as Res,
  wall: { brick: 2 } as Res,
  /** Cities & Knights (and a Medicine card): a city for less. */
  cityMedicine: { wheat: 1, ore: 2 } as Res,
};
