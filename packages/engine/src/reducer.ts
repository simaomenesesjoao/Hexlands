import { produce, setAutoFreeze } from 'immer';
import { addTo, fill, zero } from './resources.ts';
import type { DevCard, GameEvent, GameState, PlayerState, Res } from './types.ts';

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
    bank: fill(19),
    devDeck: [],
    setup: null,
    turn: null,
    trades: [],
    nextTradeId: 1,
    longestRoad: { player: null, length: 0 },
    largestArmy: { player: null, size: 0 },
    winner: null,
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
    pieces: { road: 15, settlement: 5, city: 4 },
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
        if (s.turn) s.turn.step = e.step;
        break;
      case 'DiceRolled':
        if (s.turn) s.turn.rolled = true;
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
          s.turn.step = 'discard';
        }
        break;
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
        if (p) p.pieces.settlement -= 1;
        pay(s, e.player, e.paid);
        if (s.phase === 'setup' && s.setup) s.setup.lastSettlement = e.vertex;
        break;
      }
      case 'CityBuilt': {
        const p = P(e.player);
        s.buildings[e.vertex] = { owner: e.player, kind: 'city' };
        if (p) {
          p.pieces.city -= 1;
          p.pieces.settlement += 1;
        }
        pay(s, e.player, e.paid);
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
