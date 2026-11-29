import { redactEvent } from './views.ts';
import { RESOURCES, type Card, type GameEvent, type PlayerId, type Res } from './types.ts';

/** What a bot has worked out about the other players' hands from the public events it has seen. */
export interface HandGuess {
  /** Cards known to be in the hand, by kind. */
  known: Record<string, number>;
  /** Cards in the hand whose kind this bot never saw (stolen or discarded out of sight). */
  unknown: number;
}

const blank = (): HandGuess => ({ known: {}, unknown: 0 });
const sum = (r: Res | undefined) => Object.values(r ?? {}).reduce((a, n) => a + (n ?? 0), 0);

/**
 * Keeps track of every card each player received and spent: production, gold, bank and player trades,
 * builds, monopolies, thefts. It reads the same redacted events a human at that seat would see, so
 * what it knows is what could be known: a theft between two other players only moves "a card".
 */
export class Ledger {
  readonly hands: Record<PlayerId, HandGuess> = {};
  /** Everything a player has been dealt over the game, by kind: who has been lucky, who is starved. */
  readonly received: Record<PlayerId, Record<string, number>> = {};
  /** Which kinds of cards a player has been seen to want (what they asked for in trades). */
  readonly wanted: Record<PlayerId, Record<string, number>> = {};
  /** Development cards that have been played (they are public), by kind. */
  readonly played: Record<string, number> = {};
  private cursor = 0;

  constructor(readonly viewer: PlayerId) {}

  /** Read any events not seen yet (call with the whole log; it only looks at the new part). */
  sync(log: readonly GameEvent[]): void {
    if (log.length < this.cursor) this.reset();
    for (; this.cursor < log.length; this.cursor++) this.apply(redactEvent(log[this.cursor], this.viewer));
  }

  private reset(): void {
    for (const k of Object.keys(this.hands)) delete this.hands[k];
    for (const k of Object.keys(this.received)) delete this.received[k];
    for (const k of Object.keys(this.wanted)) delete this.wanted[k];
    for (const k of Object.keys(this.played)) delete this.played[k];
    this.cursor = 0;
  }

  hand(p: PlayerId): HandGuess { return (this.hands[p] ??= blank()); }

  private gain(p: PlayerId, r: Res | undefined, counted = true): void {
    const h = this.hand(p);
    for (const [k, n] of Object.entries(r ?? {})) {
      if (!n) continue;
      h.known[k] = (h.known[k] ?? 0) + n;
      if (counted) { const g = (this.received[p] ??= {}); g[k] = (g[k] ?? 0) + n; }
    }
  }

  private spend(p: PlayerId, r: Res | undefined): void {
    const h = this.hand(p);
    for (const [k, n] of Object.entries(r ?? {})) {
      let left = n ?? 0;
      const have = Math.min(left, h.known[k] ?? 0);
      h.known[k] = (h.known[k] ?? 0) - have;
      left -= have;
      // the rest must have come out of the cards whose kind is not known
      h.unknown = Math.max(0, h.unknown - left);
    }
  }

  /** A card of unknown kind leaves a hand: it is more likely one of the kinds the hand has most of. */
  private lose(p: PlayerId, kind?: Card): void {
    const h = this.hand(p);
    if (kind) { this.spend(p, { [kind]: 1 }); return; }
    if (h.unknown > 0) { h.unknown--; return; }
    const top = Object.entries(h.known).sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] > 0) h.known[top[0]]--;
  }

  private apply(e: GameEvent): void {
    switch (e.type) {
      case 'ResourcesProduced':
        for (const [p, r] of Object.entries(e.gains)) this.gain(p, r);
        break;
      case 'CardsGained':
        this.gain(e.player, e.gains);
        break;
      case 'AdminGrant':
        this.gain(e.player, e.resources);
        break;
      case 'RoadBuilt': case 'ShipBuilt': case 'SettlementBuilt': case 'CityBuilt': case 'DevCardBought':
      case 'WallBuilt': case 'KnightHired': case 'KnightActivated': case 'KnightPromoted': case 'Improved':
        this.spend(e.player, e.paid);
        break;
      case 'BankTraded':
        this.spend(e.player, e.give);
        this.gain(e.player, e.get, false);
        break;
      case 'TradeCompleted':
        this.spend(e.from, e.give); this.gain(e.with, e.give, false);
        this.spend(e.with, e.get); this.gain(e.from, e.get, false);
        break;
      case 'TradeProposed':
        for (const [k, n] of Object.entries(e.get)) { const w = (this.wanted[e.from] ??= {}); w[k] = (w[k] ?? 0) + (n ?? 0); }
        break;
      case 'KnightPlayed': this.played.knight = (this.played.knight ?? 0) + 1; break;
      case 'RoadBuildingPlayed': this.played.roadBuilding = (this.played.roadBuilding ?? 0) + 1; break;
      case 'YearOfPlentyPlayed':
        this.played.yearOfPlenty = (this.played.yearOfPlenty ?? 0) + 1;
        this.gain(e.player, e.resources);
        break;
      case 'MonopolyPlayed': {
        this.played.monopoly = (this.played.monopoly ?? 0) + 1;
        let total = 0;
        for (const [p, n] of Object.entries(e.taken)) {
          this.spend(p, { [e.resource]: n });
          total += n;
        }
        this.gain(e.player, { [e.resource]: total }, false);
        break;
      }
      case 'Discarded':
        if (e.resources) this.spend(e.player, e.resources);
        else for (let i = 0; i < e.count; i++) this.lose(e.player);
        break;
      case 'ResourceStolen':
        if (e.resource) { this.spend(e.from, { [e.resource]: 1 }); this.gain(e.to, { [e.resource]: 1 }, false); }
        else { this.lose(e.from); this.hand(e.to).unknown++; }
        break;
      case 'CardsTaken':
        if (e.cards) { this.spend(e.from, e.cards); this.gain(e.to, e.cards, false); }
        else for (let i = 0; i < e.count; i++) { this.lose(e.from); this.hand(e.to).unknown++; }
        break;
      default:
        break;
    }
  }

  /** How many cards of `kind` I think `p` holds (known ones plus a share of the unknown ones). */
  expect(p: PlayerId, kind: Card, handCount?: number): number {
    const h = this.hand(p);
    const known = Math.max(0, h.known[kind] ?? 0);
    const knownTotal = Object.values(h.known).reduce((a, n) => a + Math.max(0, n ?? 0), 0);
    const unknown = handCount !== undefined ? Math.max(0, handCount - knownTotal) : h.unknown;
    return known + unknown / RESOURCES.length;
  }

  /** The probability-ish weight that a random card from `p` is of this kind. */
  share(p: PlayerId, kind: Card, handCount: number): number {
    return handCount > 0 ? this.expect(p, kind, handCount) / handCount : 0;
  }

  /** Could `p` pay for something right now, as far as I can tell? (optimistic: unknown cards count as wild) */
  mightAfford(p: PlayerId, cost: Res, handCount: number): boolean {
    const h = this.hand(p);
    let short = 0;
    for (const [k, n] of Object.entries(cost)) short += Math.max(0, (n ?? 0) - Math.max(0, h.known[k] ?? 0));
    const knownTotal = Object.values(h.known).reduce((a, n) => a + Math.max(0, n ?? 0), 0);
    return short <= Math.max(0, handCount - knownTotal);
  }
}

export { sum as bundleSize };
