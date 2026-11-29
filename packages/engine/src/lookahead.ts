import { DEV_DECK } from './board.ts';
import { decide } from './decide.ts';
import { legalCommands, playersToAct } from './legal.ts';
import type { Ledger } from './ledger.ts';
import { initialState } from './reducer.ts';
import { mulberry32, shuffle, type Rng } from './rng.ts';
import { totalVictoryPoints } from './rules.ts';
import { RESOURCES, type Command, type DevCard, type GameState, type LegalActions, type PlayerId, type PlayerState, type Res, type Resource } from './types.ts';
import { viewFor, type PlayerView } from './views.ts';
import { chooseCommand, type Strategy } from './bots.ts';

/**
 * Lookahead by sampling. At a decision the bot builds a plausible full game from what it may know
 * (the board, every hand size, its ledger of the cards the others received and spent, the development
 * cards not yet seen), tries each candidate move in many such worlds, plays a few rounds forward with a
 * fast policy and keeps the move whose average outcome is best. Base game only: the other expansions
 * go to the fallback strategy.
 */
export interface LookaheadOptions {
  /** Worlds to try per decision. */
  samples: number;
  /** Turns (of any player) to play forward after the move. */
  horizon: number;
  /** A different move must beat the planner's pick by this many points on average, and by `zscore` standard errors. */
  margin: number;
  zscore: number;
  /** Use the true hands and deck instead of a guess (a ceiling for measuring, never for a lobby bot). */
  peek?: (view: PlayerView) => GameState | null;
}

const sum = (r: Res) => Object.values(r).reduce((a, n) => a + (n ?? 0), 0);

/** A full game state that agrees with everything `view` and `ledger` say, with the unknown cards drawn at random. */
export function determinize(view: PlayerView, ledger: Ledger, rng: Rng): GameState {
  const s = initialState();
  s.id = view.gameId;
  s.phase = view.phase;
  s.settings = { minPlayers: 2, maxPlayers: 4, discardLimit: view.settings.discardLimit, victoryPoints: view.settings.vpToWin, map: view.settings.map, turnSeconds: 0, expansions: [] };
  s.rules = [...view.rules];
  s.tiles = view.tiles.map((t) => ({ ...t }));
  s.ports = view.ports;
  s.robber = view.robber;
  s.buildings = { ...view.buildings };
  s.roads = { ...view.roads };
  s.bank = { ...view.bank };
  s.turn = view.turn ? { ...view.turn } : null;
  s.trades = []; // open offers are not part of the future
  s.longestRoad = { ...view.longestRoad };
  s.largestArmy = { ...view.largestArmy };
  s.winner = view.winner;
  s.hostId = view.hostId;

  // development cards nobody has shown: the whole deck minus what was played and what I hold
  const unseen: DevCard[] = [...DEV_DECK];
  const drop = (c: DevCard) => { const i = unseen.indexOf(c); if (i >= 0) unseen.splice(i, 1); };
  for (const [c, n] of Object.entries(ledger.played)) for (let i = 0; i < n; i++) drop(c as DevCard);
  for (const d of view.myDev) drop(d.card);
  const pool = shuffle(unseen, rng);

  s.players = view.players.map((pp): PlayerState => {
    const mine = pp.id === view.me;
    let hand: Res;
    let dev: PlayerState['dev'];
    if (mine) {
      hand = { ...(view.myHand as Res) };
      dev = view.myDev.map((d) => ({ ...d }));
    } else {
      hand = {};
      const g = ledger.hand(pp.id);
      const cards: Resource[] = [];
      for (const r of RESOURCES) for (let i = 0; i < Math.max(0, g.known[r] ?? 0); i++) cards.push(r);
      // a hand is exactly its public size: drop surplus guesses, fill gaps with random kinds
      const kept = shuffle(cards, rng).slice(0, pp.handCount);
      while (kept.length < pp.handCount) kept.push(RESOURCES[Math.floor(rng() * RESOURCES.length)]);
      for (const r of kept) hand[r] = (hand[r] ?? 0) + 1;
      dev = [];
      for (let i = 0; i < pp.devCount && pool.length > 0; i++) dev.push({ card: pool.pop()!, turn: 0 });
    }
    return {
      id: pp.id, name: pp.name, color: pp.color, kind: pp.kind, strategy: pp.strategy,
      hand: hand as PlayerState['hand'], dev, knightsPlayed: pp.knightsPlayed, pieces: { ...pp.pieces },
      islands: [], bonusVp: 0, improvements: { trade: 0, politics: 0, science: 0 }, progress: [],
    };
  });
  s.devDeck = pool; // what is left of the unseen cards, in a random order
  return s;
}

/** How good a position is for `me` (win/loss dominate; otherwise points, income and what is in reach). */
function evaluate(s: GameState, me: PlayerId, pips: (s: GameState, id: PlayerId) => number): number {
  if (s.winner) return s.winner === me ? 1000 : -1000;
  const score = (id: PlayerId) => {
    const p = s.players.find((x) => x.id === id)!;
    const hand = sum(p.hand as Res);
    return totalVictoryPoints(s, id) * 10 + pips(s, id) * 0.5 + Math.min(hand, 7) * 0.25 + p.knightsPlayed * 0.6 + p.dev.length * 0.8;
  };
  const others = s.players.filter((p) => p.id !== me).map((p) => score(p.id));
  return score(me) - others.reduce((a, b) => a + b, 0) / Math.max(1, others.length) * 0.8 - Math.max(0, ...others) * 0.2;
}

