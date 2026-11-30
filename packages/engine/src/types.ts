export const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'] as const;
export type Resource = (typeof RESOURCES)[number];
/** Cities & Knights: cities on forest, pasture and mountains also yield these. */
export const COMMODITIES = ['cloth', 'coin', 'paper'] as const;
export type Commodity = (typeof COMMODITIES)[number];
/** Everything a hand can hold. */
export const CARDS = [...RESOURCES, ...COMMODITIES] as const;
export type Card = Resource | Commodity;
export type Resources = Record<Card, number>;
/** Sparse card bundle used in events/commands. */
export type Res = Partial<Resources>;

export type PlayerId = string;
export type HexId = string;
export type VertexId = string;
export type EdgeId = string;

export type DevCard = 'knight' | 'victoryPoint' | 'roadBuilding' | 'yearOfPlenty' | 'monopoly';
/** `sea` and `gold` only appear on Seafarers maps (gold pays out any resource of the owner's choice). */
export type Terrain = Resource | 'desert' | 'sea' | 'gold' | 'fog';

export const EXPANSIONS = ['seafarers', 'citiesKnights'] as const;
export type Expansion = (typeof EXPANSIONS)[number];

/** City improvement tracks: each is paid with one commodity. */
export const TRACKS = ['trade', 'politics', 'science'] as const;
export type Track = (typeof TRACKS)[number];
export const TRACK_COMMODITY: Record<Track, Commodity> = { trade: 'cloth', politics: 'coin', science: 'paper' };

export type KnightLevel = 1 | 2 | 3;
export interface Knight {
  owner: PlayerId;
  level: KnightLevel;
  active: boolean;
}

export type ProgressCard =
  // science
  | 'alchemist' | 'crane' | 'mining' | 'irrigation' | 'printer' | 'inventor' | 'engineer' | 'medicine' | 'smith' | 'buildRoads'
  // politics
  | 'bishop' | 'diplomat' | 'warlord' | 'wedding' | 'intrigue' | 'saboteur' | 'spy' | 'deserter' | 'constitution'
  // trade
  | 'merchant' | 'commercialHarbor' | 'merchantFleet' | 'masterMerchant' | 'tradeMonopoly' | 'resourceMonopoly';

/** Treasure tokens of The Treasure Islands. */
export type TreasureKind = 'any1' | 'basic1' | 'any2' | 'build' | 'dev';
/** Faces of the Cities & Knights event die: a barbarian ship, or a gate of one track. */
export type EventDie = 'ship' | Track;

export type PlayerKind = 'human' | 'bot' | 'external';

export interface Tile {
  id: HexId;
  q: number;
  r: number;
  terrain: Terrain;
  number: number | null;
  /** Seafarers (fog): not yet discovered. `terrain` and `number` hold the truth; clients only ever see `fog`. */
  hidden?: boolean;
  /** Seafarers: initial settlements must touch a start tile (when any exist). */
  start?: boolean;
}
export interface Port {
  edge: EdgeId;
  type: Resource | 'any';
}

export type Step = 'roll' | 'discard' | 'gold' | 'choice' | 'robber' | 'steal' | 'roadBuilding' | 'main';

/** Something a player must decide before play goes on (Cities & Knights displacements, losses, card choices; treasure picks). */
export type Pending =
  | { kind: 'place'; player: PlayerId; level: KnightLevel; active: boolean; /** Treason: any strength up to `level` may be set down */ orLower?: boolean }
  | { kind: 'giveKnight'; player: PlayerId; to: PlayerId }
  | { kind: 'loseCity'; player: PlayerId }
  | { kind: 'progressPick'; player: PlayerId }
  | { kind: 'progressOverflow'; player: PlayerId }
  | { kind: 'giveCards'; player: PlayerId; to: PlayerId; count: number; commodityOnly?: boolean; offered?: Resource }
  | { kind: 'spy'; player: PlayerId; victim: PlayerId }
  | { kind: 'metropolis'; player: PlayerId; track: Track }
  | { kind: 'pick'; player: PlayerId; count: number; allowed: Resource[] };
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
  /** Expansions in play (default none). */
  expansions?: Expansion[];
}

