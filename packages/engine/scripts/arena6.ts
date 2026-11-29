import { runGame } from '../src/selfplay.ts';
const t: Record<string, number[]> = { planner: [0,0,0,0,0], greedy: [0,0,0,0,0] };
let n = 0;
for (let seed = 1; seed <= 200; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy'];
  strategies[seat] = 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, maxSteps: 60000 });
  if (!r.finished) continue;
  n++;
  r.state.players.forEach((p, i) => {
    const k = i === seat ? 'planner' : 'greedy';
    const b = Object.values(r.state.buildings).filter((x) => x.owner === p.id);
    t[k][0] += p.knightsPlayed; t[k][1] += b.filter((x) => x.kind === 'city').length; t[k][2] += b.length; t[k][3] += Object.values(r.state.roads).filter((o) => o === p.id).length;
    t[k][4] += 1;
  });
}
for (const [k, v] of Object.entries(t)) console.log(k, { knights: (v[0]/v[4]).toFixed(2), cities: (v[1]/v[4]).toFixed(2), buildings: (v[2]/v[4]).toFixed(2), roads: (v[3]/v[4]).toFixed(2) });
