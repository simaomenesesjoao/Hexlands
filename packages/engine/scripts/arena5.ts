import { runGame } from '../src/selfplay.ts';
let n = 0, army = 0, road = 0, win = 0, pts = 0, gArmy = 0, gRoad = 0;
for (let seed = 1; seed <= 200; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy'];
  strategies[seat] = 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, maxSteps: 60000 });
  if (!r.finished) continue;
  n++;
  const s = r.state, me = s.players[seat].id;
  if (s.largestArmy.player === me) army++; else if (s.largestArmy.player) gArmy++;
  if (s.longestRoad.player === me) road++; else if (s.longestRoad.player) gRoad++;
  if (s.winner === me) win++;
}
console.log({ n, win, plannerArmy: army, othersArmy: gArmy, plannerRoad: road, othersRoad: gRoad });
