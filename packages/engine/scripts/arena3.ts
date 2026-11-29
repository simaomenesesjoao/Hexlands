import { runGame } from '../src/selfplay.ts';
const games = Number(process.argv[2] ?? 20);
const hand: Record<string, number[]> = { planner: [], greedy: [] };
const disc = { planner: 0, greedy: 0 };
const vp10 = { planner: [] as number[], greedy: [] as number[] };
for (let seed = 1; seed <= games; seed++) {
  const seat = seed % 4;
  const strategies = ['greedy', 'greedy', 'greedy', 'greedy']; strategies[seat] = 'planner';
  const r = runGame({ seed: 5000 + seed, strategies, maxSteps: 60000,
    onStep: (st, evs) => {
      for (const e of evs) {
        if (e.type === 'TurnEnded') {
          const i = st.players.findIndex((p) => p.id === e.player);
          const k = i === seat ? 'planner' : 'greedy';
          hand[k].push(Object.values(st.players[i].hand).reduce((a, n) => a + (n ?? 0), 0));
        }
        if (e.type === 'Discarded') {
          const i = st.players.findIndex((p) => p.id === e.player);
          disc[i === seat ? 'planner' : 'greedy'] += e.count;
        }
      }
    } });
  void r;
}
const avg = (a: number[]) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(2);
console.log({ handAtEndPlanner: avg(hand.planner), handAtEndGreedy: avg(hand.greedy), discardPlanner: disc.planner, discardGreedyPerSeat: +(disc.greedy / 3).toFixed(1) });
