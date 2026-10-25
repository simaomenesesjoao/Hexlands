import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { replay, stateHash } from '@hexlands/engine';
import { ExternalBot, TestClient, createRoom, joinRoom, testServer, tmpDir } from './util.ts';

async function startedGame(port: number, minTurns = 3) {
  const host = await createRoom(port);
  for (let i = 0; i < 3; i++) host.send({ t: 'addBot' });
  await host.waitFor((c) => c.last?.view.players.length === 4, 5000);
  await host.command({ type: 'StartGame' });
  const bot = new ExternalBot(host);
  await host.waitFor((c) => (c.last?.view.turn?.number ?? 0) >= minTurns, 60000, 'some turns');
  return { host, bot };
}

describe('admin tools', () => {
  it('only the host may use them', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const guest = await joinRoom(server.port, host.welcome!.room, 'Guest');
      const res = await guest.admin({ action: 'status' });
      expect(res).toMatchObject({ t: 'adminResult', ok: false });
      const ok = await host.admin({ action: 'status' });
      expect(ok).toMatchObject({ t: 'adminResult', ok: true });
    } finally {
      await server.close();
    }
  });

  it('verify replays the log and compares it with the live state', async () => {
    const server = await testServer();
    try {
      const { host } = await startedGame(server.port);
      const res = await host.admin({ action: 'verify' });
      expect(res).toMatchObject({ ok: true, data: { ok: true } });
    } finally {
      await server.close();
    }
  });

  it('inject appends a logged event that survives a restart', async () => {
    const dir = tmpDir();
    let server = await testServer(dir);
    const host = await createRoom(server.port);
    const code = host.welcome!.room;
    const token = host.welcome!.token;
    await host.admin({ action: 'inject', event: { type: 'RuleToggled', rule: 'short-game', enabled: true } });
    expect(server.manager.get(code)!.state.rules).toEqual(['short-game']);
    const events = fs.readFileSync(path.join(dir, 'games', code, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({ type: 'RuleToggled', rule: 'short-game' });
    expect(fs.readFileSync(path.join(dir, 'games', code, 'ops.log'), 'utf8')).toContain('admin inject');
    host.close();
    await server.close();
    server = await testServer(dir);
    try {
      const again = await TestClient.connect(server.port);
      again.hello({ token });
      await again.waitFor((c) => !!c.last, 5000);
      expect(again.last!.rules).toEqual(['short-game']);
    } finally {
      await server.close();
    }
  });

  it('injected unknown events are tolerated (state unchanged, log intact)', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const code = host.welcome!.room;
      const before = stateHash(server.manager.get(code)!.state);
      const res = await host.admin({ action: 'inject', event: { type: 'FromTheFuture', x: 1 } });
      expect(res).toMatchObject({ ok: true });
      expect(stateHash(server.manager.get(code)!.state)).toBe(before);
      expect(server.manager.get(code)!.verify().ok).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('fork copies an earlier point of the game into a new room the same token can join', async () => {
    const server = await testServer();
    try {
      const { host } = await startedGame(server.port, 4);
      const code = host.welcome!.room;
      const room = server.manager.get(code)!;
      const seq = Math.floor(room.events.length / 2);
      const res = (await host.admin({ action: 'fork', seq })) as { ok: boolean; data: { room: string } };
      expect(res.ok).toBe(true);
      const forked = server.manager.get(res.data.room)!;
      expect(forked.code).not.toBe(code);
      expect(forked.events).toHaveLength(seq);
      expect(stateHash(forked.state)).toBe(stateHash(replay(room.events.slice(0, seq))));

      // the original is untouched and the same token joins the fork
      const other = await TestClient.connect(server.port);
      other.hello({ token: host.welcome!.token, room: forked.code });
      await other.waitFor((c) => !!c.welcome && !!c.last, 5000);
      expect(other.welcome!.room).toBe(forked.code);
      expect(other.last!.seq).toBeGreaterThanOrEqual(seq);

      const bad = await host.admin({ action: 'fork', seq: 999999 });
      expect(bad).toMatchObject({ ok: false });
    } finally {
      await server.close();
    }
  }, 60000);

  it('botify hands a seat to the server', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const code = host.welcome!.room;
      const guest = await joinRoom(server.port, code, 'Ghost');
      host.send({ t: 'addBot' });
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 4, 5000);
      await host.command({ type: 'StartGame' });
      new ExternalBot(host);
      guest.close(); // the guest walks away without ever playing
      await new Promise((r) => setTimeout(r, 200));
      await host.admin({ action: 'botify', player: guest.welcome!.playerId });
      await host.waitFor((c) => c.last?.view.phase === 'playing' || c.last?.view.phase === 'finished', 30000, 'setup to complete');
      const p = server.manager.get(code)!.state.players.find((x) => x.id === guest.welcome!.playerId)!;
      expect(p.kind).toBe('bot');
    } finally {
      await server.close();
    }
  }, 60000);
});

