import { describe, expect, it } from 'vitest';
import {
  RESOURCES,
  checkInvariants,
  checkReplay,
  decide,
  legalCommands,
  mulberry32,
  runGame,
  topo,
  type Command,
  type GameState,
  type PlayerId,
} from '../src/index.ts';

const key = (c: Command) => JSON.stringify(c);

/** Every enumerable command shape for `id`, regardless of whether it is legal. */
function candidates(s: GameState, id: PlayerId): Command[] {
  const t = topo(s);
  const out: Command[] = [];
  for (const edge of t.edges) out.push({ type: 'BuildRoad', player: id, edge });
  for (const vertex of t.vertices) {
    out.push({ type: 'BuildSettlement', player: id, vertex });
    out.push({ type: 'BuildCity', player: id, vertex });
  }
  for (const tile of s.tiles) out.push({ type: 'MoveRobber', player: id, hex: tile.id });
  for (const p of s.players) out.push({ type: 'StealFrom', player: id, victim: p.id });
  for (const give of RESOURCES) {
    for (const get of RESOURCES) out.push({ type: 'BankTrade', player: id, give, get });
    out.push({ type: 'PlayMonopoly', player: id, resource: give });
    // legalCommands lists each unordered pair once, in RESOURCES order
    for (const b of RESOURCES.slice(RESOURCES.indexOf(give))) {
      out.push({ type: 'PlayYearOfPlenty', player: id, resources: [give, b] });
    }
  }
  out.push({ type: 'RollDice', player: id }, { type: 'EndTurn', player: id }, { type: 'BuyDevCard', player: id });
  out.push({ type: 'PlayKnight', player: id }, { type: 'PlayRoadBuilding', player: id });
  return out;
}

const SELF_PLAY: string[][] = [
  ['greedy', 'greedy', 'greedy', 'greedy'],
  ['greedy', 'greedy', 'greedy'],
  ['greedy', 'random', 'greedy', 'random'],
];

describe('self-play fuzzing', () => {
  it('greedy bots finish games with all invariants intact and an identical replay', () => {
    let finished = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const strategies = SELF_PLAY[seed % 2];
      const res = runGame({ seed, strategies, maxSteps: 30000, onStep: (s) => checkInvariants(s) });
      checkReplay(res.events, res.state);
      expect(res.stuck, `seed ${seed} got stuck`).toBe(false);
      if (res.finished) finished++;
    }
    expect(finished).toBe(40);
  }, 30_000);

  it('random bots never break the rules or get stuck (games may not finish)', () => {
    for (let seed = 100; seed < 115; seed++) {
      const res = runGame({
        seed,
        strategies: ['random', 'random', 'random', 'random'],
        maxSteps: 3000,
        onStep: (s) => checkInvariants(s),
      });
      checkReplay(res.events, res.state);
      expect(res.stuck, `seed ${seed} got stuck`).toBe(false);
    }
  }, 30_000);

  it('the short-game rule is honoured: winners have 8..9+ points', () => {
    for (let seed = 200; seed < 210; seed++) {
      const res = runGame({ seed, strategies: SELF_PLAY[0], rules: ['short-game'], maxSteps: 30000 });
      expect(res.finished).toBe(true);
      const won = res.events.find((e) => e.type === 'GameWon');
      expect(won && won.type === 'GameWon' && won.points).toBeGreaterThanOrEqual(8);
    }
  });

  it('works with the minimum of two players when configured', () => {
    const res = runGame({ seed: 300, strategies: ['greedy', 'greedy'], minPlayers: 2, maxSteps: 30000 });
    expect(res.finished).toBe(true);
  });
});

describe('legalCommands agrees with decide', () => {
  it('for every enumerable command, legal <=> accepted', () => {
    let checked = 0;
    for (let seed = 1; seed <= 6; seed++) {
      let step = 0;
      runGame({
        seed,
        strategies: ['greedy', 'greedy', 'greedy', 'greedy'],
        maxSteps: 700,
        onStep: (s) => {
          if (step++ % 6 !== 0) return;
          const rng = mulberry32(step);
          for (const p of s.players) {
            const legal = new Set(legalCommands(s, p.id).commands.map(key));
            for (const c of candidates(s, p.id)) {
              const d = decide(s, c, { rng });
              checked++;
              if (d.ok !== legal.has(key(c))) {
                throw new Error(`mismatch for ${key(c)}: decide ok=${d.ok} legal=${legal.has(key(c))} ${d.ok ? '' : d.error}`);
              }
            }
          }
        },
      });
    }
    expect(checked).toBeGreaterThan(10000);
  });

  it('every listed legal command is accepted (including non-enumerated ones)', () => {
    for (let seed = 20; seed <= 24; seed++) {
      let step = 0;
      runGame({
        seed,
        strategies: ['greedy', 'greedy', 'random', 'greedy'],
        maxSteps: 600,
        onStep: (s) => {
          if (step++ % 4 !== 0) return;
          const rng = mulberry32(step);
          for (const p of s.players) {
            for (const c of legalCommands(s, p.id).commands) {
              const d = decide(s, c, { rng });
              if (!d.ok) throw new Error(`legal command rejected: ${key(c)}: ${d.error}`);
            }
          }
        },
      });
    }
  });
});

describe('malformed commands', () => {
  it('never crash the engine', () => {
    const rng = mulberry32(1234);
    const junk = [undefined, null, 0, -1, 1.5, NaN, 'x', '', {}, [], [1, 2], { wood: -1 }, { wood: 'a' }, { foo: 1 }, true, 'p1', 'p2'];
    const types = [
      'JoinGame', 'LeaveGame', 'SetRule', 'StartGame', 'BuildRoad', 'BuildSettlement', 'BuildCity', 'RollDice',
      'Discard', 'MoveRobber', 'StealFrom', 'BuyDevCard', 'PlayKnight', 'PlayRoadBuilding', 'PlayYearOfPlenty',
      'PlayMonopoly', 'BankTrade', 'ProposeTrade', 'RespondTrade', 'ConfirmTrade', 'CancelTrade', 'EndTurn', 'Chat',
      'Nonsense',
    ];
    const fields = ['player', 'name', 'kind', 'strategy', 'rule', 'enabled', 'edge', 'vertex', 'resources', 'hex', 'victim',
      'resource', 'give', 'get', 'to', 'tradeId', 'accept', 'with', 'text'];
    let ok = 0;
    for (let seed = 1; seed <= 8; seed++) {
      let step = 0;
      runGame({
        seed,
        strategies: ['greedy', 'greedy', 'greedy'],
        maxSteps: 500,
        onStep: (s) => {
          if (step++ % 5 !== 0) return;
          for (let i = 0; i < 60; i++) {
            const c: Record<string, unknown> = { type: types[Math.floor(rng() * types.length)] };
            for (const f of fields) if (rng() < 0.5) c[f] = junk[Math.floor(rng() * junk.length)];
            c.player = rng() < 0.6 ? s.players[Math.floor(rng() * s.players.length)].id : c.player;
            const d = decide(s, c as unknown as Command, { rng });
            if (d.ok) ok++;
          }
        },
      });
    }
    expect(ok).toBeGreaterThanOrEqual(0);
  });
});
