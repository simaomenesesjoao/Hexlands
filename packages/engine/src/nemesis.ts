import { Board, makePlanner, pips, roadLen } from './planner.ts';
import { RESOURCES, type Command, type EdgeId, type LegalActions, type PlayerId, type VertexId } from './types.ts';
import { pick, type Rng } from './rng.ts';
import type { Ledger } from './ledger.ts';
import type { PlayerView } from './views.ts';
import type { Strategy } from './bots.ts';

/**
 * The nemesis bot. Each turn it picks one opponent, says so in the chat, and spends the turn making that
 * player's life harder: the robber and thefts, a knight to move it, a monopoly on what they hold, settlements
 * and roads on the spots and roads they need, no trades with them. If nothing it can do this turn hurts
 * the chosen player, it keeps the same target for the next turn; once something lands it moves on, and
 * it always picks whoever it has hurt least so far, so no one takes all of it. The rest of its play is
 * the careful planner's.
 */
interface Memory {
  target: PlayerId | null;
  /** The target has not been hurt yet: keep going after them. */
  pending: boolean;
  lastHit: PlayerId | null;
  announced: number;
  hitThisTurn: boolean;
  /** This turn's shake-down: offer the target a trade, and spare them if they take it. */
  shake: 'idle' | 'chatted' | 'offered' | 'done';
  waits: number;
  spared: boolean;
  /** The target said no to this turn's offer (and has been told what that means). */
  scorned: boolean;
  hits: Record<PlayerId, number>;
}
const memory = new Map<string, Memory>();
const of = <T extends Command['type']>(legal: LegalActions, type: T) => legal.commands.filter((c) => c.type === type) as Extract<Command, { type: T }>[];

