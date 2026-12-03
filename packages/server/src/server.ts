import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import crypto from 'node:crypto';
import {
  PROTOCOL_VERSION,
  describeApi,
  legalCommands,
  STRATEGIES,
  clientMessageSchema,
  type ClientMessage,
  type Command,
  type GameEvent,
  type ServerMessage,
} from '@hexlands/engine';
import { computeBuildId } from './build.ts';
import { RoomManager } from './manager.ts';
import { Room, cryptoRng, type Conn, type RoomOptions } from './room.ts';

export interface ServerOptions {
  port: number;
  host: string;
  dataDir: string;
  /** Directory with the built client, if any. */
  staticDir?: string;
  botDelayMs?: [number, number];
  /** How long a bot waits for people to answer its trade offer (default 15 s). */
  offerWaitMs?: number;
  snapshotEvery?: number;
  log?: (msg: string) => void;
  /** Max messages per second per connection (token bucket, burst of twice that). Default 50. */
  rateLimit?: number;
  /** Computes the build id of the running code. Default: a hash of `staticDir`. */
  buildId?: () => string;
  /** Version of the engine code, so a room can be loaded from its snapshot (see RoomOptions.codeVersion). */
  codeVersion?: string;
  /** A finished game nobody is connected to goes back to disk after this long. Default 10 minutes. */
  parkAfterMs?: number;
}

