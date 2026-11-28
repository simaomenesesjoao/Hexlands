import { applyEvent } from './reducer.ts';
import { player } from './rules.ts';
import type { GameEvent, GameState, PlayerId, Step } from './types.ts';

/** Shared plumbing for the command handlers (decide.ts and the expansion handlers). */
export class Work {
  events: GameEvent[] = [];
  constructor(public state: GameState) {}
  emit(e: GameEvent) {
    this.events.push(e);
    this.state = applyEvent(this.state, e);
  }
}
export class Reject extends Error {}
export const fail = (msg: string): never => {
  throw new Reject(msg);
};

export function resumeStep(s: GameState): Step {
  return s.turn?.rolled ? 'main' : 'roll';
}
export function requireTurn(s: GameState, id: PlayerId, ...steps: Step[]) {
  if (s.phase !== 'playing' || !s.turn) fail('game is not in progress');
  if (s.turn!.player !== id) fail('not your turn');
  if (!steps.includes(s.turn!.step)) fail(`not allowed during step "${s.turn!.step}"`);
}
export function me(s: GameState, id: PlayerId) {
  return player(s, id) ?? fail('unknown player');
}
/** Withdraws every open offer (turn flow changes make them stale). */
export function cancelTrade(w: Work) {
  for (const t of w.state.trades) w.emit({ type: 'TradeCancelled', id: t.id });
}

/** Late-bound entry points, so the two command files can call each other without importing in a circle. */
export const hooks: { finishRoll: (w: Work, ctx: { rng: import('./rng.ts').Rng }, roll: number) => void } = {
  finishRoll: () => {
    throw new Error('finishRoll is not wired up');
  },
};
