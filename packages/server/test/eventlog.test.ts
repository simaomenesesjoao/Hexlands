import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventLog, diffJson } from '../src/index.ts';
import { tmpDir } from './util.ts';

describe('EventLog', () => {
  it('round-trips events with contiguous sequence numbers', () => {
    const dir = tmpDir();
    const { log } = EventLog.open(dir);
    log.append([{ type: 'GameCreated', gameId: 'X', settings: { minPlayers: 3, maxPlayers: 4 } }]);
    log.append([
      { type: 'PlayerJoined', player: 'p1', name: 'A', color: 'red', kind: 'human' },
      { type: 'PlayerJoined', player: 'p2', name: 'B', color: 'blue', kind: 'human' },
    ]);
    log.close();
    const again = EventLog.open(dir);
    expect(again.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(again.events[1]).toMatchObject({ type: 'PlayerJoined', player: 'p1', v: 1 });
    expect(again.log.lastSeq).toBe(3);
    expect(again.repaired).toBe(false);
    again.log.append([{ type: 'PlayerLeft', player: 'p2' }]);
    again.log.close();
    expect(EventLog.open(dir).events).toHaveLength(4);
  });

  it('drops a torn last line and keeps everything before it', () => {
    const dir = tmpDir();
    const { log } = EventLog.open(dir);
    log.append([{ type: 'GameCreated', gameId: 'X', settings: { minPlayers: 3, maxPlayers: 4 } }]);
    log.close();
    const file = path.join(dir, 'events.jsonl');
    fs.appendFileSync(file, '{"seq":2,"ts":1,"v":1,"type":"PlayerJoi');
    const opened = EventLog.open(dir);
    expect(opened.repaired).toBe(true);
    expect(opened.events).toHaveLength(1);
    // the file was truncated so the next append is clean
    opened.log.append([{ type: 'PlayerLeft', player: 'p1' }]);
    opened.log.close();
    const final = EventLog.open(dir);
    expect(final.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(final.repaired).toBe(false);
  });

  it('refuses to open a log with corruption in the middle or a sequence gap', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'events.jsonl');
    fs.writeFileSync(file, '{"seq":1,"type":"A"}\nnot json\n{"seq":3,"type":"C"}\n');
    expect(() => EventLog.open(dir)).toThrow(/corrupt/);
    const dir2 = tmpDir();
    fs.writeFileSync(path.join(dir2, 'events.jsonl'), '{"seq":1,"type":"A"}\n{"seq":3,"type":"C"}\n');
    expect(() => EventLog.open(dir2)).toThrow(/expected seq 2/);
  });

  it('diffJson reports paths', () => {
    expect(diffJson({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 3] } })).toEqual(['$.b.c.1: 2 != 3']);
    expect(diffJson({ a: 1 }, { a: 1 })).toEqual([]);
  });
});
