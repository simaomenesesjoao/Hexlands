import { MAPS, generateBoard, generateDevDeck } from './board.ts';
import { applyEvent } from './reducer.ts';
import { COST, canAfford, compact, isValidBundle, total } from './resources.ts';
import { pick, shuffle, type Rng } from './rng.ts';
import {
  KNOWN_RULES,
  bankRatio,
  cityError,
  longestRoadLength,
  playableDev,
  player,
  roadError,
  settlementError,
  topo,
  totalVictoryPoints,
  validEdges,
  victimsAt,
  vpToWin,
  DISCARD_LIMIT_RANGE,
  TURN_SECONDS_RANGE,
  VICTORY_POINTS_RANGE,
  discardLimitOf,
  MAX_OPEN_TRADES,
  minPlayersOf,
} from './rules.ts';
import {
  RESOURCES,
  type Command,
  type GameEvent,
  type GameState,
  type PlayerId,
  type Res,
  type Resource,
  type SettingsPatch,
  type Step,
} from './types.ts';

export interface Ctx {
  rng: Rng;
}
export type Decision =
  | { ok: true; events: GameEvent[]; state: GameState }
  | { ok: false; error: string };

export const COLORS = ['red', 'blue', 'orange', 'white', 'green', 'brown'];

class Work {
  events: GameEvent[] = [];
  constructor(public state: GameState) {}
  emit(e: GameEvent) {
    this.events.push(e);
    this.state = applyEvent(this.state, e);
  }
}
class Reject extends Error {}
const fail = (msg: string): never => {
  throw new Reject(msg);
};

export function decide(state: GameState, cmd: Command, ctx: Ctx): Decision {
  const w = new Work(state);
  try {
    handle(w, cmd, ctx);
    if (w.events.length > 0) finalize(w);
    return { ok: true, events: w.events, state: w.state };
  } catch (err) {
    if (err instanceof Reject) return { ok: false, error: err.message };
    throw err;
  }
}

// ----------------------------------------------------------------- helpers

function resumeStep(s: GameState): Step {
  return s.turn?.rolled ? 'main' : 'roll';
}
function requireTurn(s: GameState, id: PlayerId, ...steps: Step[]) {
  if (s.phase !== 'playing' || !s.turn) fail('game is not in progress');
  if (s.turn!.player !== id) fail('not your turn');
  if (!steps.includes(s.turn!.step)) fail(`not allowed during step "${s.turn!.step}"`);
}
function me(s: GameState, id: PlayerId) {
  return player(s, id) ?? fail('unknown player');
}
/** Withdraws every open offer (turn flow changes make them stale). */
function cancelTrade(w: Work) {
  for (const t of w.state.trades) w.emit({ type: 'TradeCancelled', id: t.id });
}


function productionFor(s: GameState, roll: number) {
  const t = topo(s);
  const demand: Record<Resource, Record<PlayerId, number>> = {
    wood: {},
    brick: {},
    sheep: {},
    wheat: {},
    ore: {},
  };
  const hexes: string[] = [];
  for (const tile of s.tiles) {
    if (tile.number !== roll || tile.terrain === 'desert' || s.robber === tile.id) continue;
    hexes.push(tile.id);
    for (const v of t.hexVertices[tile.id]) {
      const b = s.buildings[v];
      if (!b) continue;
      const d = demand[tile.terrain];
      d[b.owner] = (d[b.owner] ?? 0) + (b.kind === 'city' ? 2 : 1);
    }
  }
  const gains: Record<PlayerId, Res> = {};
  for (const r of RESOURCES) {
    const owed = demand[r];
    const ids = Object.keys(owed);
    if (ids.length === 0) continue;
    const sum = ids.reduce((a, id) => a + owed[id], 0);
    if (sum <= s.bank[r]) {
      for (const id of ids) (gains[id] ??= {})[r] = owed[id];
    } else if (ids.length === 1) {
      // Bank cannot cover a single claimant in full: they get what is left.
      if (s.bank[r] > 0) (gains[ids[0]] ??= {})[r] = s.bank[r];
    } // else: several claimants and not enough cards: nobody gets any
  }
  return { gains, hexes };
}

