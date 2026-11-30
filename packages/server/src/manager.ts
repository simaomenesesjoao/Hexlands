import fs from 'node:fs';
import path from 'node:path';
import { Room, type RoomOptions } from './room.ts';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export class RoomManager {
  rooms = new Map<string, Room>();

  constructor(readonly opts: RoomOptions) {}

  /** Restore every game found on disk (used at startup, so a restart resumes games). */
  loadAll(): void {
    const root = path.join(this.opts.dataDir, 'games');
    if (!fs.existsSync(root)) return;
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (!fs.statSync(dir).isDirectory() || !fs.existsSync(path.join(dir, 'events.jsonl'))) continue;
      try {
        const room = Room.load(dir, this.opts);
        this.rooms.set(room.code, room);
        this.opts.log(`restored room ${room.code} (${room.state.phase}, ${room.events.length} events${room.status === 'diverged' ? ', DIVERGED' : ''})`);
        room.resume();
      } catch (err) {
        this.opts.log(`could not restore ${name}: ${(err as Error).message}`);
      }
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
    return code ? this.rooms.get(code.trim().toUpperCase()) : undefined;
  }

  /** Rooms still in the lobby, for the join screen. */
  lobbies() {
    return [...this.rooms.values()].filter((r) => r.state.phase === 'lobby').map((r) => r.summary());
  }

  findByToken(token: string, code?: string) {
    const candidates = code ? [this.get(code)].filter((r): r is Room => !!r) : [...this.rooms.values()];
    for (const room of candidates) {
      const seat = room.findSeatByToken(token);
      if (seat) return { room, seat };
    }
    return undefined;
  }

  /** Create a new room from the first `seq` events of `room`. Seat tokens carry over. */
  fork(room: Room, seq: number): Room {
    const max = room.events.length;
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
  }
}
