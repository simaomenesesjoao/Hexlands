import { topologyFor, type Topology } from './geometry.ts';
import { CARDS, RESOURCES, type Card, type Command, type EdgeId, type LegalActions, type Res, type Resource, type VertexId } from './types.ts';
import { pick, type Rng } from './rng.ts';
import type { PlayerView } from './views.ts';
import type { Strategy } from './bots.ts';
import type { Ledger } from './ledger.ts';

/**
 * The planning bot. It works out where it wants to be a few turns from now (the best reachable
 * settlement spot, the next city, the next thing to save for) and plays toward it: it values spots by
 * what they produce and what its other pieces lack, builds roads along the shortest way to a target,
 * keeps the cards a plan needs instead of spending them on whatever is cheapest, trades with the bank
 * only to finish a plan, and robs whoever is winning. Whatever it has no opinion about (gold choices,
 * progress cards, treasures) it leaves to the fallback strategy.
 */
const PRODUCING: readonly string[] = RESOURCES;
export const pips = (n: number | null) => (n === null ? 0 : 6 - Math.abs(7 - n));

const COSTS = {
  road: { wood: 1, brick: 1 } as Res,
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 } as Res,
  city: { wheat: 2, ore: 3 } as Res,
  dev: { sheep: 1, wheat: 1, ore: 1 } as Res,
  ship: { wood: 1, sheep: 1 } as Res,
};

const have = (hand: Res, cost: Res) => Object.entries(cost).every(([k, n]) => (hand[k as Card] ?? 0) >= (n ?? 0));
const minus = (hand: Res, cost: Res): Res => {
  const r: Res = { ...hand };
  for (const [k, n] of Object.entries(cost)) r[k as Card] = (r[k as Card] ?? 0) - (n ?? 0);
  return r;
};
const missing = (hand: Res, cost: Res) => Object.entries(cost).reduce((n, [k, c]) => n + Math.max(0, (c ?? 0) - (hand[k as Card] ?? 0)), 0);

/** Everything the bot works out about the board, once per decision. */
export class Board {
  readonly t: Topology;
  readonly weight: Record<string, number> = {};
  readonly mine: Record<Resource, number> = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
  constructor(readonly v: PlayerView) {
    this.t = topologyFor(v.tiles.map((x) => x.id));
    // resources that are scarce on this board are worth more
    const total: Record<string, number> = {};
    for (const tile of v.tiles) if (PRODUCING.includes(tile.terrain)) total[tile.terrain] = (total[tile.terrain] ?? 0) + pips(tile.number);
    const avg = Object.values(total).reduce((a, b) => a + b, 0) / Math.max(1, Object.keys(total).length);
    for (const r of RESOURCES) this.weight[r] = Math.min(1.6, Math.max(0.7, avg / Math.max(1, total[r] ?? 1)));
    for (const [vertex, b] of Object.entries(v.buildings)) {
      if (b.owner !== v.me) continue;
      for (const h of this.t.vertexHexes[vertex]) {
        const tile = v.tiles.find((x) => x.id === h)!;
        if (PRODUCING.includes(tile.terrain)) this.mine[tile.terrain as Resource] += pips(tile.number) * (b.kind === 'city' ? 2 : 1);
      }
    }
  }
  tile(h: string) { return this.v.tiles.find((x) => x.id === h)!; }
  isLand(h: string) { const x = this.tile(h).terrain; return x !== 'sea' && x !== 'fog'; }

  /** Can a settlement go here, ignoring roads and cards? (distance rule and land) */
  free(vertex: VertexId): boolean {
    if (this.v.buildings[vertex]) return false;
    if (this.t.vertexNeighbors[vertex].some((n) => this.v.buildings[n])) return false;
    return this.t.vertexHexes[vertex].some((h) => this.isLand(h));
  }

  /** What a settlement here would be worth to me. */
  value(vertex: VertexId): number {
    let val = 0;
    const kinds = new Set<string>();
    for (const h of this.t.vertexHexes[vertex]) {
      const tile = this.tile(h);
      let p = pips(tile.number);
      if (this.v.robber === h) p *= 0.5;
      if (PRODUCING.includes(tile.terrain)) {
        const r = tile.terrain as Resource;
        const need = this.mine[r] === 0 ? 1.35 : this.mine[r] > 8 ? 0.8 : 1;
        val += p * this.weight[r] * need;
        kinds.add(r);
      } else if (tile.terrain === 'gold') val += p * 0.9 + 0.5;
      else if (tile.terrain === 'fog') val += 2;
    }
    val += kinds.size * 0.6;
    for (const port of this.v.ports) {
      if (!this.t.edgeVertices[port.edge]?.includes(vertex)) continue;
      if (port.type === 'any') val += 1;
      else {
        let own = this.mine[port.type];
        for (const h of this.t.vertexHexes[vertex]) if (this.tile(h).terrain === port.type) own += pips(this.tile(h).number);
        val += Math.min(3, 0.35 * own);
      }
    }
    return val;
  }

