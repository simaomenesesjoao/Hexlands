import { RESOURCES, type Res, type Resource, type Resources } from './types.ts';

export function zero(): Resources {
  return { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
}
export function fill(n: number): Resources {
  return { wood: n, brick: n, sheep: n, wheat: n, ore: n };
}
export function total(r: Res): number {
  let t = 0;
  for (const k of RESOURCES) t += r[k] ?? 0;
  return t;
}
/** Mutates `target` by adding `delta` (negative to subtract). */
export function addTo(target: Resources, delta: Res, sign = 1): void {
  for (const k of RESOURCES) target[k] += sign * (delta[k] ?? 0);
}
export function canAfford(hand: Res, cost: Res): boolean {
  for (const k of RESOURCES) if ((hand[k] ?? 0) < (cost[k] ?? 0)) return false;
  return true;
}
export function isValidBundle(r: Res): boolean {
  for (const k of Object.keys(r)) {
    if (!(RESOURCES as readonly string[]).includes(k)) return false;
    const v = (r as Record<string, unknown>)[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return false;
  }
  return true;
}
export function bundle(entries: [Resource, number][]): Res {
  const r: Res = {};
  for (const [k, n] of entries) if (n) r[k] = (r[k] ?? 0) + n;
  return r;
}
/** Strip zero entries. */
export function compact(r: Res): Res {
  const out: Res = {};
  for (const k of RESOURCES) if (r[k]) out[k] = r[k];
  return out;
}

export const COST = {
  road: { wood: 1, brick: 1 } as Res,
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 } as Res,
  city: { wheat: 2, ore: 3 } as Res,
  dev: { sheep: 1, wheat: 1, ore: 1 } as Res,
};
