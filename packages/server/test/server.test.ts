import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkInvariants, replay, stateHash } from '@hexlands/engine';
import { EventLog } from '../src/index.ts';
import { assertNoLeaks } from './assertions.ts';
import { ExternalBot, TestClient, createRoom, joinRoom, testServer, tmpDir } from './util.ts';

const finished = (c: TestClient) => c.last?.view.phase === 'finished';

async function lobbyWithBots(port: number, bots = 3) {
  const host = await createRoom(port);
  for (let i = 0; i < bots; i++) host.send({ t: 'addBot' });
  await host.waitFor((c) => c.last?.view.players.length === bots + 1, 5000, 'bots to join');
  return host;
}

function diskState(dir: string, code: string) {
  const opened = EventLog.open(path.join(dir, 'games', code));
  opened.log.close();
  return { events: opened.events, state: replay(opened.events) };
}

describe('a full game over the wire', () => {
  it('an external bot plays against 3 built-in bots; the log reproduces the final state', async () => {
    const server = await testServer();
    try {
      const host = await lobbyWithBots(server.port);
      const code = host.welcome!.room;
      expect((await host.command({ type: 'StartGame' })).t).toBe('ack');
      const bot = new ExternalBot(host);
      await host.waitFor(finished, 90000, 'game to finish');
      expect(bot.moves).toBeGreaterThan(20);
      assertNoLeaks(host);

      const room = server.manager.get(code)!;
      expect(room.verify().ok).toBe(true);
      const disk = diskState(server.dataDir, code);
      expect(stateHash(disk.state)).toBe(stateHash(room.state));
      expect(disk.state.phase).toBe('finished');
      checkInvariants(disk.state);
      // snapshot on disk matches the final state
      const snap = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'games', code, 'snapshot.json'), 'utf8'));
      expect(snap.hash).toBe(stateHash(room.state));
      expect(snap.seq).toBe(disk.events.length);
    } finally {
      await server.close();
    }
  }, 120000);

  it('two external bots acting concurrently, plus garbage commands, never corrupt the game', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port, 'A');
      const code = host.welcome!.room;
      const other = await joinRoom(server.port, code, 'B', { kind: 'external', strategy: 'my-bot' });
      host.send({ t: 'addBot' });
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 4, 5000);
      expect((await host.command({ type: 'StartGame' })).t).toBe('ack');
      new ExternalBot(host);
      new ExternalBot(other);
      // hammer both with illegal commands while they play
      const junk = [
        { type: 'EndTurn' },
        { type: 'RollDice' },
        { type: 'BuildRoad', edge: '0,0|1,0' },
        { type: 'BuildCity', vertex: 'nope' },
        { type: 'BankTrade', give: 'wood', get: 'ore' },
        { type: 'MoveRobber', hex: '0,0' },
        { type: 'BuyDevCard' },
      ];
      let rejects = 0;
      const spam = async (c: TestClient) => {
        for (let i = 0; i < 150 && !finished(c); i++) {
          const res = await c.command(junk[i % junk.length]);
          if (res.t === 'reject') rejects++;
          await new Promise((r) => setTimeout(r, 3));
        }
      };
      await Promise.all([spam(host), spam(other)]);
      await host.waitFor(finished, 90000, 'game to finish');
      expect(rejects).toBeGreaterThan(50);
      assertNoLeaks(host);
      assertNoLeaks(other);
      const disk = diskState(server.dataDir, code);
      expect(stateHash(disk.state)).toBe(stateHash(server.manager.get(code)!.state));
      checkInvariants(disk.state);
    } finally {
      await server.close();
    }
  }, 120000);
});