  /** The best spot two steps further out once I settle here (the next place to grow toward). */
  outlook(vertex: VertexId): number {
    let best = 0;
    for (const n of this.t.vertexNeighbors[vertex]) for (const m of this.t.vertexNeighbors[n]) {
      if (m === vertex || this.t.vertexNeighbors[vertex].includes(m)) continue;
      if (!this.free(m) || this.t.vertexNeighbors[m].includes(vertex)) continue;
      best = Math.max(best, this.value(m));
    }
    return best;
  }

  /** Is the edge one a road may use (some land beside it) and still empty? */
  openEdge(e: EdgeId): boolean {
    return !this.v.roads[e] && !this.v.ships[e] && this.t.edgeHexes[e].some((h) => this.isLand(h));
  }

  /** Where my roads, ships and buildings already reach. */
  network(): Set<VertexId> {
    const set = new Set<VertexId>();
    for (const [vertex, b] of Object.entries(this.v.buildings)) if (b.owner === this.v.me) set.add(vertex);
    for (const [e, o] of Object.entries(this.v.roads)) if (o === this.v.me) this.t.edgeVertices[e].forEach((x) => set.add(x));
    for (const [e, o] of Object.entries(this.v.ships)) if (o === this.v.me) this.t.edgeVertices[e].forEach((x) => set.add(x));
    return set;
  }

  /** Roads needed to reach each vertex from my network over empty edges (an opponent's building blocks the way). */
  distances(): Record<VertexId, number> {
    const dist: Record<VertexId, number> = {};
    const queue: VertexId[] = [];
    for (const x of this.network()) { dist[x] = 0; queue.push(x); }
    while (queue.length) {
      const x = queue.shift()!;
      const b = this.v.buildings[x];
      if (b && b.owner !== this.v.me) continue;
      for (const e of this.t.vertexEdges[x]) {
        if (!this.openEdge(e)) continue;
        const [a, c] = this.t.edgeVertices[e];
        const y = a === x ? c : a;
        if (dist[y] === undefined) { dist[y] = dist[x] + 1; queue.push(y); }
      }
    }
    return dist;
  }

  /** The best place to settle next, counting the roads it takes to get there. */
  target(dist = this.distances()): { vertex: VertexId; steps: number; score: number } | null {
    let best: { vertex: VertexId; steps: number; score: number } | null = null;
    for (const x of this.t.vertices) {
      if (!this.free(x) || dist[x] === undefined || dist[x] > 3) continue;
      const score = this.value(x) - 1.3 * dist[x];
      if (!best || score > best.score) best = { vertex: x, steps: dist[x], score };
    }
    return best;
  }

  /** Distance (in edges) from every vertex to a goal vertex over empty edges. */
  distTo(goal: VertexId): Record<VertexId, number> {
    const d: Record<VertexId, number> = { [goal]: 0 };
    const q = [goal];
    while (q.length) {
      const x = q.shift()!;
      for (const e of this.t.vertexEdges[x]) {
        if (!this.openEdge(e)) continue;
        const [a, c] = this.t.edgeVertices[e];
        const y = a === x ? c : a;
        if (d[y] === undefined) { d[y] = d[x] + 1; q.push(y); }
      }
    }
    return d;
  }
}

const of = <T extends Command['type']>(legal: LegalActions, type: T) => legal.commands.filter((c) => c.type === type) as Extract<Command, { type: T }>[];

export function makePlanner(fallback: Strategy, careful = false): Strategy {
  return {
    id: careful ? 'careful' : 'planner',
    decide(view, legal, rng, ledger) {
      const cmd = plan(view, legal, rng, ledger, careful);
      return cmd ?? fallback.decide(view, legal, rng, ledger);
    },
  };
}

