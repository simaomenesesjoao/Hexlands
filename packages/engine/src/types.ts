export const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'] as const;
export type Resource = (typeof RESOURCES)[number];
export type Resources = Record<Resource, number>;
/** Sparse resource bundle used in events/commands. */
export type Res = Partial<Resources>;

export type PlayerId = string;
export type HexId = string;
export type VertexId = string;
export type EdgeId = string;

export type DevCard = 'knight' | 'victoryPoint' | 'roadBuilding' | 'yearOfPlenty' | 'monopoly';
export type Terrain = Resource | 'desert';
export type PlayerKind = 'human' | 'bot' | 'external';

export interface Tile {
  id: HexId;
  q: number;
  r: number;
  terrain: Terrain;
  number: number | null;
}
export interface Port {
  edge: EdgeId;
  type: Resource | 'any';
}

export type Step = 'roll' | 'discard' | 'robber' | 'steal' | 'roadBuilding' | 'main';
export type Phase = 'lobby' | 'setup' | 'playing' | 'finished';

export interface Settings {
  minPlayers: number;
  maxPlayers: number;
  /** A player holding more than this many cards when a 7 is rolled must discard half. Default 7. */
  discardLimit?: number;
  /** Victory points needed to win. Default 10. */
  victoryPoints?: number;
  /** Board layout id (see `MAPS`). Default 'classic'. */
  map?: string;
  /** Seconds a player gets for their turn; 0 = no limit. Default 60. */
  turnSeconds?: number;
}

export type SettingsPatch = Partial<Pick<Settings, 'discardLimit' | 'victoryPoints' | 'map' | 'turnSeconds'>>;

export interface DevCardInHand {
  card: DevCard;
  /** Turn number on which the card was bought; playable from the next turn on. */
  turn: number;
}

export interface PlayerState {
  id: PlayerId;
  name: string;
  color: string;
  kind: PlayerKind;
  strategy?: string;
  hand: Resources;
  dev: DevCardInHand[];
  knightsPlayed: number;
  /** Pieces remaining in the player's supply. */
  pieces: { road: number; settlement: number; city: number };
}

export interface TurnState {
  player: PlayerId;
  number: number;
  step: Step;
  rolled: boolean;
  devPlayed: boolean;
  discards: Record<PlayerId, number>;
  freeRoads: number;
}

export interface SetupState {
  order: PlayerId[];
  index: number;
  expect: 'settlement' | 'road';
  lastSettlement: VertexId | null;
}

export interface Trade {
  id: number;
  from: PlayerId;
  give: Res;
  get: Res;
  to: PlayerId[] | null;
  responses: Record<PlayerId, boolean>;
}

export interface Building {
  owner: PlayerId;
  kind: 'settlement' | 'city';
}

export interface GameState {
  id: string;
  hostId: PlayerId | null;
  phase: Phase;
  settings: Settings;
  rules: string[];
  players: PlayerState[];
  tiles: Tile[];
  ports: Port[];
  robber: HexId | null;
  buildings: Record<VertexId, Building>;
  roads: Record<EdgeId, PlayerId>;
  bank: Resources;
  devDeck: DevCard[];
  setup: SetupState | null;
  turn: TurnState | null;
  /** Open player-to-player offers (a player may have several at once). */
  trades: Trade[];
  nextTradeId: number;
  longestRoad: { player: PlayerId | null; length: number };
  largestArmy: { player: PlayerId | null; size: number };
  winner: PlayerId | null;
}

// ---------------------------------------------------------------- commands

export type Command =
  | { type: 'JoinGame'; player: PlayerId; name: string; kind: PlayerKind; strategy?: string }
  | { type: 'LeaveGame'; player: PlayerId }
  | { type: 'SetRule'; player: PlayerId; rule: string; enabled: boolean }
  | ({ type: 'SetSettings'; player: PlayerId } & SettingsPatch)
  | { type: 'StartGame'; player: PlayerId }
  | { type: 'BuildRoad'; player: PlayerId; edge: EdgeId }
  | { type: 'BuildSettlement'; player: PlayerId; vertex: VertexId }
  | { type: 'BuildCity'; player: PlayerId; vertex: VertexId }
  | { type: 'RollDice'; player: PlayerId }
  | { type: 'Discard'; player: PlayerId; resources: Res }
  | { type: 'MoveRobber'; player: PlayerId; hex: HexId }
  | { type: 'StealFrom'; player: PlayerId; victim: PlayerId }
  | { type: 'BuyDevCard'; player: PlayerId }
  | { type: 'PlayKnight'; player: PlayerId }
  | { type: 'PlayRoadBuilding'; player: PlayerId }
  | { type: 'PlayYearOfPlenty'; player: PlayerId; resources: [Resource, Resource] }
  | { type: 'PlayMonopoly'; player: PlayerId; resource: Resource }
  | { type: 'BankTrade'; player: PlayerId; give: Resource; get: Resource }
  | { type: 'ProposeTrade'; player: PlayerId; give: Res; get: Res; to?: PlayerId[] }
  | { type: 'RespondTrade'; player: PlayerId; tradeId: number; accept: boolean }
  | { type: 'ConfirmTrade'; player: PlayerId; tradeId: number; with: PlayerId }
  | { type: 'CancelTrade'; player: PlayerId; tradeId: number }
  | { type: 'EndTurn'; player: PlayerId }
  | { type: 'Chat'; player: PlayerId; text: string };

