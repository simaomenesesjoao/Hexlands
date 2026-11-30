import { produce, setAutoFreeze } from 'immer';
import { addTo, newBank, total, zero } from './resources.ts';
import { islandOfVertex } from './rules.ts';
import { type DevCard, type GameEvent, type GameState, type PlayerState, type ProgressCard, type Res } from './types.ts';

/** Progress cards that score a point the moment they are drawn. */
export const VP_PROGRESS: ProgressCard[] = ['printer', 'constitution'];

setAutoFreeze(false);

export function initialState(): GameState {
  return {
    id: '',
    hostId: null,
    phase: 'lobby',
    settings: { minPlayers: 2, maxPlayers: 4 },
    rules: [],
    players: [],
    tiles: [],
    ports: [],
    robber: null,
    buildings: {},
    roads: {},
    bank: newBank(),
    devDeck: [],
    setup: null,
    turn: null,
    trades: [],
    nextTradeId: 1,
    longestRoad: { player: null, length: 0 },
    largestArmy: { player: null, size: 0 },
    winner: null,
    ships: {},
    pirate: null,
    knights: {},
    walls: {},
    barbarians: { pos: 0, attacks: 0 },
    merchant: null,
    treasures: {},
    treasureSupply: [],
    metropolis: { trade: null, politics: null, science: null },
    progressDecks: { trade: [], politics: [], science: [] },
  };
}

function newPlayer(e: Extract<GameEvent, { type: 'PlayerJoined' }>): PlayerState {
  return {
    id: e.player,
    name: e.name,
    color: e.color,
    kind: e.kind,
    strategy: e.strategy,
    hand: zero(),
    dev: [],
    knightsPlayed: 0,
    pieces: { road: 15, settlement: 5, city: 4, ship: 15, wall: 3 },
    islands: [],
    bonusVp: 0,
    improvements: { trade: 0, politics: 0, science: 0 },
    progress: [],
  };
}

function removeDev(p: PlayerState, card: DevCard): void {
  let best = -1;
  p.dev.forEach((d, i) => {
    if (d.card === card && (best < 0 || d.turn < p.dev[best].turn)) best = i;
  });
  if (best >= 0) p.dev.splice(best, 1);
}

function pay(s: GameState, playerId: string, paid: Res): void {
  const p = s.players.find((x) => x.id === playerId);
  if (!p) return;
  addTo(p.hand, paid, -1);
  addTo(s.bank, paid, 1);
}

/**
 * Pure state transition. Never validates and tolerates unknown event types, so that
 * old logs keep replaying while rules change.
 */
