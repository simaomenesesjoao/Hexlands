import { PROTOCOL_VERSION, type Command, type ServerMessage } from '@hexlands/engine';

export type Update = Extract<ServerMessage, { t: 'update' }>;
export type Welcome = Extract<ServerMessage, { t: 'welcome' }>;
export type Notice = Extract<ServerMessage, { t: 'notice' }>;
export type Rematch = Extract<ServerMessage, { t: 'rematch' }>;

export interface Session {
  room: string;
  token: string;
}
const STORAGE_KEY = 'hexlands.session';

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}
function saveSession(s: Session | null): void {
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable (private mode): reconnect-after-refresh just won't work */
  }
}

export type Intro = { name: string; create: true } | { name: string; room: string };

export interface NetEvents {
  onWelcome(w: Welcome): void;
  onUpdate(u: Update): void;
  onNotice(n: Notice): void;
  onError(code: string, message: string): void;
  onConnection(state: 'connecting' | 'open' | 'closed'): void;
  onReply(id: number, ok: boolean, error?: string, data?: unknown): void;
  onLeft(): void;
  onRematch(r: Rematch): void;
}

/** WebSocket connection with automatic reconnection to the same seat. */
export class Net {
  private ws: WebSocket | null = null;
  private session: Session | null = loadSession();
  private intro: Intro | null = null;
  private retry = 0;
  private timer: number | undefined;
  private nextId = 1;
  private stopped = false;
  /** A planned restart: retry every second instead of backing off. */
  private quick = 0;

  constructor(private ev: NetEvents) {}

  get hasSession(): boolean {
    return !!this.session;
  }

  /** Reconnect to a remembered seat (page refresh). */
  resume(): void {
    if (this.session) this.open();
  }

  join(intro: Intro): void {
    this.intro = intro;
    this.session = null;
    this.stopped = false;
    this.open();
  }

  leaveLocally(): void {
    this.stopped = true;
    this.session = null;
    this.intro = null;
    saveSession(null);
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }

  private open(): void {
    clearTimeout(this.timer);
    this.ws?.close();
    this.ev.onConnection('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.quick = 0;
      this.ev.onConnection('open');
      if (this.session) ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL_VERSION, token: this.session.token, room: this.session.room }));
      else if (this.intro) ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL_VERSION, ...this.intro }));
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as ServerMessage;
      switch (msg.t) {
        case 'welcome':
          this.session = { room: msg.room, token: msg.token };
          this.intro = null;
          saveSession(this.session);
          this.ev.onWelcome(msg);
          break;
        case 'update':
          this.ev.onUpdate(msg);
          break;
        case 'notice':
          if (msg.kind === 'restart') {
            this.quick = 30;
            this.retry = 0;
          }
          this.ev.onNotice(msg);
          break;
        case 'rematch':
          this.ev.onRematch(msg);
          break;
        case 'ack':
          if (msg.id !== undefined) this.ev.onReply(msg.id, true);
          break;
        case 'reject':
          if (msg.id !== undefined) this.ev.onReply(msg.id, false, msg.error);
          break;
        case 'adminResult':
          if (msg.id !== undefined) this.ev.onReply(msg.id, msg.ok, msg.error, msg.data);
          break;
        case 'error':
          if (msg.code === 'bad_token' || msg.code === 'kicked' || msg.code === 'protocol') {
            this.leaveLocally();
            this.ev.onLeft();
          }
          this.ev.onError(msg.code, msg.message);
          break;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ev.onConnection('closed');
      if (this.stopped || (!this.session && !this.intro)) return;
      const delay = this.quick-- > 0 ? 1000 : Math.min(5000, 500 * 2 ** this.retry++);
      this.timer = window.setTimeout(() => this.open(), delay);
    };
  }

  private send(m: object): number {
    const id = this.nextId++;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ ...m, id }));
    else this.ev.onReply(id, false, 'not connected');
    return id;
  }

  command(command: Record<string, unknown> | Command): number {
    const { player: _player, ...wire } = command as Record<string, unknown>;
    return this.send({ t: 'command', command: wire });
  }
  rematch(): void {
    this.send({ t: 'rematch' });
  }
  addBot(strategy: string): void {
    this.send({ t: 'addBot', strategy });
  }
  kick(player: string): void {
    this.send({ t: 'kick', player });
  }
  admin(request: Record<string, unknown>): number {
    return this.send({ t: 'admin', request });
  }
}
