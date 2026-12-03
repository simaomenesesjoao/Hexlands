import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROTOCOL_VERSION,
  STRATEGIES,
  applyEvent,
  chooseCommand,
  Ledger,
  decide,
  initialState,
  legalCommands,
  player as playerOf,
  playersToAct,
  redactEvent,
  replay,
  stateHash,
  turnSecondsOf,
  viewFor,
  type Command,
  type GameEvent,
  type GameState,
  type LoggedEvent,
  type PlayerId,
  type PlayerKind,
  type Rng,
  type ServerMessage,
} from '@hexlands/engine';
import { EventLog, diffJson, readEvents, readJson, snapshotPath, writeJsonAtomic, type Snapshot } from './eventlog.ts';

export interface Conn {
  send(msg: ServerMessage): void;
  close(code?: number, reason?: string): void;
}

export interface Seat {
  playerId: PlayerId;
  token: string;
  conn: Conn | null;
  /** External bots only: the server plays for the seat after this long without a move. */
  timeoutMs?: number;
}

export interface RoomOptions {
  dataDir: string;
  /** Pause before a built-in bot moves, [min, max] ms. */
  botDelayMs: [number, number];
  /** Write a snapshot (with state hash) every N events. */
  snapshotEvery: number;
  rng: Rng;
  log: (msg: string) => void;
  /** Current build id of the running code, sent in `welcome` so clients can detect updates. */
  getBuild?: () => string | null;
  /** How long a bot waits for connected people to answer its trade offer before moving on (default 15 s). */
  offerWaitMs?: number;
  /**
   * Version of the engine code (a hash of its sources), stored in each snapshot. Loading a room starts
   * from a snapshot that this same version wrote; after a code change it replays the whole log instead
   * and checks it against the snapshot, which is how changed rules that rewrite history are caught.
   * Unset: always replay the whole log.
   */
  codeVersion?: string;
}

/** Events kept in memory per room (the newest ones); the full log stays on disk. */
export const RECENT_EVENTS = 200;

export const cryptoRng: Rng = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;