function plan(view: PlayerView, legal: LegalActions, rng: Rng, ledger?: Ledger, careful = false): Command | null {
  const me = view.me;
  const cmds = legal.commands;
  const has = (t: Command['type']) => cmds.some((c) => c.type === t);
  const b = new Board(view);
  const ck = view.settings.expansions.includes('citiesKnights');
  const hand = view.myHand as Res;
  const mePlayer = view.players.find((p) => p.id === me)!;
  const ahead = careful ? leaderAhead(view) : null;

  // ---- setup: the spot that is best now and leaves the best place to grow
  if (view.phase === 'setup') {
    const spots = of(legal, 'BuildSettlement');
    if (spots.length) {
      let best = spots[0];
      let bestScore = -Infinity;
      for (const c of spots) {
        const s = b.value(c.vertex) + 0.3 * b.outlook(c.vertex) + rng() * 0.05;
        if (s > bestScore) { bestScore = s; best = c; }
      }
      return best;
    }
    const roads = of(legal, 'BuildRoad');
    if (roads.length) {
      // lead toward the best settleable spot within reach of the new settlement
      const anchor = Object.entries(view.buildings).filter(([, x]) => x.owner === me).map(([v]) => v).pop();
      let best = roads[0];
      let bestScore = -Infinity;
      for (const c of roads) {
        const [x, y] = b.t.edgeVertices[c.edge];
        const far = x === anchor ? y : x;
        let s = b.free(far) ? b.value(far) : 0;
        for (const n of b.t.vertexNeighbors[far]) if (n !== anchor && b.free(n) && !b.t.vertexNeighbors[n].includes(anchor ?? '')) s = Math.max(s, b.value(n) * 0.85);
        s += rng() * 0.05;
        if (s > bestScore) { bestScore = s; best = c; }
      }
      return best;
    }
    return null;
  }

  // ---- discarding: keep what the plan needs
  const disc = legal.parameterized.find((p) => p.type === 'Discard');
  if (disc && disc.type === 'Discard') {
    const keep = goalCost(view, b);
    const left: Res = { ...hand };
    const out: Res = {};
    for (let i = 0; i < disc.count; i++) {
      let worst: Card | null = null;
      let worstSurplus = -Infinity;
      for (const k of CARDS) {
        if ((left[k] ?? 0) <= 0) continue;
        const surplus = (left[k] ?? 0) - (keep[k] ?? 0) + (k === 'wood' || k === 'brick' ? 0.2 : 0);
        if (surplus > worstSurplus) { worstSurplus = surplus; worst = k; }
      }
      if (!worst) break;
      left[worst] = (left[worst] ?? 0) - 1;
      out[worst] = (out[worst] ?? 0) + 1;
    }
    return { type: 'Discard', player: me, resources: out };
  }

  // ---- the robber: hurt whoever is winning, never ourselves
  if (has('MoveRobber')) {
    const lead = Math.max(...view.players.map((p) => p.points));
    const moves = of(legal, 'MoveRobber');
    const land = moves.some((c) => b.isLand(c.hex));
    let best: Command | null = null;
    let bestV = -Infinity;
    for (const c of moves) {
      if (land && !b.isLand(c.hex)) continue;
      const tile = b.tile(c.hex);
      let v = 0;
      for (const vx of b.t.hexVertices[c.hex]) {
        const bd = view.buildings[vx];
        if (!bd) continue;
        const w = pips(tile.number) * (bd.kind === 'city' ? 2 : 1);
        if (bd.owner === me) v -= 3 * w;
        else {
          const opp = view.players.find((p) => p.id === bd.owner)!;
          v += w * (1 + 0.35 * Math.max(0, opp.points - (lead - 2))) + (opp.handCount > 0 ? 0.5 : 0);
          // careful: the player who is ahead takes the robber whenever there is a way to put it on them
          if (careful) v += opp.id === ahead ? w * 4 + 6 : -w * 0.5;
        }
      }
      v += rng() * 0.1;
      if (v > bestV) { bestV = v; best = c; }
    }
    return best;
  }
  if (has('StealFrom')) {
    const victims = of(legal, 'StealFrom');
    let best = victims[0];
    let bestV = -Infinity;
    for (const c of victims) {
      const p = view.players.find((x) => x.id === c.victim)!;
      let v = p.points * 2 + p.handCount + (careful && c.victim === ahead ? 30 : 0);
      // rob the hand most likely to hold what my plan lacks
      if (ledger) {
        const goal = goalCost(view, b);
        for (const r of RESOURCES) if ((goal[r] ?? 0) > ((view.myHand as Res)[r] ?? 0)) v += 4 * ledger.share(c.victim, r, p.handCount);
        if (!ledger.mightAfford(c.victim, COSTS.city, p.handCount) && !ledger.mightAfford(c.victim, COSTS.settlement, p.handCount)) v -= 0.5;
      }
      if (v > bestV) { bestV = v; best = c; }
    }
    return best;
  }

  // ---- offers from others: take what moves a plan forward, never feed the leader
  const resp = of(legal, 'RespondTrade');
  if (resp.length > 0) {
    const t = view.trades.find((x) => x.id === resp[0].tradeId);
    const accept = resp.find((c) => c.accept);
    const decline = resp.find((c) => !c.accept) ?? null;
    if (!t || !accept) return decline;
    const proposer = view.players.find((p) => p.id === t.from);
    const lead = Math.max(...view.players.map((p) => p.points));
    if (proposer && proposer.points >= view.settings.vpToWin - 2 && proposer.points >= lead) return decline;
    if (careful && t.from === ahead) return decline; // never feed the player who is ahead
    const goal = goalCost(view, b);
    const after = minus(hand, t.get as Res);
    for (const [k, n] of Object.entries(t.give)) after[k as Card] = (after[k as Card] ?? 0) + (n ?? 0);
    const afterOk = Object.values(after).every((n) => (n ?? 0) >= 0);
    if (careful) return afterOk && closestGap(view, b, after) < closestGap(view, b, hand) ? accept : decline;
    return afterOk && missing(after, goal) < missing(hand, goal) ? accept : decline;
  }

  if (has('RollDice')) {
    // a knight first when the robber is sitting on my best hex
    const knight = of(legal, 'PlayKnight')[0];
    if (knight && (robberOnMe(view, b) || armyCounts(view) || (careful && ahead && !robberOnLeader(view, b, ahead)))) return knight;
    return of(legal, 'RollDice')[0];
  }

  if (view.turn?.step === 'roadBuilding') {
    const road = bestRoad(view, b, of(legal, 'BuildRoad'), rng);
    if (road) return road;
  }

  // ---- the main phase: build, then save, then trade to finish a plan
  if (!ck || view.turn?.step === 'main') {
    const dist = b.distances();
    const target = b.target(dist);
    const cities = of(legal, 'BuildCity');
    const settles = of(legal, 'BuildSettlement');
    const pieces = mePlayer.pieces;
    const mineCount = Object.values(view.buildings).filter((x) => x.owner === me).length;
    const earlySpread = mineCount < 4 && settles.length > 0 && pieces.settlement > 0;

    if (ck) {
      // keep the knights the barbarians will meet, then climb the track we already lead
      const c = ckMove(view, legal, rng, b);
      if (c) return c;
    }
    if (earlySpread) return bestSettlement(b, settles);
    if (careful) {
      const block = blockRoad(view, legal, b);
      if (block) return block;
    }
    // the army race: a development card now beats a city that can wait
    const armyBuy = armyRace(view) ? of(legal, 'BuyDevCard')[0] : null;
    if (armyBuy) return armyBuy;
    // the road race: lengthen mine, or stretch it out of reach of whoever is closing in
    const raceRoads = of(legal, 'BuildRoad');
    if (raceRoads.length && roadRace(view) && have(hand, COSTS.road)) {
      const r = longRoad(b, raceRoads);
      if (r) return r;
    }
    if (cities.length) return bestCity(b, cities);
    if (settles.length) return bestSettlement(b, settles);

    // saving: what the next build needs is off limits for anything else
    const goal = goalCost(view, b);
    const gap = missing(hand, goal);
    const reserve = gap > 0 && gap <= 2 ? goal : ({} as Res);
    const spend = (cost: Res) => have(hand, cost) && (Object.keys(reserve).length === 0 || have(minus(hand, cost), reserve) || total(hand) >= view.settings.discardLimit);

    const buy = of(legal, 'BuyDevCard')[0];
    if (buy) return buy; // development cards are where the big swings are: knights for the army, hidden points

    // development cards in hand
    const dev = devPlay(view, legal, b, goal, rng, ledger);
    if (dev) return dev;

    // a road toward the target spot (it needs a road or two before it can be built on)
    const roads = of(legal, 'BuildRoad');
    if (roads.length && target && target.steps >= 1 && pieces.settlement > 0 && spend(COSTS.road)) {
      const r = bestRoad(view, b, roads, rng, target.vertex);
      if (r) return r;
    }
    // ships toward new land
    const ships = of(legal, 'BuildShip');
    if (ships.length && (!target || target.steps >= 2) && spend(COSTS.ship)) {
      const s = bestShip(b, ships, rng);
      if (s) return s;
    }

    // careful: end the turn under the discard limit, so a 7 costs nothing
    if (careful) {
      const r = relieve(view, legal, b, rng, ledger);
      if (r) return r;
    }
    // players: settle my own open offer, else offer a card I can spare for one the plan lacks
    const mine = view.trades.filter((x) => x.from === me);
    if (mine.length) {
      return of(legal, 'ConfirmTrade')[0] ?? of(legal, 'CancelTrade')[0] ?? null;
    }
    const offer = proposeTrade(view, legal, goal, ledger, careful ? { b, ahead } : undefined);
    if (offer) return offer;

    // one bank trade at a time, only when it gets a plan finished
    const trade = bankTrade(view, legal, goal, b);
    if (trade) return trade;
    // a 7 would cost cards: turn the surplus into what the plan lacks while it is still mine
    if (!careful && total(hand) >= view.settings.discardLimit - 1) {
      const t = surplusTrade(view, legal, goal);
      if (t) return t;
    }
    if (roads.length && have(hand, COSTS.road) && pieces.road > 3 && total(hand) >= 5) {
      const r = bestRoad(view, b, roads, rng);
      if (r) return r;
    }
    const end = of(legal, 'EndTurn')[0];
    if (end) return end;
  }
  return null;
}

