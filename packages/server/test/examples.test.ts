import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExternalBot, createRoom, testServer } from './util.ts';

const root = path.resolve(import.meta.dirname, '../../..');

function run(cmd: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: root });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('example external bots (the documented public protocol)', () => {
  it('the TypeScript and Python examples can join a room and play a whole game', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port);
      const code = host.welcome!.room;
      host.send({ t: 'addBot' });
      await host.waitFor((c) => c.last?.view.players.length === 2, 5000);
      const url = `ws://127.0.0.1:${server.port}/ws`;
      const ts = run(path.join(root, 'node_modules/.bin/tsx'), ['examples/ts-bot.ts', code, 'TsBot', url]);
      const py = run('python3', ['examples/python_bot.py', code, 'PyBot', url]);
      await host.waitFor((c) => c.last?.view.players.length === 4, 20000, 'example bots to join');
      expect(host.last!.view.players.map((p) => p.kind).sort()).toEqual(['bot', 'external', 'external', 'human']);
      await host.command({ type: 'StartGame' });
      new ExternalBot(host);
      await host.waitFor((c) => c.last?.view.phase === 'finished', 150000, 'game to finish');
      const [a, b] = await Promise.all([ts, py]);
      expect(a.out).toContain('game over');
      expect(b.out).toContain('game over');
      expect(a.code).toBe(0);
      expect(b.code).toBe(0);
      expect(server.manager.get(code)!.verify().ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 180000);
});
