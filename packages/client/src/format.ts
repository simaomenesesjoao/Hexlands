import type { Card, GameEvent, ProgressCard, Res, Resource, Track } from '@hexlands/engine';

export const RES_ICON: Record<Card, string> = { wood: '🌲', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '⛰️', cloth: '🧵', coin: '🪙', paper: '📜' };
export const RES_NAME: Record<Card, string> = { wood: 'Wood', brick: 'Brick', sheep: 'Sheep', wheat: 'Wheat', ore: 'Ore', cloth: 'Cloth', coin: 'Coin', paper: 'Paper' };
/** Every card type in hand order; resources only unless Cities & Knights is on. */
export const CARD_ORDER: Card[] = ['wood', 'brick', 'sheep', 'wheat', 'ore', 'cloth', 'coin', 'paper'];
export const cardOrder = (ck: boolean): Card[] => (ck ? CARD_ORDER : CARD_ORDER.slice(0, 5));

export const TRACK_INFO: Record<Track, { name: string; color: string; card: Card; icon: string; perk: string }> = {
  trade: { name: 'Trade', color: '#e6b422', card: 'cloth', icon: '🏪', perk: 'Level 3: trade house — commodities trade 2:1 with the bank' },
  politics: { name: 'Politics', color: '#3d7be0', card: 'coin', icon: '🏛️', perk: 'Level 3: fortress — knights can be promoted to mighty' },
  science: { name: 'Science', color: '#3aa655', card: 'paper', icon: '🔬', perk: 'Level 3: aqueduct — a free resource when the dice give you nothing' },
};
export const PROGRESS_INFO: Record<ProgressCard, { name: string; icon: string; track: Track; help: string }> = {
  alchemist: { name: 'Alchemy', icon: '⚗️', track: 'science', help: 'Before you roll, choose the result of both dice (the event die is still rolled)' },
  crane: { name: 'Crane', icon: '🏗️', track: 'science', help: 'Your next city improvement this turn costs 1 less commodity' },
  mining: { name: 'Mining', icon: '⛏️', track: 'science', help: 'Take 2 ore for each Mountains hex next to your settlements and cities' },
  irrigation: { name: 'Irrigation', icon: '💧', track: 'science', help: 'Take 2 wheat for each Fields hex next to your settlements and cities' },
  printer: { name: 'Printing', icon: '🖨️', track: 'science', help: '1 victory point (counted at once)' },
  inventor: { name: 'Invention', icon: '💡', track: 'science', help: 'Swap two number tokens (never a 2, 12, 6 or 8)' },
  engineer: { name: 'Engineering', icon: '🧱', track: 'science', help: 'Build a city wall for free' },
  medicine: { name: 'Medicine', icon: '💊', track: 'science', help: 'Your next city this turn costs only 2 ore and 1 wheat' },
  smith: { name: 'Smithing', icon: '⚒️', track: 'science', help: 'Promote up to 2 knights by one level for free this turn' },
  buildRoads: { name: 'Road Building', icon: '🛣️', track: 'science', help: 'Build 2 roads (or ships) for free' },
  bishop: { name: 'Taxation', icon: '⛪', track: 'politics', help: 'Move the robber and take a card from every player next to it (once the robber is awake)' },
  diplomat: { name: 'Diplomacy', icon: '🕊️', track: 'politics', help: 'Remove any open road or ship; if it is yours you may lay it again at once' },
  warlord: { name: 'Encouragement', icon: '🚩', track: 'politics', help: 'Activate all your knights for free' },
  wedding: { name: 'Wedding', icon: '💍', track: 'politics', help: 'Each player with more points than you gives you 2 cards of their choice' },
  intrigue: { name: 'Intrigue', icon: '🗡️', track: 'politics', help: 'Push an enemy knight off a spot that one of your roads or ships reaches' },
  saboteur: { name: 'Sabotage', icon: '💣', track: 'politics', help: 'Every player with as many or more points than you discards half their cards' },
  spy: { name: 'Espionage', icon: '🕵️', track: 'politics', help: 'Look at a player’s progress cards and take one' },
  deserter: { name: 'Treason', icon: '🏳️', track: 'politics', help: 'A player removes a knight of their choice; you set one of the same strength (or lower) and status on your roads' },
  constitution: { name: 'Constitution', icon: '📜', track: 'politics', help: '1 victory point (counted at once)' },
  merchant: { name: 'Merchant', icon: '🧳', track: 'trade', help: 'Place the merchant on a hex you have a settlement or city on: its resource trades 2:1 and the piece is worth a point, until another Merchant is played' },
  commercialHarbor: { name: 'Commercial Harbor', icon: '⚓', track: 'trade', help: 'Offer a resource to every player: each who has a commodity must swap one of their choice for it' },
  merchantFleet: { name: 'Merchant Fleet', icon: '⛵', track: 'trade', help: 'Name a resource or commodity: trade it 2:1 with the bank as often as you like this turn' },
  masterMerchant: { name: 'Guild Dues', icon: '🤝', track: 'trade', help: 'Look at a player with more points than you and take 2 cards of your choice' },
  tradeMonopoly: { name: 'Trade Monopoly', icon: '🏦', track: 'trade', help: 'Name a commodity: every other player gives you 1 of it' },
  resourceMonopoly: { name: 'Resource Monopoly', icon: '💰', track: 'trade', help: 'Name a resource: every other player gives you 2 of it (or 1 if they only have 1)' },
};
export const KNIGHT_NAME = ['', 'Basic knight', 'Strong knight', 'Mighty knight'];
/** Time left as m:ss (never negative). */
export const fmtLeft = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const RESOURCE_ORDER: Resource[] = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
export const DEV_NAME: Record<string, string> = {
  knight: 'Knight',
  victoryPoint: 'Victory point',
  roadBuilding: 'Road building',
  yearOfPlenty: 'Year of plenty',
  monopoly: 'Monopoly',
};
export const DEV_ICON: Record<string, string> = {
  knight: '⚔️',
  victoryPoint: '🏆',
  roadBuilding: '🛣️',
  yearOfPlenty: '🎁',
  monopoly: '💰',
};
export const DEV_HELP: Record<string, string> = {
  knight: 'Move the robber and steal a card',
  victoryPoint: 'Worth 1 point (counted automatically)',
  roadBuilding: 'Build 2 roads for free',
  yearOfPlenty: 'Take any 2 resources from the bank',
  monopoly: 'Take all of one resource from everyone',
};

