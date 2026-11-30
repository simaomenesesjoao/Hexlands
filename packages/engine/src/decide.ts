import { MAPS, generateBoard, generateDevDeck, generateProgressDecks } from './board.ts';
import { afterPlacing, handleExt, placementsLeft, resolveEvent } from './decide-ext.ts';
import { applyEvent } from './reducer.ts';
import { COST, canAfford, compact, isValidBundle, total } from './resources.ts';
import { pick, shuffle, type Rng } from './rng.ts';
import {
  KNOWN_RULES,
  hasRule,
  bankRatio,
  citiesKnights,
  cityError,
  edgeSurface,
  discardLimitFor,
  islandOfVertex,
  longestRoadLength,
  playableDev,
  player,
  roadError,
  seafarers,
  settlementError,
  tileOf,
  topo,
  totalVictoryPoints,
  validEdges,
  victimsAt,
  vpToWin,
  DISCARD_LIMIT_RANGE,
  TURN_SECONDS_RANGE,
  VICTORY_POINTS_RANGE,
  MAX_OPEN_TRADES,
  PROGRESS_HAND_LIMIT,
  minPlayersOf,
} from './rules.ts';
import { Work, Reject, fail, hooks, me, requireTurn, resumeStep, cancelTrade } from './work.ts';
import {
  CARDS,
  COMMODITIES,
  EXPANSIONS,
  RESOURCES,
  type Card,
  type Command,
  type EventDie,
  type GameEvent,
  type GameState,
  type PlayerId,
  type Res,
  type Pending,
  type Resource,
  type SettingsPatch,
} from './types.ts';

export interface Ctx {
  rng: Rng;
}
export type Decision =
  | { ok: true; events: GameEvent[]; state: GameState }
  | { ok: false; error: string };

export const COLORS = ['red', 'blue', 'orange', 'white', 'green', 'brown'];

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

/** What a city yields besides its resource under Cities & Knights. */
const COMMODITY_OF: Partial<Record<string, Card>> = { wood: 'paper', sheep: 'cloth', ore: 'coin' };

