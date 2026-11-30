// Plays one strategy against three of another: BOT=careful OPP=greedy START=1 tsx packages/engine/scripts/arena.ts <games> [expansions]
import { runGame } from '../src/selfplay.ts';

const games = Number(process.argv[2] ?? 40);
const exp = (process.argv[3] ?? '').split(',').filter(Boolean);
const bot = process.env.BOT ?? 'planner';
const opp = process.env.OPP ?? 'greedy';
const start = Number(process.env.START ?? 1);
let wins = 0, stuck = 0, unfinished = 0, turns = 0, played = 0;
for (let seed = start; seed < start + games; seed++) {
  const seat = seed % 4;
  const strategies = [opp, opp, opp, opp];
  strategies[seat] = bot;
  const r = runGame({ seed: 5000 + seed, strategies, settings: exp.length ? { expansions: exp as never } : undefined, maxSteps: 60000 });
  if (r.stuck) stuck++;
  if (!r.finished) { unfinished++; continue; }
  played++;
  turns += r.turns;
  if (r.state.winner === `p${seat + 1}`) wins++;
}
console.log(JSON.stringify({ bot, opp, games, played, stuck, unfinished, avgTurns: Math.round(turns / Math.max(1, played)), botWins: wins, botShare: +(wins / Math.max(1, played)).toFixed(3), parity: 0.25 }));