describe('reconnection and restart', () => {
  it('a client that drops can rejoin its seat with its token and keep playing', async () => {
    const server = await testServer();
    try {
      const host = await lobbyWithBots(server.port);
      const code = host.welcome!.room;
      const token = host.welcome!.token;
      await host.command({ type: 'StartGame' });
      await host.waitFor((c) => c.last?.view.phase === 'setup', 5000);
      host.close();
      await new Promise((r) => setTimeout(r, 100));

      const again = await TestClient.connect(server.port);
      again.hello({ token, room: code });
      await again.waitFor((c) => !!c.welcome && !!c.last, 5000, 'welcome');
      expect(again.welcome!.playerId).toBe(host.welcome!.playerId);
      expect(again.last!.history).toBe(true);
      expect(again.last!.seq).toBe(server.manager.get(code)!.events.length);
      expect(again.last!.events.length).toBeGreaterThan(5); // recent history is replayed to the client
      new ExternalBot(again);
      await again.waitFor(finished, 90000, 'game to finish');
      assertNoLeaks(again);
    } finally {
      await server.close();
    }
  }, 120000);

  it('a newer connection with the same token replaces the old one', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const token = host.welcome!.token;
      const second = await TestClient.connect(server.port);
      second.hello({ token });
      await second.waitFor((c) => !!c.welcome, 5000);
      await host.waitFor((c) => c.closed, 5000, 'old connection to be closed');
      expect(second.last).toBeTruthy();
    } finally {
      await server.close();
    }
  });

  it('the server can be restarted mid-game: it replays the log, bots resume, clients reconnect', async () => {
    const dir = tmpDir();
    let server = await testServer(dir);
    const host = await lobbyWithBots(server.port);
    const code = host.welcome!.room;
    const token = host.welcome!.token;
    await host.command({ type: 'StartGame' });
    const bot1 = new ExternalBot(host);
    await host.waitFor((c) => (c.last?.view.turn?.number ?? 0) >= 6, 60000, 'some turns');
    const beforeHash = stateHash(server.manager.get(code)!.state);
    const beforeSeq = server.manager.get(code)!.events.length;
    await server.close();
    void bot1;

    server = await testServer(dir);
    try {
      const room = server.manager.get(code)!;
      expect(room).toBeTruthy();
      expect(room.status).toBe('ok');
      expect(room.events.length).toBeGreaterThanOrEqual(beforeSeq);
      if (room.events.length === beforeSeq) expect(stateHash(room.state)).toBe(beforeHash);

      const again = await TestClient.connect(server.port);
      again.hello({ token, room: code });
      await again.waitFor((c) => !!c.welcome && !!c.last, 5000);
      expect(again.welcome!.playerId).toBe(host.welcome!.playerId);
      new ExternalBot(again);
      await again.waitFor(finished, 90000, 'game to finish after restart');
      assertNoLeaks(again);
      expect(server.manager.get(code)!.verify().ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 150000);
});

describe('protocol hygiene', () => {
  it('rejects bad input without dropping the connection', async () => {
    const server = await testServer();
    try {
      const c = await TestClient.connect(server.port);
      c.ws.send('not json');
      c.send({ t: 'command', command: { type: 'EndTurn' } });
      c.send({ t: 'bogus' });
      c.hello({ name: 'X', room: 'ZZZZ' });
      await c.waitFor((x) => x.errors.length >= 4, 5000, 'errors');
      expect(c.errors.map((e) => e.code)).toEqual(['bad_json', 'not_joined', 'bad_message', 'no_such_room']);
      expect(c.closed).toBe(false);
      c.hello({ name: 'X', create: true });
      await c.waitFor((x) => !!x.welcome, 5000);
      // after joining: unknown command types and bad fields are refused by the schema
      c.send({ t: 'command', id: 1, command: { type: 'Teleport' } });
      c.send({ t: 'command', id: 2, command: { type: 'BuildRoad', edge: 5 } });
      c.send({ t: 'command', id: 3, command: { type: 'Discard', resources: { wood: -2 } } });
      await c.waitFor((x) => x.errors.length >= 7, 5000);
      expect(c.closed).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('refuses a mismatched protocol version and closes', async () => {
    const server = await testServer();
    try {
      const c = await TestClient.connect(server.port);
      c.send({ t: 'hello', protocol: 999, name: 'X', create: true });
      await c.waitFor((x) => x.closed, 5000);
      expect(c.errors[0].code).toBe('protocol');
    } finally {
      await server.close();
    }
  });

  it('the player in a command is always the authenticated seat', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port, 'A');
      const code = host.welcome!.room;
      const other = await joinRoom(server.port, code, 'B');
      // B tries to start the game while claiming to be the host
      const res = await other.request({ t: 'command', command: { type: 'StartGame', player: 'p1' } });
      expect(res).toMatchObject({ t: 'reject' }); // the spoofed field is ignored; seat B is not the host
      const res2 = await other.command({ type: 'StartGame' });
      expect(res2).toMatchObject({ t: 'reject' });
      expect(server.manager.get(code)!.state.phase).toBe('lobby');
    } finally {
      await server.close();
    }
  });

  it('only the host can add bots, kick, toggle rules; the lobby enforces limits', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port, 'A');
      const code = host.welcome!.room;
      const b = await joinRoom(server.port, code, 'B');
      b.send({ t: 'addBot' });
      b.send({ t: 'kick', player: 'p1' });
      await b.waitFor((x) => x.errors.length >= 2, 5000);
      expect(b.errors.map((e) => e.code)).toEqual(['not_host', 'not_host']);
      expect(await b.command({ type: 'SetRule', rule: 'short-game', enabled: true })).toMatchObject({ t: 'reject' });
      expect((await host.command({ type: 'SetRule', rule: 'short-game', enabled: true })).t).toBe('ack');
      await b.waitFor((x) => x.last!.rules.includes('short-game'), 5000);
      host.send({ t: 'addBot' });
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 4, 5000);
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.errors.some((e) => e.code === 'add_failed'), 5000);
      // kick B
      host.send({ t: 'kick', player: b.welcome!.playerId });
      await b.waitFor((x) => x.closed, 5000);
      await host.waitFor((c) => c.last?.view.players.length === 3, 5000);
      // cannot join a started game with a new identity
      await host.command({ type: 'StartGame' });
      const late = await TestClient.connect(server.port);
      late.hello({ name: 'late', room: code });
      await late.waitFor((x) => x.errors.length > 0, 5000);
      expect(late.errors[0].code).toBe('already_started');
    } finally {
      await server.close();
    }
  });

  it('rate limits floods but stays up', async () => {
    const server = await testServer(tmpDir(), { rateLimit: 5 });
    try {
      const c = await createRoom(server.port);
      for (let i = 0; i < 100; i++) c.send({ t: 'ping' });
      await c.waitFor((x) => x.errors.some((e) => e.code === 'rate_limited'), 5000);
      expect(c.closed).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('lists lobbies over HTTP', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port, 'Lister');
      const rooms = await (await fetch(`http://127.0.0.1:${server.port}/api/rooms`)).json();
      expect(rooms).toHaveLength(1);
      expect(rooms[0]).toMatchObject({ code: host.welcome!.room, host: 'Lister', phase: 'lobby' });
      const info = await (await fetch(`http://127.0.0.1:${server.port}/api/info`)).json();
      expect(info.protocol).toBe(1);
      expect(info.strategies).toContain('greedy');
      await host.command({ type: 'LeaveGame' });
    } finally {
      await server.close();
    }
  });
});

describe('external bot timeouts', () => {
  it('the server plays for an external seat that stops answering, and logs it', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const code = host.welcome!.room;
      const silent = await joinRoom(server.port, code, 'Silent', { kind: 'external', strategy: 'sleepy', turnTimeoutSec: 1 });
      host.send({ t: 'addBot' });
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 4, 5000);
      await host.command({ type: 'StartGame' });
      new ExternalBot(host);
      // the silent seat never sends anything; the game must still get past the setup phase
      await host.waitFor((c) => c.last?.view.phase === 'playing', 30000, 'setup to complete via timeouts');
      const ops = fs.readFileSync(path.join(server.dataDir, 'games', code, 'ops.log'), 'utf8');
      expect(ops).toContain(`external seat ${silent.welcome!.playerId}`);
    } finally {
      await server.close();
    }
  }, 60000);
});