export function applyEvent(state: GameState, e: GameEvent): GameState {
  return produce(state, (s) => {
    const P = (id: string) => s.players.find((p) => p.id === id);
    switch (e.type) {
      case 'GameCreated':
        s.id = e.gameId;
        s.settings = e.settings;
        break;
      case 'SettingsChanged': {
        // pick the known fields only: logged events also carry seq/ts/v, which must not leak into the state
        if (e.discardLimit !== undefined) s.settings.discardLimit = e.discardLimit;
        if (e.victoryPoints !== undefined) s.settings.victoryPoints = e.victoryPoints;
        if (e.map !== undefined) s.settings.map = e.map;
        if (e.turnSeconds !== undefined) s.settings.turnSeconds = e.turnSeconds;
        if (e.expansions !== undefined) s.settings.expansions = [...e.expansions];
        break;
      }
      case 'PlayerJoined':
        s.players.push(newPlayer(e));
        if (s.hostId === null && e.kind === 'human') s.hostId = e.player;
        break;
      case 'PlayerLeft': {
        s.players = s.players.filter((p) => p.id !== e.player);
        if (s.hostId === e.player) s.hostId = s.players.find((p) => p.kind === 'human')?.id ?? null;
        break;
      }
      case 'PlayerControllerChanged': {
        const p = P(e.player);
        if (p) {
          p.kind = e.kind;
          p.strategy = e.strategy;
        }
        if (s.hostId === null && e.kind === 'human') s.hostId = e.player;
        break;
      }
      case 'RuleToggled':
        s.rules = s.rules.filter((r) => r !== e.rule);
        if (e.enabled) s.rules.push(e.rule);
        break;
      case 'GameStarted': {
        s.phase = 'setup';
        s.tiles = e.tiles;
        s.ports = e.ports;
        s.robber = e.robber;
        s.devDeck = e.devDeck ?? [];
        s.pirate = e.pirate ?? null;
        if (e.progressDecks) s.progressDecks = e.progressDecks;
        s.treasures = e.treasures ?? {};
        s.treasureSupply = e.treasureSupply ?? [];
        s.players = e.order.map((id) => s.players.find((p) => p.id === id)!).filter(Boolean);
        s.setup = {
          order: [...e.order, ...[...e.order].reverse()],
          index: 0,
          expect: 'settlement',
          lastSettlement: null,
        };
        break;
      }
      case 'SetupStepStarted':
        if (s.setup) {
          s.setup.index = e.index;
          s.setup.expect = e.expect;
          if (e.expect === 'settlement') s.setup.lastSettlement = null;
        }
        break;
      case 'SetupFinished':
        s.setup = null;
        s.phase = 'playing';
        break;
      case 'TurnStarted':
        s.phase = 'playing';
        s.trades = [];
        s.turn = {
          player: e.player,
          number: e.number,
          step: 'roll',
          rolled: false,
          devPlayed: false,
          discards: {},
          freeRoads: 0,
        };
        break;
      case 'TurnEnded':
        s.trades = [];
        break;
      case 'StepChanged':
        if (s.turn) {
          s.turn.step = e.step;
          s.turn.rollPending = undefined;
          if (e.step === 'main' || e.step === 'roll') {
            s.turn.bishop = false;
            s.turn.chase = undefined;
          }
          if (e.step !== 'roadBuilding') s.turn.freeKind = undefined;
        }
        break;
      case 'DiceRolled':
        if (s.rules.includes('balanced-dice')) {
          const bag = s.diceBag && s.diceBag.length > 0 ? s.diceBag.slice() : Array.from({ length: 36 }, (_, i) => i);
          const i = bag.indexOf((e.d1 - 1) * 6 + (e.d2 - 1));
          if (i >= 0) bag.splice(i, 1); // an Alchemist roll that is not in the bag leaves it alone
          s.diceBag = bag.length > 0 ? bag : Array.from({ length: 36 }, (_, i) => i);
        }
        if (s.turn) {
          s.turn.rolled = true;
          if (e.event) s.turn.event = e.event;
        }
        break;
      case 'ResourcesProduced':
        for (const [pid, gain] of Object.entries(e.gains)) {
          const p = P(pid);
          if (!p) continue;
          addTo(p.hand, gain);
          addTo(s.bank, gain, -1);
        }
        break;
      case 'DiscardRequired':
        if (s.turn) {
          s.turn.discards = { ...e.pending };
          s.turn.afterDiscard = e.then;
          s.turn.step = 'discard';
        }
        break;
      case 'GoldRequired':
        if (s.turn) {
          s.turn.gold = { ...e.pending };
          if (s.turn.step !== 'gold') s.turn.after = e.then ?? 'main';
          s.turn.step = 'gold';
        }
        break;
      case 'PendingAdded':
        if (s.turn) {
          s.turn.pending = [...(s.turn.pending ?? []), ...e.pending];
          if (e.roll !== undefined) s.turn.rollPending = e.roll;
          if (s.turn.step !== 'choice') s.turn.after = e.then ?? s.turn.step;
          s.turn.step = 'choice';
        }
        break;
      case 'PendingResolved':
        if (s.turn?.pending) s.turn.pending.shift();
        break;
      case 'HexDiscovered': {
        const t = s.tiles.find((x) => x.id === e.hex);
        if (t) t.hidden = false;
        break;
      }
      case 'TreasureTaken':
        if (e.vertex) delete s.treasures[e.vertex];
        else s.treasureSupply.shift();
        break;
      case 'FreeBuilds':
        // free roads or ships to place; the decide step switches to placing them once nothing else is waiting
        if (s.turn) {
          s.turn.freeRoads = (s.turn.step === 'roadBuilding' || s.turn.freeRoads > 0 ? s.turn.freeRoads : 0) + e.count;
          s.turn.freeKind = e.kind;
        }
        break;
      case 'CardsGained': {
        const p = P(e.player);
        if (p) addTo(p.hand, e.gains);
        addTo(s.bank, e.gains, -1);
        if (e.reason === 'gold' && s.turn?.gold) delete s.turn.gold[e.player];
        break;
      }
      case 'CardsTaken': {
        const a = P(e.from);
        const b = P(e.to);
        if (a && b && e.cards) {
          addTo(a.hand, e.cards, -1);
          addTo(b.hand, e.cards);
        }
        break;
      }
      case 'Discarded': {
        const p = P(e.player);
        if (p && e.resources) {
          addTo(p.hand, e.resources, -1);
          addTo(s.bank, e.resources, 1);
        }
        if (s.turn) delete s.turn.discards[e.player];
        break;
      }
      case 'RobberMoved':
        s.robber = e.hex;
        if (s.turn) s.turn.stealHex = e.hex;
        break;
      case 'PirateMoved':
        s.pirate = e.hex;
        if (s.turn) s.turn.stealHex = e.hex;
        break;
      case 'ResourceStolen': {
        const from = P(e.from);
        const to = P(e.to);
        if (from && to && e.resource) {
          from.hand[e.resource] -= 1;
          to.hand[e.resource] += 1;
        }
        break;
      }
      case 'RoadBuilt': {
        const p = P(e.player);
        s.roads[e.edge] = e.player;
        if (p) p.pieces.road -= 1;
        pay(s, e.player, e.paid);
        if (s.turn && s.turn.step === 'roadBuilding') s.turn.freeRoads -= 1;
        break;
      }
      case 'SettlementBuilt': {
        const p = P(e.player);
        s.buildings[e.vertex] = { owner: e.player, kind: 'settlement' };
        if (p) {
          p.pieces.settlement -= 1;
          const island = islandOfVertex(s, e.vertex);
          if (island && !p.islands.includes(island)) p.islands.push(island);
          if (e.bonus) p.bonusVp += 1;
        }
        pay(s, e.player, e.paid);
        if (s.phase === 'setup' && s.setup) s.setup.lastSettlement = e.vertex;
        break;
      }
      case 'CityBuilt': {
        const p = P(e.player);
        const fallen = s.buildings[e.vertex]?.fallen;
        s.buildings[e.vertex] = { owner: e.player, kind: 'city' };
        if (p && !fallen) {
          p.pieces.city -= 1;
          p.pieces.settlement += 1;
        }
        pay(s, e.player, e.paid);
        if (s.turn?.cityDiscount && total(e.paid) > 0) s.turn.cityDiscount = false;
        break;
      }
      case 'ShipBuilt': {
        const p = P(e.player);
        s.ships[e.edge] = e.player;
        if (p) p.pieces.ship -= 1;
        pay(s, e.player, e.paid);
        if (s.turn) (s.turn.shipsBuilt ??= []).push(e.edge);
        if (s.turn?.step === 'roadBuilding') s.turn.freeRoads -= 1;
        break;
      }
      case 'RoadRemoved': {
        const p = P(e.player);
        if (e.ship) delete s.ships[e.edge];
        else delete s.roads[e.edge];
        if (p) p.pieces[e.ship ? 'ship' : 'road'] += 1;
        break;
      }
      case 'NumbersSwapped': {
        const a = s.tiles.find((t) => t.id === e.a);
        const b = s.tiles.find((t) => t.id === e.b);
        if (a && b) [a.number, b.number] = [b.number, a.number];
        break;
      }
      case 'MerchantPlaced':
        s.merchant = { hex: e.hex, player: e.player };
        break;
      case 'KnightPlaced':
        s.knights[e.vertex] = { owner: e.player, level: e.level, active: e.active };
        break;
      case 'KnightRemoved':
        delete s.knights[e.vertex];
        break;
      case 'CityLost': {
        const b = s.buildings[e.vertex];
        const p = P(e.player);
        if (b && b.kind === 'city') {
          if (p && p.pieces.settlement > 0) {
            b.kind = 'settlement';
            p.pieces.city += 1;
            p.pieces.settlement -= 1;
          } else {
            // no settlement in supply: the city piece is turned on its side and counts as one
            s.buildings[e.vertex] = { owner: b.owner, kind: 'settlement', fallen: true };
          }
        }
        if (s.walls[e.vertex]) {
          delete s.walls[e.vertex];
          if (p) p.pieces.wall += 1;
        }
        break;
      }
      case 'ProgressMoved': {
        const a = P(e.from);
        const b = P(e.to);
        if (a && b && e.card) {
          const i = a.progress.findIndex((c) => c.card === e.card);
          if (i >= 0) b.progress.push(...a.progress.splice(i, 1));
        }
        break;
      }
      case 'ProgressDiscarded': {
        const p = P(e.player);
        if (p) {
          const i = p.progress.findIndex((c) => c.card === e.card);
          if (i >= 0) p.progress.splice(i, 1);
        }
        break;
      }
      case 'ShipMoved':
        s.ships[e.to] = e.player;
        delete s.ships[e.from];
        if (s.turn) s.turn.shipMoved = true;
        break;
      case 'KnightHired': {
        s.knights[e.vertex] = { owner: e.player, level: 1, active: false };
        pay(s, e.player, e.paid);
        break;
      }
      case 'KnightActivated': {
        if (s.knights[e.vertex]) s.knights[e.vertex].active = true;
        if (s.turn) (s.turn.knightsFresh ??= []).push(e.vertex);
        pay(s, e.player, e.paid);
        break;
      }
      case 'KnightPromoted': {
        const k = s.knights[e.vertex];
        if (k && k.level < 3) k.level = (k.level + 1) as 2 | 3;
        if (total(e.paid) === 0 && s.turn?.freePromotions) s.turn.freePromotions -= 1;
        if (s.turn) (s.turn.knightsPromoted ??= []).push(e.vertex);
        pay(s, e.player, e.paid);
        break;
      }
      case 'KnightMoved': {
        const k = s.knights[e.from];
        if (k) {
          delete s.knights[e.from];
          s.knights[e.to] = { ...k, active: false };
        }
        if (s.turn) {
          (s.turn.knightsUsed ??= []).push(e.to);
          // a knight keeps its "promoted this turn" mark when it moves
          if (s.turn.knightsPromoted?.includes(e.from)) s.turn.knightsPromoted.push(e.to);
        }
        break;
      }
      case 'KnightDisplaced':
        delete s.knights[e.from];
        break;
      case 'RobberChased':
        if (s.knights[e.vertex]) s.knights[e.vertex].active = false;
        if (s.turn) {
          (s.turn.knightsUsed ??= []).push(e.vertex);
          s.turn.chase = e.piece ?? 'robber';
        }
        break;
      case 'WallBuilt': {
        const p = P(e.player);
        s.walls[e.vertex] = true;
        if (p) p.pieces.wall -= 1;
        pay(s, e.player, e.paid);
        if (s.turn?.freeWall && total(e.paid) === 0) s.turn.freeWall = false;
        break;
      }
      case 'Improved': {
        const p = P(e.player);
        if (p) p.improvements[e.track] = e.level;
        pay(s, e.player, e.paid);
        if (s.turn?.improveDiscount) s.turn.improveDiscount = false;
        break;
      }
      case 'MetropolisChanged':
        s.metropolis[e.track] = { player: e.player, vertex: e.vertex };
        break;
      case 'BarbarianAdvanced':
        s.barbarians.pos = e.pos;
        break;
      case 'BarbarianAttack': {
        s.barbarians.pos = 0;
        s.barbarians.attacks += 1;
        for (const k of Object.values(s.knights)) k.active = false;
        if (e.won) for (const id of e.defenders) {
          const p = P(id);
          if (p) p.bonusVp += 1;
        }
        break;
      }
      case 'ProgressDrawn': {
        const p = P(e.player);
        const card = e.card ?? s.progressDecks[e.track][0];
        s.progressDecks[e.track].shift();
        if (p && card) {
          if (VP_PROGRESS.includes(card)) p.bonusVp += 1;
          else p.progress.push({ card, turn: s.turn?.number ?? 0 });
        }
        break;
      }
      case 'ProgressPlayed': {
        const p = P(e.player);
        if (p) {
          const i = p.progress.findIndex((c) => c.card === e.card);
          if (i >= 0) p.progress.splice(i, 1);
        }
        const t = s.turn;
        if (!t) break;
        if (e.card === 'medicine') t.cityDiscount = true;
        if (e.card === 'crane') t.improveDiscount = true;
        if (e.card === 'smith') t.freePromotions = 2;
        if (e.card === 'merchantFleet') t.fleet = e.resource ?? null;
        if (e.card === 'bishop') t.bishop = true;
        if (e.card === 'buildRoads') {
          t.freeRoads = e.roads ?? 2;
          t.step = 'roadBuilding';
        }
        if (e.card === 'alchemist') t.fixedDice = e.dice;
        if (e.card === 'engineer') t.freeWall = true;
        if (e.card === 'warlord') {
          for (const [v, k] of Object.entries(s.knights)) {
            if (k.owner !== e.player || k.active) continue;
            k.active = true;
            (t.knightsFresh ??= []).push(v);
          }
        }
        break;
      }
      case 'DevCardBought': {
        const p = P(e.player);
        const card = e.card ?? s.devDeck[0];
        s.devDeck.shift();
        if (p && card) p.dev.push({ card, turn: s.turn?.number ?? 0 });
        pay(s, e.player, e.paid);
        break;
      }
      case 'KnightPlayed': {
        const p = P(e.player);
        if (p) {
          removeDev(p, 'knight');
          p.knightsPlayed += 1;
        }
        if (s.turn) s.turn.devPlayed = true;
        break;
      }
      case 'RoadBuildingPlayed': {
        const p = P(e.player);
        if (p) removeDev(p, 'roadBuilding');
        if (s.turn) {
          s.turn.devPlayed = true;
          s.turn.freeRoads = e.roads;
          s.turn.step = 'roadBuilding';
        }
        break;
      }
      case 'YearOfPlentyPlayed': {
        const p = P(e.player);
        if (p) {
          removeDev(p, 'yearOfPlenty');
          addTo(p.hand, e.resources);
        }
        addTo(s.bank, e.resources, -1);
        if (s.turn) s.turn.devPlayed = true;
        break;
      }
      case 'MonopolyPlayed': {
        const p = P(e.player);
        if (p) removeDev(p, 'monopoly');
        for (const [pid, n] of Object.entries(e.taken)) {
          const victim = P(pid);
          if (victim && p) {
            victim.hand[e.resource] -= n;
            p.hand[e.resource] += n;
          }
        }
        if (s.turn) s.turn.devPlayed = true;
        break;
      }
      case 'BankTraded': {
        const p = P(e.player);
        if (p) {
          addTo(p.hand, e.give, -1);
          addTo(p.hand, e.get);
        }
        addTo(s.bank, e.give);
        addTo(s.bank, e.get, -1);
        break;
      }
      case 'TradeProposed':
        s.trades.push({ id: e.id, from: e.from, give: e.give, get: e.get, to: e.to, responses: {} });
        s.nextTradeId = Math.max(s.nextTradeId, e.id + 1);
        break;
      case 'TradeResponded':
        { const t = s.trades.find((x) => x.id === e.id); if (t) t.responses[e.player] = e.accept; }
        break;
      case 'TradeCancelled':
        s.trades = s.trades.filter((x) => x.id !== e.id);
        break;
      case 'TradeCompleted': {
        const a = P(e.from);
        const b = P(e.with);
        if (a && b) {
          addTo(a.hand, e.give, -1);
          addTo(b.hand, e.give);
          addTo(b.hand, e.get, -1);
          addTo(a.hand, e.get);
        }
        s.trades = s.trades.filter((x) => x.id !== e.id);
        break;
      }
      case 'LongestRoadChanged':
        s.longestRoad = { player: e.player, length: e.length };
        break;
      case 'LargestArmyChanged':
        s.largestArmy = { player: e.player, size: e.size };
        break;
      case 'GameWon':
        s.phase = 'finished';
        s.winner = e.player;
        break;
      case 'AdminGrant': {
        const p = P(e.player);
        if (p) addTo(p.hand, e.resources);
        break;
      }
      case 'Chat':
        break;
      default:
        break; // unknown/future event types are ignored on purpose
    }
  });
}

export function replay(events: readonly GameEvent[]): GameState {
  let s = initialState();
  for (const e of events) s = applyEvent(s, e);
  return s;
}