/** Offers made, per bot and game, on which turn: at most one a turn, so people are not flooded with them. */
const proposals = new Map<string, number>();
/** Has this bot already made an offer this turn? (and if not, remember that it is making one now) */
export function offerOnce(view: PlayerView, make = false): boolean {
  const key = `${view.gameId}:${view.me}`;
  const turn = view.turn?.number ?? -1;
  if (proposals.get(key) === turn) return false;
  if (make) proposals.set(key, turn);
  return true;
}

/** Length of an owner's longest road if `extra` were added (roads only; others' buildings cut a road). */
export function roadLen(b: Board, owner: string, extra?: EdgeId): number {
  const t = b.t;
  const edges = new Set(Object.keys(b.v.roads).filter((e) => b.v.roads[e] === owner));
  if (extra) edges.add(extra);
  if (edges.size === 0) return 0;
  const blocked = (v: VertexId) => { const x = b.v.buildings[v]; return !!x && x.owner !== owner; };
  const used = new Set<EdgeId>();
  const dfs = (v: VertexId): number => {
    let best = 0;
    for (const e of t.vertexEdges[v]) {
      if (!edges.has(e) || used.has(e)) continue;
      const [a, c] = t.edgeVertices[e];
      const next = a === v ? c : a;
      used.add(e);
      const len = 1 + (blocked(next) ? 0 : dfs(next));
      used.delete(e);
      if (len > best) best = len;
    }
    return best;
  };
  let best = 0;
  const starts = new Set<VertexId>();
  for (const e of edges) for (const v of t.edgeVertices[e]) starts.add(v);
  for (const v of starts) best = Math.max(best, dfs(v));
  return best;
}

