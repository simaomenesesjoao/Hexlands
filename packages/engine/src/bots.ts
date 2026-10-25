import { topologyFor } from './geometry.ts';
import { RESOURCES, type Command, type LegalActions, type PlayerId, type Res, type Resource } from './types.ts';
import { pick, type Rng } from './rng.ts';
import type { PlayerView } from './views.ts';

/**
 * A strategy sees only what a human at the same seat would see and returns one command,
 * or null to let the runner fall back to a random legal command.
 */
export interface Strategy {
  id: string;
  decide(view: PlayerView, legal: LegalActions, rng: Rng): Command | null;
}

const pips = (n: number | null) => (n === null ? 0 : 6 - Math.abs(7 - n));

function topoOf(view: PlayerView) {
  return topologyFor(view.tiles.map((t) => t.id));
}

function vertexScore(view: PlayerView, v: string): number {
  const t = topoOf(view);
  let score = 0;
  const seen = new Set<string>();
  for (const h of t.vertexHexes[v]) {
    const tile = view.tiles.find((x) => x.id === h)!;
    if (tile.terrain === 'desert') continue;
    score += pips(tile.number);
    seen.add(tile.terrain);
  }
  return score + seen.size * 0.5;
}

function hexOpponentValue(view: PlayerView, hex: string): number {
  const t = topoOf(view);
  const tile = view.tiles.find((x) => x.id === hex)!;
  let value = 0;
  for (const v of t.hexVertices[hex]) {
    const b = view.buildings[v];
    if (!b) continue;
    const w = pips(tile.number) * (b.kind === 'city' ? 2 : 1);
    value += b.owner === view.me ? -3 * w : w;
  }
  return value;
}

function firstOf<T extends Command['type']>(legal: LegalActions, type: T): Extract<Command, { type: T }> | null {
  return (legal.commands.find((c) => c.type === type) as Extract<Command, { type: T }>) ?? null;
}

export const randomStrategy: Strategy = {
  id: 'random',
  decide(view, legal, rng) {
    const own = view.myHand;
    const spec = legal.parameterized.find((p) => p.type === 'Discard');
    if (spec && spec.type === 'Discard') return discardCommand(view.me, own, spec.count, rng);
    if (legal.commands.length === 0) return null;
    return pick(legal.commands, rng);
  },
};

function discardCommand(player: PlayerId, hand: Res, count: number, rng: Rng): Command {
  const pool: Resource[] = [];
  for (const r of RESOURCES) for (let i = 0; i < (hand[r] ?? 0); i++) pool.push(r);
  const resources: Res = {};
  for (let i = 0; i < count; i++) {
    const k = Math.floor(rng() * pool.length);
    const [r] = pool.splice(k, 1);
    resources[r] = (resources[r] ?? 0) + 1;
  }
  return { type: 'Discard', player, resources };
}

