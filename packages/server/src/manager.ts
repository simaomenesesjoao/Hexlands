import fs from 'node:fs';
import path from 'node:path';
import { countEvents, readJson, snapshotPath, type Snapshot } from './eventlog.ts';
import { Room, type RoomOptions } from './room.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

/** A finished game left on disk: only its seat tokens are kept, so its players can still reconnect. */
interface Parked {
  dir: string;
  tokens: Set<string>;
}

export class RoomManager {
  /** Rooms in memory. */
  rooms = new Map<string, Room>();
  /** Finished games on disk, loaded when someone opens them (see get). */
  parked = new Map<string, Parked>();
  /** When each idle room was first seen idle by sweep(). */
  private idleSince = new Map<string, number>();

  constructor(readonly opts: RoomOptions) {}

  /** Restore every unfinished game found on disk (used at startup, so a restart resumes games). Finished ones stay on disk. */
  loadAll(): void {
    const root = path.join(this.opts.dataDir, 'games');
    if (!fs.existsSync(root)) return;
    for (const name of fs.readdirSync(root).sort()) {
      const dir = path.join(root, name);
      if (!fs.statSync(dir).isDirectory() || !fs.existsSync(path.join(dir, 'events.jsonl'))) continue;
      try {
        if (finishedOnDisk(dir)) {
          this.parked.set(name, { dir, tokens: tokensOnDisk(dir) });
          continue;
        }
        this.restore(name, dir, 'restored room');
      } catch (err) {
        this.opts.log(`could not restore ${name}: ${(err as Error).message}`);
      }
    }
    if (this.parked.size) this.opts.log(`${this.parked.size} finished games stay on disk until someone opens them`);
  }

  private restore(code: string, dir: string, what: string): Room {
    const room = Room.load(dir, this.opts);
    this.rooms.set(room.code, room);
    this.opts.log(`${what} ${room.code} (${room.state.phase}, ${room.seq} events, from ${room.loadedFrom}${room.status === 'diverged' ? ', DIVERGED' : ''})`);
    room.resume();
    return room;
  }

  /** Load a parked game. */
  private unpark(code: string): Room | undefined {
    const p = this.parked.get(code);
    if (!p) return undefined;
    this.parked.delete(code);
    try {
      return this.restore(code, p.dir, 'opened finished game');
    } catch (err) {
      this.opts.log(`could not open ${code}: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** Put finished games nobody has looked at for `idleMs` back on disk. Call it every minute or so. */
  sweep(idleMs: number, now = Date.now()): void {
    for (const [code, room] of this.rooms) {
      if (!room.idle()) {
        this.idleSince.delete(code);
        continue;
      }
      const since = this.idleSince.get(code) ?? now;
      this.idleSince.set(code, since);
      if (now - since < idleMs) continue;
      room.close();
      this.rooms.delete(code);
      this.idleSince.delete(code);
      this.parked.set(code, { dir: room.dir, tokens: new Set([...room.seats.values()].map((s) => s.token)) });
    }
  }

  private newCode(): string {
    for (let i = 0; i < 1000; i++) {
      let code = '';
      for (let k = 0; k < 4; k++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      if (!this.rooms.has(code) && !fs.existsSync(path.join(this.opts.dataDir, 'games', code))) return code;
    }
    throw new Error('could not allocate a room code');
  }

  create(): Room {
    const room = Room.create(this.newCode(), this.opts);
    this.rooms.set(room.code, room);
    return room;
  }

  /**
   * A new room for another game with the same table: the same settings, rules and bots (with their
   * names and strategies). People join it themselves from the end screen. Asking again returns the
   * same room while it is still in its lobby.
   */
  rematch(room: Room, byName: string): Room {
    const existing = room.rematch ? this.get(room.rematch.room) : undefined;
    if (existing && existing.state.phase === 'lobby') return existing;
    const next = this.create();
    const st = room.state.settings;
    const patch = Object.fromEntries(
      (['discardLimit', 'victoryPoints', 'map', 'turnSeconds', 'expansions'] as const).filter((k) => st[k] !== undefined).map((k) => [k, st[k]]),
    );
    if (Object.keys(patch).length) next.appendEvents([{ type: 'SettingsChanged', ...patch }]);
    for (const rule of room.state.rules) next.appendEvents([{ type: 'RuleToggled', rule, enabled: true }]);
    for (const p of room.state.players) if (p.kind === 'bot') next.addBot(p.strategy ?? 'greedy', p.name);
    next.ops(`rematch of ${room.code}, started by ${byName}`);
    room.setRematch(next.code, byName);
    return next;
  }

  get(code: string | undefined): Room | undefined {
    if (!code) return undefined;
    const key = code.trim().toUpperCase();
    return this.rooms.get(key) ?? this.unpark(key);
  }

  /** Rooms still in the lobby, for the join screen. */
  lobbies() {
    return [...this.rooms.values()].filter((r) => r.state.phase === 'lobby').map((r) => r.summary());
  }

  findByToken(token: string, code?: string) {
    const key = code?.trim().toUpperCase();
    const loaded = key ? [this.rooms.get(key)].filter((r): r is Room => !!r) : [...this.rooms.values()];
    for (const room of loaded) {
      const seat = room.findSeatByToken(token);
      if (seat) return { room, seat };
    }
    // a finished game on disk is only loaded for one of its own players
    for (const [c, p] of this.parked) {
      if ((key && c !== key) || !p.tokens.has(token)) continue;
      const room = this.get(c);
      const seat = room?.findSeatByToken(token);
      if (room && seat) return { room, seat };
    }
    return undefined;
  }

  /** Create a new room from the first `seq` events of `room`. Seat tokens carry over. */
  fork(room: Room, seq: number): Room {
    const max = room.seq;
    if (seq < 1 || seq > max) throw new Error(`seq must be between 1 and ${max}`);
    const code = this.newCode();
    const dir = path.join(this.opts.dataDir, 'games', code);
    room.copyPrefixTo(dir, seq);
    const forked = Room.load(dir, this.opts);
    forked.ops(`forked from ${room.code} at seq ${seq}`);
    this.rooms.set(code, forked);
    return forked;
  }

  close(): void {
    for (const r of this.rooms.values()) r.close();
    this.rooms.clear();
    this.parked.clear();
  }
}

/** A game whose last snapshot is final and covers the whole log: nothing will happen in it until someone opens it. */
function finishedOnDisk(dir: string): boolean {
  const snap = readJson<Snapshot>(snapshotPath(dir));
  return snap?.state?.phase === 'finished' && snap.seq === countEvents(dir);
}

function tokensOnDisk(dir: string): Set<string> {
  const seats = readJson<Record<string, { token: string }>>(path.join(dir, 'seats.json')) ?? {};
  return new Set(Object.values(seats).map((s) => s.token));
}
