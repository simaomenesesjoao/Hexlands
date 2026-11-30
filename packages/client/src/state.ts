import type { Card, Command, GameEvent, ProgressCard } from '@hexlands/engine';
import type { Update, Welcome } from './net.ts';
import { newStats, type GameStats } from './stats.ts';

export interface LogLine {
  seq: number;
  text: string;
  kind: 'event' | 'chat' | 'turn';
}

export type Modal =
  | { kind: 'confirm'; cmd: Command }
  | { kind: 'bank'; give?: Card }
  | { kind: 'propose'; give: Record<Card, number>; get: Record<Card, number>; to: string[] }
  | { kind: 'discard'; counts: Record<Card, number> }
  | { kind: 'gold'; counts: Record<Card, number> }
  | { kind: 'progress'; card: ProgressCard }
  | { kind: 'decision' }
  | { kind: 'alchemist'; d1: number; d2: number }
  | { kind: 'yop'; first?: Card }
  | { kind: 'monopoly' }
  | { kind: 'steal' }
  | { kind: 'leave' }
  | { kind: 'dice' }
  | { kind: 'stats' }
  | { kind: 'host' }
  | { kind: 'help' };

export interface RoomSummary {
  code: string;
  host: string | null;
  players: { id: string; name: string; kind: string }[];
  maxPlayers: number;
}

/** Recent game events to animate, as start times (ms since epoch). Entries older than a few seconds are dropped. */
export interface Fx {
  built: Record<string, number>;
  robber: number;
  dice: number;
  gains: { player: string; res: string; n: number; at: number }[];
  rows: Record<string, { kind: 'turn' | 'trade' | 'steal' | 'stolen' | 'win'; at: number }>;
  award: Record<string, number>;
  dev: number;
  won: number;
  banner: { player: string; at: number; text: string } | null;
  /** Big on-board announcements (Longest Road / Largest Army changing hands). */
  notices: { text: string; icon: string; at: number; kind?: 'award' | 'threat' }[];
}
export const newFx = (): Fx => ({ built: {}, robber: 0, dice: 0, gains: [], rows: {}, award: {}, dev: 0, won: 0, banner: null, notices: [] });
/** Seconds-since-start in ms if the animation that began at `at` is still running, else null. */
export const fxAge = (at: number | undefined, ms: number, now = Date.now()): number | null => (at && now - at < ms ? now - at : null);

export interface AppState {
  conn: 'connecting' | 'open' | 'closed';
  welcome: Welcome | null;
  update: Update | null;
  log: LogLine[];
  lastLogSeq: number;
  /** Defender of Catan points per player, counted from the barbarian attacks seen in the log. */
  defenders: Record<string, number>;
  stats: GameStats;
  flash: Set<string>;
  /** Sum of every roll so far this game (rebuilt from the event history on join). */
  rolls: number[];
  fx: Fx;
  /** Turn clocks as client-local deadlines (ms since epoch), by player id. */
  timer: Record<string, number>;
  dice: { d1: number; d2: number; player: string } | null;
  modal: Modal | null;
  /** A knight or ship picked on the board, waiting for a destination click. */
  select: { kind: 'knight' | 'ship' | 'inventor'; from: string } | null;
  notice: { text: string; kind: 'error' | 'info' } | null;
  rooms: RoomSummary[];
  info: { addresses: string[]; strategies: string[] } | null;
  adminOut: string;
  name: string;
  /** The server said it is restarting: the reconnect screen says so. */
  restarting: boolean;
  /** A rematch of this (finished) game, once someone started one. */
  rematch: { room: string; by: string } | null;
  /** I asked for the rematch: join it as soon as the server answers. */
  rematchAsked: boolean;
}

export const zeroBundle = (): Record<Card, number> => ({ wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0, cloth: 0, coin: 0, paper: 0 });

export function newState(): AppState {
  let name = '';
  try {
    name = localStorage.getItem('hexlands.name') ?? '';
  } catch {
    /* ignore */
  }
  return {
    conn: 'connecting',
    welcome: null,
    update: null,
    log: [],
    lastLogSeq: 0,
    defenders: {},
    stats: newStats(),
    flash: new Set(),
    rolls: [],
    fx: newFx(),
    timer: {},
    dice: null,
    modal: null,
    select: null,
    notice: null,
    rooms: [],
    info: null,
    adminOut: '',
    name,
    restarting: false,
    rematch: null,
    rematchAsked: false,
  };
}

export type SeqEvent = GameEvent & { seq: number; ts: number };