export type CommandType = Command['type'];

/** Commands that cannot be enumerated; the client fills in the parameters. */
export type ParamSpec =
  | { type: 'Discard'; count: number }
  | { type: 'ProposeTrade' };

export interface LegalActions {
  commands: Command[];
  parameterized: ParamSpec[];
}

// ------------------------------------------------------------------ events

export type GameEvent =
  | { type: 'GameCreated'; gameId: string; settings: Settings }
  | ({ type: 'SettingsChanged' } & SettingsPatch)
  | { type: 'PlayerJoined'; player: PlayerId; name: string; color: string; kind: PlayerKind; strategy?: string }
  | { type: 'PlayerLeft'; player: PlayerId }
  | { type: 'PlayerControllerChanged'; player: PlayerId; kind: PlayerKind; strategy?: string }
  | { type: 'RuleToggled'; rule: string; enabled: boolean }
  | { type: 'GameStarted'; tiles: Tile[]; ports: Port[]; robber: HexId; devDeck?: DevCard[]; order: PlayerId[] }
  | { type: 'SetupStepStarted'; player: PlayerId; expect: 'settlement' | 'road'; index: number }
  | { type: 'SetupFinished' }
  | { type: 'TurnStarted'; player: PlayerId; number: number }
  | { type: 'TurnEnded'; player: PlayerId }
  /** The server ran out the player's clock and played for them (no state change). */
  | { type: 'TurnTimedOut'; player: PlayerId }
  | { type: 'StepChanged'; step: Step }
  | { type: 'DiceRolled'; player: PlayerId; d1: number; d2: number }
  | { type: 'ResourcesProduced'; reason: 'roll' | 'setup'; gains: Record<PlayerId, Res>; hexes?: HexId[] }
  | { type: 'DiscardRequired'; pending: Record<PlayerId, number> }
  | { type: 'Discarded'; player: PlayerId; count: number; resources?: Res }
  | { type: 'RobberMoved'; player: PlayerId; hex: HexId }
  | { type: 'ResourceStolen'; from: PlayerId; to: PlayerId; resource?: Resource }
  | { type: 'RoadBuilt'; player: PlayerId; edge: EdgeId; paid: Res }
  | { type: 'SettlementBuilt'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'CityBuilt'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'DevCardBought'; player: PlayerId; card?: DevCard; paid: Res }
  | { type: 'KnightPlayed'; player: PlayerId }
  | { type: 'RoadBuildingPlayed'; player: PlayerId; roads: number }
  | { type: 'YearOfPlentyPlayed'; player: PlayerId; resources: Res }
  | { type: 'MonopolyPlayed'; player: PlayerId; resource: Resource; taken: Record<PlayerId, number> }
  | { type: 'BankTraded'; player: PlayerId; give: Res; get: Res }
  | { type: 'TradeProposed'; id: number; from: PlayerId; give: Res; get: Res; to: PlayerId[] | null }
  | { type: 'TradeResponded'; id: number; player: PlayerId; accept: boolean }
  | { type: 'TradeCancelled'; id: number }
  | { type: 'TradeCompleted'; id: number; from: PlayerId; with: PlayerId; give: Res; get: Res }
  | { type: 'LongestRoadChanged'; player: PlayerId | null; length: number }
  | { type: 'LargestArmyChanged'; player: PlayerId | null; size: number }
  | { type: 'GameWon'; player: PlayerId; points: number }
  | { type: 'Chat'; player: PlayerId; text: string }
  | { type: 'AdminGrant'; player: PlayerId; resources: Res };

/** Event as stored in the log. */
export type LoggedEvent = GameEvent & { seq: number; ts: number; v: number };

export const EVENT_SCHEMA_VERSION = 1;
