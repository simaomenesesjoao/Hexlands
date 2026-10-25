import { total } from './resources.ts';
import { DEFAULT_MAP } from './board.ts';
import { DEFAULT_VICTORY_POINTS, turnSecondsOf, bankRatio, discardLimitOf, longestRoadLength, vpToWin, publicVictoryPoints, totalVictoryPoints } from './rules.ts';
import type {
  Building,
  DevCardInHand,
  EdgeId,
  GameEvent,
  GameState,
  Phase,
  PlayerId,
  PlayerKind,
  Port,
  Resource,
  Resources,
  Step,
  Tile,
  Trade,
  VertexId,
} from './types.ts';

export interface PublicPlayer {
  id: PlayerId;
  name: string;
  color: string;
  kind: PlayerKind;
  strategy?: string;
  handCount: number;
  devCount: number;
  knightsPlayed: number;
  /** Length of this player's longest continuous road (public: it is on the board). */
  roadLength: number;
  pieces: { road: number; settlement: number; city: number };
  /** Victory points visible to everyone (hidden VP cards are revealed once the game ends). */
  points: number;
}

export interface PlayerView {
  gameId: string;
  phase: Phase;
  rules: string[];
  /** Lobby settings (with defaults filled in) and the points actually needed to win. */
  settings: { discardLimit: number; victoryPoints: number; map: string; vpToWin: number; turnSeconds: number };
  hostId: PlayerId | null;
  me: PlayerId;
  players: PublicPlayer[];
  tiles: Tile[];
  ports: Port[];
  robber: string | null;
  buildings: Record<VertexId, Building>;
  roads: Record<EdgeId, PlayerId>;
  bank: Resources;
  devDeckCount: number;
  setup: { currentPlayer: PlayerId; expect: 'settlement' | 'road'; round: 1 | 2 } | null;
  turn: {
    player: PlayerId;
    number: number;
    step: Step;
    rolled: boolean;
    devPlayed: boolean;
    discards: Record<PlayerId, number>;
    freeRoads: number;
  } | null;
  trades: Trade[];
  longestRoad: { player: PlayerId | null; length: number };
  largestArmy: { player: PlayerId | null; size: number };
  winner: PlayerId | null;
  myHand: Resources;
  myDev: DevCardInHand[];
  myPoints: number;
  /** Cards of each type I must give the bank for one card (4, 3 or 2 depending on my ports). */
  myRatios: Record<Resource, number>;
}

export function viewFor(s: GameState, viewer: PlayerId): PlayerView {
  const mine = s.players.find((p) => p.id === viewer);
  const finished = s.phase === 'finished';
  return {
    gameId: s.id,
    phase: s.phase,
    rules: s.rules,
    settings: { discardLimit: discardLimitOf(s), victoryPoints: s.settings.victoryPoints ?? DEFAULT_VICTORY_POINTS, map: s.settings.map ?? DEFAULT_MAP, vpToWin: vpToWin(s), turnSeconds: turnSecondsOf(s) },
    hostId: s.hostId,
    me: viewer,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      kind: p.kind,
      strategy: p.strategy,
      handCount: total(p.hand),
      devCount: p.dev.length,
      knightsPlayed: p.knightsPlayed,
      roadLength: longestRoadLength(s, p.id),
      pieces: p.pieces,
      points: finished ? totalVictoryPoints(s, p.id) : publicVictoryPoints(s, p.id),
    })),
    tiles: s.tiles,
    ports: s.ports,
    robber: s.robber,
    buildings: s.buildings,
    roads: s.roads,
    bank: s.bank,
    devDeckCount: s.devDeck.length,
    setup: s.setup
      ? {
          currentPlayer: s.setup.order[s.setup.index],
          expect: s.setup.expect,
          round: s.setup.index < s.setup.order.length / 2 ? 1 : 2,
        }
      : null,
    turn: s.turn,
    trades: s.trades,
    longestRoad: s.longestRoad,
    largestArmy: s.largestArmy,
    winner: s.winner,
    myHand: mine ? mine.hand : { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 },
    myDev: mine ? mine.dev : [],
    myPoints: mine ? totalVictoryPoints(s, mine.id) : 0,
    myRatios: {
      wood: mine && s.tiles.length ? bankRatio(s, viewer, 'wood') : 4,
      brick: mine && s.tiles.length ? bankRatio(s, viewer, 'brick') : 4,
      sheep: mine && s.tiles.length ? bankRatio(s, viewer, 'sheep') : 4,
      wheat: mine && s.tiles.length ? bankRatio(s, viewer, 'wheat') : 4,
      ore: mine && s.tiles.length ? bankRatio(s, viewer, 'ore') : 4,
    },
  };
}

/** Remove information `viewer` must not see from an event. */
export function redactEvent(e: GameEvent, viewer: PlayerId): GameEvent {
  switch (e.type) {
    case 'GameStarted': {
      const { devDeck: _devDeck, ...rest } = e;
      return rest;
    }
    case 'DevCardBought':
      if (e.player === viewer) return e;
      return { type: 'DevCardBought', player: e.player, paid: e.paid };
    case 'ResourceStolen':
      if (e.from === viewer || e.to === viewer) return e;
      return { type: 'ResourceStolen', from: e.from, to: e.to };
    case 'Discarded':
      if (e.player === viewer) return e;
      return { type: 'Discarded', player: e.player, count: e.count };
    default:
      return e;
  }
}

