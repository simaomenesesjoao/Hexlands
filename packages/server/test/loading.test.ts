import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { replay, runGame, stateHash, type GameEvent } from '@hexlands/engine';
import { EventLog, readJson, snapshotPath, type Snapshot } from '../src/eventlog.ts';
import { RECENT_EVENTS, Room, cryptoRng, type RoomOptions } from '../src/room.ts';
import { TestClient, testServer, tmpDir } from './util.ts';

/** A bot-vs-bot game from the self-play harness, written to disk as a room with seat tokens `tok-p1`, `tok-p2`, … */
function writeGame(dataDir: string, code: string, events: GameEvent[]): string {
  const dir = path.join(dataDir, 'games', code);
  const { log } = EventLog.open(dir);
  log.append(events);
  log.close();
  const players = replay(events).players;
  fs.writeFileSync(path.join(dir, 'seats.json'), JSON.stringify(Object.fromEntries(players.map((p) => [p.id, { token: `tok-${p.id}` }]))));
  return dir;
}

const game = runGame({ seed: 4, strategies: ['careful', 'careful', 'careful', 'careful'], maxSteps: 60000 }); // 1212 events
const opts = (codeVersion?: string, extra: Partial<RoomOptions> = {}): RoomOptions => ({
  dataDir: tmpDir(),
  botDelayMs: [0, 0],
  snapshotEvery: 25,
  rng: cryptoRng,
  log: () => undefined,
  codeVersion,
  ...extra,
});
const snapshotOf = (dir: string) => readJson<Snapshot>(snapshotPath(dir))!;

describe('loading rooms', () => {
  it('starts from a snapshot written by the same engine code, and replays the whole log after a change', () => {
    expect(game.events.length).toBeGreaterThan(600);
    const dir = writeGame(tmpDir(), 'SNAP', game.events.slice(0, 400));
    const truth = (n: number) => stateHash(replay(game.events.slice(0, n)));

    // no snapshot yet: replay, then write one for next time
    let room = Room.load(dir, opts('v1'));
    expect(room.loadedFrom).toBe('replay');
    expect(snapshotOf(dir)).toMatchObject({ seq: 400, code: 'v1' });
    room.close();

    // same code: start from the snapshot, then apply what was logged after it
    const { log } = EventLog.open(dir);
    log.append(game.events.slice(400, 450));
    log.close();
    room = Room.load(dir, opts('v1'));
    expect(room.loadedFrom).toBe('snapshot');
    expect(room.seq).toBe(450);
    expect(stateHash(room.state)).toBe(truth(450));
    room.close();

    // new code: replay and check, then snapshot again with the new version
    room = Room.load(dir, opts('v2'));
    expect(room.loadedFrom).toBe('replay');
    expect(room.status).toBe('ok');
    expect(stateHash(room.state)).toBe(truth(450));
    expect(snapshotOf(dir)).toMatchObject({ seq: 450, code: 'v2' });
    room.close();

    // without a code version (tests, tools) the log is always replayed
    room = Room.load(dir, opts(undefined));
    expect(room.loadedFrom).toBe('replay');
    room.close();
  });

  it('still catches a log that no longer gives the snapshot state after a code change', () => {
    const dir = writeGame(tmpDir(), 'DIVG', game.events.slice(0, 300));
    Room.load(dir, opts('v1')).close();
    // what changed rules look like: the stored state is not what replaying the log gives any more
    const snap = snapshotOf(dir);
    snap.state.players[0].knightsPlayed += 1;
    snap.hash = stateHash(snap.state);
    fs.writeFileSync(snapshotPath(dir), JSON.stringify(snap));

    const room = Room.load(dir, opts('v2'));
    expect(room.loadedFrom).toBe('replay');
    expect(room.status).toBe('diverged');
    expect(snapshotOf(dir).code).toBe('v1'); // a diverged room keeps its snapshot for the host to look at
    room.close();
  });

  it('does not start from a damaged snapshot even from the same code, and rewrites it', () => {
    const dir = writeGame(tmpDir(), 'DMGD', game.events.slice(0, 300));
    Room.load(dir, opts('v1')).close();
    const snap = snapshotOf(dir);
    snap.state.players[0].knightsPlayed += 1; // hash left as it was, so it no longer matches the state
    fs.writeFileSync(snapshotPath(dir), JSON.stringify(snap));
    const room = Room.load(dir, opts('v1'));
    expect(room.loadedFrom).toBe('replay');
    expect(room.status).toBe('ok'); // the replay agrees with the stored hash
    expect(stateHash(room.state)).toBe(stateHash(replay(game.events.slice(0, 300))));
    const fixed = snapshotOf(dir);
    expect(stateHash(fixed.state)).toBe(fixed.hash);
    room.close();
  });

  it('keeps only the newest events in memory; the rest is read from disk when needed', async () => {
    const dataDir = tmpDir();
    // everyone a bot, so the game plays on by itself once resumed
    const events: GameEvent[] = [...game.events.slice(0, 300), { type: 'PlayerControllerChanged', player: 'p1', kind: 'bot', strategy: 'greedy' }];
    const dir = writeGame(dataDir, 'LONG', events);
    const room = Room.load(dir, opts('v1', { dataDir }));
    expect(room.recent).toHaveLength(RECENT_EVENTS);
    expect(room.recent.at(-1)!.seq).toBe(room.seq);
    expect(room.allEvents()).toHaveLength(room.seq);

    // bots read the whole log for their ledgers after a load, then keep up from the recent events
    room.resume();
    await new Promise<void>((resolve, reject) => {
      const t0 = Date.now();
      const tick = setInterval(() => {
        const r = room.recent;
        try {
          expect(r.length).toBeLessThanOrEqual(2 * RECENT_EVENTS);
          expect(r.at(-1)!.seq).toBe(room.seq);
          expect(r.at(-1)!.seq - r[0].seq + 1).toBe(r.length);
        } catch (err) {
          clearInterval(tick);
          reject(err);
        }
        if (room.state.phase === 'finished' || room.seq > 1200 || Date.now() - t0 > 60_000) {
          clearInterval(tick);
          resolve();
        }
      }, 20);
    });
    room.close();
    expect(room.seq).toBeGreaterThan(520);
    expect(room.recent[0].seq).toBeGreaterThan(300); // older events were dropped from memory along the way
    const opsLog = path.join(dir, 'ops.log');
    if (fs.existsSync(opsLog)) expect(fs.readFileSync(opsLog, 'utf8')).not.toMatch(/no usable command|stuck/);
    // what the bots built on top is what replaying the log gives
    expect(stateHash(room.state)).toBe(stateHash(replay(room.allEvents())));
  }, 90_000);
});

