import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION,
  STRATEGIES,
  chooseCommand,
  mulberry32,
  type Command,
  type ServerMessage,
} from '@hexlands/engine';
import { startServer, type RunningServer } from '../src/index.ts';

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hexlands-test-'));
}

export async function testServer(dataDir = tmpDir(), extra: Partial<Parameters<typeof startServer>[0]> = {}): Promise<RunningServer & { dataDir: string }> {
  const s = await startServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    botDelayMs: [0, 0],
    snapshotEvery: 10,
    rateLimit: 2000,
    log: () => undefined,
    ...extra,
  });
  return Object.assign(s, { dataDir });
}

type Update = Extract<ServerMessage, { t: 'update' }>;

export class TestClient {
  ws!: WebSocket;
  messages: ServerMessage[] = [];
  updates: Update[] = [];
  welcome: Extract<ServerMessage, { t: 'welcome' }> | null = null;
  errors: Extract<ServerMessage, { t: 'error' }>[] = [];
  closed = false;
  private waiters: (() => void)[] = [];
  private nextId = 1;
  private pending = new Map<number, (m: ServerMessage) => void>();

  static async connect(port: number): Promise<TestClient> {
    const c = new TestClient();
    c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    c.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMessage;
      c.messages.push(m);
      if (m.t === 'update') c.updates.push(m);
      if (m.t === 'welcome') c.welcome = m;
      if (m.t === 'error') c.errors.push(m);
      if ((m.t === 'ack' || m.t === 'reject' || m.t === 'adminResult') && m.id !== undefined) {
        c.pending.get(m.id)?.(m);
        c.pending.delete(m.id);
      }
      for (const w of c.waiters.splice(0)) w();
    });
    c.ws.on('close', () => {
      c.closed = true;
      for (const w of c.waiters.splice(0)) w();
    });
    await new Promise<void>((resolve, reject) => {
      c.ws.once('open', () => resolve());
      c.ws.once('error', reject);
    });
    return c;
  }

  get last(): Update | undefined {
    return this.updates.at(-1);
  }

  send(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  hello(h: Record<string, unknown>): void {
    this.send({ t: 'hello', protocol: PROTOCOL_VERSION, ...h });
  }

  /** Resolves once `pred` holds for this client (checked after every message). */
  async waitFor(pred: (c: TestClient) => boolean, ms = 15000, what = 'condition'): Promise<void> {
    const deadline = Date.now() + ms;
    while (!pred(this)) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 100));
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  request(msg: Record<string, unknown>): Promise<ServerMessage> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.send({ ...msg, id });
    });
  }

  command(command: object) {
    return this.request({ t: 'command', command });
  }
  admin(request: object) {
    return this.request({ t: 'admin', request });
  }

  close(): void {
    this.ws.close();
  }
}

/** Creates a room as host and returns the connected client. */
export async function createRoom(port: number, name = 'Host'): Promise<TestClient> {
  const c = await TestClient.connect(port);
  c.hello({ name, create: true });
  await c.waitFor((x) => !!x.welcome && !!x.last, 5000, 'welcome');
  return c;
}

export async function joinRoom(port: number, room: string, name: string, extra: Record<string, unknown> = {}): Promise<TestClient> {
  const c = await TestClient.connect(port);
  c.hello({ name, room, ...extra });
  await c.waitFor((x) => !!x.welcome || x.errors.length > 0, 5000, 'welcome');
  return c;
}

/**
 * An external bot that plays purely through the public WebSocket protocol, using the same
 * strategies the server's built-in bots use. Acts on every update it can act on.
 */
export class ExternalBot {
  busy = false;
  moves = 0;
  constructor(
    readonly client: TestClient,
    readonly strategy = 'greedy',
    private rng = mulberry32(99),
  ) {
    this.pump();
  }

  private async pump(): Promise<void> {
    let seenSeq = -1;
    for (;;) {
      if (this.client.closed) return;
      const upd = this.client.last;
      if (upd && upd.seq !== seenSeq && !this.busy) {
        seenSeq = upd.seq;
        if (upd.view.phase === 'finished') return;
        if (upd.view.phase === 'setup' || upd.view.phase === 'playing') {
          const legal = upd.legal;
          if (legal.commands.length || legal.parameterized.length) {
            const cmd = chooseCommand(STRATEGIES[this.strategy], upd.view, legal, this.rng);
            if (cmd) {
              this.busy = true;
              const { player: _p, ...wire } = cmd as Command & { player: string };
              const res = await this.client.command(wire);
              this.busy = false;
              if (res.t === 'ack') this.moves++;
              seenSeq = -1; // re-evaluate against the newest update
              continue;
            }
          }
        }
      }
      await new Promise((r) => setTimeout(r, 2));
    }
  }
}
