import { checkInvariants, checkReplay, runGame } from '../src/index.ts';

const count = Number(process.argv[2] ?? 200);
const start = Number(process.argv[3] ?? 1);
const strategies = (process.argv[4] ?? 'greedy,greedy,greedy,greedy').split(',');
let finished = 0;
let stuck = 0;
let totalTurns = 0;
const t0 = Date.now();
for (let seed = start; seed < start + count; seed++) {
  try {
    const res = runGame({ seed, strategies, maxSteps: 30000, onStep: (s) => checkInvariants(s) });
    checkReplay(res.events, res.state);
    if (res.finished) {
      finished++;
      totalTurns += res.turns;
    }
    if (res.stuck) {
      stuck++;
      console.log(`seed ${seed}: STUCK at phase ${res.state.phase} step ${res.state.turn?.step}`);
    }
  } catch (err) {
    console.log(`seed ${seed}: FAIL ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
console.log(
  `${count} games, ${finished} finished, ${stuck} stuck, avg turns ${(totalTurns / Math.max(1, finished)).toFixed(1)}, ${Date.now() - t0}ms`,
);