export const COLOR_HEX: Record<string, string> = {
  red: '#d9372b',
  blue: '#2f74d6',
  orange: '#ee8a1c',
  white: '#f4f1e8',
  green: '#2f9e55',
  brown: '#8b5a2b',
  gray: '#888',
};

export function bundleText(r: Res): string {
  const parts = CARD_ORDER.filter((k) => r[k]).map((k) => `${r[k]} ${RES_ICON[k]}`);
  return parts.length ? parts.join(' ') : 'nothing';
}

/** One human-readable line per interesting event; null for bookkeeping events. */
export function describeEvent(e: GameEvent, name: (id: string) => string): string | null {
  switch (e.type) {
    case 'PlayerJoined':
      return `${e.name} joined`;
    case 'PlayerLeft':
      return `${name(e.player)} left`;
    case 'RuleToggled':
      return `Rule “${e.rule}” ${e.enabled ? 'enabled' : 'disabled'}`;
    case 'GameStarted':
      return 'The game begins!';
    case 'SetupFinished':
      return 'Setup complete';
    case 'TurnTimedOut':
      return `⏱ ${name(e.player)} ran out of time; the server played for them`;
    case 'TurnStarted':
      return `— ${name(e.player)}’s turn —`;
    case 'DiceRolled':
      return `${name(e.player)} rolled ${e.d1 + e.d2} (${e.d1}+${e.d2})`;
    case 'ResourcesProduced': {
      const lines = Object.entries(e.gains)
        .filter(([, g]) => Object.values(g).some(Boolean))
        .map(([id, g]) => `${name(id)} gets ${bundleText(g)}`);
      if (e.reason === 'setup') return lines.length ? lines.join(', ') : null;
      return lines.length ? lines.join('; ') : 'Nobody gets anything';
    }
    case 'DiscardRequired':
      return `Discard needed: ${Object.entries(e.pending).map(([id, n]) => `${name(id)} (${n})`).join(', ')}`;
    case 'Discarded':
      return `${name(e.player)} discarded ${e.resources ? bundleText(e.resources) : `${e.count} cards`}`;
    case 'RobberMoved':
      return `${name(e.player)} moved the robber`;
    case 'PirateMoved':
      return `${name(e.player)} sent the pirate to a new spot`;
    case 'ShipBuilt':
      return `${name(e.player)} built a ship`;
    case 'ShipMoved':
      return `${name(e.player)} moved a ship`;
    case 'GoldRequired':
      return `Gold! ${Object.entries(e.pending).map(([id, n]) => `${name(id)} chooses ${n}`).join(', ')}`;
    case 'CardsGained':
      return `${name(e.player)} took ${bundleText(e.gains)} (${e.reason === 'gold' ? 'gold' : e.reason})`;
    case 'HexDiscovered':
      return `🌫 ${name(e.player)} lifted the fog: ${e.terrain === 'sea' ? 'open sea' : e.terrain === 'desert' ? 'a desert' : e.terrain === 'gold' ? 'a gold field' : `${RES_NAME[e.terrain as Card]} land`}${e.number ? ` (${e.number})` : ''}`;
    case 'TreasureTaken':
      return `💎 ${name(e.player)} found a treasure: ${{ any1: '1 resource of their choice', basic1: '1 grain, wool or brick', any2: '2 resources of their choice', build: '2 free roads or ships', dev: 'a development card' }[e.kind]}`;
    case 'FreeBuilds':
      return null;
    case 'PendingAdded':
    case 'PendingResolved':
      return null;
    case 'RoadRemoved':
      return `${name(e.player)}'s ${e.ship ? 'ship' : 'road'} was removed`;
    case 'NumbersSwapped':
      return `${name(e.player)} swapped two number tokens`;
    case 'MerchantPlaced':
      return `🧳 ${name(e.player)} placed the merchant (+1 point)`;
    case 'KnightPlaced':
      return `${name(e.player)} set a knight down`;
    case 'KnightRemoved':
      return `${name(e.owner)} gave up a knight`;
    case 'CityLost':
      return `🔥 ${name(e.player)}'s city fell back to a settlement`;
    case 'ProgressMoved':
      return `${name(e.to)} took a progress card from ${name(e.from)}`;
    case 'ProgressDiscarded':
      return `${name(e.player)} discarded a progress card`;
    case 'CardsTaken':
      return e.cards ? `${name(e.to)} took ${bundleText(e.cards)} from ${name(e.from)}` : `${name(e.to)} took ${e.count} card${e.count === 1 ? '' : 's'} from ${name(e.from)}`;
    case 'KnightHired':
      return `${name(e.player)} hired a knight`;
    case 'KnightActivated':
      return `${name(e.player)} activated a knight`;
    case 'KnightPromoted':
      return `${name(e.player)} promoted a knight`;
    case 'KnightMoved':
      return `${name(e.player)} moved a knight`;
    case 'KnightDisplaced':
      return `${name(e.owner)}’s knight was pushed off its spot`;
    case 'RobberChased':
      return `${name(e.player)}’s knight chased the robber away`;
    case 'WallBuilt':
      return `${name(e.player)} built a city wall`;
    case 'Improved':
      return `${name(e.player)} improved ${TRACK_INFO[e.track].name} to level ${e.level}`;
    case 'MetropolisChanged':
      return `🏙 ${name(e.player)} now has the ${TRACK_INFO[e.track].name} metropolis (+2 points)`;
    case 'BarbarianAdvanced':
      return `⛵ The barbarians draw closer (${e.pos}/7)`;
    case 'BarbarianAttack':
      return e.won
        ? `⚔ The barbarians attack (${e.strength}) and are beaten back by ${e.defence} knight strength${e.defenders.length ? `: ${e.defenders.map(name).join(', ')} is Defender of Catan (+1 point)` : ''}`
        : `🔥 The barbarians attack (${e.strength}) against ${e.defence} knight strength and win${e.pillaged.length ? `: ${e.pillaged.map(name).join(', ')} lose${e.pillaged.length === 1 ? 's' : ''} a city` : ''}`;
    case 'ProgressDrawn':
      return e.card ? `${name(e.player)} drew a progress card: ${PROGRESS_INFO[e.card].name}` : `${name(e.player)} drew a ${TRACK_INFO[e.track].name} progress card`;
    case 'ProgressPlayed':
      return `${name(e.player)} played ${PROGRESS_INFO[e.card].name}`;
    case 'ResourceStolen':
      return e.resource
        ? `${name(e.to)} stole ${RES_ICON[e.resource]} from ${name(e.from)}`
        : `${name(e.to)} stole a card from ${name(e.from)}`;
    case 'RoadBuilt':
      return `${name(e.player)} built a road`;
    case 'SettlementBuilt':
      return `${name(e.player)} built a settlement${e.bonus ? ' on a new island (+1 point)' : ''}`;
    case 'CityBuilt':
      return `${name(e.player)} upgraded to a city`;
    case 'DevCardBought':
      return `${name(e.player)} bought a development card${e.card ? ` (${DEV_NAME[e.card]})` : ''}`;
    case 'KnightPlayed':
      return `${name(e.player)} played a knight`;
    case 'RoadBuildingPlayed':
      return `${name(e.player)} played road building`;
    case 'YearOfPlentyPlayed':
      return `${name(e.player)} took ${bundleText(e.resources)} (year of plenty)`;
    case 'MonopolyPlayed': {
      const n = Object.values(e.taken).reduce((a, b) => a + b, 0);
      return `${name(e.player)} played monopoly on ${RES_ICON[e.resource]} and took ${n}`;
    }
    case 'BankTraded':
      return `${name(e.player)} traded ${bundleText(e.give)} to the bank for ${bundleText(e.get)}`;
    case 'TradeProposed':
      return `${name(e.from)} offers ${bundleText(e.give)} for ${bundleText(e.get)}`;
    case 'TradeCompleted':
      return `${name(e.from)} and ${name(e.with)} traded ${bundleText(e.give)} for ${bundleText(e.get)}`;
    case 'TradeCancelled':
      return null;
    case 'LongestRoadChanged':
      return e.player ? `${name(e.player)} has the longest road (${e.length})` : 'Nobody has the longest road';
    case 'LargestArmyChanged':
      return e.player ? `${name(e.player)} has the largest army (${e.size})` : 'Nobody has the largest army';
    case 'GameWon':
      return `🏆 ${name(e.player)} wins with ${e.points} points!`;
    case 'Chat':
      return `${name(e.player)}: ${e.text}`;
    case 'AdminGrant':
      return `(host gave ${name(e.player)} ${bundleText(e.resources)})`;
    case 'PlayerControllerChanged':
      return `${name(e.player)} is now played by ${e.kind === 'bot' ? 'a bot' : e.kind}`;
    default:
      return null;
  }
}

/** The built-in bots, easiest first, as the lobby offers them. */
export const BOT_INFO: Record<string, { label: string; help: string }> = {
  random: { label: 'Beginner', help: 'Makes random legal moves' },
  greedy: { label: 'Easy', help: 'Builds whatever it can afford, trades now and then' },
  careful: { label: 'Medium', help: 'Trades only toward something it can build, keeps under the discard limit, robs whoever is ahead and blocks long roads' },
  planner: { label: 'Hard', help: 'Plans its settlements and cities ahead, counts everyone\'s cards, races for Longest Road and Largest Army' },
  nemesis: { label: 'Nemesis', help: 'Picks on one player each turn and says so in the chat; accept its trade to be left alone' },
  lookahead: { label: 'Lookahead', help: 'Experimental: simulates the next turns before each move (slow)' },
};
export const BOT_ORDER = ['random', 'greedy', 'careful', 'planner', 'nemesis', 'lookahead'];
export const botLabel = (strategy: string | undefined): string => (strategy && BOT_INFO[strategy] ? BOT_INFO[strategy].label : (strategy ?? 'bot'));