function setupProduction(s: GameState, id: PlayerId, vertex: string): Res {
  const t = topo(s);
  const gain: Res = {};
  for (const h of t.vertexHexes[vertex]) {
    const tile = s.tiles.find((x) => x.id === h)!;
    if (tile.terrain === 'desert') continue;
    gain[tile.terrain] = (gain[tile.terrain] ?? 0) + 1;
  }
  // Respect the bank (cannot realistically run out in setup, but stay safe).
  for (const r of RESOURCES) if ((gain[r] ?? 0) > s.bank[r]) gain[r] = s.bank[r];
  void id;
  return compact(gain);
}

function afterRobberMoved(w: Work, id: PlayerId, ctx: Ctx) {
  const victims = victimsAt(w.state, w.state.robber!, id);
  if (victims.length === 0) {
    w.emit({ type: 'StepChanged', step: resumeStep(w.state) });
  } else if (victims.length === 1) {
    steal(w, id, victims[0], ctx);
    w.emit({ type: 'StepChanged', step: resumeStep(w.state) });
  } else {
    w.emit({ type: 'StepChanged', step: 'steal' });
  }
}
function steal(w: Work, thief: PlayerId, victim: PlayerId, ctx: Ctx) {
  const v = player(w.state, victim)!;
  const cards: Resource[] = [];
  for (const r of RESOURCES) for (let i = 0; i < v.hand[r]; i++) cards.push(r);
  w.emit({ type: 'ResourceStolen', from: victim, to: thief, resource: pick(cards, ctx.rng) });
}

function finishRoadPlacement(w: Work) {
  const s = w.state;
  if (s.turn!.step !== 'roadBuilding') return;
  if (s.turn!.freeRoads <= 0 || validEdges(s, s.turn!.player, false).length === 0) {
    w.emit({ type: 'StepChanged', step: resumeStep(s) });
  }
}

// ---------------------------------------------------------------- handlers