export type SettingsPatch = Partial<Pick<Settings, 'discardLimit' | 'victoryPoints' | 'map' | 'turnSeconds' | 'expansions'>>;

export interface DevCardInHand {
  card: DevCard;
  /** Turn number on which the card was bought; playable from the next turn on. */
  turn: number;
}

export interface ProgressInHand {
  card: ProgressCard;
  /** Turn number on which it was drawn. */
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
  pieces: { road: number; settlement: number; city: number; ship: number; wall: number };
  /** Seafarers: ids of the islands this player has settled (the first ones are their home). */
  islands: string[];
  /** Victory points from island bonuses, Defender of Catan, and revealed progress cards. */
  bonusVp: number;
  /** Cities & Knights: improvement level (0-5) on each track. */
  improvements: Record<Track, number>;
  progress: ProgressInHand[];
}

export interface TurnState {
  player: PlayerId;
  number: number;
  step: Step;
  rolled: boolean;
  devPlayed: boolean;
  discards: Record<PlayerId, number>;
  freeRoads: number;
  /** Free pieces to place must be of this kind (Diplomat puts back what it removed). */
  freeKind?: 'road' | 'ship';
  /** Seafarers: players still owed a free resource of their choice, and how many. */
  gold?: Record<PlayerId, number>;
  /** Decisions waiting (the first is the active one) and the step to go back to once they are all made. */
  pending?: Pending[];
  after?: Step;
  /** A roll whose resolution is waiting for the pending decisions (barbarians come first). */
  rollPending?: number;
  /** Alchemist: dice chosen before the roll. */
  fixedDice?: [number, number];
  /** Knights that already did their one action this turn (by the vertex they stand on). */
  knightsUsed?: VertexId[];
  /** Knights activated this turn (by the vertex they stand on): they cannot take an action until the next turn. */
  knightsFresh?: VertexId[];
  /** Knights promoted this turn (by vertex): a knight is promoted at most once per turn. */
  knightsPromoted?: VertexId[];
  /** Which piece a knight chased away and must now move (Cities & Knights with Seafarers). */
  chase?: 'robber' | 'pirate';
  /** Hex (land or sea) the last robber/pirate move landed on: whose cards may be stolen. */
  stealHex?: HexId;
  /** Where the turn goes once the discards are done (default: the robber step). */
  afterDiscard?: Step;
  shipMoved?: boolean;
  /** Ships built this turn cannot be moved this turn. */
  shipsBuilt?: EdgeId[];
  /** Cities & Knights flags from progress cards. */
  cityDiscount?: boolean;
  improveDiscount?: boolean;
  freePromotions?: number;
  freeWall?: boolean;
  bishop?: boolean;
  fleet?: Card | null;
  event?: EventDie;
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
  /**
   * Cities & Knights: a city the barbarians pillaged when its owner had no settlement left in supply.
   * The city piece lies on its side and counts as a settlement; it must be rebuilt before any other
   * settlement becomes a city (and rebuilding it uses no new piece).
   */
  fallen?: true;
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
  /** Seafarers: ships (edges on the water). */
  ships: Record<EdgeId, PlayerId>;
  pirate: HexId | null;
  /** Cities & Knights. */
  knights: Record<VertexId, Knight>;
  walls: Record<VertexId, true>;
  barbarians: { pos: number; attacks: number };
  /** Cities & Knights: the merchant piece (worth a point to its holder, who trades that hex's resource 2:1). */
  merchant: { hex: HexId; player: PlayerId } | null;
  /** The Treasure Islands: tokens on intersections (`hidden` to clients' eyes: only their positions show) and the face-down stack. */
  treasures: Record<VertexId, TreasureKind>;
  treasureSupply: TreasureKind[];
  metropolis: Record<Track, { player: PlayerId; vertex: VertexId } | null>;
  progressDecks: Record<Track, ProgressCard[]>;
  /** Balanced dice rule: the dice outcomes (0-35, d1*6+d2) not yet rolled in the current round of 36. */
  diceBag?: number[];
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
  | { type: 'BuildShip'; player: PlayerId; edge: EdgeId }
  | { type: 'MoveShip'; player: PlayerId; from: EdgeId; to: EdgeId }
  | { type: 'ChooseGold'; player: PlayerId; resources: Res }
  | { type: 'PlaceKnight'; player: PlayerId; vertex: VertexId; level?: KnightLevel }
  | { type: 'GiveKnight'; player: PlayerId; vertex: VertexId }
  | { type: 'LoseCity'; player: PlayerId; vertex: VertexId }
  | { type: 'PickProgressDeck'; player: PlayerId; track: Track }
  | { type: 'DiscardProgress'; player: PlayerId; card: ProgressCard }
  | { type: 'GiveCards'; player: PlayerId; cards: Res }
  | { type: 'TakeProgress'; player: PlayerId; card: ProgressCard }
  | { type: 'ChooseMetropolis'; player: PlayerId; vertex: VertexId }
  | { type: 'HireKnight'; player: PlayerId; vertex: VertexId }
  | { type: 'ActivateKnight'; player: PlayerId; vertex: VertexId }
  | { type: 'PromoteKnight'; player: PlayerId; vertex: VertexId }
  | { type: 'MoveKnight'; player: PlayerId; from: VertexId; to: VertexId }
  | { type: 'ChaseRobber'; player: PlayerId; vertex: VertexId; pirate?: boolean }
  | { type: 'BuildWall'; player: PlayerId; vertex: VertexId }
  | { type: 'Improve'; player: PlayerId; track: Track }
  | {
      type: 'PlayProgress';
      player: PlayerId;
      card: ProgressCard;
      resource?: Card;
      victim?: PlayerId;
      /** masterMerchant: the two cards taken */
      cards?: Res;
      /** inventor: the two hexes; merchant: [hex] */
      hexes?: HexId[];
      /** diplomat: an edge; engineer: a city */
      edge?: EdgeId;
      vertex?: VertexId;
      /** alchemist: the two dice */
      dice?: [number, number];
    }
  | { type: 'BuyDevCard'; player: PlayerId }
  | { type: 'PlayKnight'; player: PlayerId }
  | { type: 'PlayRoadBuilding'; player: PlayerId }
  | { type: 'PlayYearOfPlenty'; player: PlayerId; resources: [Resource, Resource] }
  | { type: 'PlayMonopoly'; player: PlayerId; resource: Resource }
  | { type: 'BankTrade'; player: PlayerId; give: Card; get: Card }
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
  | { type: 'ChooseGold'; count: number; allowed?: Resource[] }
  | { type: 'Inventor'; hexes: HexId[] }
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
  | {
      type: 'GameStarted';
      tiles: Tile[];
      ports: Port[];
      robber: HexId;
      pirate?: HexId | null;
      treasures?: Record<VertexId, TreasureKind>;
      treasureSupply?: TreasureKind[];
      devDeck?: DevCard[];
      progressDecks?: Record<Track, ProgressCard[]>;
      order: PlayerId[];
    }
  | { type: 'SetupStepStarted'; player: PlayerId; expect: 'settlement' | 'road'; index: number }
  | { type: 'SetupFinished' }
  | { type: 'TurnStarted'; player: PlayerId; number: number }
  | { type: 'TurnEnded'; player: PlayerId }
  /** The server ran out the player's clock and played for them (no state change). */
  | { type: 'TurnTimedOut'; player: PlayerId }
  | { type: 'StepChanged'; step: Step }
  | { type: 'DiceRolled'; player: PlayerId; d1: number; d2: number; event?: EventDie }
  | { type: 'ResourcesProduced'; reason: 'roll' | 'setup'; gains: Record<PlayerId, Res>; hexes?: HexId[] }
  | { type: 'DiscardRequired'; pending: Record<PlayerId, number>; then?: Step }
  | { type: 'GoldRequired'; pending: Record<PlayerId, number>; then?: Step }
  /** Cards from the bank to a player (gold, treasure, aqueduct, progress cards). */
  | { type: 'CardsGained'; player: PlayerId; gains: Res; reason: 'gold' | 'aqueduct' | 'irrigation' | 'mining' | 'discovery' | 'treasure' }
  /** A fogged hex was uncovered by a ship or road (the truth is public from now on). */
  | { type: 'HexDiscovered'; player: PlayerId; hex: HexId; terrain: Terrain; number: number | null }
  /** A treasure token was claimed (from the board at `vertex`, or drawn from the stack when `vertex` is absent). */
  | { type: 'TreasureTaken'; player: PlayerId; kind: TreasureKind; vertex?: VertexId }
  | { type: 'FreeBuilds'; player: PlayerId; count: number; kind?: 'road' | 'ship' }
  | { type: 'PendingAdded'; pending: Pending[]; then?: Step; roll?: number }
  | { type: 'PendingResolved' }
  /** Cards moving between two players (monopolies, wedding, master merchant). */
  | { type: 'CardsTaken'; from: PlayerId; to: PlayerId; cards?: Res; count: number }
  | { type: 'PirateMoved'; player: PlayerId; hex: HexId }
  | { type: 'ShipBuilt'; player: PlayerId; edge: EdgeId; paid: Res }
  | { type: 'ShipMoved'; player: PlayerId; from: EdgeId; to: EdgeId }
  | { type: 'RoadRemoved'; player: PlayerId; edge: EdgeId; ship: boolean }
  | { type: 'NumbersSwapped'; player: PlayerId; a: HexId; b: HexId }
  | { type: 'MerchantPlaced'; player: PlayerId; hex: HexId }
  | { type: 'KnightPlaced'; player: PlayerId; vertex: VertexId; level: KnightLevel; active: boolean }
  | { type: 'KnightRemoved'; owner: PlayerId; vertex: VertexId }
  | { type: 'CityLost'; player: PlayerId; vertex: VertexId }
  | { type: 'ProgressMoved'; from: PlayerId; to: PlayerId; card?: ProgressCard }
  | { type: 'ProgressDiscarded'; player: PlayerId; card: ProgressCard }
  | { type: 'KnightHired'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'KnightActivated'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'KnightPromoted'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'KnightMoved'; player: PlayerId; from: VertexId; to: VertexId }
  /** A knight pushed off its vertex by a stronger one; its owner then places it again (a `place` decision) or loses it. */
  | { type: 'KnightDisplaced'; owner: PlayerId; from: VertexId; level: KnightLevel; active: boolean }
  | { type: 'RobberChased'; player: PlayerId; vertex: VertexId; piece?: 'robber' | 'pirate' }
  | { type: 'WallBuilt'; player: PlayerId; vertex: VertexId; paid: Res }
  | { type: 'Improved'; player: PlayerId; track: Track; level: number; paid: Res }
  | { type: 'MetropolisChanged'; track: Track; player: PlayerId; vertex: VertexId }
  | { type: 'BarbarianAdvanced'; pos: number }
  | {
      type: 'BarbarianAttack';
      strength: number;
      defence: number;
      won: boolean;
      /** Players awarded a Defender of Catan point (when the barbarians are beaten and one player's knights led alone). */
      defenders: PlayerId[];
      /** Players who must give up a city (each chooses which; see `CityLost`). */
      pillaged: PlayerId[];
    }
  | { type: 'ProgressDrawn'; player: PlayerId; track: Track; card?: ProgressCard }
  | { type: 'ProgressPlayed'; player: PlayerId; card: ProgressCard; resource?: Card; roads?: number; dice?: [number, number] }
  | { type: 'Discarded'; player: PlayerId; count: number; resources?: Res }
  | { type: 'RobberMoved'; player: PlayerId; hex: HexId }
  | { type: 'ResourceStolen'; from: PlayerId; to: PlayerId; resource?: Card }
  | { type: 'RoadBuilt'; player: PlayerId; edge: EdgeId; paid: Res }
  | { type: 'SettlementBuilt'; player: PlayerId; vertex: VertexId; paid: Res; /** Seafarers: first settlement on a new island */ bonus?: boolean }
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