/** Is the Longest Road race one I can win or must defend? */
function roadRace(view: PlayerView): boolean {
  const mine = view.players.find((p) => p.id === view.me)!;
  const lr = view.longestRoad;
  if (mine.pieces.road < 2) return false;
  if (lr.player === view.me) return view.players.some((p) => p.id !== view.me && p.roadLength >= lr.length - 1 && p.roadLength >= 4);
  const bar = lr.player ? lr.length : 4;
  return mine.roadLength >= 2 && bar - mine.roadLength <= 3;
}

/** The road that lengthens my longest road the most (or null when none does). */
function longRoad(b: Board, roads: Extract<Command, { type: 'BuildRoad' }>[]): Command | null {
  const now = roadLen(b, b.v.me);
  let best: Command | null = null;
  let bestV = 0;
  for (const c of roads) {
    const gain = roadLen(b, b.v.me, c.edge) - now;
    if (gain > bestV) { bestV = gain; best = c; }
  }
  return best;
}

/** Is the Largest Army race one I can win? Cards in hand count; the bank's deck must have some left. */
/** Would one more knight played now take or hold Largest Army? */
function armyCounts(view: PlayerView): boolean {
  const mine = view.players.find((p) => p.id === view.me)!;
  const la = view.largestArmy;
  if (la.player === view.me) return false;
  return mine.knightsPlayed + 1 >= Math.max(3, la.size + 1);
}

function armyRace(view: PlayerView): boolean {
  if (view.devDeckCount === 0) return false;
  const mine = view.players.find((p) => p.id === view.me)!;
  const la = view.largestArmy;
  if (la.player === view.me) return false;
  const knights = view.myDev.filter((d) => d.card === 'knight').length;
  const reach = mine.knightsPlayed + knights;
  const bar = la.player ? la.size : 2;
  return reach >= 1 && bar + 1 - reach <= 2;
}

/** Offer one spare card for one the plan lacks, at most once a turn (the bank costs more than another player does). */
function proposeTrade(view: PlayerView, legal: LegalActions, goal: Res, ledger?: Ledger, careful?: { b: Board; ahead: string | null }): Command | null {
  if (!legal.parameterized.some((p) => p.type === 'ProposeTrade')) return null;
  if (!offerOnce(view)) return null;
  const hand = view.myHand as Res;
  const lacking = RESOURCES.filter((r) => (goal[r] ?? 0) > (hand[r] ?? 0));
  if (lacking.length === 0) return null;
  let give: Resource | null = null;
  let most = 0;
  for (const r of RESOURCES) {
    const spare = (hand[r] ?? 0) - (goal[r] ?? 0);
    if (spare > most) { most = spare; give = r; }
  }
  if (!give || most < 1) return null;
  let get = lacking[0];
  let to: string[] | undefined;
  if (ledger) {
    // ask for the card someone is likeliest to hold, and ask only those who hold it (and could use what I give)
    let bestS = 0;
    for (const r of lacking) {
      const s = view.players.reduce((a, o) => a + (o.id === view.me ? 0 : ledger.expect(o.id, r, o.handCount)), 0);
      if (s > bestS) { bestS = s; get = r; }
    }
    if (bestS < 0.8) return null;
    to = view.players.filter((o) => o.id !== view.me && ledger.expect(o.id, get, o.handCount) >= 0.6).map((o) => o.id);
    if (to.length === 0) return null;
  }
  if (careful) {
    // only when the card I get brings something I can build closer, and never to the player who is ahead
    const after: Res = { ...hand, [give]: (hand[give] ?? 0) - 1, [get]: (hand[get] ?? 0) + 1 };
    if (closestGap(view, careful.b, after) >= closestGap(view, careful.b, hand)) return null;
    const others = view.players.filter((o) => o.id !== view.me && o.id !== careful.ahead).map((o) => o.id);
    const pool = (to ?? others).filter((id) => id !== careful.ahead);
    if (pool.length === 0) return null;
    to = pool;
  }
  offerOnce(view, true);
  return { type: 'ProposeTrade', player: view.me, give: { [give]: 1 }, get: { [get]: 1 }, ...(to ? { to } : {}) };
}

const total = (h: Res) => Object.values(h).reduce((a, n) => a + (n ?? 0), 0);

function robberOnMe(view: PlayerView, b: Board): boolean {
  if (!view.robber) return false;
  return b.t.hexVertices[view.robber].some((v) => view.buildings[v]?.owner === view.me) && pips(b.tile(view.robber).number) >= 3;
}