const BOT_NAMES = ['Ada', 'Bo', 'Cy', 'Dot', 'Eli', 'Fay', 'Gus', 'Hal'];

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export class Room {
  state: GameState = initialState();
  /** The newest events, at least RECENT_EVENTS of them once the game has that many. All of them: allEvents(). */
  recent: LoggedEvent[] = [];
  /** How this room was last loaded: from a snapshot, or by replaying its whole log. */
  loadedFrom: 'snapshot' | 'replay' | 'new' = 'new';
  /** What each bot has worked out about the others' hands (rebuilt from the log after a restart). */
  private ledgers = new Map<PlayerId, Ledger>();
  seats = new Map<PlayerId, Seat>();
  status: 'ok' | 'diverged' = 'ok';
  /** Once the game is over: the room of its rematch, and who started it. */
  rematch: { room: string; by: string } | null = null;
  divergence: { seq: number; diff: string[] } | null = null;
  private log!: EventLog;
  private timers = new Map<PlayerId, NodeJS.Timeout>();
  /** Turn clocks: server-side only, not part of the game log. `timer` is null once the clock has run out. */
  private clocks = new Map<PlayerId, { at: number; timer: NodeJS.Timeout | null }>();
  /** Players whose clock ran out: the server plays for them until they have nothing left to do. */
  private forced = new Set<PlayerId>();
  private forcedTimers = new Map<PlayerId, NodeJS.Timeout>();
  private lastSnapshotSeq = 0;
  private closed = false;

  private constructor(
    readonly code: string,
    readonly dir: string,
    readonly opts: RoomOptions,
  ) {}

  // ------------------------------------------------------------ lifecycle

  /** (Re)start server-side players after a restore. */
  resume(): void {
    this.scheduleBots();
  }

  static create(code: string, opts: RoomOptions): Room {
    const dir = path.join(opts.dataDir, 'games', code);
    if (fs.existsSync(dir)) throw new Error(`room ${code} already exists`);
    const room = new Room(code, dir, opts);
    room.log = EventLog.open(dir).log;
    room.appendEvents([{ type: 'GameCreated', gameId: code, settings: { minPlayers: 2, maxPlayers: 4 } }]);
    room.saveSeats();
    return room;
  }

  /**
   * Rebuild a room from its directory. With a snapshot written by the same engine code, start from it
   * and apply the events after it. Otherwise replay the whole log, check it against the snapshot, and
   * (if they agree) write a new snapshot so the next load is quick.
   */
  static load(dir: string, opts: RoomOptions): Room {
    const code = path.basename(dir);
    const room = new Room(code, dir, opts);
    const opened = EventLog.open(dir);
    const events = opened.events;
    room.log = opened.log;
    if (opened.repaired) room.ops('dropped a torn last line from events.jsonl (crash during write?)');

    const snap = readJson<Snapshot>(snapshotPath(dir));
    let state: GameState;
    if (snap && opts.codeVersion && snap.code === opts.codeVersion && snap.seq <= events.length && stateHash(snap.state) === snap.hash) {
      state = snap.state;
      for (let i = snap.seq; i < events.length; i++) state = applyEvent(state, events[i]);
      room.lastSnapshotSeq = snap.seq;
      room.loadedFrom = 'snapshot';
    } else {
      state = initialState();
      let atSnapshot: GameState | null = null;
      for (const e of events) {
        state = applyEvent(state, e);
        if (snap && e.seq === snap.seq) atSnapshot = state;
      }
      room.lastSnapshotSeq = snap?.seq ?? 0;
      room.loadedFrom = 'replay';
      if (snap) {
        if (snap.seq > events.length) {
          room.status = 'diverged';
          room.divergence = { seq: snap.seq, diff: [`snapshot is at seq ${snap.seq} but the log only has ${events.length} events`] };
        } else if (atSnapshot && stateHash(atSnapshot) !== snap.hash) {
          room.status = 'diverged';
          room.divergence = { seq: snap.seq, diff: diffJson(snap.state, atSnapshot) };
        }
        if (room.status === 'diverged') {
          room.ops(`DIVERGED at seq ${snap.seq}: replaying the log gives a different state than the snapshot:\n${room.divergence!.diff.join('\n')}`);
        }
      }
    }
    room.state = state;
    room.recent = events.slice(-RECENT_EVENTS);
    if (room.loadedFrom === 'replay' && room.status === 'ok' && opts.codeVersion && events.length > 0) room.writeSnapshot();
    room.rematch = readJson<{ room: string; by: string }>(path.join(dir, 'rematch.json')) ?? null;
    const seats = readJson<Record<PlayerId, { token: string; timeoutMs?: number }>>(path.join(dir, 'seats.json')) ?? {};
    for (const p of room.state.players) {
      const s = seats[p.id];
      room.seats.set(p.id, { playerId: p.id, token: s?.token ?? crypto.randomUUID(), conn: null, timeoutMs: s?.timeoutMs });
    }
    return room;
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const c of this.clocks.values()) if (c.timer) clearTimeout(c.timer);
    for (const t of this.forcedTimers.values()) clearTimeout(t);
    this.clocks.clear();
    this.forcedTimers.clear();
    for (const s of this.seats.values()) s.conn?.close(1001, 'server shutting down');
    this.log.close();
  }

  /** Number of events in the log. */
  get seq(): number {
    return this.log.lastSeq;
  }

  /** The whole log, read from disk (the room only keeps the newest events in memory). */
  allEvents(): LoggedEvent[] {
    const events = readEvents(this.dir);
    if (events.length !== this.log.lastSeq) throw new Error(`room ${this.code}: the log on disk has ${events.length} events, expected ${this.log.lastSeq}`);
    return events;
  }

  /** A finished game nobody is looking at, with its final state on disk: safe to drop from memory. */
  idle(): boolean {
    return this.state.phase === 'finished' && this.lastSnapshotSeq === this.log.lastSeq && ![...this.seats.values()].some((s) => s.conn);
  }

  ops(message: string): void {
    const line = `${new Date().toISOString()} ${message}\n`;
    try {
      fs.appendFileSync(path.join(this.dir, 'ops.log'), line);
    } catch {
      /* ignore */
    }
    this.opts.log(`[${this.code}] ${message}`);
  }

  private saveSeats(): void {
    const out: Record<string, { token: string; timeoutMs?: number }> = {};
    for (const s of this.seats.values()) out[s.playerId] = { token: s.token, timeoutMs: s.timeoutMs };
    writeJsonAtomic(path.join(this.dir, 'seats.json'), out);
  }

  // -------------------------------------------------------------- seats

  addPlayer(name: string, kind: PlayerKind, strategy?: string, timeoutMs?: number): Result<{ playerId: PlayerId; token: string }> {
    const used = [...this.seats.keys(), ...this.state.players.map((p) => p.id)].map((id) => Number(id.slice(1)) || 0);
    const playerId = `p${Math.max(0, ...used) + 1}`;
    const res = this.submit(playerId, { type: 'JoinGame', player: playerId, name, kind, ...(strategy ? { strategy } : {}) }, true);
    if (!res.ok) return res;
    const token = crypto.randomUUID();
    this.seats.set(playerId, { playerId, token, conn: null, timeoutMs });
    this.saveSeats();
    this.scheduleBots();
    return { ok: true, playerId, token };
  }

  addBot(strategy = 'greedy', named?: string): Result<{ playerId: PlayerId }> {
    const taken = new Set(this.state.players.map((p) => p.name));
    const name = named && !taken.has(named) ? named : `${BOT_NAMES.find((n) => !taken.has(`${n} (bot)`)) ?? `Bot${this.state.players.length + 1}`} (bot)`;
    const res = this.addPlayer(name.slice(0, 24), 'bot', STRATEGIES[strategy] ? strategy : 'greedy');
    return res.ok ? { ok: true, playerId: res.playerId } : res;
  }

  removeSeat(playerId: PlayerId): void {
    this.seats.delete(playerId);
    this.saveSeats();
  }

  findSeatByToken(token: string): Seat | undefined {
    for (const s of this.seats.values()) if (s.token === token) return s;
    return undefined;
  }

  attach(playerId: PlayerId, conn: Conn): void {
    const seat = this.seats.get(playerId);
    if (!seat) return;
    if (seat.conn && seat.conn !== conn) seat.conn.close(4000, 'replaced by a newer connection');
    seat.conn = conn;
    conn.send({ t: 'welcome', protocol: PROTOCOL_VERSION, room: this.code, playerId, token: seat.token, host: this.state.hostId === playerId, build: this.opts.getBuild?.() ?? undefined });
    this.sendUpdate(seat, this.recent.slice(-RECENT_EVENTS), true);
    if (this.rematch) conn.send({ t: 'rematch', ...this.rematch });
  }

  /** Remember the rematch room and tell everyone at this table. */
  setRematch(room: string, by: string): void {
    this.rematch = { room, by };
    writeJsonAtomic(path.join(this.dir, 'rematch.json'), this.rematch);
    for (const seat of this.seats.values()) seat.conn?.send({ t: 'rematch', ...this.rematch });
  }

  /** Send a notice to everyone currently connected to this room. */
  notify(notice: Extract<ServerMessage, { t: 'notice' }>): void {
    for (const seat of this.seats.values()) seat.conn?.send(notice);
  }

  detach(conn: Conn): void {
    for (const s of this.seats.values()) if (s.conn === conn) s.conn = null;
  }

  connected(playerId: PlayerId): boolean {
    return !!this.seats.get(playerId)?.conn;
  }

  // ------------------------------------------------------------ commands

  /**
   * Validate and apply a command. `internal` skips the "room must be healthy" guard for lobby plumbing.
   */
  submit(playerId: PlayerId, cmd: Command, internal = false): Result<{ events: LoggedEvent[] }> {
    if (this.status !== 'ok' && !internal) return { ok: false, error: 'this game is paused: its log and snapshot disagree (host: see admin)' };
    const d = decide(this.state, cmd, { rng: this.opts.rng });
    if (!d.ok) return d;
    const stamped = this.persist(d.events, d.state);
    // The seat just acted: restart any server-side timeout for it.
    const t = this.timers.get(playerId);
    if (t) {
      clearTimeout(t);
      this.timers.delete(playerId);
    }
    this.scheduleBots();
    return { ok: true, events: stamped };
  }

  /** Append events that did not come from a command (admin tools). */
  appendEvents(events: GameEvent[]): LoggedEvent[] {
    let state = this.state;
    for (const e of events) state = applyEvent(state, e);
    const stamped = this.persist(events, state);
    this.scheduleBots();
    return stamped;
  }

  private persist(events: GameEvent[], newState: GameState): LoggedEvent[] {
    const stamped = this.log.append(events);
    this.recent.push(...stamped);
    if (this.recent.length > 2 * RECENT_EVENTS) this.recent.splice(0, this.recent.length - RECENT_EVENTS);
    this.state = newState;
    this.maybeSnapshot();
    this.syncClocks(); // before broadcasting, so the update carries the new deadlines
    this.broadcast(stamped);
    return stamped;
  }

  private maybeSnapshot(): void {
    const seq = this.log.lastSeq;
    if (seq === this.lastSnapshotSeq) return;
    if (seq - this.lastSnapshotSeq < this.opts.snapshotEvery && this.state.phase !== 'finished') return;
    this.writeSnapshot();
  }

  private writeSnapshot(): void {
    const seq = this.log.lastSeq;
    writeJsonAtomic(snapshotPath(this.dir), { seq, hash: stateHash(this.state), state: this.state, code: this.opts.codeVersion } satisfies Snapshot);
    this.lastSnapshotSeq = seq;
  }

  // ----------------------------------------------------------- broadcast

  private sendUpdate(seat: Seat, events: LoggedEvent[], history: boolean): void {
    if (!seat.conn) return;
    seat.conn.send({
      t: 'update',
      seq: this.log.lastSeq,
      history,
      events: events.map((e) => ({ ...redactEvent(e, seat.playerId), seq: e.seq, ts: e.ts })),
      view: viewFor(this.state, seat.playerId),
      legal: legalCommands(this.state, seat.playerId),
      rules: this.state.rules,
      status: this.status,
      timer: { now: Date.now(), deadlines: Object.fromEntries([...this.clocks].filter(([, c]) => c.timer).map(([id, c]) => [id, c.at])) },
    });
  }

  broadcast(events: LoggedEvent[]): void {
    for (const seat of this.seats.values()) this.sendUpdate(seat, events, false);
  }

  // ---------------------------------------------------------------- bots

  private scheduleBots(): void {
    if (this.closed) return;
    this.syncClocks();
    const actors = new Set(this.status === 'ok' ? playersToAct(this.state) : []);
    for (const [id, t] of this.timers) {
      if (!actors.has(id)) {
        clearTimeout(t);
        this.timers.delete(id);
      }
    }
    for (const id of actors) {
      if (this.timers.has(id)) continue;
      const p = playerOf(this.state, id);
      if (!p) continue;
      let delay: number | null = null;
      if (p.kind === 'bot') {
        const [lo, hi] = this.opts.botDelayMs;
        delay = lo + Math.random() * Math.max(0, hi - lo);
      } else if (p.kind === 'external') {
        delay = this.seats.get(id)?.timeoutMs ?? null;
      }
      if (delay === null) continue;
      this.timers.set(
        id,
        setTimeout(() => this.fireBot(id), delay),
      );
    }
  }

  // ---------------------------------------------------------- turn clocks

  /** Who is on the clock: the player whose turn it is (or who is placing in setup), or everyone who owes a discard. Bots never are. */
  private clockedPlayers(): PlayerId[] {
    const s = this.state;
    if (this.status !== 'ok' || turnSecondsOf(s) <= 0) return [];
    let ids: PlayerId[] = [];
    if (s.phase === 'setup' && s.setup) ids = [s.setup.order[s.setup.index]];
    else if (s.phase === 'playing' && s.turn) ids = s.turn.step === 'discard' ? Object.keys(s.turn.discards) : [s.turn.player];
    return ids.filter((id) => playerOf(s, id) && playerOf(s, id)!.kind !== 'bot');
  }

  /** Start clocks for players who just came on the clock; drop them for players who finished. Idempotent. */
  private syncClocks(): void {
    if (this.closed) return;
    const ids = new Set(this.clockedPlayers());
    for (const [id, c] of this.clocks) {
      if (ids.has(id)) continue;
      if (c.timer) clearTimeout(c.timer);
      this.clocks.delete(id);
      this.forced.delete(id);
    }
    const ms = turnSecondsOf(this.state) * 1000;
    for (const id of ids) {
      if (this.clocks.has(id)) continue;
      this.clocks.set(id, { at: Date.now() + ms, timer: setTimeout(() => this.clockExpired(id), ms) });
    }
  }

  private clockExpired(id: PlayerId): void {
    const c = this.clocks.get(id);
    if (!c || this.closed || !this.clockedPlayers().includes(id)) return;
    c.timer = null;
    this.ops(`turn clock ran out for ${id}; playing for them`);
    this.forced.add(id);
    this.appendEvents([{ type: 'TurnTimedOut', player: id }]);
    this.forcedStep(id);
  }

  /** Play one move for a player whose clock ran out, then carry on shortly until they have nothing left to do. */
  private forcedStep(id: PlayerId): void {
    this.forcedTimers.delete(id);
    if (this.closed || this.status !== 'ok' || !this.forced.has(id) || !playersToAct(this.state).includes(id)) {
      this.forced.delete(id);
      return;
    }
    const legal = legalCommands(this.state, id);
    const t = this.state.turn;
    const own = t && t.player === id ? t : null;
    // Do the minimum: roll, handle anything forced (robber, discard, setup placements), then end the turn.
    let cmd: Command | null | undefined =
      (own?.step === 'roll' && legal.commands.find((c) => c.type === 'RollDice')) ||
      (own?.step === 'main' && legal.commands.find((c) => c.type === 'EndTurn')) ||
      chooseCommand(STRATEGIES.greedy, viewFor(this.state, id), legal, this.opts.rng);
    let res = cmd ? this.submit(id, cmd) : null;
    if (!res || !res.ok) {
      cmd = legal.commands[Math.floor(this.opts.rng() * legal.commands.length)];
      res = cmd ? this.submit(id, cmd) : null;
    }
    if (this.forced.has(id)) this.forcedTimers.set(id, setTimeout(() => this.forcedStep(id), res && res.ok ? 400 : 1500));
  }

  /**
   * How much longer a bot should hold its turn for people to answer its open offer: connected humans it
   * offered to who have not answered yet, for up to `offerWaitMs` after the offer. 0 once someone has
   * accepted (the bot can trade) or everyone asked has answered.
   */
  offerWait(id: PlayerId): number {
    const limit = this.opts.offerWaitMs ?? 15_000;
    let wait = 0;
    for (const t of this.state.trades) {
      if (t.from !== id) continue;
      if (Object.values(t.responses).some(Boolean)) return 0;
      const pending = this.state.players.some((p) => p.id !== id && p.kind === 'human' && (!t.to || t.to.includes(p.id)) && t.responses[p.id] === undefined && this.connected(p.id));
      if (!pending) continue;
      let at = Date.now();
      for (let i = this.recent.length - 1; i >= 0; i--) {
        const e = this.recent[i];
        if (e.type === 'TradeProposed' && e.id === t.id) { at = e.ts; break; }
      }
      wait = Math.max(wait, at + limit - Date.now());
    }
    return Math.max(0, wait);
  }

  private fireBot(id: PlayerId): void {
    this.timers.delete(id);
    if (this.closed || this.status !== 'ok') return;
    if (!playersToAct(this.state).includes(id)) return;
    const p = playerOf(this.state, id)!;
    // people are still looking at this bot's offer: hold the turn (bots answer on their own timers)
    const hold = p.kind === 'bot' ? this.offerWait(id) : 0;
    if (hold > 0) {
      this.timers.set(id, setTimeout(() => this.fireBot(id), Math.min(hold, 1000)));
      return;
    }
    const strategy = STRATEGIES[p.strategy ?? ''] ?? STRATEGIES.greedy;
    const view = viewFor(this.state, id);
    const legal = legalCommands(this.state, id);
    const ledger = this.ledgers.get(id) ?? this.ledgers.set(id, new Ledger(id)).get(id)!;
    // A new ledger (after a restart) or one that fell behind the events kept in memory reads the whole log.
    const offset = this.log.lastSeq - this.recent.length;
    if (ledger.seen < offset) ledger.sync(this.allEvents());
    else ledger.sync(this.recent, offset);
    let cmd = chooseCommand(strategy, view, legal, this.opts.rng, ledger);
    let res = cmd ? this.submit(id, cmd) : null;
    if (!res || !res.ok) {
      // Strategy produced something unusable: fall back to any legal command so the game cannot wedge.
      const fallback = legal.commands[Math.floor(this.opts.rng() * legal.commands.length)];
      this.ops(`bot ${id} (${p.strategy ?? 'default'}) gave no usable command (${res && !res.ok ? res.error : 'none'}); falling back`);
      cmd = fallback;
      res = cmd ? this.submit(id, cmd) : null;
    }
    if (p.kind === 'external') this.ops(`timeout: played ${cmd?.type ?? 'nothing'} for external seat ${id}`);
    if (!res || !res.ok) {
      this.ops(`bot ${id} is stuck; retrying in 2s`);
      this.timers.set(
        id,
        setTimeout(() => this.fireBot(id), 2000),
      );
    }
  }

  // --------------------------------------------------------------- admin

  verify(): { ok: boolean; seq: number; liveHash: string; replayHash: string; diff: string[] } {
    const replayed = replay(this.allEvents());
    const liveHash = stateHash(this.state);
    const replayHash = stateHash(replayed);
    return {
      ok: liveHash === replayHash,
      seq: this.log.lastSeq,
      liveHash,
      replayHash,
      diff: liveHash === replayHash ? [] : diffJson(this.state, replayed),
    };
  }

  /** Accept what the current code makes of the log as the truth (after a reported divergence). */
  acceptReplay(): Result {
    this.state = replay(this.allEvents());
    this.status = 'ok';
    this.divergence = null;
    this.writeSnapshot();
    this.ops('host accepted the replayed state as the new truth');
    this.broadcast([]);
    this.scheduleBots();
    return { ok: true };
  }

  summary() {
    return {
      code: this.code,
      phase: this.state.phase,
      players: this.state.players.map((p) => ({ id: p.id, name: p.name, kind: p.kind })),
      host: this.state.players.find((p) => p.id === this.state.hostId)?.name ?? null,
      maxPlayers: this.state.settings.maxPlayers,
      seq: this.log.lastSeq,
    };
  }

  /** Copy events 1..seq into a fresh room directory (non-destructive "rewind"). */
  copyPrefixTo(newDir: string, seq: number): void {
    fs.mkdirSync(newDir, { recursive: true });
    const lines = this.allEvents().slice(0, seq).map((e) => JSON.stringify(e) + '\n');
    fs.writeFileSync(path.join(newDir, 'events.jsonl'), lines.join(''));
    const seatsFile = path.join(this.dir, 'seats.json');
    if (fs.existsSync(seatsFile)) fs.copyFileSync(seatsFile, path.join(newDir, 'seats.json'));
  }
}
