import { describe, expect, it } from 'vitest';
import { runGame, checkInvariants, checkReplay } from '../src/selfplay.ts';
import { STRATEGIES } from '../src/bots.ts';

describe('the planning bot', () => {
  it('is available to the lobby', () => {
    expect(Object.keys(STRATEGIES)).toContain('planner');
  });

  const configs: [string, string[]][] = [
    ['base game', []],
    ['Seafarers', ['seafarers']],
    ['Cities & Knights', ['citiesKnights']],
  ];
  for (const [name, expansions] of configs) {
    it(`finishes ${name} games against other bots with every invariant intact`, () => {
      for (let seed = 1; seed <= 3; seed++) {
        const r = runGame({
          seed: 7000 + seed,
          strategies: ['planner', 'greedy', 'planner', 'random'],
          settings: expansions.length ? { expansions: expansions as never } : undefined,
          maxSteps: 60000,
          onStep: (s) => checkInvariants(s, 'structural'),
        });
        expect(r.stuck).toBe(false);
        expect(r.finished).toBe(true);
        checkInvariants(r.state);
        checkReplay(r.events, r.state);
      }
    });
  }
});

describe('careful bot', () => {
  it('is registered and finishes games against greedy bots with invariants and an identical replay', () => {
    expect(STRATEGIES.careful).toBeDefined();
    for (let seed = 1; seed <= 6; seed++) {
      const strategies = ['careful', 'greedy', 'careful', 'greedy'];
      const res = runGame({ seed: 900 + seed, strategies, rules: seed % 2 ? ['balanced-dice'] : [], maxSteps: 40000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.stuck, `seed ${seed}`).toBe(false);
      expect(res.finished, `seed ${seed}`).toBe(true);
    }
  }, 60_000);
});

describe('the nemesis bot', () => {
  it('announces a target every turn, spreads its attention, and finishes games', () => {
    expect(STRATEGIES.nemesis).toBeDefined();
    const hits: Record<string, number> = {};
    for (let seed = 1; seed <= 4; seed++) {
      const res = runGame({ seed: 300 + seed, strategies: ['nemesis', 'greedy', 'greedy', 'greedy'], maxSteps: 60000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.finished).toBe(true);
      const chats = res.events.filter((e) => e.type === 'Chat' && e.player === 'p1');
      expect(chats.length).toBeGreaterThan(5);
      const fresh = chats.filter((e) => e.type === 'Chat' && e.text.startsWith('This turn'));
      for (const e of fresh) if (e.type === 'Chat') { const m = /after (.+)\.$/.exec(e.text); if (m) hits[m[1]] = (hits[m[1]] ?? 0) + 1; }
    }
    const counts = Object.values(hits);
    expect(counts.length).toBe(3);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(Math.ceil(Math.max(...counts) * 0.5));
  }, 120_000);
});

describe('the nemesis shake-down', () => {
  it('offers its target a trade, and leaves them alone for the turn when they take it', async () => {
    const { decide } = await import('../src/decide.ts');
    const { legalCommands } = await import('../src/legal.ts');
    const { viewFor } = await import('../src/views.ts');
    const { Ledger } = await import('../src/ledger.ts');
    const { mulberry32 } = await import('../src/rng.ts');
    let bought = 0;
    for (let seed = 1; seed <= 6 && bought === 0; seed++) {
      for (let n = 120; n <= 260 && bought === 0; n += 5) {
        const res = runGame({ seed: 400 + seed, strategies: ['nemesis', 'greedy', 'greedy', 'greedy'], maxSteps: n });
        let s = res.state;
        if (s.phase !== 'playing' || s.turn?.player !== 'p1' || s.turn.step !== 'main') continue;
        const ledger = new Ledger('p1');
        const events = [...res.events];
        const log: string[] = [];
        let target: string | null = null;
        for (let i = 0; i < 25 && s.turn?.player === 'p1'; i++) {
          ledger.sync(events);
          const legal = legalCommands(s, 'p1');
          const cmd = STRATEGIES.nemesis.decide(viewFor(s, 'p1'), legal, mulberry32(i), ledger);
          if (!cmd) break;
          const d = decide(s, cmd, { rng: mulberry32(i) });
          if (!d.ok) break;
          events.push(...d.events);
          s = d.state;
          log.push(cmd.type === 'Chat' && cmd.text.startsWith('Pay up') ? 'PayUp' : cmd.type);
          if (cmd.type === 'ProposeTrade' && log[log.length - 2] === 'PayUp') {
            target = cmd.to![0];
            expect(cmd.to).toEqual([target]);
            const accept = legalCommands(s, target).commands.find((c) => c.type === 'RespondTrade' && c.accept);
            if (accept) { const r = decide(s, accept, { rng: mulberry32(1) }); if (r.ok) { events.push(...r.events); s = r.state; } }
          }
          if (cmd.type === 'ConfirmTrade' && target) { bought++; break; }
        }
        if (bought) {
          expect(log.indexOf('PayUp')).toBeLessThan(log.indexOf('ProposeTrade'));
          // after the trade nothing more is done to them this turn
          for (let i = 0; i < 25 && s.turn?.player === 'p1'; i++) {
            const legal = legalCommands(s, 'p1');
            const cmd = STRATEGIES.nemesis.decide(viewFor(s, 'p1'), legal, mulberry32(50 + i), ledger);
            if (!cmd) break;
            const d = decide(s, cmd, { rng: mulberry32(i) });
            if (!d.ok) break;
            for (const e of d.events) expect(e.type === 'ResourceStolen' && e.from === target).toBe(false);
            s = d.state;
          }
        }
      }
    }
    expect(bought).toBeGreaterThan(0);
  }, 120_000);
});

describe('every bot together, every expansion', () => {
  const TI = { map: 'treasure-islands', expansions: ['seafarers', 'citiesKnights'] } as const;
  it('keeps every invariant (open offers end when play leaves the main step) and replays identically', () => {
    for (const seed of [4, 7]) {
      const res = runGame({ seed, strategies: ['nemesis', 'planner', 'careful', 'greedy'], settings: { ...TI, expansions: [...TI.expansions] }, maxSteps: 60000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.finished, `seed ${seed}`).toBe(true);
    }
  }, 60_000);

  it('a city pillaged with no settlement in supply lies on its side, counts as a settlement, and is rebuilt first', async () => {
    const { validCities } = await import('../src/rules.ts');
    let fallenSeen = 0;
    const res = runGame({
      seed: 4, strategies: ['nemesis', 'planner', 'careful', 'greedy'], settings: { ...TI, expansions: [...TI.expansions] }, maxSteps: 60000,
      onStep: (s) => {
        checkInvariants(s);
        for (const p of s.players) {
          const fallen = Object.entries(s.buildings).filter(([, b]) => b.owner === p.id && b.fallen).map(([v]) => v);
          if (fallen.length === 0) continue;
          fallenSeen++;
          // only the fallen city can become a city again
          for (const v of validCities(s, p.id)) expect(fallen).toContain(v);
        }
      },
    });
    expect(res.finished).toBe(true);
    expect(fallenSeen).toBeGreaterThan(0);
  }, 60_000);
});