/** What the bot is saving for: a city if it has a settlement to upgrade, otherwise the next settlement. */
function goalCost(view: PlayerView, b: Board): Res {
  const mine = Object.values(view.buildings).filter((x) => x.owner === view.me);
  const me = view.players.find((p) => p.id === view.me)!;
  const settlements = mine.filter((x) => x.kind === 'settlement').length;
  const spreadFirst = mine.length < 4 && me.pieces.settlement > 0 && b.target() !== null;
  if (spreadFirst || (settlements === 0 && me.pieces.settlement > 0)) return COSTS.settlement;
  if (settlements > 0 && me.pieces.city > 0) {
    // a city that is far off is no reason to sit on cards: keep buying development cards meanwhile
    return missing(view.myHand as Res, COSTS.city) > 3 && view.devDeckCount > 0 && !view.settings.expansions.includes('citiesKnights') ? COSTS.dev : COSTS.city;
  }
  if (me.pieces.settlement > 0 && b.target()) return COSTS.settlement;
  return COSTS.dev;
}

function bestCity(b: Board, cities: Extract<Command, { type: 'BuildCity' }>[]): Command {
  let best = cities[0];
  let bestV = -Infinity;
  for (const c of cities) {
    let v = 0;
    for (const h of b.t.vertexHexes[c.vertex]) v += pips(b.tile(h).number) * (PRODUCING.includes(b.tile(h).terrain) ? 1 : 0);
    if (v > bestV) { bestV = v; best = c; }
  }
  return best;
}

/** A settlement in the middle of someone's long road cuts it in two. */
function cutValue(b: Board, vertex: VertexId): number {
  const touching: Record<string, number> = {};
  for (const e of b.t.vertexEdges[vertex]) { const o = b.v.roads[e]; if (o && o !== b.v.me) touching[o] = (touching[o] ?? 0) + 1; }
  let v = 0;
  for (const [o, n] of Object.entries(touching)) {
    if (n < 2) continue;
    const p = b.v.players.find((x) => x.id === o)!;
    const before = p.roadLength;
    if (before < 4) continue;
    const held = b.v.longestRoad.player === o;
    // measure the damage: their road with this vertex blocked
    const saved = b.v.buildings[vertex];
    (b.v.buildings as Record<string, unknown>)[vertex] = { owner: b.v.me, kind: 'settlement' };
    const after = roadLen(b, o);
    if (saved) (b.v.buildings as Record<string, unknown>)[vertex] = saved; else delete b.v.buildings[vertex];
    if (before - after >= 2) v += held ? 5 : 3;
    else if (before - after === 1 && held) v += 2;
  }
  return v;
}

function bestSettlement(b: Board, s: Extract<Command, { type: 'BuildSettlement' }>[]): Command {
  let best = s[0];
  let bestV = -Infinity;
  for (const c of s) {
    const v = b.value(c.vertex) + 0.25 * b.outlook(c.vertex) + cutValue(b, c.vertex);
    if (v > bestV) { bestV = v; best = c; }
  }
  return best;
}

/** The road that leads fastest toward a target spot (or the best spot in reach). */
function bestRoad(view: PlayerView, b: Board, roads: Extract<Command, { type: 'BuildRoad' }>[], rng: Rng, vertex?: VertexId): Command | null {
  if (roads.length === 0) return null;
  const goal = vertex ?? b.target()?.vertex;
  if (!goal) return pick(roads, rng);
  const d = b.distTo(goal);
  let best = roads[0];
  let bestD = Infinity;
  for (const c of roads) {
    const [x, y] = b.t.edgeVertices[c.edge];
    const s = Math.min(d[x] ?? 99, d[y] ?? 99) + rng() * 0.01;
    if (s < bestD) { bestD = s; best = c; }
  }
  return best;
}

function bestShip(b: Board, ships: Extract<Command, { type: 'BuildShip' }>[], rng: Rng): Command | null {
  let best: Command | null = null;
  let bestV = -Infinity;
  for (const c of ships) {
    let v = 0;
    for (const x of b.t.edgeVertices[c.edge]) {
      if (b.free(x)) v = Math.max(v, b.value(x));
      for (const n of b.t.vertexNeighbors[x]) if (b.free(n)) v = Math.max(v, b.value(n) * 0.8);
    }
    v += rng() * 0.05;
    if (v > bestV) { bestV = v; best = c; }
  }
  return bestV >= 4 ? best : null;
}

/** Trade with the bank only when the trades finish the plan (no churning cards for nothing). */
function bankTrade(view: PlayerView, legal: LegalActions, goal: Res, b: Board): Command | null {
  void b;
  const hand = view.myHand as Res;
  if (missing(hand, goal) === 0) return null;
  const trades = of(legal, 'BankTrade');
  if (trades.length === 0) return null;
  // simulate: give away only true surplus
  const sim: Res = { ...hand };
  let first: Command | null = null;
  for (let guard = 0; guard < 6 && missing(sim, goal) > 0; guard++) {
    let done = false;
    for (const t of trades) {
      const ratio = view.myRatios[t.give];
      const need = (goal[t.get] ?? 0) - (sim[t.get] ?? 0);
      const surplus = (sim[t.give] ?? 0) - (goal[t.give] ?? 0);
      if (need > 0 && surplus >= ratio) {
        sim[t.give] = (sim[t.give] ?? 0) - ratio;
        sim[t.get] = (sim[t.get] ?? 0) + 1;
        first ??= t;
        done = true;
        break;
      }
    }
    if (!done) break;
  }
  return missing(sim, goal) === 0 ? first : null;
}

