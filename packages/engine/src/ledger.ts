import { redactEvent } from './views.ts';
import { RESOURCES, type Card, type GameEvent, type PlayerId, type Res } from './types.ts';

/** What a bot has worked out about the other players' hands from the public events it has seen. */
export interface HandGuess {
  /** Cards known to be in the hand, by kind. */
  known: Record<string, number>;
  /** Cards in the hand whose kind this bot never saw (stolen by them out of sight). */
  unknown: number;
  /**
   * Cards that left the hand without their kind being shown (stolen from them or discarded out of sight).
   * They come out of `known` and `unknown` somewhere, but nobody can say where: so `known` is an upper
   * bound for each kind, and the hand holds `known + unknown - lost` cards in all.
   */
  lost: number;
}

const blank = (): HandGuess => ({ known: {}, unknown: 0, lost: 0 });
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

  /** How many events of the game this ledger has read. */
  get seen(): number {
    return this.cursor;
  }

  /**
   * Read any events not seen yet (call with the whole log; it only looks at the new part).
   * `offset` says how many events of the game come before `log[0]`, for callers that only keep
   * the recent part of the log; it must not skip events the ledger has not read.
   */
  sync(log: readonly GameEvent[], offset = 0): void {
    if (offset + log.length < this.cursor) this.reset();
    if (offset > this.cursor) throw new Error(`ledger has read ${this.cursor} events but was given events from ${offset + 1} on`);
    for (; this.cursor < offset + log.length; this.cursor++) this.apply(redactEvent(log[this.cursor - offset], this.viewer));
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

  /** Cards that left the books without a place to come from: an event this ledger does not understand (0 in a sound game). */
  mismatches = 0;

  private spend(p: PlayerId, r: Res | undefined): void {
    const h = this.hand(p);
    for (const [k, n] of Object.entries(r ?? {})) {
      let left = n ?? 0;
      const have = Math.min(left, h.known[k] ?? 0);
      h.known[k] = (h.known[k] ?? 0) - have;
      left -= have;
      // the rest must have come out of the cards whose kind is not known
      const wild = Math.min(left, h.unknown);
      h.unknown -= wild;
      left -= wild;
      if (left > 0) this.mismatches += left;
    }
    this.tidy(h);
  }

  /** A card of unknown kind leaves a hand: don't guess which, just remember that one is gone. */
  private lose(p: PlayerId, kind?: Card): void {
    if (kind) { this.spend(p, { [kind]: 1 }); return; }
    const h = this.hand(p);
    h.lost++;
    this.tidy(h);
  }

  /** An empty hand is fully known again. */
  private tidy(h: HandGuess): void {
    const total = Object.values(h.known).reduce((a, n) => a + Math.max(0, n ?? 0), 0) + h.unknown;
    if (h.lost >= total) {
      for (const k of Object.keys(h.known)) h.known[k] = 0;
      h.unknown = 0;
      h.lost = 0;
    }
  }

  /** How many cards `p` holds, by this ledger's count. */
  count(p: PlayerId): number {
    const h = this.hand(p);
    return Object.values(h.known).reduce((a, n) => a + Math.max(0, n ?? 0), 0) + h.unknown - h.lost;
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
          // they had exactly n: any more I had on the books for them was among the cards they lost unseen
          const h = this.hand(p);
          const extra = Math.max(0, h.known[e.resource] ?? 0);
          h.known[e.resource] = 0;
          h.lost = Math.max(0, h.lost - extra);
          this.tidy(h);
        }
        // and everyone the monopoly took nothing from holds none of it now (nor did they, beyond lost cards)
        for (const p of Object.keys(this.hands)) {
          if (p === e.player || e.taken[p] !== undefined) continue;
          const h = this.hand(p);
          const extra = Math.max(0, h.known[e.resource] ?? 0);
          if (extra === 0) continue;
          h.known[e.resource] = 0;
          h.lost = Math.max(0, h.lost - extra);
          this.tidy(h);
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

  /** How many cards of `kind` I think `p` holds: known ones plus a share of the unknown ones, less a share of the lost ones. */
  expect(p: PlayerId, kind: Card, handCount?: number): number {
    const h = this.hand(p);
    const known = Math.max(0, h.known[kind] ?? 0);
    const knownTotal = Object.values(h.known).reduce((a, n) => a + Math.max(0, n ?? 0), 0);
    const books = knownTotal + h.unknown;
    if (books <= 0) return handCount ? handCount / RESOURCES.length : 0;
    const raw = known + h.unknown / RESOURCES.length;
    // every card on the books survived the unseen losses with the same odds; scale to the real hand size
    const size = handCount ?? books - h.lost;
    return raw * (size / books);
  }

  /** The probability-ish weight that a random card from `p` is of this kind. */
  share(p: PlayerId, kind: Card, handCount: number): number {
    return handCount > 0 ? this.expect(p, kind, handCount) / handCount : 0;
  }

  /** Could `p` pay for something right now, as far as I can tell? (optimistic: unknown cards count as wild) */
  mightAfford(p: PlayerId, cost: Res, handCount: number): boolean {
    const h = this.hand(p);
    if (sum(cost) > handCount) return false;
    let short = 0;
    for (const [k, n] of Object.entries(cost)) short += Math.max(0, (n ?? 0) - Math.max(0, h.known[k] ?? 0));
    return short <= h.unknown;
  }
}

export { sum as bundleSize };