function productionPips(s: GameState, id: PlayerId): number {
  let n = 0;
  for (const [v, b] of Object.entries(s.buildings)) {
    if (b.owner !== id) continue;
    for (const t of s.tiles) {
      if (t.number === null || t.terrain === 'desert' || t.terrain === 'sea') continue;
      if (s.robber === t.id) continue;
      if (hexTouches(s, t.id, v)) n += (6 - Math.abs(7 - t.number)) * (b.kind === 'city' ? 2 : 1);
    }
  }
  return n;
}

const touchCache = new Map<string, Set<string>>();
function hexTouches(s: GameState, hex: string, vertex: string): boolean {
  const key = s.id + s.tiles.length;
  let hit = touchCache.get(key + hex);
  if (!hit) {
    hit = new Set(topoVerticesOf(s, hex));
    touchCache.set(key + hex, hit);
  }
  return hit.has(vertex);
}

import { topologyFor } from './geometry.ts';
const topoCache = new Map<number, ReturnType<typeof topologyFor>>();
function topoVerticesOf(s: GameState, hex: string): string[] {
  let t = topoCache.get(s.tiles.length);
  if (!t) { t = topologyFor(s.tiles.map((x) => x.id)); topoCache.set(s.tiles.length, t); }
  return t.hexVertices[hex] ?? [];
}

/** Play the world forward `horizon` turns with the fallback policy; returns the final evaluation for `me`. */
function playOut(world: GameState, first: Command, me: PlayerId, horizon: number, policy: Strategy, seed: number): number | null {
  const rng = mulberry32(seed);
  const bot = mulberry32(seed ^ 0x5bd1e995);
  let d = decide(world, first, { rng });
  if (!d.ok) return null;
  let s = d.state;
  const startTurn = world.turn?.number ?? 0;
  for (let guard = 0; guard < 400 && s.phase === 'playing' && !s.winner; guard++) {
    if ((s.turn?.number ?? 0) >= startTurn + horizon && s.turn?.step === 'roll') break;
    let acted = false;
    for (const id of playersToAct(s)) {
      const legal = legalCommands(s, id);
      if (legal.commands.length === 0 && legal.parameterized.length === 0) continue;
      const cmd = chooseCommand(policy, viewFor(s, id), legal, bot);
      if (!cmd) continue;
      const r = decide(s, cmd, { rng });
      if (!r.ok) continue;
      s = r.state;
      acted = true;
      break;
    }
    if (!acted) break;
  }
  return evaluate(s, me, productionPips);
}

const KEEP = 2;
function candidates(legal: LegalActions, preferred: Command | null, rng: Rng): Command[] {
  const groups = new Map<string, Command[]>();
  for (const c of legal.commands) {
    if (c.type === 'ProposeTrade' || c.type === 'CancelTrade' || c.type === 'ConfirmTrade' || c.type === 'RespondTrade') continue;
    const g = groups.get(c.type) ?? [];
    g.push(c);
    groups.set(c.type, g);
  }
  const out: Command[] = [];
  for (const [type, cmds] of groups) {
    if (type === 'BankTrade') continue; // only when the plan wants it
    out.push(...(cmds.length > KEEP ? shuffle(cmds, rng).slice(0, KEEP) : cmds));
  }
  if (preferred && !out.some((c) => JSON.stringify(c) === JSON.stringify(preferred))) out.push(preferred);
  return out;
}

export function makeLookahead(base: Strategy, policy: Strategy, opts: LookaheadOptions): Strategy {
  return {
    id: 'lookahead',
    decide(view, legal, rng, ledger) {
      const choice = base.decide(view, legal, rng, ledger);
      const myTurn = view.phase === 'playing' && view.turn?.player === view.me && view.turn.step === 'main';
      if (!myTurn || view.settings.expansions.length > 0 || !ledger || !legal.commands.some((c) => c.type === 'EndTurn')) return choice;
      const cands = candidates(legal, choice, rng);
      if (cands.length <= 1) return choice;
      const key = JSON.stringify(choice);
      const baseIdx = cands.findIndex((c) => JSON.stringify(c) === key);
      const vals: (number | null)[][] = cands.map(() => []);
      for (let k = 0; k < opts.samples; k++) {
        const world = opts.peek?.(view) ?? determinize(view, ledger, rng);
        const seed = Math.floor(rng() * 2 ** 31);
        cands.forEach((c, i) => vals[i].push(playOut(world, c, view.me, opts.horizon, policy, seed)));
      }
      // paired comparison against the planner's own pick, over the same worlds and dice
      let best = baseIdx, bestGain = 0;
      cands.forEach((_, i) => {
        if (i === baseIdx) return;
        const d: number[] = [];
        vals[i].forEach((v, k) => { const b0 = vals[baseIdx][k]; if (v !== null && b0 !== null) d.push(v - b0); });
        if (d.length < 4) return;
        const mean = d.reduce((a, x) => a + x, 0) / d.length;
        const sd = Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / (d.length - 1));
        const se = sd / Math.sqrt(d.length);
        // change course only when the gain is clear: more than the planner's own pick by a margin and by noise
        if (mean > opts.margin && mean > opts.zscore * se && mean > bestGain) { bestGain = mean; best = i; }
      });
      return best >= 0 ? cands[best] : choice;
    },
  };
}