/** Development cards: a knight against the robber or for the army, plenty and monopoly for the plan, road building toward the target. */
function devPlay(view: PlayerView, legal: LegalActions, b: Board, goal: Res, rng: Rng, ledger?: Ledger): Command | null {
  const hand = view.myHand as Res;
  const knight = of(legal, 'PlayKnight')[0];
  const me = view.players.find((p) => p.id === view.me)!;
  if (knight) return knight; // every knight played moves the robber and counts toward the largest army
  const yop = of(legal, 'PlayYearOfPlenty');
  if (yop.length) {
    const sim: Res = { ...hand };
    const gain = (r: Resource) => { sim[r] = (sim[r] ?? 0) + 1; };
    const want = RESOURCES.filter((r) => (goal[r] ?? 0) > (sim[r] ?? 0));
    if (want.length) {
      const best = yop.find((c) => {
        const t = { ...sim };
        for (const r of c.resources) t[r] = (t[r] ?? 0) + 1;
        return missing(t, goal) < missing(sim, goal) && missing(t, goal) === Math.max(0, missing(sim, goal) - 2);
      });
      void gain;
      if (best) return best;
    }
  }
  const mono = of(legal, 'PlayMonopoly');
  if (mono.length) {
    // the resource the others are likeliest to hold a lot of: the one that is plentiful on the board and I lack
    if (ledger) {
      // take the kind the others are holding the most of (they must hold at least three for it to be worth a card)
      let best: (typeof mono)[number] | null = null;
      let bestN = 2.5;
      for (const c of mono) {
        let n = 0;
        for (const o of view.players) if (o.id !== view.me) n += ledger.expect(o.id, c.resource, o.handCount);
        if (n > bestN) { bestN = n; best = c; }
      }
      return best;
    }
    const want = mono.filter((c) => (hand[c.resource] ?? 0) === 0);
    if (want.length) return pick(want, rng);
  }
  const rb = of(legal, 'PlayRoadBuilding')[0];
  if (rb && b.target() && (b.target()?.steps ?? 0) >= 1) return rb;
  return null;
}

/** Cities & Knights: defence when the barbarians are close, otherwise improvements along one track. */
function ckMove(view: PlayerView, legal: LegalActions, rng: Rng, b: Board): Command | null {
  const bb = view.barbarians;
  const mine = view.players.find((p) => p.id === view.me)!;
  const danger = bb.defence < bb.cities;
  const near = bb.pos >= bb.steps - 3;
  if (danger && (near || bb.pos >= 2)) {
    const act = of(legal, 'ActivateKnight')[0] ?? of(legal, 'PromoteKnight')[0];
    if (act) return act;
    const hire = of(legal, 'HireKnight');
    if (hire.length && near) return pick(hire, rng);
  }
  // improvements: stay on the track that is already highest (a metropolis needs level 4 first)
  const imps = of(legal, 'Improve');
  if (imps.length) {
    const lead = [...imps].sort((x, y) => mine.improvements[y.track] - mine.improvements[x.track])[0];
    if (!near || !danger) return lead;
  }
  const plays = of(legal, 'PlayProgress');
  if (plays.length && rng() < 0.6) return pick(plays, rng);
  void b;
  return null;
}

/** Swap a pile the plan does not need for the card it needs most. */
function surplusTrade(view: PlayerView, legal: LegalActions, goal: Res): Command | null {
  const hand = view.myHand as Res;
  let best: Extract<Command, { type: 'BankTrade' }> | null = null;
  let bestV = -Infinity;
  for (const t of of(legal, 'BankTrade')) {
    const surplus = (hand[t.give] ?? 0) - (goal[t.give] ?? 0);
    if (surplus < view.myRatios[t.give]) continue;
    const shortage = (goal[t.get] ?? 0) - (hand[t.get] ?? 0);
    const v = shortage * 3 - (hand[t.get] ?? 0) + surplus * 0.5 - view.myRatios[t.give];
    if (v > bestV) { bestV = v; best = t; }
  }
  return best;
}


// ---------------------------------------------------------------- the careful bot

/** The opponent who is ahead (most points, at least as many as mine), or null when I am the one in front. */
function leaderAhead(view: PlayerView): string | null {
  const mine = view.players.find((p) => p.id === view.me)!.points;
  let best: { id: string; points: number } | null = null;
  for (const p of view.players) if (p.id !== view.me && (!best || p.points > best.points)) best = { id: p.id, points: p.points };
  return best && best.points >= mine && best.points >= 3 ? best.id : null;
}

