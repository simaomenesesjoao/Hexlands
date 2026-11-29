// Plays strategies against each other: tsx packages/engine/scripts/arena.ts <games> [expansions]
import { runGame } from '../src/selfplay.ts';

const games = Number(process.argv[2] ?? 40);
const exp = (process.argv[3] ?? '').split(',').filter(Boolean);
const wins: Record<string, number> = {};
let stuck = 0, unfinished = 0, turns = 0, played = 0;
const start = Number(process.env.START ?? 1);
for (let seed = start; seed < start + games; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy'];
  strategies[seat] = process.env.BOT ?? 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, settings: exp.length ? { expansions: exp as never } : undefined, maxSteps: 60000 });
  if (r.stuck) stuck++;
  if (!r.finished) { unfinished++; continue; }
  played++;
  turns += r.turns;
  const w = r.state.winner;
  const idx = r.state.players.findIndex((p) => p.id === w);
  const key = idx === seat ? 'planner' : 'greedy';
  wins[key] = (wins[key] ?? 0) + 1;
}
console.log({ games, played, stuck, unfinished, avgTurns: Math.round(turns / Math.max(1, played)), wins, plannerShare: ((wins.planner ?? 0) / Math.max(1, played)).toFixed(2), expected: 0.25 });
