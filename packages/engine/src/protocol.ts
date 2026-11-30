import { z } from 'zod';
import { CARDS, EXPANSIONS, RESOURCES, TRACKS, type GameEvent, type LegalActions } from './types.ts';
import type { PlayerView } from './views.ts';
import type { ApiDescription } from './api.ts';

/** Bump when the wire format changes incompatibly. Sent in `hello` and `welcome`. */
export const PROTOCOL_VERSION = 1;

// ------------------------------------------------------------------ commands

const id = z.string().min(1).max(64);
const resource = z.enum(RESOURCES);
const amount = z.number().int().min(0).max(99).optional();
const card = z.enum(CARDS);
const bundle = z.object({ wood: amount, brick: amount, sheep: amount, wheat: amount, ore: amount, cloth: amount, coin: amount, paper: amount }).strict();
const progressCard = z.enum([
  'alchemist', 'crane', 'mining', 'irrigation', 'printer', 'inventor', 'engineer', 'medicine', 'smith', 'buildRoads',
  'bishop', 'diplomat', 'warlord', 'wedding', 'intrigue', 'saboteur', 'spy', 'deserter', 'constitution',
  'merchant', 'commercialHarbor', 'merchantFleet', 'masterMerchant', 'tradeMonopoly', 'resourceMonopoly',
]);

/**
 * Commands as sent by clients. The `player` field is absent on the wire: the server fills it in
 * from the authenticated seat, so nobody can act as somebody else.
 */
export const clientCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('LeaveGame') }),
  z.object({ type: z.literal('SetRule'), rule: id, enabled: z.boolean() }),
  z.object({ type: z.literal('SetSettings'), discardLimit: z.number().int().optional(), victoryPoints: z.number().int().optional(), turnSeconds: z.number().int().optional(), map: z.string().max(40).optional(), expansions: z.array(z.enum(EXPANSIONS)).max(2).optional() }),
  z.object({ type: z.literal('StartGame') }),
  z.object({ type: z.literal('BuildRoad'), edge: id }),
  z.object({ type: z.literal('BuildSettlement'), vertex: id }),
  z.object({ type: z.literal('BuildCity'), vertex: id }),
  z.object({ type: z.literal('RollDice') }),
  z.object({ type: z.literal('Discard'), resources: bundle }),
  z.object({ type: z.literal('MoveRobber'), hex: id }),
  z.object({ type: z.literal('StealFrom'), victim: id }),
  z.object({ type: z.literal('BuildShip'), edge: id }),
  z.object({ type: z.literal('MoveShip'), from: id, to: id }),
  z.object({ type: z.literal('ChooseGold'), resources: bundle }),
  z.object({ type: z.literal('HireKnight'), vertex: id }),
  z.object({ type: z.literal('ActivateKnight'), vertex: id }),
  z.object({ type: z.literal('PromoteKnight'), vertex: id }),
  z.object({ type: z.literal('MoveKnight'), from: id, to: id }),
  z.object({ type: z.literal('ChaseRobber'), vertex: id, pirate: z.boolean().optional() }),
  z.object({ type: z.literal('BuildWall'), vertex: id }),
  z.object({ type: z.literal('Improve'), track: z.enum(TRACKS) }),
  z.object({ type: z.literal('PlaceKnight'), vertex: id, level: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() }),
  z.object({ type: z.literal('GiveKnight'), vertex: id }),
  z.object({ type: z.literal('LoseCity'), vertex: id }),
  z.object({ type: z.literal('PickProgressDeck'), track: z.enum(TRACKS) }),
  z.object({ type: z.literal('DiscardProgress'), card: progressCard }),
  z.object({ type: z.literal('GiveCards'), cards: bundle }),
  z.object({ type: z.literal('TakeProgress'), card: progressCard }),
  z.object({ type: z.literal('ChooseMetropolis'), vertex: id }),
  z.object({
    type: z.literal('PlayProgress'),
    card: progressCard,
    resource: card.optional(),
    victim: id.optional(),
    cards: bundle.optional(),
    hexes: z.array(id).max(2).optional(),
    edge: id.optional(),
    vertex: id.optional(),
    dice: z.tuple([z.number().int().min(1).max(6), z.number().int().min(1).max(6)]).optional(),
  }),
  z.object({ type: z.literal('BuyDevCard') }),
  z.object({ type: z.literal('PlayKnight') }),
  z.object({ type: z.literal('PlayRoadBuilding') }),
  z.object({ type: z.literal('PlayYearOfPlenty'), resources: z.tuple([resource, resource]) }),
  z.object({ type: z.literal('PlayMonopoly'), resource }),
  z.object({ type: z.literal('BankTrade'), give: card, get: card }),
  z.object({ type: z.literal('ProposeTrade'), give: bundle, get: bundle, to: z.array(id).max(6).optional() }),
  z.object({ type: z.literal('RespondTrade'), tradeId: z.number().int(), accept: z.boolean() }),
  z.object({ type: z.literal('ConfirmTrade'), tradeId: z.number().int(), with: id }),
  z.object({ type: z.literal('CancelTrade'), tradeId: z.number().int() }),
  z.object({ type: z.literal('EndTurn') }),
  z.object({ type: z.literal('Chat'), text: z.string().max(300) }),
]);
export type ClientCommand = z.infer<typeof clientCommandSchema>;

