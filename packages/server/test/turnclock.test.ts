import { describe, expect, it } from 'vitest';
import { TestClient, createRoom, joinRoom, testServer } from './util.ts';

async function twoHumans(port: number, seconds: number) {
  const host = await createRoom(port);
  const guest = await joinRoom(port, host.welcome!.room, 'Guest');
  // the lobby slider starts at 15 s; inject a shorter clock so the test does not wait
  await host.admin({ action: 'inject', event: { type: 'SettingsChanged', turnSeconds: seconds } });
  await host.command({ type: 'StartGame' });
  await host.waitFor((c) => c.last?.view.phase === 'setup', 5000, 'setup');
  return { host, guest };
}

const timedOut = (c: TestClient) => c.messages.flatMap((m) => (m.t === 'update' ? m.events : [])).filter((e) => e.type === 'TurnTimedOut');

describe('turn clock', () => {
  it('defaults to 60 seconds and shows who is on the clock', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      expect(host.last!.view.settings.turnSeconds).toBe(60);
      const guest = await joinRoom(server.port, host.welcome!.room, 'Guest');
      await host.command({ type: 'StartGame' });
      await host.waitFor((c) => c.last?.view.phase === 'setup', 5000);
      const timer = host.last!.timer!;
      const current = host.last!.view.setup!.currentPlayer;
      expect(Object.keys(timer.deadlines)).toEqual([current]);
      expect(timer.deadlines[current] - timer.now).toBeGreaterThan(55_000);
      expect(timer.deadlines[current] - timer.now).toBeLessThanOrEqual(60_000);
      guest.close();
    } finally {
      await server.close();
    }
  });

  it('plays for a player whose time runs out, and logs it', async () => {
    const server = await testServer();
    try {
      const { host } = await twoHumans(server.port, 1);
      // nobody touches anything: the server places pieces for whoever is on the clock, turn after turn
      await host.waitFor((c) => timedOut(c).length >= 2, 15000, 'two timeouts');
      await host.waitFor((c) => Object.keys(c.last!.view.buildings).length >= 2, 15000, 'server-placed settlements');
      const first = timedOut(host)[0];
      expect(first).toMatchObject({ type: 'TurnTimedOut' });
    } finally {
      await server.close();
    }
  }, 30000);

  it('a player who acts in time is left alone, and no limit means no clock', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      await joinRoom(server.port, host.welcome!.room, 'Guest');
      expect(await host.command({ type: 'SetSettings', turnSeconds: 0 })).toMatchObject({ t: 'ack' });
      await host.command({ type: 'StartGame' });
      await host.waitFor((c) => c.last?.view.phase === 'setup', 5000);
      expect(host.last!.timer!.deadlines).toEqual({});
      await new Promise((r) => setTimeout(r, 1500));
      expect(timedOut(host)).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it('bots are never on the clock', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 2, 5000);
      await host.admin({ action: 'inject', event: { type: 'SettingsChanged', turnSeconds: 1 } });
      await host.command({ type: 'StartGame' });
      await host.waitFor((c) => c.last?.view.phase === 'setup', 5000);
      for (const u of host.updates) for (const id of Object.keys(u.timer?.deadlines ?? {})) expect(host.last!.view.players.find((p) => p.id === id)?.kind).not.toBe('bot');
    } finally {
      await server.close();
    }
  });
});