describe('finished games', () => {
  it('stay on disk at startup and are loaded when one of their players comes back', async () => {
    const dataDir = tmpDir();
    writeGame(dataDir, 'DONE', game.events);
    expect(replay(game.events).phase).toBe('finished');

    // first start after the update: no snapshot yet, so it is loaded once (and gets one)
    let server = await testServer(dataDir, { codeVersion: 'v1' });
    expect(server.manager.rooms.has('DONE')).toBe(true);
    await server.close();

    server = await testServer(dataDir, { codeVersion: 'v1', parkAfterMs: 200 });
    try {
      expect(server.manager.rooms.has('DONE')).toBe(false);
      expect(server.manager.parked.has('DONE')).toBe(true);

      // a stranger's token does not load it
      const stranger = await TestClient.connect(server.port);
      stranger.hello({ token: 'nope' });
      await stranger.waitFor((c) => c.errors.some((e) => e.code === 'bad_token'), 5000, 'refusal');
      expect(server.manager.rooms.has('DONE')).toBe(false);
      stranger.close();

      // a player's token does, even without the room code
      const player = await TestClient.connect(server.port);
      player.hello({ token: 'tok-p2' });
      await player.waitFor((c) => !!c.welcome && !!c.last, 5000, 'welcome');
      expect(player.welcome!.room).toBe('DONE');
      expect(player.last!.view.phase).toBe('finished');
      expect(player.last!.events.length).toBe(RECENT_EVENTS);
      const room = server.manager.rooms.get('DONE')!;
      expect(room.loadedFrom).toBe('snapshot');
      expect(stateHash(room.state)).toBe(stateHash(replay(game.events)));

      // while someone is looking it stays; once they leave it goes back to disk
      await new Promise((r) => setTimeout(r, 500));
      expect(server.manager.rooms.has('DONE')).toBe(true);
      player.close();
      await player.waitFor(() => !server.manager.rooms.has('DONE'), 5000, 'room parked again');
      expect(server.manager.parked.has('DONE')).toBe(true);

      // and the room code alone finds it again
      expect(server.manager.get('done')?.state.phase).toBe('finished');
    } finally {
      await server.close();
    }
  });
});