export function makeNemesis(fallback: Strategy): Strategy {
  const careful = makePlanner(fallback, true);
  return {
    id: 'nemesis',
    decide(view, legal, rng, ledger) {
      const key = `${view.gameId}:${view.me}`;
      const mem = memory.get(key) ?? memory.set(key, { target: null, pending: false, lastHit: null, announced: -1, hitThisTurn: false, shake: 'idle', waits: 0, spared: false, scorned: false, hits: {} }).get(key)!;
      const turn = view.turn;
      if (view.phase === 'playing' && turn && turn.player === view.me && turn.number !== mem.announced) {
        // a new turn of mine: if the last one hurt nobody, the target stays
        if (mem.target && !mem.hitThisTurn && !mem.spared && mem.announced >= 0) mem.pending = true;
        else mem.pending = false;
        mem.hitThisTurn = false;
        mem.shake = 'idle';
        mem.waits = 0;
        mem.spared = false;
        mem.scorned = false;
        mem.announced = turn.number;
        const others = view.players.filter((p) => p.id !== view.me);
        if (!mem.pending || !mem.target) {
          const pool = others.filter((p) => p.id !== mem.lastHit || others.length === 1);
          const least = Math.min(...pool.map((p) => mem.hits[p.id] ?? 0));
          mem.target = pick(pool.filter((p) => (mem.hits[p.id] ?? 0) === least), rng).id;
        }
        const name = view.players.find((p) => p.id === mem.target)?.name ?? mem.target!;
        const text = mem.pending ? `Still not done with ${name}. I'll keep at it until it lands.` : `This turn it's personal: I'm going after ${name}.`;
        return { type: 'Chat', player: view.me, text };
      }
      // the shake-down: ask the target for a trade, and leave them alone this turn if they take it
      if (mem.target && view.phase === 'playing' && turn && turn.player === view.me && turn.step === 'main' && mem.shake !== 'done') {
        const t = mem.target;
        const tname = view.players.find((p) => p.id === t)?.name ?? t;
        const open = view.trades.some((x) => x.from === view.me);
        if (mem.shake === 'idle') {
          const offer = ransom(view, legal, t, ledger);
          if (!offer) mem.shake = 'done';
          else { mem.shake = 'chatted'; return { type: 'Chat', player: view.me, text: `Pay up, ${tname}: accept my trade and I'll leave you alone this turn.` }; }
        } else if (mem.shake === 'chatted') {
          const offer = ransom(view, legal, t, ledger);
          mem.shake = offer ? 'offered' : 'done';
          if (offer) return offer;
        } else if (mem.shake === 'offered') {
          const offer = view.trades.find((x) => x.from === view.me && x.to?.includes(t));
          const accepted = of(legal, 'ConfirmTrade').find((c) => c.with === t);
          if (accepted) {
            // bought off: no harm to them this turn, and the next turn moves on to someone else
            mem.shake = 'done';
            mem.spared = true;
            mem.hitThisTurn = true;
            mem.pending = false;
            mem.lastHit = t;
            return accepted;
          }
          const plain: LegalActions = { ...legal, commands: legal.commands.filter((c) => c.type !== 'ConfirmTrade' && c.type !== 'CancelTrade' && c.type !== 'ProposeTrade' && c.type !== 'PlayKnight' && c.type !== 'PlayMonopoly'), parameterized: legal.parameterized.filter((q) => q.type !== 'ProposeTrade') };
          const next = careful.decide(view, plain, rng, ledger);
          if (next && next.type !== 'EndTurn') return next;
          const declined = !offer || offer.responses[t] === false;
          if (open && !declined && mem.waits < 2) {
            mem.waits++;
            return { type: 'Chat', player: view.me, text: `Waiting on your answer, ${tname}...` };
          }
          if (declined && offer && !mem.scorned) {
            mem.scorned = true;
            return { type: 'Chat', player: view.me, text: `Your loss, ${tname}.` };
          }
          mem.shake = 'done';
          const cancel = of(legal, 'CancelTrade')[0];
          if (cancel) return cancel;
        }
      }
      const target = mem.spared ? null : mem.target;
      const hit = (cmd: Command): Command => {
        if (target) {
          mem.hitThisTurn = true;
          mem.pending = false;
          mem.hits[target] = (mem.hits[target] ?? 0) + 1;
          mem.lastHit = target;
        }
        return cmd;
      };
      const mine = (turn?.player ?? null) === view.me;
      if (target && view.phase === 'playing') {
        const b = new Board(view);
        // the robber: onto the target's best hex; the theft from them
        const moves = of(legal, 'MoveRobber');
        if (moves.length) {
          const m = bestRobberHex(view, b, moves, target, rng);
          if (m) return m.hurts ? hit(m.cmd) : m.cmd;
        }
        const steals = of(legal, 'StealFrom');
        const onTarget = steals.find((c) => c.victim === target);
        if (onTarget) return hit(onTarget);
        // someone else's offer is fine, the target's is not
        const resp = of(legal, 'RespondTrade');
        if (resp.length) {
          const t = view.trades.find((x) => x.id === resp[0].tradeId);
          if (t && t.from === target) return resp.find((c) => !c.accept) ?? null;
        }
        if (mine && turn && turn.step === 'main' && mem.shake === 'done') {
          const onHex = view.robber ? b.t.hexVertices[view.robber].some((v) => view.buildings[v]?.owner === target) : false;
          const knight = of(legal, 'PlayKnight')[0];
          if (knight && !onHex) return knight;
          {
            const mono = of(legal, 'PlayMonopoly');
            if (mono.length && ledger) {
              let best: (typeof mono)[number] | null = null;
              let bestN = 1.9;
              for (const c of mono) {
                const tp = view.players.find((p) => p.id === target)!;
                const n = ledger.expect(target, c.resource, tp.handCount);
                if (n > bestN) { bestN = n; best = c; }
              }
              if (best) return hit(best);
            }
            const harass = harassBuild(view, legal, b, target);
            if (harass) return hit(harass);
          }
        }
      }
      const cmd = careful.decide(view, legal, rng, ledger);
      // never offer the target a trade
      if (cmd && cmd.type === 'ProposeTrade' && target) {
        const to = (cmd.to && cmd.to.length ? cmd.to : view.players.filter((p) => p.id !== view.me).map((p) => p.id)).filter((id) => id !== target);
        if (to.length === 0) return legal.commands.find((c) => c.type === 'EndTurn') ?? null;
        return { ...cmd, to };
      }
      return cmd;
    },
  };
}

/** The ransom: one of my spare cards for two of what I lack that the target is likely to hold. */
function ransom(view: PlayerView, legal: LegalActions, target: PlayerId, ledger?: Ledger): Command | null {
  if (!legal.parameterized.some((p) => p.type === 'ProposeTrade')) return null;
  const tp = view.players.find((p) => p.id === target);
  if (!tp || tp.handCount === 0) return null;
  const hand = view.myHand as Record<string, number>;
  const give = [...RESOURCES].sort((x, y) => (hand[y] ?? 0) - (hand[x] ?? 0))[0];
  if ((hand[give] ?? 0) < 1) return null;
  let get = null as (typeof RESOURCES)[number] | null;
  let most = 0.5;
  for (const r of RESOURCES) {
    if (r === give) continue;
    const likely = ledger ? ledger.expect(target, r, tp.handCount) : tp.handCount / RESOURCES.length;
    const score = likely - (hand[r] ?? 0) * 0.5;
    if (likely >= 0.5 && score > most - 0.5 && (get === null || score > most)) { get = r; most = score; }
  }
  if (!get) return null;
  const n = ledger && ledger.expect(target, get, tp.handCount) >= 2 ? 2 : 1;
  return { type: 'ProposeTrade', player: view.me, give: { [give]: 1 }, get: { [get]: n }, to: [target] };
}

