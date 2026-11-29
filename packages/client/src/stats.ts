import type { Card, GameEvent } from '@hexlands/engine';

/** What each player did over the game, counted from the event log as it streams in. */
export interface PlayerStats {
  gained: Partial<Record<Card, number>>;
  stolen: number; // cards taken from others
  robbed: number; // cards taken from them
  discarded: number;
  robberMoves: number;
  trades: number;
  bankTrades: number;
  built: { road: number; settlement: number; city: number; ship: number; knight: number };
  knightsPlayed: number;
}

export interface GameStats {
  turns: number;
  players: Record<string, PlayerStats>;
}

export const newStats = (): GameStats => ({ turns: 0, players: {} });

const blank = (): PlayerStats => ({ gained: {}, stolen: 0, robbed: 0, discarded: 0, robberMoves: 0, trades: 0, bankTrades: 0, built: { road: 0, settlement: 0, city: 0, ship: 0, knight: 0 }, knightsPlayed: 0 });

export function recordStats(g: GameStats, e: GameEvent): void {
  const of = (id: string) => (g.players[id] ??= blank());
  const add = (id: string, res: Partial<Record<Card, number>> | undefined) => {
    const p = of(id);
    for (const [k, n] of Object.entries(res ?? {})) if (n) p.gained[k as Card] = (p.gained[k as Card] ?? 0) + (n as number);
  };
  switch (e.type) {
    case 'TurnStarted': g.turns = Math.max(g.turns, e.number); break;
    case 'ResourcesProduced': for (const [id, r] of Object.entries(e.gains)) add(id, r); break;
    case 'CardsGained': add(e.player, e.gains); break;
    case 'CardsTaken': of(e.to).stolen += e.count; of(e.from).robbed += e.count; break;
    case 'Discarded': of(e.player).discarded += e.count; break;
    case 'RobberMoved': case 'PirateMoved': of(e.player).robberMoves += 1; break;
    case 'TradeCompleted': of(e.from).trades += 1; of(e.with).trades += 1; break;
    case 'BankTraded': of(e.player).bankTrades += 1; break;
    case 'RoadBuilt': of(e.player).built.road += 1; break;
    case 'SettlementBuilt': of(e.player).built.settlement += 1; break;
    case 'CityBuilt': of(e.player).built.city += 1; break;
    case 'ShipBuilt': of(e.player).built.ship += 1; break;
    case 'KnightHired': of(e.player).built.knight += 1; break;
    case 'KnightPlayed': of(e.player).knightsPlayed += 1; break;
  }
}