function handle(w: Work, cmd: Command, ctx: Ctx) {
  const s = w.state;
  if (s.phase === 'finished' && cmd.type !== 'Chat') fail('game is over');
  switch (cmd.type) {
    case 'JoinGame': {
      if (s.phase !== 'lobby') fail('game already started');
      if (s.players.length >= s.settings.maxPlayers) fail('game is full');
      if (s.players.some((p) => p.id === cmd.player)) fail('already joined');
      const name = (cmd.name ?? '').trim().slice(0, 24);
      if (!name) fail('name required');
      if (!['human', 'bot', 'external'].includes(cmd.kind)) fail('bad player kind');
      const color = COLORS.find((c) => !s.players.some((p) => p.color === c)) ?? 'gray';
      w.emit({
        type: 'PlayerJoined',
        player: cmd.player,
        name,
        color,
        kind: cmd.kind,
        ...(cmd.strategy ? { strategy: cmd.strategy } : {}),
      });
      return;
    }
    case 'LeaveGame': {
      if (s.phase !== 'lobby') fail('cannot leave a started game');
      me(s, cmd.player);
      w.emit({ type: 'PlayerLeft', player: cmd.player });
      return;
    }
    case 'SetRule': {
      me(s, cmd.player);
      if (s.hostId !== cmd.player) fail('only the host can change rules');
      if (!KNOWN_RULES.some((r) => r.id === cmd.rule)) fail('unknown rule');
      if (typeof cmd.enabled !== 'boolean') fail('bad value');
      w.emit({ type: 'RuleToggled', rule: cmd.rule, enabled: cmd.enabled });
      return;
    }
    case 'SetSettings': {
      me(s, cmd.player);
      if (s.phase !== 'lobby') fail('settings can only change in the lobby');
      if (s.hostId !== cmd.player) fail('only the host can change settings');
      const patch: SettingsPatch = {};
      const int = (v: unknown, [lo, hi]: readonly [number, number], what: string) => {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) fail(`${what} must be a whole number from ${lo} to ${hi}`);
        return v as number;
      };
      if (cmd.discardLimit !== undefined) patch.discardLimit = int(cmd.discardLimit, DISCARD_LIMIT_RANGE, 'discard limit');
      if (cmd.victoryPoints !== undefined) patch.victoryPoints = int(cmd.victoryPoints, VICTORY_POINTS_RANGE, 'victory points');
      if (cmd.turnSeconds !== undefined) {
        const v = cmd.turnSeconds as unknown;
        patch.turnSeconds = v === 0 ? 0 : int(v, TURN_SECONDS_RANGE, 'turn time (0 for no limit, or seconds)');
      }
      if (cmd.map !== undefined) {
        if (!MAPS.some((m) => m.id === cmd.map)) fail('unknown map');
        patch.map = cmd.map;
      }
      if (Object.keys(patch).length === 0) fail('nothing to change');
      w.emit({ type: 'SettingsChanged', ...patch });
      return;
    }
    case 'StartGame': {
      me(s, cmd.player);
      if (s.phase !== 'lobby') fail('game already started');
      if (s.hostId !== cmd.player) fail('only the host can start');
      if (s.players.length < minPlayersOf(s)) fail(`need at least ${minPlayersOf(s)} players`);
      const board = generateBoard(ctx.rng, s.settings.map);
      const order = shuffle(
        s.players.map((p) => p.id),
        ctx.rng,
      );
      w.emit({
        type: 'GameStarted',
        tiles: board.tiles,
        ports: board.ports,
        robber: board.robber,
        devDeck: generateDevDeck(ctx.rng),
        order,
      });
      w.emit({ type: 'SetupStepStarted', player: order[0], expect: 'settlement', index: 0 });
      return;
    }
    case 'Chat': {
      me(s, cmd.player);
      const text = String(cmd.text ?? '').trim().slice(0, 300);
      if (!text) fail('empty message');
      w.emit({ type: 'Chat', player: cmd.player, text });
      return;
    }
    case 'BuildSettlement':
      return buildSettlement(w, cmd.player, cmd.vertex);
    case 'BuildRoad':
      return buildRoad(w, cmd.player, cmd.edge);
    case 'BuildCity': {
      requireTurn(s, cmd.player, 'main');
      const p = me(s, cmd.player);
      const err = cityError(s, cmd.player, cmd.vertex);
      if (err) fail(err);
      if (!canAfford(p.hand, COST.city)) fail('not enough resources');
      w.emit({ type: 'CityBuilt', player: cmd.player, vertex: cmd.vertex, paid: COST.city });
      return;
    }
    case 'RollDice': {
      requireTurn(s, cmd.player, 'roll');
      const d1 = 1 + Math.floor(ctx.rng() * 6);
      const d2 = 1 + Math.floor(ctx.rng() * 6);
      w.emit({ type: 'DiceRolled', player: cmd.player, d1, d2 });
      const roll = d1 + d2;
      if (roll === 7) {
        const pending: Record<PlayerId, number> = {};
        for (const p of w.state.players) {
          const n = total(p.hand);
          if (n > discardLimitOf(w.state)) pending[p.id] = Math.floor(n / 2);
        }
        if (Object.keys(pending).length > 0) w.emit({ type: 'DiscardRequired', pending });
        else w.emit({ type: 'StepChanged', step: 'robber' });
      } else {
        const { gains, hexes } = productionFor(w.state, roll);
        w.emit({ type: 'ResourcesProduced', reason: 'roll', gains, hexes });
        w.emit({ type: 'StepChanged', step: 'main' });
      }
      return;
    }
    case 'Discard': {
      if (s.phase !== 'playing' || !s.turn || s.turn.step !== 'discard') fail('no discard required');
      const need = s.turn!.discards[cmd.player];
      if (need === undefined) fail('you do not need to discard');
      const p = me(s, cmd.player);
      const res = cmd.resources ?? {};
      if (!isValidBundle(res)) fail('invalid resources');
      if (total(res) !== need) fail(`must discard exactly ${need} cards`);
      if (!canAfford(p.hand, res)) fail('you do not have those cards');
      w.emit({ type: 'Discarded', player: cmd.player, count: need, resources: compact(res) });
      if (Object.keys(w.state.turn!.discards).length === 0) w.emit({ type: 'StepChanged', step: 'robber' });
      return;
    }
    case 'MoveRobber': {
      requireTurn(s, cmd.player, 'robber');
      if (!s.tiles.some((t) => t.id === cmd.hex)) fail('no such hex');
      if (cmd.hex === s.robber) fail('robber must move to a different hex');
      w.emit({ type: 'RobberMoved', player: cmd.player, hex: cmd.hex });
      afterRobberMoved(w, cmd.player, ctx);
      return;
    }
    case 'StealFrom': {
      requireTurn(s, cmd.player, 'steal');
      if (!victimsAt(s, s.robber!, cmd.player).includes(cmd.victim)) fail('cannot steal from that player');
      steal(w, cmd.player, cmd.victim, ctx);
      w.emit({ type: 'StepChanged', step: resumeStep(w.state) });
      return;
    }
    case 'BuyDevCard': {
      requireTurn(s, cmd.player, 'main');
      const p = me(s, cmd.player);
      if (s.devDeck.length === 0) fail('no development cards left');
      if (!canAfford(p.hand, COST.dev)) fail('not enough resources');
      w.emit({ type: 'DevCardBought', player: cmd.player, card: s.devDeck[0], paid: COST.dev });
      return;
    }
    case 'PlayKnight': {
      requireTurn(s, cmd.player, 'roll', 'main');
      if (!playableDev(s, cmd.player, 'knight')) fail('no playable knight');
      cancelTrade(w);
      w.emit({ type: 'KnightPlayed', player: cmd.player });
      w.emit({ type: 'StepChanged', step: 'robber' });
      return;
    }
    case 'PlayRoadBuilding': {
      requireTurn(s, cmd.player, 'roll', 'main');
      if (!playableDev(s, cmd.player, 'roadBuilding')) fail('no playable road building card');
      const p = me(s, cmd.player);
      if (p.pieces.road <= 0 || validEdges(s, cmd.player, false).length === 0) fail('no place to build a road');
      cancelTrade(w);
      w.emit({ type: 'RoadBuildingPlayed', player: cmd.player, roads: Math.min(2, p.pieces.road) });
      return;
    }
    case 'PlayYearOfPlenty': {
      requireTurn(s, cmd.player, 'roll', 'main');
      if (!playableDev(s, cmd.player, 'yearOfPlenty')) fail('no playable year of plenty card');
      const [a, b] = (Array.isArray(cmd.resources) ? cmd.resources : []) as [Resource, Resource];
      if (!RESOURCES.includes(a) || !RESOURCES.includes(b)) fail('invalid resources');
      const want: Res = a === b ? { [a]: 2 } : { [a]: 1, [b]: 1 };
      if (!canAfford(s.bank, want)) fail('the bank does not have those cards');
      cancelTrade(w);
      w.emit({ type: 'YearOfPlentyPlayed', player: cmd.player, resources: want });
      return;
    }
    case 'PlayMonopoly': {
      requireTurn(s, cmd.player, 'roll', 'main');
      if (!playableDev(s, cmd.player, 'monopoly')) fail('no playable monopoly card');
      if (!RESOURCES.includes(cmd.resource)) fail('invalid resource');
      const taken: Record<PlayerId, number> = {};
      for (const p of s.players) {
        if (p.id !== cmd.player && p.hand[cmd.resource] > 0) taken[p.id] = p.hand[cmd.resource];
      }
      cancelTrade(w);
      w.emit({ type: 'MonopolyPlayed', player: cmd.player, resource: cmd.resource, taken });
      return;
    }
    case 'BankTrade': {
      requireTurn(s, cmd.player, 'main');
      const p = me(s, cmd.player);
      if (!RESOURCES.includes(cmd.give) || !RESOURCES.includes(cmd.get)) fail('invalid resource');
      if (cmd.give === cmd.get) fail('must trade different resources');
      const ratio = bankRatio(s, cmd.player, cmd.give);
      if (p.hand[cmd.give] < ratio) fail(`need ${ratio} ${cmd.give}`);
      if (s.bank[cmd.get] < 1) fail('the bank is out of that resource');
      w.emit({ type: 'BankTraded', player: cmd.player, give: { [cmd.give]: ratio }, get: { [cmd.get]: 1 } });
      return;
    }
    case 'ProposeTrade': {
      requireTurn(s, cmd.player, 'main');
      const p = me(s, cmd.player);
      const give = cmd.give ?? {};
      const get = cmd.get ?? {};
      if (!isValidBundle(give) || !isValidBundle(get)) fail('invalid resources');
      if (total(give) === 0 || total(get) === 0) fail('a trade needs both sides');
      if (RESOURCES.some((r) => (give[r] ?? 0) > 0 && (get[r] ?? 0) > 0)) fail('cannot trade a resource for itself');
      if (!canAfford(p.hand, give)) fail('you do not have those cards');
      let to: PlayerId[] | null = null;
      if (cmd.to && cmd.to.length > 0) {
        to = [...new Set(cmd.to)];
        if (to.some((id) => id === cmd.player || !player(s, id))) fail('invalid trade partners');
      }
      if (s.trades.filter((t) => t.from === cmd.player).length >= MAX_OPEN_TRADES) fail(`at most ${MAX_OPEN_TRADES} open offers`);
      w.emit({
        type: 'TradeProposed',
        id: s.nextTradeId,
        from: cmd.player,
        give: compact(give),
        get: compact(get),
        to,
      });
      return;
    }
    case 'RespondTrade': {
      const t = s.trades.find((x) => x.id === cmd.tradeId);
      if (!t) fail('no such trade');
      me(s, cmd.player);
      if (cmd.player === t!.from) fail('cannot respond to your own trade');
      if (t!.to && !t!.to.includes(cmd.player)) fail('trade is not offered to you');
      if (t!.responses[cmd.player] !== undefined) fail('already responded');
      if (typeof cmd.accept !== 'boolean') fail('bad value');
      if (cmd.accept && !canAfford(player(s, cmd.player)!.hand, t!.get)) fail('you cannot afford this trade');
      w.emit({ type: 'TradeResponded', id: t!.id, player: cmd.player, accept: cmd.accept });
      return;
    }
    case 'ConfirmTrade': {
      const t = s.trades.find((x) => x.id === cmd.tradeId);
      if (!t) fail('no such trade');
      if (cmd.player !== t!.from) fail('only the proposer can confirm');
      requireTurn(s, cmd.player, 'main');
      if (t!.responses[cmd.with] !== true) fail('that player has not accepted');
      const a = me(s, t!.from);
      const b = me(s, cmd.with);
      if (!canAfford(a.hand, t!.give) || !canAfford(b.hand, t!.get)) fail('a player can no longer afford the trade');
      w.emit({ type: 'TradeCompleted', id: t!.id, from: t!.from, with: cmd.with, give: t!.give, get: t!.get });
      return;
    }
    case 'CancelTrade': {
      const t = s.trades.find((x) => x.id === cmd.tradeId);
      if (!t) fail('no such trade');
      if (cmd.player !== t!.from) fail('only the proposer can cancel');
      w.emit({ type: 'TradeCancelled', id: t!.id });
      return;
    }
    case 'EndTurn': {
      requireTurn(s, cmd.player, 'main');
      const idx = s.players.findIndex((p) => p.id === cmd.player);
      const next = s.players[(idx + 1) % s.players.length];
      w.emit({ type: 'TurnEnded', player: cmd.player });
      w.emit({ type: 'TurnStarted', player: next.id, number: s.turn!.number + 1 });
      return;
    }
    default:
      fail('unknown command');
  }
}