describe('crash safety and divergence', () => {
  it('recovers from a torn last line in the log', async () => {
    const dir = tmpDir();
    let server = await testServer(dir);
    const { host } = await startedGame(server.port);
    const code = host.welcome!.room;
    const token = host.welcome!.token;
    await server.close();
    fs.appendFileSync(path.join(dir, 'games', code, 'events.jsonl'), '{"seq":99999,"type":"Half');
    server = await testServer(dir);
    try {
      expect(server.manager.get(code)!.status).toBe('ok');
      expect(fs.readFileSync(path.join(dir, 'games', code, 'ops.log'), 'utf8')).toContain('torn');
      const again = await TestClient.connect(server.port);
      again.hello({ token, room: code });
      await again.waitFor((c) => !!c.last, 5000);
      new ExternalBot(again);
      await again.waitFor((c) => c.last?.view.phase === 'finished', 90000, 'finish after repair');
    } finally {
      await server.close();
    }
  }, 150000);

  it('a snapshot that disagrees with the log pauses the game until the host accepts the replay', async () => {
    const dir = tmpDir();
    let server = await testServer(dir);
    const { host } = await startedGame(server.port, 3);
    const code = host.welcome!.room;
    const token = host.welcome!.token;
    await server.close();
    // simulate "rules changed and old history now means something else": tamper with the snapshot
    const snapFile = path.join(dir, 'games', code, 'snapshot.json');
    const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
    snap.hash = '00000000000000';
    snap.state.bank.wood -= 1;
    fs.writeFileSync(snapFile, JSON.stringify(snap));

    server = await testServer(dir);
    try {
      const room = server.manager.get(code)!;
      expect(room.status).toBe('diverged');
      expect(room.divergence!.diff.join('\n')).toContain('bank.wood');
      const again = await TestClient.connect(server.port);
      again.hello({ token, room: code });
      await again.waitFor((c) => !!c.last, 5000);
      expect(again.last!.status).toBe('diverged');
      const res = await again.command({ type: 'Chat', text: 'hello?' });
      expect(res).toMatchObject({ t: 'reject' });
      const status = await again.admin({ action: 'status' });
      expect(status).toMatchObject({ ok: true, data: { status: 'diverged' } });

      expect(await again.admin({ action: 'acceptReplay' })).toMatchObject({ ok: true });
      expect(room.status).toBe('ok');
      // the bots resume right away, so compare with the log up to the snapshot, not with the live state
      const fixed = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
      expect(fixed.hash).not.toBe('00000000000000');
      expect(fixed.hash).toBe(stateHash(replay(room.events.slice(0, fixed.seq))));
      new ExternalBot(again);
      await again.waitFor((c) => c.last?.view.phase === 'finished', 90000, 'finish after accepting');
    } finally {
      await server.close();
    }
  }, 150000);

  it('an unreadable log is reported, not silently ignored', async () => {
    const dir = tmpDir();
    const logs: string[] = [];
    const gdir = path.join(dir, 'games', 'ABCD');
    fs.mkdirSync(gdir, { recursive: true });
    fs.writeFileSync(path.join(gdir, 'events.jsonl'), '{"seq":1,"type":"GameCreated"}\ngarbage\n{"seq":3,"type":"X"}\n');
    const server = await testServer(dir, { log: (m) => logs.push(m) });
    try {
      expect(server.manager.get('ABCD')).toBeUndefined();
      expect(logs.join('\n')).toContain('could not restore ABCD');
    } finally {
      await server.close();
    }
  });

  it('a player who leaves a started game is replaced by a bot and the game goes on', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const guest = await joinRoom(server.port, host.welcome!.room, 'Guest');
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 3, 5000);
      await host.command({ type: 'StartGame' });
      const guestId = guest.welcome!.playerId;
      await guest.command({ type: 'LeaveGame' });
      await host.waitFor((c) => c.last?.view.players.find((p) => p.id === guestId)?.kind === 'bot', 5000, 'seat handed to a bot');
      const bot = new ExternalBot(host);
      await host.waitFor((c) => (c.last?.view.turn?.number ?? 0) >= 4, 60000, 'game goes on');
      expect(bot).toBeDefined();
    } finally {
      await server.close();
    }
  });

  it('lobby settings survive a server restart without a divergence', async () => {
    const dir = tmpDir();
    let server = await testServer(dir);
    const host = await createRoom(server.port);
    const code = host.welcome!.room;
    await host.command({ type: 'SetSettings', victoryPoints: 6, discardLimit: 12, map: 'longlands' });
    host.send({ t: 'addBot' });
    await host.command({ type: 'StartGame' });
    await host.waitFor((c) => c.last?.view.phase === 'setup', 5000);
    await server.close();
    server = await testServer(dir);
    try {
      const room = server.manager.get(code)!;
      expect(room.status).toBe('ok');
      expect(room.state.settings).toMatchObject({ victoryPoints: 6, discardLimit: 12, map: 'longlands' });
      expect(room.state.tiles).toHaveLength(20);
    } finally {
      await server.close();
    }
  });
});