/** The hex that hurts the target most (their income on it), and not me. */
function bestRobberHex(view: PlayerView, b: Board, moves: Extract<Command, { type: 'MoveRobber' }>[], target: PlayerId, rng: Rng): { cmd: Command; hurts: boolean } | null {
  const land = moves.some((c) => b.isLand(c.hex));
  let best: Command | null = null;
  let bestV = -Infinity;
  let hurts = false;
  for (const c of moves) {
    if (land && !b.isLand(c.hex)) continue;
    const tile = b.tile(c.hex);
    let v = 0, theirs = 0;
    for (const x of b.t.hexVertices[c.hex]) {
      const bd = view.buildings[x];
      if (!bd) continue;
      const w = pips(tile.number) * (bd.kind === 'city' ? 2 : 1);
      if (bd.owner === target) { v += 3 * w + 2; theirs += w; }
      else if (bd.owner === view.me) v -= 2.5 * w;
      else v += 0.2 * w;
    }
    v += rng() * 0.1;
    if (v > bestV) { bestV = v; best = c; hurts = theirs > 0; }
  }
  return best ? { cmd: best, hurts } : null;
}

/** Steps from the owner's network to every vertex (other players' buildings stop the way). */
function distFrom(b: Board, owner: PlayerId): Record<VertexId, number> {
  const d: Record<VertexId, number> = {};
  const q: VertexId[] = [];
  const add = (x: VertexId) => { if (d[x] === undefined) { d[x] = 0; q.push(x); } };
  for (const [v, bd] of Object.entries(b.v.buildings)) if (bd.owner === owner) add(v);
  for (const [e, o] of Object.entries(b.v.roads)) if (o === owner) b.t.edgeVertices[e].forEach(add);
  while (q.length) {
    const x = q.shift()!;
    const bd = b.v.buildings[x];
    if (bd && bd.owner !== owner) continue;
    for (const e of b.t.vertexEdges[x]) {
      if (!b.openEdge(e)) continue;
      const [p, r] = b.t.edgeVertices[e];
      const y = p === x ? r : p;
      if (d[y] === undefined) { d[y] = d[x] + 1; q.push(y); }
    }
  }
  return d;
}

/** A settlement or road that takes what the target is about to build on or cuts what they have built. */
function harassBuild(view: PlayerView, legal: LegalActions, b: Board, target: PlayerId): Command | null {
  const tp = view.players.find((p) => p.id === target)!;
  const dT = distFrom(b, target);
  // their best next settlement spot
  let spot: VertexId | null = null;
  let spotV = -Infinity;
  if (tp.pieces.settlement > 0) {
    for (const x of b.t.vertices) {
      if (!b.free(x) || dT[x] === undefined || dT[x] > 3) continue;
      const v = b.value(x) - 1.3 * dT[x];
      if (v > spotV) { spotV = v; spot = x; }
    }
  }
  const settles = of(legal, 'BuildSettlement');
  let best: { v: number; cmd: Command } | null = null;
  for (const c of settles) {
    // taking their spot (or one beside it, which closes it), or splitting a long road of theirs
    let v = 0;
    if (spot && (c.vertex === spot || b.t.vertexNeighbors[c.vertex].includes(spot))) v += 6 + b.value(spot) * 0.2;
    const cut = tp.roadLength >= 3 ? cutBy(b, c.vertex, target) : 0;
    v += cut;
    if (v > 0 && (!best || v > best.v)) best = { v: v + b.value(c.vertex) * 0.05, cmd: c };
  }
  if (best) return best.cmd;
  // a road on the way to their spot, or across the end of their longest road
  const roads = of(legal, 'BuildRoad');
  if (roads.length === 0) return null;
  const now = roadLen(b, target);
  let bestRoad: { v: number; cmd: Command } | null = null;
  const dG = spot ? b.distTo(spot) : null;
  for (const c of roads) {
    const [x, y] = b.t.edgeVertices[c.edge] as [VertexId, VertexId];
    let v = 0;
    if (dG && spot) {
      // the next road of theirs toward the spot: it starts at their network and gets closer to it
      const toward = (p: VertexId, q: VertexId) => dT[p] === 0 && dG[p] !== undefined && dG[q] !== undefined && dG[q] < dG[p];
      if (toward(x, y) || toward(y, x)) v += 3;
    }
    if (tp.roadLength >= 3) {
      const grown = roadLen(b, target, c.edge as EdgeId) - now;
      if (grown > 0) v += 2 * grown;
    }
    if (v > 0 && (!bestRoad || v > bestRoad.v)) bestRoad = { v, cmd: c };
  }
  return bestRoad?.cmd ?? null;
}

/** How much a settlement here shortens the target's longest road. */
function cutBy(b: Board, vertex: VertexId, target: PlayerId): number {
  const before = roadLen(b, target);
  const saved = b.v.buildings[vertex];
  (b.v.buildings as Record<string, unknown>)[vertex] = { owner: b.v.me, kind: 'settlement' };
  const after = roadLen(b, target);
  if (saved) (b.v.buildings as Record<string, unknown>)[vertex] = saved; else delete b.v.buildings[vertex];
  return Math.max(0, before - after) * 3;
}

void RESOURCES;