/** A simple heuristic player: builds toward points, trades with the bank, occasionally with people. */
export const greedyStrategy: Strategy = {
  id: 'greedy',
  decide(view, legal, rng) {
    const me = view.me;
    const cmds = legal.commands;
    const has = (t: Command['type']) => cmds.some((c) => c.type === t);

    const disc = legal.parameterized.find((p) => p.type === 'Discard');
    if (disc && disc.type === 'Discard') return discardCommand(me, view.myHand, disc.count, rng);

    const resp = cmds.filter((c) => c.type === 'RespondTrade');
    if (resp.length > 0) {
      const accept = resp.find((c) => c.type === 'RespondTrade' && c.accept);
      if (accept && rng() < 0.4) return accept;
      return resp.find((c) => c.type === 'RespondTrade' && !c.accept) ?? null;
    }

    if (view.phase === 'setup') {
      const settlements = cmds.filter((c) => c.type === 'BuildSettlement');
      if (settlements.length > 0) {
        let best = settlements[0];
        let bestScore = -1;
        for (const c of settlements) {
          if (c.type !== 'BuildSettlement') continue;
          const sc = vertexScore(view, c.vertex) + rng() * 0.1;
          if (sc > bestScore) {
            bestScore = sc;
            best = c;
          }
        }
        return best;
      }
      const roads = cmds.filter((c) => c.type === 'BuildRoad');
      if (roads.length > 0) return pick(roads, rng);
      return null;
    }

    if (has('MoveRobber')) {
      let best: Command | null = null;
      let bestV = -Infinity;
      for (const c of cmds) {
        if (c.type !== 'MoveRobber') continue;
        const v = hexOpponentValue(view, c.hex) + rng();
        if (v > bestV) {
          bestV = v;
          best = c;
        }
      }
      return best;
    }
    if (has('StealFrom')) return pick(cmds.filter((c) => c.type === 'StealFrom'), rng);

    if (has('RollDice')) {
      // Play a knight before rolling now and then.
      const knight = firstOf(legal, 'PlayKnight');
      if (knight && rng() < 0.3) return knight;
      return firstOf(legal, 'RollDice');
    }

    const confirm = firstOf(legal, 'ConfirmTrade');
    if (confirm) return confirm;

    // Free roads from the road building card.
    if (view.turn?.step === 'roadBuilding') {
      return pick(cmds.filter((c) => c.type === 'BuildRoad'), rng);
    }

    const city = firstOf(legal, 'BuildCity');
    if (city) return city;
    const settlement = cmds.filter((c) => c.type === 'BuildSettlement');
    if (settlement.length > 0) {
      let best = settlement[0];
      let bestScore = -1;
      for (const c of settlement) {
        if (c.type !== 'BuildSettlement') continue;
        const sc = vertexScore(view, c.vertex);
        if (sc > bestScore) {
          bestScore = sc;
          best = c;
        }
      }
      return best;
    }
    const buy = firstOf(legal, 'BuyDevCard');
    if (buy) return buy;

    const mono = cmds.find((c) => c.type === 'PlayMonopoly');
    if (mono && rng() < 0.5) return mono;
    const yop = cmds.find((c) => c.type === 'PlayYearOfPlenty');
    if (yop) return yop;
    const rb = firstOf(legal, 'PlayRoadBuilding');
    if (rb) return rb;
    const knight = firstOf(legal, 'PlayKnight');
    if (knight) return knight;

    const road = cmds.filter((c) => c.type === 'BuildRoad');
    if (road.length > 0 && view.myHand.wood + view.myHand.brick >= 2 && rng() < 0.5) return pick(road, rng);

    // Sell surplus to the bank toward what a city/settlement needs.
    const bank = cmds.filter((c) => c.type === 'BankTrade');
    if (bank.length > 0 && rng() < 0.6) {
      const want: Resource[] = ['ore', 'wheat', 'sheep', 'brick', 'wood'];
      const trade = bank.find((c) => c.type === 'BankTrade' && view.myHand[c.get] === 0 && view.myHand[c.give] >= 4);
      if (trade) return trade;
      void want;
    }

    // Occasionally propose a player trade: give the biggest pile for a missing resource.
    if (legal.parameterized.some((p) => p.type === 'ProposeTrade') && !view.trades.some((t) => t.from === me) && rng() < 0.15) {
      const sorted = [...RESOURCES].sort((a, b) => view.myHand[b] - view.myHand[a]);
      const give = sorted[0];
      const get = sorted[sorted.length - 1];
      if (view.myHand[give] >= 2 && view.myHand[get] === 0) {
        return { type: 'ProposeTrade', player: me, give: { [give]: 1 }, get: { [get]: 1 } };
      }
    }
    if (view.trades.some((t) => t.from === me)) {
      const cancel = firstOf(legal, 'CancelTrade');
      if (cancel) return cancel;
    }
    return firstOf(legal, 'EndTurn');
  },
};

export const STRATEGIES: Record<string, Strategy> = {
  random: randomStrategy,
  greedy: greedyStrategy,
};

/** Choose a command for a seat; falls back to a random legal command if the strategy has no idea. */
export function chooseCommand(strategy: Strategy, view: PlayerView, legal: LegalActions, rng: Rng): Command | null {
  const cmd = strategy.decide(view, legal, rng);
  if (cmd) return cmd;
  if (legal.commands.length === 0) return null;
  return pick(legal.commands, rng);
}