function buildSettlement(w: Work, id: PlayerId, vertex: string) {
  const s = w.state;
  const p = me(s, id);
  if (s.phase === 'setup') {
    const st = s.setup!;
    if (st.order[st.index] !== id) fail('not your turn');
    if (st.expect !== 'settlement') fail('place a road now');
    const err = settlementError(s, id, vertex, true);
    if (err) fail(err);
    w.emit({ type: 'SettlementBuilt', player: id, vertex, paid: {} });
    if (st.index >= st.order.length / 2) {
      const gain = setupProduction(w.state, id, vertex);
      w.emit({ type: 'ResourcesProduced', reason: 'setup', gains: { [id]: gain } });
    }
    w.emit({ type: 'SetupStepStarted', player: id, expect: 'road', index: st.index });
    return;
  }
  requireTurn(s, id, 'main');
  const err = settlementError(s, id, vertex, false);
  if (err) fail(err);
  if (!canAfford(p.hand, COST.settlement)) fail('not enough resources');
  w.emit({ type: 'SettlementBuilt', player: id, vertex, paid: COST.settlement });
}

function buildRoad(w: Work, id: PlayerId, edge: string) {
  const s = w.state;
  const p = me(s, id);
  if (s.phase === 'setup') {
    const st = s.setup!;
    if (st.order[st.index] !== id) fail('not your turn');
    if (st.expect !== 'road') fail('place a settlement now');
    const err = roadError(s, id, edge, true);
    if (err) fail(err);
    w.emit({ type: 'RoadBuilt', player: id, edge, paid: {} });
    const nextIndex = st.index + 1;
    if (nextIndex < st.order.length) {
      w.emit({ type: 'SetupStepStarted', player: st.order[nextIndex], expect: 'settlement', index: nextIndex });
    } else {
      w.emit({ type: 'SetupFinished' });
      w.emit({ type: 'TurnStarted', player: st.order[0], number: 1 });
    }
    return;
  }
  requireTurn(s, id, 'main', 'roadBuilding');
  const err = roadError(s, id, edge, false);
  if (err) fail(err);
  if (s.turn!.step === 'roadBuilding') {
    w.emit({ type: 'RoadBuilt', player: id, edge, paid: {} });
    finishRoadPlacement(w);
    return;
  }
  if (!canAfford(p.hand, COST.road)) fail('not enough resources');
  w.emit({ type: 'RoadBuilt', player: id, edge, paid: COST.road });
}