export interface RunningServer {
  port: number;
  manager: RoomManager;
  /** Current build id (changes when the client is rebuilt). */
  build(): string | null;
  /** Send a notice to every connected browser/bot, in all rooms. */
  announce(notice: Extract<ServerMessage, { t: 'notice' }>): void;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const log = options.log ?? ((m: string) => console.log(m));
  const hasStatic = !!options.staticDir && fs.existsSync(options.staticDir);
  const computeBuild = options.buildId ?? (hasStatic ? () => computeBuildId([options.staticDir!]) : () => null as unknown as string);
  let build: string | null = computeBuild() ?? null;
  const getBuild = () => build;
  // Secret for the operator endpoint POST /api/announce. Tunnelled requests also arrive from
  // 127.0.0.1, so loopback alone is not proof of being the operator.
  fs.mkdirSync(options.dataDir, { recursive: true });
  const tokenFile = path.join(options.dataDir, 'announce.token');
  if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, crypto.randomBytes(24).toString('hex'), { mode: 0o600 });
  const operatorToken = fs.readFileSync(tokenFile, 'utf8').trim();

  const roomOpts: RoomOptions = {
    dataDir: options.dataDir,
    botDelayMs: options.botDelayMs ?? [700, 1500],
    offerWaitMs: options.offerWaitMs,
    snapshotEvery: options.snapshotEvery ?? 25,
    rng: cryptoRng,
    log,
    getBuild,
    codeVersion: options.codeVersion,
  };
  const manager = new RoomManager(roomOpts);
  manager.loadAll();
  const parkAfterMs = options.parkAfterMs ?? 10 * 60_000;
  const sweeper = setInterval(() => manager.sweep(parkAfterMs), Math.min(60_000, Math.max(50, parkAfterMs / 2)));

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/rooms') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(manager.lobbies()));
      return;
    }
    if (url.pathname === '/api/describe') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ t: 'api', ...describeApi({ role: 'none', build, strategies: Object.keys(STRATEGIES) }) }, null, 2));
      return;
    }
    if (url.pathname === '/api/announce' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size < 8192) chunks.push(c);
      });
      req.on('end', () => {
        const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
        const ok = given.length === operatorToken.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(operatorToken));
        if (!ok) return void res.writeHead(401).end('unauthorized');
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString()) as { message?: string; reload?: boolean };
          const message = String(body.message ?? '').slice(0, 300);
          if (!message) return void res.writeHead(400).end('message required');
          announce({ t: 'notice', kind: body.reload === false ? 'info' : 'reload', message, build: build ?? undefined });
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, clients: sockets.size }));
        } catch {
          res.writeHead(400).end('bad json');
        }
      });
      return;
    }
    if (url.pathname === '/api/info') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, addresses: lanAddresses(), strategies: Object.keys(STRATEGIES) }));
      return;
    }
    serveStatic(options.staticDir, url.pathname, res, build);
  });

  const announce = (notice: Extract<ServerMessage, { t: 'notice' }>) => {
    const text = JSON.stringify(notice);
    for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(text);
  };
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 64 * 1024 });
  const sockets = new Set<WebSocket>();
  wss.on('connection', (ws) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    handleConnection(ws, manager, options.rateLimit ?? 50, getBuild);
  });
  // Rebuilding the client (npm run build) while the server runs: tell everyone to reload.
  let watcher: fs.FSWatcher | null = null;
  let debounce: NodeJS.Timeout | undefined;
  if (hasStatic) {
    try {
      watcher = fs.watch(options.staticDir!, { recursive: true }, () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          const next = computeBuild() ?? null;
          if (next === build) return;
          build = next;
          log(`client build changed (${build}); asking connected clients to reload`);
          announce({ t: 'notice', kind: 'reload', message: 'The game client was updated.', build: build ?? undefined });
        }, 1000);
      });
      watcher.on('error', () => undefined);
    } catch {
      /* recursive watching unsupported: restart-time detection still works */
    }
  }
  const heartbeat = setInterval(() => {
    for (const ws of sockets) {
      const s = ws as WebSocket & { alive?: boolean };
      if (s.alive === false) {
        ws.terminate();
        continue;
      }
      s.alive = false;
      ws.ping();
    }
  }, 20000);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port, options.host, () => resolve());
  });
  const port = (httpServer.address() as { port: number }).port;

  return {
    port,
    manager,
    build: getBuild,
    announce,
    async close() {
      clearInterval(heartbeat);
      clearInterval(sweeper);
      clearTimeout(debounce);
      watcher?.close();
      manager.close();
      for (const ws of sockets) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

function serveStatic(dir: string | undefined, pathname: string, res: http.ServerResponse, build: string | null): void {
  if (!dir || !fs.existsSync(dir)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<h1>Hexlands server</h1><p>The client has not been built yet (run <code>npm run build</code>).</p>');
    return;
  }
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(path.normalize(dir))) {
    res.writeHead(403).end();
    return;
  }
  const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(dir, 'index.html');
  try {
    let body: Buffer | string = fs.readFileSync(target);
    // Tell the page which build it is, so it can compare with the build in `welcome`.
    if (build && path.extname(target) === '.html') body = body.toString().replace('<head>', `<head><meta name="hexlands-build" content="${build}">`);
    res.writeHead(200, { 'content-type': MIME[path.extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}

// ---------------------------------------------------------------- sessions

interface Session {
  room: Room | null;
  playerId: string | null;
  tokens: number;
  last: number;
}

function handleConnection(ws: WebSocket, manager: RoomManager, rateLimit: number, getBuild: () => string | null): void {
  const sock = ws as WebSocket & { alive?: boolean };
  sock.alive = true;
  ws.on('pong', () => (sock.alive = true));
  const conn: Conn = {
    send: (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    close: (code, reason) => ws.close(code, reason),
  };
  const session: Session = { room: null, playerId: null, tokens: rateLimit * 2, last: Date.now() };
  const fail = (code: string, message: string) => conn.send({ t: 'error', code, message });

  ws.on('message', (data) => {
    // token bucket
    const now = Date.now();
    session.tokens = Math.min(rateLimit * 2, session.tokens + ((now - session.last) / 1000) * rateLimit);
    session.last = now;
    if (session.tokens < 1) {
      // Answer with the request id when there is one, so a client waiting for a reply never hangs.
      let id: unknown;
      try {
        id = (JSON.parse(data.toString()) as { id?: unknown }).id;
      } catch {
        id = undefined;
      }
      if (typeof id === 'number') conn.send({ t: 'reject', id, error: 'rate limited: too many messages, slow down' });
      return fail('rate_limited', 'too many messages, slow down');
    }
    session.tokens -= 1;

    let raw: unknown;
    try {
      raw = JSON.parse(data.toString());
    } catch {
      return fail('bad_json', 'message is not valid JSON');
    }
    const parsed = clientMessageSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return fail('bad_message', `${issue.path.join('.') || 'message'}: ${issue.message}`);
    }
    try {
      handleMessage(parsed.data, session, conn, manager, fail, getBuild);
    } catch (err) {
      fail('internal', (err as Error).message);
    }
  });
  ws.on('close', () => session.room?.detach(conn));
  ws.on('error', () => undefined);
}

function handleMessage(
  msg: ClientMessage,
  session: Session,
  conn: Conn,
  manager: RoomManager,
  fail: (code: string, message: string) => void,
  getBuild: () => string | null,
): void {
  if (msg.t === 'ping') return conn.send({ t: 'pong' });

  if (msg.t === 'describe') {
    const r = session.room;
    const me = session.playerId;
    const seated = !!r && !!me;
    conn.send({
      t: 'api',
      ...describeApi({
        role: !seated ? 'none' : r.state.hostId === me ? 'host' : 'player',
        build: getBuild(),
        strategies: Object.keys(STRATEGIES),
        ...(seated ? { playerId: me, room: r.code, phase: r.state.phase, legal: legalCommands(r.state, me) } : {}),
      }),
    });
    return;
  }

  if (msg.t === 'hello') {
    if (session.room) return fail('already_joined', 'this connection already has a seat');
    if (msg.protocol !== PROTOCOL_VERSION) {
      fail('protocol', `server speaks protocol ${PROTOCOL_VERSION}, client sent ${msg.protocol}; please update`);
      return conn.close(4001, 'protocol mismatch');
    }
    if (msg.token) {
      const found = manager.findByToken(msg.token, msg.room);
      if (!found) return fail('bad_token', 'unknown seat token (the game may have been deleted)');
      session.room = found.room;
      session.playerId = found.seat.playerId;
      if (msg.turnTimeoutSec !== undefined) found.seat.timeoutMs = msg.turnTimeoutSec * 1000;
      found.room.attach(found.seat.playerId, conn);
      return;
    }
    const name = (msg.name ?? '').trim();
    if (!name) return fail('name_required', 'a name is required to join');
    let room: Room | undefined;
    if (msg.create) room = manager.create();
    else {
      room = manager.get(msg.room);
      if (!room) return fail('no_such_room', 'no room with that code');
      if (room.state.phase !== 'lobby') return fail('already_started', 'that game has already started; reconnect with your token');
    }
    const joined = room.addPlayer(name, msg.kind, msg.strategy, msg.turnTimeoutSec ? msg.turnTimeoutSec * 1000 : undefined);
    if (!joined.ok) return fail('join_failed', joined.error);
    session.room = room;
    session.playerId = joined.playerId;
    room.attach(joined.playerId, conn);
    return;
  }

  const room = session.room;
  const me = session.playerId;
  if (!room || !me) return fail('not_joined', 'send a hello message first');

  switch (msg.t) {
    case 'command': {
      const cmd = { ...msg.command, player: me } as Command;
      if (cmd.type === 'LeaveGame' && room.state.phase !== 'lobby') {
        // Leaving a started game: a bot takes over the seat so the others can carry on.
        conn.send({ t: 'ack', id: msg.id });
        if (room.state.phase !== 'finished') {
          room.ops(`player ${me} left mid-game; seat handed to a bot`);
          room.appendEvents([{ type: 'PlayerControllerChanged', player: me, kind: 'bot', strategy: 'greedy' }]);
        }
        room.removeSeat(me);
        room.detach(conn);
        session.room = null;
        session.playerId = null;
        conn.close(1000, 'left the game');
        return;
      }
      const res = room.submit(me, cmd);
      if (!res.ok) return conn.send({ t: 'reject', id: msg.id, error: res.error });
      conn.send({ t: 'ack', id: msg.id });
      if (cmd.type === 'LeaveGame') {
        room.removeSeat(me);
        room.detach(conn);
        session.room = null;
        session.playerId = null;
        conn.close(1000, 'left the game');
      }
      return;
    }
    case 'addBot': {
      if (room.state.hostId !== me) return fail('not_host', 'only the host can add bots');
      if (room.state.phase !== 'lobby') return fail('already_started', 'the game has already started');
      const res = room.addBot(msg.strategy);
      if (!res.ok) fail('add_failed', res.error);
      return;
    }
    case 'kick': {
      if (room.state.hostId !== me) return fail('not_host', 'only the host can remove players');
      if (room.state.phase !== 'lobby') return fail('already_started', 'the game has already started');
      if (msg.player === me) return fail('bad_target', 'cannot kick yourself');
      const seat = room.seats.get(msg.player);
      const res = room.submit(msg.player, { type: 'LeaveGame', player: msg.player });
      if (!res.ok) return fail('kick_failed', res.error);
      seat?.conn?.send({ t: 'error', code: 'kicked', message: 'the host removed you from the game' });
      seat?.conn?.close(4002, 'kicked');
      room.removeSeat(msg.player);
      return;
    }
    case 'rematch': {
      if (room.state.phase !== 'finished') return fail('not_finished', 'a rematch can only start once the game is over');
      const by = room.state.players.find((p) => p.id === me)?.name ?? me;
      try {
        const before = room.rematch?.room;
        const next = manager.rematch(room, by);
        // a new rematch was announced to the whole table; an existing one is sent to whoever asked
        if (before === next.code) conn.send({ t: 'rematch', room: next.code, by: room.rematch?.by ?? by });
      } catch (err) {
        fail('rematch_failed', (err as Error).message);
      }
      return;
    }
    case 'admin': {
      if (room.state.hostId !== me) return conn.send({ t: 'adminResult', id: msg.id, ok: false, error: 'only the host can use admin tools' });
      return handleAdmin(msg, room, manager, conn, getBuild);
    }
  }
}

function handleAdmin(msg: Extract<ClientMessage, { t: 'admin' }>, room: Room, manager: RoomManager, conn: Conn, getBuild: () => string | null): void {
  const reply = (ok: boolean, data?: unknown, error?: string) => conn.send({ t: 'adminResult', id: msg.id, ok, data, error } as ServerMessage);
  const req = msg.request;
  switch (req.action) {
    case 'inject': {
      const { seq: _s, ts: _t, v: _v, ...event } = req.event as Record<string, unknown>;
      room.ops(`admin inject: ${JSON.stringify(event)}`);
      const stamped = room.appendEvents([event as unknown as GameEvent]);
      return reply(true, { seq: stamped[0]?.seq });
    }
    case 'fork': {
      try {
        const forked = manager.fork(room, req.seq);
        return reply(true, { room: forked.code, seq: req.seq });
      } catch (err) {
        return reply(false, undefined, (err as Error).message);
      }
    }
    case 'verify':
      return reply(true, room.verify());
    case 'botify': {
      const p = room.state.players.find((x) => x.id === req.player);
      if (!p) return reply(false, undefined, 'no such player');
      room.ops(`admin botify ${req.player}`);
      room.appendEvents([{ type: 'PlayerControllerChanged', player: req.player, kind: 'bot', strategy: STRATEGIES[req.strategy ?? ''] ? req.strategy : 'greedy' }]);
      return reply(true);
    }
    case 'acceptReplay': {
      const res = room.acceptReplay();
      return res.ok ? reply(true) : reply(false, undefined, res.error);
    }
    case 'announce': {
      room.ops(`admin announce${req.reload ? ' (reload)' : ''}: ${req.message}`);
      room.notify({ t: 'notice', kind: req.reload ? 'reload' : 'info', message: req.message, build: getBuild() ?? undefined });
      return reply(true);
    }
    case 'status':
      return reply(true, {
        status: room.status,
        divergence: room.divergence,
        seq: room.seq,
        seats: [...room.seats.values()].map((s) => ({ id: s.playerId, connected: !!s.conn, timeoutMs: s.timeoutMs })),
      });
  }
}