function robberOnLeader(view: PlayerView, b: Board, leader: string): boolean {
  if (!view.robber) return false;
  return b.t.hexVertices[view.robber].some((v) => view.buildings[v]?.owner === leader);
}

/** Things I could really build now (a place and a piece for it), as card costs. */
function buildables(view: PlayerView, b: Board): Res[] {
  const me = view.players.find((p) => p.id === view.me)!;
  const mine = Object.values(view.buildings).filter((x) => x.owner === view.me);
  const out: Res[] = [];
  if (mine.some((x) => x.kind === 'settlement') && me.pieces.city > 0) out.push(COSTS.city);
  if (me.pieces.settlement > 0 && b.target()) out.push(COSTS.settlement);
  if (view.devDeckCount > 0 && !view.settings.expansions.includes('citiesKnights')) out.push(COSTS.dev);
  if (me.pieces.road > 0) out.push(COSTS.road);
  return out;
}

/** Cards still missing for the nearest thing I could build (0 = something is affordable now). */
function closestGap(view: PlayerView, b: Board, hand: Res): number {
  const costs = buildables(view, b);
  if (costs.length === 0) return 99;
  return Math.min(...costs.map((c) => missing(hand, c)));
}

/** Rivals who could take Longest Road by extending, joining or completing a road: put a settlement or a road in the way. */
function blockRoad(view: PlayerView, legal: LegalActions, b: Board): Command | null {
  const t = b.t;
  const holder = view.longestRoad;
  const mine = view.players.find((p) => p.id === view.me)!;
  let best: { score: number; cmd: Command } | null = null;
  const settles = of(legal, 'BuildSettlement');
  const roads = of(legal, 'BuildRoad');
  if (settles.length === 0 && roads.length === 0) return null;
  for (const o of view.players) {
    if (o.id === view.me || o.roadLength < 3) continue;
    const now = roadLen(b, o.id);
    // every empty edge touching one of their roads that would make their road longer
    const touched = new Set<VertexId>();
    for (const [e, owner] of Object.entries(view.roads)) if (owner === o.id) t.edgeVertices[e].forEach((x) => touched.add(x));
    const threats = new Map<string, number>();
    for (const x of touched) {
      const bd = view.buildings[x];
      if (bd && bd.owner !== o.id) continue; // my own piece or another's already stops it
      for (const e of t.vertexEdges[x]) {
        if (!b.openEdge(e)) continue;
        const gain = roadLen(b, o.id, e) - now;
        if (gain > 0) threats.set(e, gain);
      }
    }
    if (threats.size === 0) continue;
    const reach = now + Math.max(...threats.values());
    // would that put them in front: the title is theirs to take, or lengthens a lead over me
    const wins = reach >= 5 && reach > (holder.player === o.id ? now : holder.length) && reach > mine.roadLength;
    if (!wins) continue;
    const urgent = holder.player !== o.id && reach >= 5 ? 3 : 1;
    for (const c of settles) {
      for (const e of t.vertexEdges[c.vertex]) {
        const g = threats.get(e);
        if (g) { const s = urgent + g + 2 + b.value(c.vertex) * 0.1; if (!best || s > best.score) best = { score: s, cmd: c }; }
      }
    }
    for (const c of roads) {
      const g = threats.get(c.edge);
      if (g) { const s = urgent + g + (reach - now) * 0.1; if (!best || s > best.score) best = { score: s, cmd: c }; }
    }
  }
  return best?.cmd ?? null;
}

/** Spend cards to end the turn at or under the discard limit. */
function relieve(view: PlayerView, legal: LegalActions, b: Board, rng: Rng, ledger?: Ledger): Command | null {
  const hand = view.myHand as Res;
  const limit = view.settings.discardLimit;
  const n = total(hand);
  if (n < limit) return null;
  void ledger;
  const city = of(legal, 'BuildCity');
  if (city.length) return bestCity(b, city);
  const settle = of(legal, 'BuildSettlement');
  if (settle.length) return bestSettlement(b, settle);
  const buy = of(legal, 'BuyDevCard')[0];
  if (buy) return buy;
  const roads = of(legal, 'BuildRoad');
  if (roads.length) {
    const r = bestRoad(view, b, roads, rng);
    if (r) return r;
  }
  const ships = of(legal, 'BuildShip');
  if (ships.length) { const s = bestShip(b, ships, rng); if (s) return s; }
  if (n <= limit) return null;
  // still too many: a bank trade, but only for a card that brings something buildable closer
  let bestT: Command | null = null;
  let bestV = -Infinity;
  for (const t of of(legal, 'BankTrade')) {
    const after: Res = { ...hand, [t.give]: (hand[t.give] ?? 0) - view.myRatios[t.give], [t.get]: (hand[t.get] ?? 0) + 1 };
    if ((after[t.give] ?? 0) < 0) continue;
    const gain = closestGap(view, b, hand) - closestGap(view, b, after);
    if (gain <= 0) continue;
    const v = gain * 3 + (hand[t.give] ?? 0) - view.myRatios[t.give] * 0.5;
    if (v > bestV) { bestV = v; bestT = t; }
  }
  return bestT;
}