// ---------------------------------------------------- derived: awards, win

function finalize(w: Work) {
  const s = w.state;
  if (s.phase !== 'playing' && s.phase !== 'setup') return;
  // Longest road
  const lengths = s.players.map((p) => ({ id: p.id, len: longestRoadLength(s, p.id) }));
  const max = Math.max(0, ...lengths.map((l) => l.len));
  let holder: PlayerId | null = null;
  if (max >= 5) {
    const tied = lengths.filter((l) => l.len === max).map((l) => l.id);
    if (tied.length === 1) holder = tied[0];
    else if (s.longestRoad.player && tied.includes(s.longestRoad.player)) holder = s.longestRoad.player;
  }
  const length = holder ? max : 0;
  if (holder !== s.longestRoad.player || length !== s.longestRoad.length) {
    w.emit({ type: 'LongestRoadChanged', player: holder, length });
  }
  // Largest army
  const s2 = w.state;
  const maxK = Math.max(0, ...s2.players.map((p) => p.knightsPlayed));
  let army: PlayerId | null = null;
  if (maxK >= 3) {
    const cur = s2.largestArmy.player;
    if (cur && player(s2, cur)!.knightsPlayed === maxK) army = cur;
    else army = s2.players.find((p) => p.knightsPlayed === maxK)!.id;
  }
  const size = army ? maxK : 0;
  if (army !== s2.largestArmy.player || size !== s2.largestArmy.size) {
    w.emit({ type: 'LargestArmyChanged', player: army, size });
  }
  // Win (only the player whose turn it is can win)
  const s3 = w.state;
  if (s3.phase === 'playing' && s3.turn) {
    const pts = totalVictoryPoints(s3, s3.turn.player);
    if (pts >= vpToWin(s3)) w.emit({ type: 'GameWon', player: s3.turn.player, points: pts });
  }
}