function productionFor(s: GameState, roll: number) {
  const t = topo(s);
  const demand = Object.fromEntries(CARDS.map((c) => [c, {} as Record<PlayerId, number>])) as Record<Card, Record<PlayerId, number>>;
  const gold: Record<PlayerId, number> = {};
  const hexes: string[] = [];
  const ck = citiesKnights(s);
  for (const tile of s.tiles) {
    if (tile.number !== roll || tile.terrain === 'desert' || tile.terrain === 'sea' || tile.terrain === 'fog' || tile.hidden || s.robber === tile.id) continue;
    hexes.push(tile.id);
    for (const v of t.hexVertices[tile.id]) {
      const b = s.buildings[v];
      if (!b) continue;
      const n = b.kind === 'city' ? 2 : 1;
      if (tile.terrain === 'gold') {
        gold[b.owner] = (gold[b.owner] ?? 0) + n;
        continue;
      }
      const extra = ck && b.kind === 'city' ? COMMODITY_OF[tile.terrain] : undefined;
      if (extra) {
        // a city on forest, pasture or mountains: one resource and one commodity
        demand[tile.terrain][b.owner] = (demand[tile.terrain][b.owner] ?? 0) + 1;
        demand[extra][b.owner] = (demand[extra][b.owner] ?? 0) + 1;
      } else {
        demand[tile.terrain][b.owner] = (demand[tile.terrain][b.owner] ?? 0) + n;
      }
    }
  }
  const gains: Record<PlayerId, Res> = {};
  for (const r of CARDS) {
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
  return { gains, hexes, gold };
}

function setupProduction(s: GameState, id: PlayerId, vertex: string): Res {
  const t = topo(s);
  const gain: Res = {};
  for (const h of t.vertexHexes[vertex]) {
    const tile = tileOf(s, h)!;
    if (tile.terrain === 'desert' || tile.terrain === 'sea' || tile.terrain === 'fog' || tile.hidden) continue;
    // gold fields pay out nothing at the start; everything else, one card each
    if (tile.terrain === 'gold') continue;
    gain[tile.terrain] = (gain[tile.terrain] ?? 0) + 1;
  }
  // Respect the bank (cannot realistically run out in setup, but stay safe).
  for (const r of RESOURCES) if ((gain[r] ?? 0) > s.bank[r]) gain[r] = s.bank[r];
  void id;
  return compact(gain);
}

function afterRobberMoved(w: Work, id: PlayerId, ctx: Ctx) {
  const hex = w.state.turn!.stealHex ?? w.state.robber!;
  const victims = victimsAt(w.state, hex, id);
  if (w.state.turn!.bishop) {
    // Bishop: a card from every player next to the robber
    for (const v of victims) steal(w, id, v, ctx);
    w.emit({ type: 'StepChanged', step: resumeStep(w.state) });
  } else if (victims.length === 0) {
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
  const cards: Card[] = [];
  for (const r of CARDS) for (let i = 0; i < v.hand[r]; i++) cards.push(r);
  w.emit({ type: 'ResourceStolen', from: victim, to: thief, resource: pick(cards, ctx.rng) });
}

function finishRoadPlacement(w: Work) {
  const s = w.state;
  if (s.turn!.step !== 'roadBuilding') return;
  if (s.turn!.freeRoads <= 0 || !placementsLeft(s, s.turn!.player)) {
    w.emit({ type: 'StepChanged', step: resumeStep(s) });
  }
}

/** What a roll does once the event die and its consequences are settled: a 7, or production (and gold). */
function finishRoll(w: Work, ctx: Ctx, roll: number) {
  const ck = citiesKnights(w.state);
  if (roll === 7) {
    // Cities & Knights: the robber sleeps until the barbarians have attacked once. Players still discard
    // down to their limit, but nobody moves the robber or steals.
    const asleep = ck && w.state.barbarians.attacks === 0;
    const pending: Record<PlayerId, number> = {};
    for (const p of w.state.players) {
      const n = total(p.hand);
      if (n > discardLimitFor(w.state, p.id)) pending[p.id] = Math.floor(n / 2);
    }
    if (Object.keys(pending).length > 0) w.emit(asleep ? { type: 'DiscardRequired', pending, then: 'main' } : { type: 'DiscardRequired', pending });
    else w.emit({ type: 'StepChanged', step: asleep ? 'main' : 'robber' });
    return;
  }
  const { gains, hexes, gold } = productionFor(w.state, roll);
  w.emit({ type: 'ResourcesProduced', reason: 'roll', gains, hexes });
  // gold fields, and the aqueduct for anyone the dice skipped, pay out a free resource of the player's choice
  const want: Record<PlayerId, number> = { ...gold };
  for (const p of w.state.players) {
    if ((p.improvements?.science ?? 0) >= 3 && !gains[p.id] && !want[p.id]) want[p.id] = 1;
  }
  let left = RESOURCES.reduce((a, r) => a + w.state.bank[r], 0);
  const pending: Record<PlayerId, number> = {};
  for (const p of w.state.players) {
    const n = Math.min(want[p.id] ?? 0, left);
    if (n > 0) {
      pending[p.id] = n;
      left -= n;
    }
  }
  if (Object.keys(pending).length > 0) w.emit({ type: 'GoldRequired', pending, then: 'main' });
  else w.emit({ type: 'StepChanged', step: 'main' });
}
hooks.finishRoll = finishRoll;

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
      if (cmd.expansions !== undefined) {
        const list = cmd.expansions as unknown;
        if (!Array.isArray(list) || list.some((x) => !(EXPANSIONS as readonly string[]).includes(x))) fail(`expansions must be a list of: ${EXPANSIONS.join(', ')}`);
        patch.expansions = EXPANSIONS.filter((x) => (list as string[]).includes(x));
      }
      if (cmd.map !== undefined) {
        if (!MAPS.some((m) => m.id === cmd.map)) fail('unknown map');
        patch.map = cmd.map;
      }
      // a map that needs an expansion is only allowed while it is on; turning the expansion off resets the map
      const expansionsAfter = patch.expansions ?? s.settings.expansions ?? [];
      const mapAfter = MAPS.find((m) => m.id === (patch.map ?? s.settings.map ?? 'classic'));
      if (mapAfter?.requires && !expansionsAfter.includes(mapAfter.requires)) {
        if (cmd.map !== undefined) fail(`the ${mapAfter.name} map needs the ${mapAfter.requires} expansion`);
        patch.map = 'classic';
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
      const ck = !!s.settings.expansions?.includes('citiesKnights');
      w.emit({
        type: 'GameStarted',
        tiles: board.tiles,
        ports: board.ports,
        robber: board.robber,
        ...(board.pirate ? { pirate: board.pirate } : {}),
        ...(board.treasures ? { treasures: board.treasures, treasureSupply: board.treasureSupply } : {}),
        // Cities & Knights replaces development cards with knights and progress cards
        devDeck: ck ? [] : generateDevDeck(ctx.rng),
        ...(ck ? { progressDecks: generateProgressDecks(ctx.rng) } : {}),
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
      return buildRoad(w, cmd.player, cmd.edge, ctx);
    case 'BuildCity': {
      requireTurn(s, cmd.player, 'main');
      const p = me(s, cmd.player);
      const err = cityError(s, cmd.player, cmd.vertex);
      if (err) fail(err);
      const cost = s.turn!.cityDiscount ? COST.cityMedicine : COST.city;
      if (!canAfford(p.hand, cost)) fail('not enough resources');
      w.emit({ type: 'CityBuilt', player: cmd.player, vertex: cmd.vertex, paid: cost });
      return;
    }
    case 'RollDice': {
      requireTurn(s, cmd.player, 'roll');
      const fixed = s.turn!.fixedDice; // the Alchemist
      let d1: number;
      let d2: number;
      if (fixed) [d1, d2] = fixed;
      else if (hasRule(s, 'balanced-dice')) {
        // draw from what is left of the round of 36 (the reducer takes it out of the bag)
        const bag = s.diceBag && s.diceBag.length > 0 ? s.diceBag : Array.from({ length: 36 }, (_, i) => i);
        const drawn = bag[Math.floor(ctx.rng() * bag.length)];
        d1 = 1 + Math.floor(drawn / 6);
        d2 = 1 + (drawn % 6);
      } else {
        d1 = 1 + Math.floor(ctx.rng() * 6);
        d2 = 1 + Math.floor(ctx.rng() * 6);
      }
      const ck = citiesKnights(s);
      const event: EventDie | undefined = ck ? (['ship', 'ship', 'ship', 'trade', 'politics', 'science'] as const)[Math.floor(ctx.rng() * 6)] : undefined;
      w.emit({ type: 'DiceRolled', player: cmd.player, d1, d2, ...(event ? { event } : {}) });
      const roll = d1 + d2;
      // the event die goes first: barbarians sail, or the gate hands out progress cards (red die decides who)
      if (event) {
        const queue: Pending[] = [];
        resolveEvent(w, ctx, event, d2, queue);
        if (queue.length > 0) {
          w.emit({ type: 'PendingAdded', pending: queue, roll });
          return;
        }
      }
      finishRoll(w, ctx, roll);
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
      if (Object.keys(w.state.turn!.discards).length === 0) w.emit({ type: 'StepChanged', step: w.state.turn!.afterDiscard ?? 'robber' });
      return;
    }
    case 'MoveRobber': {
      requireTurn(s, cmd.player, 'robber');
      const tile = s.tiles.find((t) => t.id === cmd.hex);
      if (!tile) fail('no such hex');
      if (tile!.hidden) fail('that hex is still in the fog');
      if ((s.turn!.bishop || s.turn!.chase === 'robber') && tile!.terrain === 'sea') fail('only the robber can be moved now');
      if (s.turn!.chase === 'pirate' && tile!.terrain !== 'sea') fail('only the pirate can be moved now');
      if (tile!.terrain === 'sea') {
        // the pirate: only on water, and only while there is any
        if (cmd.hex === s.pirate) fail('the pirate must move to a different hex');
        w.emit({ type: 'PirateMoved', player: cmd.player, hex: cmd.hex });
      } else {
        if (cmd.hex === s.robber) fail('robber must move to a different hex');
        w.emit({ type: 'RobberMoved', player: cmd.player, hex: cmd.hex });
      }
      afterRobberMoved(w, cmd.player, ctx);
      return;
    }
    case 'StealFrom': {
      requireTurn(s, cmd.player, 'steal');
      if (!victimsAt(s, s.turn!.stealHex ?? s.robber!, cmd.player).includes(cmd.victim)) fail('cannot steal from that player');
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
      if (!CARDS.includes(cmd.give) || !CARDS.includes(cmd.get)) fail('invalid resource');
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
      if (CARDS.some((r) => (give[r] ?? 0) > 0 && (get[r] ?? 0) > 0)) fail('cannot trade a resource for itself');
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
      // Cities & Knights: progress cards beyond the limit of 4 are discarded at the end of your action phase
      if (citiesKnights(s) && me(s, cmd.player).progress.length > PROGRESS_HAND_LIMIT) {
        w.emit({ type: 'PendingAdded', pending: [{ kind: 'progressOverflow', player: cmd.player }] });
        return;
      }
      const idx = s.players.findIndex((p) => p.id === cmd.player);
      const next = s.players[(idx + 1) % s.players.length];
      w.emit({ type: 'TurnEnded', player: cmd.player });
      w.emit({ type: 'TurnStarted', player: next.id, number: s.turn!.number + 1 });
      return;
    }
    case 'BuildShip':
      if (s.phase === 'setup') return buildShipInSetup(w, cmd.player, cmd.edge);
      if (!handleExt(w, cmd, ctx)) fail('unknown command');
      return;
    default:
      if (!handleExt(w, cmd, ctx)) fail('unknown command');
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
    // Cities & Knights: the second starting piece is a city
    if (citiesKnights(w.state) && st.index >= st.order.length / 2) w.emit({ type: 'CityBuilt', player: id, vertex, paid: {} });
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
  // Seafarers: the first settlement on an island you have not settled yet is worth a point
  const island = seafarers(s) ? islandOfVertex(s, vertex) : null;
  const bonus = !!island && !p.islands.includes(island);
  w.emit({ type: 'SettlementBuilt', player: id, vertex, paid: COST.settlement, ...(bonus ? { bonus: true } : {}) });
}

/** A starting road (or, on the coast, a ship) is down: on to the next placement, or the first turn. */
function nextSetupStep(w: Work, st: NonNullable<GameState['setup']>) {
  const nextIndex = st.index + 1;
  if (nextIndex < st.order.length) {
    w.emit({ type: 'SetupStepStarted', player: st.order[nextIndex], expect: 'settlement', index: nextIndex });
  } else {
    w.emit({ type: 'SetupFinished' });
    w.emit({ type: 'TurnStarted', player: st.order[0], number: 1 });
  }
}

function buildRoad(w: Work, id: PlayerId, edge: string, ctx: Ctx) {
  const s = w.state;
  const p = me(s, id);
  if (s.phase === 'setup') {
    const st = s.setup!;
    if (st.order[st.index] !== id) fail('not your turn');
    if (st.expect !== 'road') fail('place a settlement now');
    const err = roadError(s, id, edge, true);
    if (err) fail(err);
    w.emit({ type: 'RoadBuilt', player: id, edge, paid: {} });
    nextSetupStep(w, st);
    return;
  }
  requireTurn(s, id, 'main', 'roadBuilding');
  const err = roadError(s, id, edge, false);
  if (err) fail(err);
  if (s.turn!.step === 'roadBuilding') {
    if (s.turn!.freeKind === 'ship') fail('place a ship');
    w.emit({ type: 'RoadBuilt', player: id, edge, paid: {} });
    afterPlacing(w, ctx, id, edge);
    finishRoadPlacement(w);
    return;
  }
  if (!canAfford(p.hand, COST.road)) fail('not enough resources');
  w.emit({ type: 'RoadBuilt', player: id, edge, paid: COST.road });
  afterPlacing(w, ctx, id, edge);
}

/** Seafarers setup: a settlement on the coast may be followed by a ship instead of a road. */
function buildShipInSetup(w: Work, id: PlayerId, edge: string) {
  const s = w.state;
  me(s, id);
  const st = s.setup!;
  if (st.order[st.index] !== id) fail('not your turn');
  if (st.expect !== 'road') fail('place a settlement now');
  if (!seafarers(s)) fail('ships are part of the Seafarers expansion');
  const last = st.lastSettlement;
  const t = topo(s);
  if (!t.edgeVertices[edge]) fail('no such edge');
  if (!last || !t.edgeVertices[edge].includes(last)) fail('must touch your new settlement');
  if (s.roads[edge] || s.ships[edge]) fail('edge is occupied');
  if (!edgeSurface(s, edge).sea) fail('a ship needs water');
  w.emit({ type: 'ShipBuilt', player: id, edge, paid: {} });
  nextSetupStep(w, st);
}

// ---------------------------------------------------- derived: awards, win

function finalize(w: Work) {
  const s = w.state;
  if (s.phase !== 'playing' && s.phase !== 'setup') return;
  // an open trade offer only lives in the main step: whatever moved play elsewhere (a choice to make,
  // free roads, a robber to move) has ended it
  if (s.trades.length > 0 && s.turn && s.turn.step !== 'main') cancelTrade(w);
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

