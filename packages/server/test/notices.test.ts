import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TestClient, createRoom, joinRoom, testServer, tmpDir } from './util.ts';

const get = async (port: number, p: string) => (await fetch(`http://127.0.0.1:${port}${p}`)).json() as Promise<Record<string, any>>;
const notices = (c: TestClient) => c.messages.filter((m) => m.t === 'notice');

describe('describe', () => {
  it('answers before joining, and tailors the answer to host and guest', async () => {
    const server = await testServer();
    try {
      const anon = await TestClient.connect(server.port);
      anon.send({ t: 'describe' });
      await anon.waitFor((c) => c.messages.some((m) => m.t === 'api'));
      const api0 = anon.messages.find((m) => m.t === 'api') as any;
      expect(api0.you.role).toBe('none');
      expect(api0.messages.map((m: any) => m.t)).toContain('hello');
      expect(api0.enums.strategies).toContain('greedy');

      const host = await createRoom(server.port);
      const guest = await joinRoom(server.port, host.welcome!.room, 'Guest');
      for (const c of [host, guest]) c.send({ t: 'describe' });
      await host.waitFor((c) => c.messages.some((m) => m.t === 'api'));
      await guest.waitFor((c) => c.messages.some((m) => m.t === 'api'));
      const h = host.messages.find((m) => m.t === 'api') as any;
      const g = guest.messages.find((m) => m.t === 'api') as any;
      expect(h.you).toMatchObject({ role: 'host', room: host.welcome!.room, phase: 'lobby' });
      expect(g.you).toMatchObject({ role: 'player' });
      expect(h.commands.map((c: any) => c.type)).toContain('StartGame');
      expect(g.commands.map((c: any) => c.type)).not.toContain('StartGame');
      expect(h.legalNow.commands).toContain('StartGame');
      expect(g.admin).toEqual([]);
      expect(h.admin.length).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  it('is also available over HTTP', async () => {
    const server = await testServer();
    try {
      const api = await get(server.port, '/api/describe');
      expect(api.you.role).toBe('none');
      expect(api.commands.find((c: any) => c.type === 'BuildRoad').params[0].name).toBe('edge');
    } finally {
      await server.close();
    }
  });
});

describe('notices', () => {
  it('host announce reaches everyone in the room, and only the host may send it', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const guest = await joinRoom(server.port, host.welcome!.room, 'Guest');
      const other = await createRoom(server.port, 'Elsewhere');
      expect(await guest.admin({ action: 'announce', message: 'nope' })).toMatchObject({ ok: false });
      expect(await host.admin({ action: 'announce', message: 'New rule!', reload: true })).toMatchObject({ ok: true });
      await guest.waitFor((c) => notices(c).length > 0);
      expect(notices(guest)[0]).toMatchObject({ kind: 'reload', message: 'New rule!' });
      expect(notices(host)).toHaveLength(1);
      expect(notices(other)).toHaveLength(0);
      await host.admin({ action: 'announce', message: 'fyi' });
      await guest.waitFor((c) => notices(c).length > 1);
      expect(notices(guest)[1]).toMatchObject({ kind: 'info' });
    } finally {
      await server.close();
    }
  });

  it('welcome carries the build id, and the page gets it as a meta tag', async () => {
    const staticDir = tmpDir();
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><head><title>x</title></head><body></body></html>');
    const server = await testServer(undefined, { staticDir });
    try {
      const build = server.build();
      expect(build).toMatch(/^[0-9a-f]{12}$/);
      const html = await (await fetch(`http://127.0.0.1:${server.port}/`)).text();
      expect(html).toContain(`<meta name="hexlands-build" content="${build}">`);
      const host = await createRoom(server.port);
      expect(host.welcome!.build).toBe(build);
    } finally {
      await server.close();
    }
  });

  it('rebuilding the client tells every connection to reload', async () => {
    const staticDir = tmpDir();
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<html><head></head><body>v1</body></html>');
    const server = await testServer(undefined, { staticDir });
    try {
      const host = await createRoom(server.port);
      const before = server.build();
      fs.writeFileSync(path.join(staticDir, 'index.html'), '<html><head></head><body>v2</body></html>');
      await host.waitFor((c) => notices(c).length > 0, 8000, 'reload notice');
      const n = notices(host)[0] as any;
      expect(n.kind).toBe('reload');
      expect(n.build).toBe(server.build());
      expect(server.build()).not.toBe(before);
    } finally {
      await server.close();
    }
  });

  it('operator endpoint needs the secret token', async () => {
    const dataDir = tmpDir();
    const server = await testServer(dataDir);
    try {
      const host = await createRoom(server.port);
      const post = (auth?: string) =>
        fetch(`http://127.0.0.1:${server.port}/api/announce`, {
          method: 'POST',
          headers: auth ? { authorization: auth } : {},
          body: JSON.stringify({ message: 'Rules changed' }),
        });
      expect((await post()).status).toBe(401);
      expect((await post('Bearer wrong')).status).toBe(401);
      const token = fs.readFileSync(path.join(dataDir, 'announce.token'), 'utf8').trim();
      expect((await post(`Bearer ${token}`)).status).toBe(200);
      await host.waitFor((c) => notices(c).length > 0);
      expect(notices(host)[0]).toMatchObject({ kind: 'reload', message: 'Rules changed' });
    } finally {
      await server.close();
    }
  });
});
