import { runGame } from '../src/selfplay.ts';
import { totalVictoryPoints } from '../src/rules.ts';
const games = Number(process.argv[2] ?? 30);
const acc: Record<string, Record<string, number>> = { planner: {}, greedy: {} };
const add = (k: string, m: string, n: number) => (acc[k][m] = (acc[k][m] ?? 0) + n);
const cnt = { planner: 0, greedy: 0 };
for (let seed = 1; seed <= games; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy']; strategies[seat] = 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, maxSteps: 60000 });
  r.state.players.forEach((p, i) => {
    const k = i === seat ? 'planner' : 'greedy';
    cnt[k]++;
    const b = Object.values(r.state.buildings).filter((x) => x.owner === p.id);
    add(k, 'vp', totalVictoryPoints(r.state, p.id));
    add(k, 'settle', b.filter((x) => x.kind === 'settlement').length);
    add(k, 'city', b.filter((x) => x.kind === 'city').length);
    add(k, 'roads', Object.values(r.state.roads).filter((o) => o === p.id).length);
    add(k, 'devBought', p.dev.length + p.knightsPlayed);
    add(k, 'knights', p.knightsPlayed);
  });
}
for (const k of ['planner', 'greedy'] as const) console.log(k, Object.fromEntries(Object.entries(acc[k]).map(([m, n]) => [m, +(n / cnt[k]).toFixed(2)])));
