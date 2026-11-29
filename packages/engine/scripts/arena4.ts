import { runGame } from '../src/selfplay.ts';
const games = Number(process.argv[2] ?? 40);
const comp: Record<string, Record<string, number>> = {};
const n: Record<string, number> = {};
for (let seed = 1; seed <= games; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy']; strategies[seat] = 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, maxSteps: 60000 });
  const s = r.state;
  s.players.forEach((p, i) => {
    const k = (i === seat ? 'planner' : 'greedy') + (p.id === s.winner ? '-win' : '-lose');
    n[k] = (n[k] ?? 0) + 1;
    const b = Object.values(s.buildings).filter((x) => x.owner === p.id);
    const row = (comp[k] ??= {});
    const add = (m: string, v: number) => (row[m] = (row[m] ?? 0) + v);
    add('settle', b.filter((x) => x.kind === 'settlement').length);
    add('city', b.filter((x) => x.kind === 'city').length);
    add('road', s.longestRoad.player === p.id ? 1 : 0);
    add('army', s.largestArmy.player === p.id ? 1 : 0);
    add('vpCards', p.dev.filter((d) => d.card === 'victoryPoint').length);
    add('roadsBuilt', Object.values(s.roads).filter((o) => o === p.id).length);
  });
}
for (const k of Object.keys(comp)) console.log(k, n[k], Object.fromEntries(Object.entries(comp[k]).map(([m, v]) => [m, +(v / n[k]).toFixed(2)])));