// ------------------------------------------------------------ client messages

export const helloSchema = z.object({
  t: z.literal('hello'),
  protocol: z.number().int(),
  /** Display name (required when joining a room for the first time). */
  name: z.string().max(24).optional(),
  kind: z.enum(['human', 'external']).default('human'),
  /** Free-form label for external bots, shown to other players. */
  strategy: z.string().max(40).optional(),
  /** Room code to join (or to reconnect to together with `token`). */
  room: z.string().max(16).optional(),
  /** Create a new room and become its host. */
  create: z.boolean().optional(),
  /** Seat token from an earlier `welcome`, to reconnect. */
  token: z.string().max(128).optional(),
  /** If set, the server plays for this seat after this long without a move. */
  turnTimeoutSec: z.number().min(1).max(3600).optional(),
});
export type Hello = z.infer<typeof helloSchema>;

export const adminSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('inject'), event: z.object({ type: z.string().min(1).max(64) }).passthrough() }),
  z.object({ action: z.literal('fork'), seq: z.number().int().min(1) }),
  z.object({ action: z.literal('verify') }),
  z.object({ action: z.literal('botify'), player: id, strategy: z.string().max(40).optional() }),
  z.object({ action: z.literal('acceptReplay') }),
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('announce'), message: z.string().min(1).max(300), reload: z.boolean().optional() }),
]);
export type AdminRequest = z.infer<typeof adminSchema>;

export const clientMessageSchema = z.discriminatedUnion('t', [
  helloSchema,
  z.object({ t: z.literal('command'), id: z.number().int().optional(), command: clientCommandSchema }),
  z.object({ t: z.literal('addBot'), strategy: z.string().max(40).optional() }),
  z.object({ t: z.literal('kick'), player: id }),
  z.object({ t: z.literal('admin'), id: z.number().int().optional(), request: adminSchema }),
  z.object({ t: z.literal('describe') }),
  z.object({ t: z.literal('ping') }),
  /** After a game ends: start a new room with the same settings and bots (or get the one someone already started). */
  z.object({ t: z.literal('rematch') }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

// ------------------------------------------------------------ server messages
// (documented in docs/protocol.md; plain JSON, one message per WebSocket text frame)

export type ServerMessage =
  | { t: 'welcome'; protocol: number; room: string; playerId: string; token: string; host: boolean; build?: string }
  /**
   * Sent after every change and once on (re)connect. `events` are the events since the previous
   * update for this connection (redacted for this seat); on connect they are recent history.
   */
  | {
      t: 'update';
      seq: number;
      history: boolean;
      events: (GameEvent & { seq: number; ts: number })[];
      view: PlayerView;
      legal: LegalActions;
      rules: string[];
      status: 'ok' | 'diverged';
      /** Turn clocks (server time, not part of the game log): who is on the clock and until when (epoch ms). */
      timer?: { now: number; deadlines: Record<string, number> };
    }
  | { t: 'ack'; id?: number }
  | { t: 'reject'; id?: number; error: string }
  | { t: 'adminResult'; id?: number; ok: boolean; data?: unknown; error?: string }
  | { t: 'api' } & ApiDescription
  | { t: 'notice'; kind: 'info' | 'reload' | 'restart'; message: string; build?: string }
  | { t: 'error'; code: string; message: string }
  /** Someone started a rematch of this (finished) game: join `room` with a normal hello to play again. */
  | { t: 'rematch'; room: string; by: string }
  | { t: 'pong' };
