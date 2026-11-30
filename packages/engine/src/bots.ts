import { topologyFor } from './geometry.ts';
import { CARDS, RESOURCES, type Command, type LegalActions, type PlayerId, type Res, type Resource } from './types.ts';
import { pick, type Rng } from './rng.ts';
import type { Ledger } from './ledger.ts';
import { makePlanner, offerOnce } from './planner.ts';
import { makeNemesis } from './nemesis.ts';
import { makeLookahead } from './lookahead.ts';
import type { PlayerView } from './views.ts';

/**
 * A strategy sees only what a human at the same seat would see and returns one command,
 * or null to let the runner fall back to a random legal command.
 */
export interface Strategy {
  id: string;
  /** `ledger` is the bot's record of the cards the others received and spent; strategies that don't use it ignore it. */
  decide(view: PlayerView, legal: LegalActions, rng: Rng, ledger?: Ledger): Command | null;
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
    if (tile.terrain === 'desert' || tile.terrain === 'fog' || tile.terrain === 'sea') continue;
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
    const gold = legal.parameterized.find((p) => p.type === 'ChooseGold');
    if (gold && gold.type === 'ChooseGold') return goldCommand(view, gold.count, rng, gold.allowed);
    if (legal.commands.length === 0) return null;
    return pick(legal.commands, rng);
  },
};

/** Pick `count` free resources from the bank, favouring what the player has least of. */
function goldCommand(view: PlayerView, count: number, rng: Rng, allowed: readonly Resource[] = RESOURCES): Command {
  const resources: Res = {};
  const left = { ...view.bank };
  for (let i = 0; i < count; i++) {
    const options = allowed.filter((r) => left[r] > 0);
    const least = Math.min(...options.map((r) => view.myHand[r] + (resources[r] ?? 0)));
    const r = pick(options.filter((x) => view.myHand[x] + (resources[x] ?? 0) === least), rng);
    resources[r] = (resources[r] ?? 0) + 1;
    left[r] -= 1;
  }
  return { type: 'ChooseGold', player: view.me, resources };
}

function discardCommand(player: PlayerId, hand: Res, count: number, rng: Rng): Command {
  const pool: (typeof CARDS)[number][] = [];
  for (const r of CARDS) for (let i = 0; i < (hand[r] ?? 0); i++) pool.push(r);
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
    const goldSpec = legal.parameterized.find((p) => p.type === 'ChooseGold');
    if (goldSpec && goldSpec.type === 'ChooseGold') return goldCommand(view, goldSpec.count, rng, goldSpec.allowed);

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
      const tileSea = (hex: string) => ['sea', 'fog'].includes(view.tiles.find((x) => x.id === hex)?.terrain ?? '');
      const land = cmds.filter((c) => c.type === 'MoveRobber' && !tileSea(c.hex)).length > 0;
      for (const c of cmds) {
        if (c.type !== 'MoveRobber' || (land && tileSea(c.hex))) continue;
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

    // Cities & Knights: keep enough active knights to hold off the barbarians, then improve
    if (view.settings.expansions.includes('citiesKnights')) {
      const b = view.barbarians;
      const mine = view.players.find((p) => p.id === me)!;
      const threatened = b.defence < b.cities || (b.pos >= b.steps - 3 && mine.knightStrength < 2);
      if (threatened) {
        const act = firstOf(legal, 'ActivateKnight') ?? firstOf(legal, 'PromoteKnight');
        if (act) return act;
        const hire = cmds.filter((c) => c.type === 'HireKnight');
        if (hire.length > 0) return pick(hire, rng);
      }
      const card = cmds.filter((c) => c.type === 'PlayProgress');
      if (card.length > 0 && rng() < 0.7) return pick(card, rng);
      const improve = cmds.filter((c) => c.type === 'Improve');
      if (improve.length > 0) return pick(improve, rng);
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
    // Seafarers: reach for new islands now and then
    const boats = cmds.filter((c) => c.type === 'BuildShip');
    if (boats.length > 0 && rng() < 0.4) return pick(boats, rng);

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
    // (at most one offer a turn)
    if (legal.parameterized.some((p) => p.type === 'ProposeTrade') && !view.trades.some((t) => t.from === me) && offerOnce(view) && rng() < 0.15) {
      const sorted = [...RESOURCES].sort((a, b) => view.myHand[b] - view.myHand[a]);
      const give = sorted[0];
      const get = sorted[sorted.length - 1];
      if (view.myHand[give] >= 2 && view.myHand[get] === 0) {
        offerOnce(view, true);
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

/** The lookahead bot is slow (seconds per move) and no stronger than the planner yet, so it is only offered when asked for. */
const EXTRA: Record<string, Strategy> = process.env.HEXLANDS_LOOKAHEAD || process.env.BOT === 'lookahead'
  ? {
    lookahead: makeLookahead(makePlanner(greedyStrategy), greedyStrategy, { samples: Number(process.env.LA_SAMPLES ?? 24), horizon: Number(process.env.LA_HORIZON ?? 8), margin: Number(process.env.LA_MARGIN ?? 1), zscore: Number(process.env.LA_Z ?? 1.5) }),
    }
  : {};

export const STRATEGIES: Record<string, Strategy> = {
  ...EXTRA,
  random: randomStrategy,
  greedy: greedyStrategy,
  planner: makePlanner(greedyStrategy),
  careful: makePlanner(greedyStrategy, true),
  nemesis: makeNemesis(greedyStrategy),
};

/** Choose a command for a seat; falls back to a random legal command if the strategy has no idea. */
export function chooseCommand(strategy: Strategy, view: PlayerView, legal: LegalActions, rng: Rng, ledger?: Ledger): Command | null {
  const cmd = strategy.decide(view, legal, rng, ledger);
  if (cmd) return cmd;
  if (legal.commands.length === 0) return null;
  return pick(legal.commands, rng);
}

