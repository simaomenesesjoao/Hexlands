import fs from 'node:fs';
import path from 'node:path';
import {
  EVENT_SCHEMA_VERSION,
  type GameEvent,
  type GameState,
  type LoggedEvent,
} from '@hexlands/engine';

export interface Snapshot {
  seq: number;
  hash: string;
  state: GameState;
  /** Version of the engine code that computed `state` (see RoomOptions.codeVersion). */
  code?: string;
}

/** Every event in a room's log, read from disk. For the rare callers that need the whole history. */
export function readEvents(dir: string): LoggedEvent[] {
  const raw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  const events: LoggedEvent[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    let e: LoggedEvent;
    try {
      e = JSON.parse(line) as LoggedEvent;
    } catch {
      break; // a torn last line, being written right now or left by a crash
    }
    if (e.seq !== events.length + 1) throw new Error(`corrupt event log in ${dir}: expected seq ${events.length + 1}, found ${e.seq}`);
    events.push(e);
  }
  return events;
}

/** Number of complete lines in a room's log, without parsing them. */
export function countEvents(dir: string): number {
  const raw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  let n = 0;
  for (let i = raw.indexOf('\n'); i >= 0; i = raw.indexOf('\n', i + 1)) n++;
  return n;
}

export interface OpenedLog {
  log: EventLog;
  events: LoggedEvent[];
  /** True if a torn (partially written) last line had to be dropped. */
  repaired: boolean;
}

/**
 * Append-only JSONL event log. One JSON object per line with contiguous `seq` numbers starting at 1.
 * Every append is flushed to disk before returning, so an acknowledged command survives a crash.
 */
export class EventLog {
  private fd: number;
  lastSeq: number;

  private constructor(
    readonly dir: string,
    lastSeq: number,
  ) {
    this.fd = fs.openSync(path.join(dir, 'events.jsonl'), 'a');
    this.lastSeq = lastSeq;
  }

  static open(dir: string): OpenedLog {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'events.jsonl');
    const events: LoggedEvent[] = [];
    let repaired = false;
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      let offset = 0;
      let good = 0;
      while (offset < raw.length) {
        const nl = raw.indexOf('\n', offset);
        const complete = nl >= 0;
        const line = raw.slice(offset, complete ? nl : raw.length);
        const next = complete ? nl + 1 : raw.length;
        if (line.trim() === '') {
          offset = next;
          good = next;
          continue;
        }
        let parsed: LoggedEvent | null = null;
        try {
          parsed = JSON.parse(line) as LoggedEvent;
        } catch {
          parsed = null;
        }
        if (!parsed || !complete) {
          // Only the very last line may be torn (crash mid-write); anything else is corruption.
          if (next >= raw.length) {
            repaired = true;
            break;
          }
          throw new Error(`corrupt event log ${file}: unparseable line at byte ${offset}`);
        }
        if (parsed.seq !== events.length + 1) {
          throw new Error(`corrupt event log ${file}: expected seq ${events.length + 1}, found ${parsed.seq}`);
        }
        events.push(parsed);
        offset = next;
        good = next;
      }
      if (repaired || good !== raw.length) {
        fs.truncateSync(file, good);
      }
    }
    return { log: new EventLog(dir, events.length), events, repaired };
  }

  /** Stamp, write and fsync. Returns the stamped events. */
  append(events: GameEvent[], now = Date.now()): LoggedEvent[] {
    if (events.length === 0) return [];
    const stamped: LoggedEvent[] = events.map((e, i) => ({
      seq: this.lastSeq + 1 + i,
      ts: now,
      v: EVENT_SCHEMA_VERSION,
      ...e,
    }));
    const data = stamped.map((e) => JSON.stringify(e) + '\n').join('');
    fs.writeSync(this.fd, data);
    fs.fsyncSync(this.fd);
    this.lastSeq += events.length;
    return stamped;
  }

  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      /* already closed */
    }
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export const snapshotPath = (dir: string) => path.join(dir, 'snapshot.json');

/** Human-readable differences between two JSON values, for divergence reports. */
export function diffJson(a: unknown, b: unknown, at = '$', out: string[] = [], limit = 20): string[] {
  if (out.length >= limit) return out;
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diffJson(a[k], b[k], `${at}.${k}`, out, limit);
  } else {
    out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`);
  }
  return out;
}
