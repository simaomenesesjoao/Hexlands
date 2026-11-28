import { total, zero } from './resources.ts';
import { DEFAULT_MAP } from './board.ts';
import { BARBARIAN_STEPS, victoryPointsOf, turnSecondsOf, bankRatio, discardLimitOf, longestRoadLength, vpToWin, publicVictoryPoints, totalVictoryPoints, activeStrength, cityCount, knightsOf, knightsOfPlayer, shipsOf, wallsOf } from './rules.ts';
import {
  CARDS,
  TRACKS,
  type Building,
  type Card,
  type DevCardInHand,
  type Expansion,
  type Knight,
  type ProgressInHand,
  type Track,
  type TurnState,
  type ProgressCard,

  type EdgeId,
  type GameEvent,
  type GameState,
  type Phase,
  type PlayerId,
  type PlayerKind,
  type Port,
  type Resource,
  type Resources,
  type Step,
  type Tile,
  type Trade,
  type VertexId,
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
  pieces: { road: number; settlement: number; city: number; ship: number; wall: number };
  /** Victory points visible to everyone (hidden VP cards are revealed once the game ends). */
  points: number;
  /** Seafarers: ships left to build. Cities & Knights: improvement levels, progress cards held, strength of active knights. */
  ships: number;
  improvements: Record<Track, number>;
  progressCount: number;
  knightStrength: number;
  knightCount: number;
}

export interface PlayerView {
  gameId: string;
  phase: Phase;
  rules: string[];
  /** Lobby settings (with defaults filled in) and the points actually needed to win. */
  settings: { discardLimit: number; victoryPoints: number; map: string; vpToWin: number; turnSeconds: number; expansions: Expansion[] };
  hostId: PlayerId | null;
  me: PlayerId;
  players: PublicPlayer[];
  /** Fogged hexes show terrain `fog` and no number: the truth stays on the server until they are discovered. */
  tiles: Tile[];
  ports: Port[];
  robber: string | null;
  buildings: Record<VertexId, Building>;
  roads: Record<EdgeId, PlayerId>;
  bank: Resources;
  devDeckCount: number;
  setup: { currentPlayer: PlayerId; expect: 'settlement' | 'road'; round: 1 | 2 } | null;
  turn: TurnState | null;
  trades: Trade[];
  longestRoad: { player: PlayerId | null; length: number };
  largestArmy: { player: PlayerId | null; size: number };
  winner: PlayerId | null;
  myHand: Resources;
  myDev: DevCardInHand[];
  myPoints: number;
  /** Cards of each type I must give the bank for one card (4, 3 or 2 depending on my ports). */
  myRatios: Record<Card, number>;
  /** Seafarers. */
  ships: Record<EdgeId, PlayerId>;
  pirate: string | null;
  /** Cities & Knights. */
  knights: Record<VertexId, Knight>;
  walls: Record<VertexId, true>;
  barbarians: { pos: number; attacks: number; steps: number; cities: number; defence: number };
  metropolis: Record<Track, { player: PlayerId; vertex: VertexId } | null>;
  myProgress: ProgressInHand[];
  progressDecks: Record<Track, number>;
  merchant: { hex: string; player: PlayerId } | null;
  /** The Treasure Islands: where undiscovered treasure tokens lie (what they are worth is hidden), and how many are left in the stack. */
  treasures: Record<VertexId, true>;
  treasureSupply: number;
}

/** What a client may know of a tile: undiscovered ones are only a patch of fog. */
export const maskTile = (t: Tile): Tile => (t.hidden ? { id: t.id, q: t.q, r: t.r, terrain: 'fog', number: null, hidden: true } : t);

export function viewFor(s: GameState, viewer: PlayerId): PlayerView {
  const mine = s.players.find((p) => p.id === viewer);
  const finished = s.phase === 'finished';
  return {
    gameId: s.id,
    phase: s.phase,
    rules: s.rules,
    settings: { discardLimit: discardLimitOf(s), victoryPoints: victoryPointsOf(s), map: s.settings.map ?? DEFAULT_MAP, vpToWin: vpToWin(s), turnSeconds: turnSecondsOf(s), expansions: s.settings.expansions ?? [] },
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
      ships: p.pieces.ship,
      improvements: p.improvements ?? { trade: 0, politics: 0, science: 0 },
      progressCount: p.progress?.length ?? 0,
      knightStrength: activeStrength(s, p.id),
      knightCount: knightsOfPlayer(s, p.id).length,
    })),
    tiles: s.tiles.map(maskTile),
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
    myHand: mine ? mine.hand : zero(),
    myDev: mine ? mine.dev : [],
    myPoints: mine ? totalVictoryPoints(s, mine.id) : 0,
    myRatios: Object.fromEntries(CARDS.map((c) => [c, mine && s.tiles.length ? bankRatio(s, viewer, c) : 4])) as Record<Card, number>,
    ships: shipsOf(s),
    pirate: s.pirate ?? null,
    knights: knightsOf(s),
    walls: wallsOf(s),
    barbarians: {
      pos: s.barbarians?.pos ?? 0,
      attacks: s.barbarians?.attacks ?? 0,
      steps: BARBARIAN_STEPS,
      cities: cityCount(s),
      defence: s.players.reduce((a, p) => a + activeStrength(s, p.id), 0),
    },
    metropolis: s.metropolis ?? { trade: null, politics: null, science: null },
    myProgress: mine?.progress ?? [],
    progressDecks: Object.fromEntries(TRACKS.map((t) => [t, s.progressDecks?.[t]?.length ?? 0])) as Record<Track, number>,
    merchant: s.merchant ?? null,
    treasures: Object.fromEntries(Object.keys(s.treasures ?? {}).map((v) => [v, true as const])),
    treasureSupply: s.treasureSupply?.length ?? 0,
  };
}

/** Remove information `viewer` must not see from an event. */
export function redactEvent(e: GameEvent, viewer: PlayerId): GameEvent {
  switch (e.type) {
    case 'GameStarted': {
      const { devDeck: _devDeck, progressDecks: _decks, treasures: _t, treasureSupply: _ts, ...rest } = e;
      return { ...rest, tiles: rest.tiles.map(maskTile) };
    }
    case 'DevCardBought':
      if (e.player === viewer) return e;
      return { type: 'DevCardBought', player: e.player, paid: e.paid };
    case 'ResourceStolen':
      if (e.from === viewer || e.to === viewer) return e;
      return { type: 'ResourceStolen', from: e.from, to: e.to };
    case 'ProgressDrawn':
      // everyone sees that a card was drawn, only the owner sees which (point cards are shown at once)
      if (e.player === viewer || e.card === 'printer' || e.card === 'constitution') return e;
      return { type: 'ProgressDrawn', player: e.player, track: e.track };
    case 'ProgressMoved':
      if (e.from === viewer || e.to === viewer) return e;
      return { type: 'ProgressMoved', from: e.from, to: e.to };
    case 'CardsTaken':
      if (e.from === viewer || e.to === viewer) return e;
      return { type: 'CardsTaken', from: e.from, to: e.to, count: e.count };
    case 'Discarded':
      if (e.player === viewer) return e;
      return { type: 'Discarded', player: e.player, count: e.count };
    default:
      return e;
  }
}

