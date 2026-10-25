import type { GameEvent, Resource, Res } from '@hexlands/engine';

export const RES_ICON: Record<Resource, string> = { wood: '🌲', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '⛰️' };
export const RES_NAME: Record<Resource, string> = { wood: 'Wood', brick: 'Brick', sheep: 'Sheep', wheat: 'Wheat', ore: 'Ore' };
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
  const parts = RESOURCE_ORDER.filter((k) => r[k]).map((k) => `${r[k]} ${RES_ICON[k]}`);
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
    case 'ResourceStolen':
      return e.resource
        ? `${name(e.to)} stole ${RES_ICON[e.resource]} from ${name(e.from)}`
        : `${name(e.to)} stole a card from ${name(e.from)}`;
    case 'RoadBuilt':
      return `${name(e.player)} built a road`;
    case 'SettlementBuilt':
      return `${name(e.player)} built a settlement`;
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
