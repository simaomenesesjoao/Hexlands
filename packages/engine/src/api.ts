import { MAPS } from './board.ts';
import { DISCARD_LIMIT_RANGE, KNOWN_RULES, VICTORY_POINTS_RANGE } from './rules.ts';
import { COMMODITIES, EXPANSIONS, RESOURCES, TRACKS, type LegalActions } from './types.ts';
import { PROTOCOL_VERSION } from './protocol.ts';

/**
 * Self-description of the wire protocol, returned by the `describe` message and `GET /api/describe`.
 * Hand-written docs live here; a test checks that every command in the zod schema has an entry
 * with the same parameter names, so this cannot silently drift.
 */

export interface ParamDoc {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface CommandDoc {
  type: string;
  summary: string;
  when: string;
  hostOnly?: boolean;
  params: ParamDoc[];
  example: Record<string, unknown>;
}

const p = (name: string, type: string, required = true, description?: string): ParamDoc => ({ name, type, required, ...(description ? { description } : {}) });
const RES = 'resource: wood | brick | sheep | wheat | ore';
const CARD = `${RES}, or (Cities & Knights) a commodity: ${COMMODITIES.join(' | ')}`;
const BUNDLE = 'object of counts, e.g. {"wood":2,"ore":1}';

export const COMMAND_DOCS: CommandDoc[] = [
  { type: 'StartGame', summary: 'Start the game.', when: 'Lobby, host only, with at least 2 players.', hostOnly: true, params: [], example: { type: 'StartGame' } },
  { type: 'LeaveGame', summary: 'Leave the game. After the game has started a bot takes over your seat.', when: 'Any time.', params: [], example: { type: 'LeaveGame' } },
  {
    type: 'SetRule',
    summary: 'Turn an experimental rule on or off.',
    when: 'Host only, any time (also mid-game).',
    hostOnly: true,
    params: [p('rule', 'string', true, 'rule id, see enums.rules'), p('enabled', 'boolean')],
    example: { type: 'SetRule', rule: 'short-game', enabled: true },
  },
  {
    type: 'SetSettings',
    summary: 'Change lobby settings. Send only the fields you want to change.',
    when: 'Host only, lobby only.',
    hostOnly: true,
    params: [
      p('discardLimit', 'integer', false, `cards you may hold when a 7 is rolled, ${DISCARD_LIMIT_RANGE[0]}-${DISCARD_LIMIT_RANGE[1]} (default 7)`),
      p('victoryPoints', 'integer', false, `points needed to win, ${VICTORY_POINTS_RANGE[0]}-${VICTORY_POINTS_RANGE[1]} (default 10)`),
      p('turnSeconds', 'integer', false, 'seconds each player gets for their turn, 15-600, or 0 for no limit (default 60). When it runs out the server plays for them.'),
      p('map', 'string', false, 'board layout, see enums.maps (default classic). Maps with `requires` need that expansion switched on.'),
      p('expansions', 'array of strings', false, `expansions in play, any of: ${EXPANSIONS.join(', ')}. Turning seafarers off resets a seafarers-only map to classic.`),
    ],
    example: { type: 'SetSettings', map: 'treasure-islands', expansions: ['seafarers'], discardLimit: 10, victoryPoints: 12, turnSeconds: 90 },
  },
  { type: 'BuildSettlement', summary: 'Build a settlement.', when: 'Setup, or main phase (costs wood, brick, sheep, wheat).', params: [p('vertex', 'string', true, 'vertex id from legal.commands')], example: { type: 'BuildSettlement', vertex: '0,0|1,-1|1,0' } },
  { type: 'BuildCity', summary: 'Upgrade one of your settlements to a city.', when: 'Main phase (costs 2 wheat, 3 ore).', params: [p('vertex', 'string', true, 'vertex id of your settlement')], example: { type: 'BuildCity', vertex: '0,0|1,-1|1,0' } },
  { type: 'BuildRoad', summary: 'Build a road.', when: 'Setup, main phase (costs wood, brick), or while playing Road Building.', params: [p('edge', 'string', true, 'edge id from legal.commands')], example: { type: 'BuildRoad', edge: '0,0|1,0' } },
  { type: 'RollDice', summary: 'Roll the dice and produce resources.', when: 'Start of your turn.', params: [], example: { type: 'RollDice' } },
  {
    type: 'Discard',
    summary: 'Give up cards after a 7.',
    when: 'When turn.discards says you owe cards. legal.parameterized gives the exact count.',
    params: [p('resources', BUNDLE, true, 'exactly the required number of cards, all from your hand')],
    example: { type: 'Discard', resources: { wood: 2, ore: 1 } },
  },
  { type: 'MoveRobber', summary: 'Move the robber.', when: 'After rolling a 7 or playing a knight.', params: [p('hex', 'string', true, 'hex id from legal.commands: a land hex moves the robber, a sea hex moves the pirate (Seafarers)')], example: { type: 'MoveRobber', hex: '1,-1' } },
  { type: 'StealFrom', summary: 'Choose whom to steal a card from.', when: 'After moving the robber next to several players.', params: [p('victim', 'string', true, 'player id from legal.commands')], example: { type: 'StealFrom', victim: 'p2' } },
  { type: 'BuildShip', summary: 'Seafarers: build a ship on a water edge connected to your settlements or ships.', when: 'Main phase (costs wood, sheep), or while playing Road Building.', params: [p('edge', 'string', true, 'edge id from legal.commands')], example: { type: 'BuildShip', edge: '0,0|1,0' } },
  { type: 'MoveShip', summary: 'Seafarers: move a ship that has an open end to another valid place. One per turn; not a ship built this turn.', when: 'Main phase.', params: [p('from', 'string', true, 'edge id of your ship'), p('to', 'string', true, 'edge id')], example: { type: 'MoveShip', from: '0,0|1,0', to: '1,0|2,0' } },
  { type: 'ChooseGold', summary: 'Seafarers: take the free resources a gold field (or the aqueduct) paid out.', when: 'When turn.gold says you are owed some. legal.parameterized gives the count.', params: [p('resources', BUNDLE, true, 'exactly the owed number of resources, from what the bank has (no commodities)')], example: { type: 'ChooseGold', resources: { ore: 1 } } },
  { type: 'HireKnight', summary: 'Cities & Knights: hire a basic (inactive) knight on a free vertex of your roads or ships.', when: 'Main phase (costs sheep, ore). Two knights per level.', params: [p('vertex', 'string', true, 'vertex id from legal.commands')], example: { type: 'HireKnight', vertex: '0,0|1,-1|1,0' } },
  { type: 'ActivateKnight', summary: 'Cities & Knights: activate a knight so it counts against the barbarians and can act.', when: 'Main phase (costs wheat).', params: [p('vertex', 'string', true, 'your knight')], example: { type: 'ActivateKnight', vertex: '0,0|1,-1|1,0' } },
  { type: 'PromoteKnight', summary: 'Cities & Knights: basic -> strong -> mighty (mighty needs politics level 3).', when: 'Main phase (costs sheep, ore; free during Smith).', params: [p('vertex', 'string', true, 'your knight')], example: { type: 'PromoteKnight', vertex: '0,0|1,-1|1,0' } },
  { type: 'MoveKnight', summary: 'Cities & Knights: move an active knight along your roads and ships, or onto a weaker enemy knight to push it off. The knight becomes inactive.', when: 'Main phase.', params: [p('from', 'string', true, 'your active knight'), p('to', 'string', true, 'vertex id from legal.commands')], example: { type: 'MoveKnight', from: '0,0|1,-1|1,0', to: '0,1|1,0|1,1' } },
  { type: 'ChaseRobber', summary: 'Cities & Knights: an active knight next to the robber chases it away (then you move it). The robber sleeps until the first barbarian attack.', when: 'Before rolling or in the main phase.', params: [p('vertex', 'string', true, 'your active knight next to the robber (or the pirate)'), p('pirate', 'boolean', false, 'with Seafarers: chase the pirate instead of the robber')], example: { type: 'ChaseRobber', vertex: '0,0|1,-1|1,0' } },
  { type: 'BuildWall', summary: 'Cities & Knights: wall a city (+2 cards before discarding on a 7; the wall is lost if barbarians take the city).', when: 'Main phase (costs 2 brick). Three walls per player.', params: [p('vertex', 'string', true, 'your city')], example: { type: 'BuildWall', vertex: '0,0|1,-1|1,0' } },
  { type: 'Improve', summary: 'Cities & Knights: raise a city improvement track one level. Level n costs n of the track commodity.', when: 'Main phase, with at least one city.', params: [p('track', 'string', true, `track: ${TRACKS.join(' | ')} (cloth, coin, paper)`)], example: { type: 'Improve', track: 'science' } },
  { type: 'PlaceKnight', summary: 'Cities & Knights: set a displaced (or deserted) knight down on a free spot of your roads and ships.', when: 'When turn.pending asks you to place a knight.', params: [p('vertex', 'string', true, 'vertex id from legal.commands'), p('level', 'number', false, 'Treason: set down a knight of this (equal or lower) strength; default: the strongest you have left')], example: { type: 'PlaceKnight', vertex: '0,0|1,-1|1,0' } },
  { type: 'GiveKnight', summary: 'Cities & Knights: the Deserter: choose which of your knights to give up.', when: 'When turn.pending asks you.', params: [p('vertex', 'string', true, 'your knight')], example: { type: 'GiveKnight', vertex: '0,0|1,-1|1,0' } },
  { type: 'LoseCity', summary: 'Cities & Knights: the barbarians won and you contributed least: choose the city that falls back to a settlement (not a metropolis).', when: 'When turn.pending asks you.', params: [p('vertex', 'string', true, 'your city')], example: { type: 'LoseCity', vertex: '0,0|1,-1|1,0' } },
  { type: 'PickProgressDeck', summary: 'Cities & Knights: take the top card of the deck you choose (tied barbarian defenders, or a progress-card treasure).', when: 'When turn.pending asks you.', params: [p('track', 'string', true, `deck: ${TRACKS.join(' | ')}`)], example: { type: 'PickProgressDeck', track: 'science' } },
  { type: 'DiscardProgress', summary: 'Cities & Knights: you hold five progress cards: discard one.', when: 'When turn.pending asks you.', params: [p('card', 'string', true, 'a card in view.myProgress')], example: { type: 'DiscardProgress', card: 'spy' } },
  { type: 'GiveCards', summary: 'Cities & Knights: hand over the cards a Wedding or Commercial Harbor asks of you (your choice which; legal.commands lists every option).', when: 'When turn.pending asks you.', params: [p('cards', BUNDLE, true, 'exactly the number asked, from your hand (a commodity for Commercial Harbor)')], example: { type: 'GiveCards', cards: { wood: 1, ore: 1 } } },
  { type: 'TakeProgress', summary: 'Cities & Knights: the Spy: take one progress card from the player you looked at.', when: 'When turn.pending asks you; legal.commands lists the cards you can see.', params: [p('card', 'string', true, 'card id')], example: { type: 'TakeProgress', card: 'spy' } },
  { type: 'ChooseMetropolis', summary: 'Cities & Knights: choose which city becomes the metropolis.', when: 'When turn.pending asks you.', params: [p('vertex', 'string', true, 'one of your cities')], example: { type: 'ChooseMetropolis', vertex: '0,0|1,-1|1,0' } },
  {
    type: 'PlayProgress',
    summary: 'Cities & Knights: play a progress card from your hand.',
    when: 'Main phase (the Alchemist: before you roll). Cards come from the event die gates; see view.myProgress. legal.commands lists every playable form of each card.',
    params: [
      p('card', 'string', true, 'card id'),
      p('resource', 'string', false, 'resourceMonopoly (a resource), tradeMonopoly (a commodity), merchantFleet (any card), commercialHarbor (the resource you offer)'),
      p('victim', 'string', false, 'masterMerchant, spy, deserter: the player'),
      p('cards', BUNDLE, false, 'masterMerchant: the two cards you take from the victim'),
      p('hexes', 'array of hex ids', false, 'inventor: the two hexes whose numbers swap (not 2, 12, 6, 8); merchant: [the hex]'),
      p('edge', 'string', false, 'diplomat: the open road or ship to remove'),
      p('vertex', 'string', false, 'engineer: your city to wall; intrigue: the enemy knight to push off'),
      p('dice', 'array of 2 integers', false, 'alchemist: the dice you choose, each 1-6'),
    ],
    example: { type: 'PlayProgress', card: 'resourceMonopoly', resource: 'ore' },
  },
  { type: 'BuyDevCard', summary: 'Buy a development card.', when: 'Main phase (costs sheep, wheat, ore).', params: [], example: { type: 'BuyDevCard' } },
  { type: 'PlayKnight', summary: 'Play a knight card (then move the robber).', when: 'Before rolling or in the main phase; one development card per turn.', params: [], example: { type: 'PlayKnight' } },
  { type: 'PlayRoadBuilding', summary: 'Play Road Building: build two roads for free.', when: 'Before rolling or in the main phase.', params: [], example: { type: 'PlayRoadBuilding' } },
  {
    type: 'PlayYearOfPlenty',
    summary: 'Take two resources from the bank.',
    when: 'Before rolling or in the main phase.',
    params: [p('resources', 'array of 2 resources', true, RES)],
    example: { type: 'PlayYearOfPlenty', resources: ['ore', 'wheat'] },
  },
  { type: 'PlayMonopoly', summary: 'Take every card of one resource from all other players.', when: 'Before rolling or in the main phase.', params: [p('resource', 'string', true, RES)], example: { type: 'PlayMonopoly', resource: 'wheat' } },
  {
    type: 'BankTrade',
    summary: 'Trade with the bank. The ratio (4, 3 or 2 to 1) is chosen automatically from your ports.',
    when: 'Main phase.',
    params: [p('give', 'string', true, CARD), p('get', 'string', true, CARD)],
    example: { type: 'BankTrade', give: 'wood', get: 'ore' },
  },
  {
    type: 'ProposeTrade',
    summary: 'Offer a trade to other players. You can have up to 4 open offers at once.',
    when: 'Main phase. You choose the values; legal.parameterized lists it when allowed.',
    params: [p('give', 'object', true, BUNDLE), p('get', 'object', true, BUNDLE), p('to', 'array of player ids', false, 'omit to offer to everyone')],
    example: { type: 'ProposeTrade', give: { wood: 2 }, get: { ore: 1 }, to: ['p3'] },
  },
  { type: 'RespondTrade', summary: 'Accept or decline a trade offered to you.', when: 'While an offer addressed to you is open (once per offer).', params: [p('tradeId', 'integer', true, 'view.trades[].id'), p('accept', 'boolean')], example: { type: 'RespondTrade', tradeId: 1, accept: true } },
  { type: 'ConfirmTrade', summary: 'Complete your own offer with a player who accepted.', when: 'Proposer only, after someone accepted.', params: [p('tradeId', 'integer'), p('with', 'string', true, 'player id who accepted')], example: { type: 'ConfirmTrade', tradeId: 1, with: 'p2' } },
  { type: 'CancelTrade', summary: 'Withdraw one of your open offers.', when: 'Proposer only.', params: [p('tradeId', 'integer')], example: { type: 'CancelTrade', tradeId: 1 } },
  { type: 'EndTurn', summary: 'End your turn.', when: 'Main phase.', params: [], example: { type: 'EndTurn' } },
  { type: 'Chat', summary: 'Send a chat message to everyone in the room.', when: 'Any time.', params: [p('text', 'string', true, 'up to 300 characters')], example: { type: 'Chat', text: 'hello' } },
];

export interface MessageDoc {
  t: string;
  direction: 'client->server' | 'server->client';
  summary: string;
  params?: ParamDoc[];
  /** Who may use it: everyone, only seated players, or only the host. */
  who?: 'anyone' | 'player' | 'host';
  example?: Record<string, unknown>;
}

export const MESSAGE_DOCS: MessageDoc[] = [
  {
    t: 'hello',
    direction: 'client->server',
    who: 'anyone',
    summary: 'First message on a connection: join a room, create one, or reconnect to your seat.',
    params: [
      p('protocol', 'integer', true, `must be ${PROTOCOL_VERSION}`),
      p('name', 'string', false, 'display name, required when joining or creating'),
      p('kind', '"human" | "external"', false, 'use "external" for bots (default human)'),
      p('strategy', 'string', false, 'label for bots'),
      p('room', 'string', false, 'room code to join'),
      p('create', 'boolean', false, 'create a new room and become its host'),
      p('token', 'string', false, 'seat token from welcome, to reconnect'),
      p('turnTimeoutSec', 'number', false, '1-3600: the server plays for you after this long without a move'),
    ],
    example: { t: 'hello', protocol: PROTOCOL_VERSION, kind: 'external', name: 'MyBot', room: 'ABCD' },
  },
  { t: 'describe', direction: 'client->server', who: 'anyone', summary: 'Ask for this document, tailored to your role and the current game state.', example: { t: 'describe' } },
  { t: 'ping', direction: 'client->server', who: 'anyone', summary: 'Keep-alive; the server answers with pong.', example: { t: 'ping' } },
  {
    t: 'command',
    direction: 'client->server',
    who: 'player',
    summary: 'Play a game command (see the commands list). Replied to with ack or reject if you include an id.',
    params: [p('id', 'integer', false, 'echoed back in ack/reject'), p('command', 'object', true, 'one of the commands')],
    example: { t: 'command', id: 1, command: { type: 'RollDice' } },
  },
  { t: 'addBot', direction: 'client->server', who: 'host', summary: 'Add a server-managed bot to the lobby.', params: [p('strategy', 'string', false, 'see enums.strategies')], example: { t: 'addBot', strategy: 'greedy' } },
  { t: 'kick', direction: 'client->server', who: 'host', summary: 'Remove a player from the lobby.', params: [p('player', 'string')], example: { t: 'kick', player: 'p3' } },
  { t: 'rematch', direction: 'client->server', who: 'player', summary: 'Once the game is over: start a new room with the same settings, rules and bots (or get the one someone already started). Everyone at the table is sent a rematch message.', example: { t: 'rematch' } },
  {
    t: 'admin',
    direction: 'client->server',
    who: 'host',
    summary: 'Host admin request; see the admin list. Replied to with adminResult.',
    params: [p('id', 'integer', false), p('request', 'object', true, '{action, ...} one of the admin actions')],
    example: { t: 'admin', id: 1, request: { action: 'status' } },
  },
  { t: 'welcome', direction: 'server->client', summary: 'Sent after a successful hello: room, your playerId, your token, whether you are host, and the server build id.' },
  { t: 'update', direction: 'server->client', summary: 'Sent after every change: events, your view, your legal moves.' },
  { t: 'ack', direction: 'server->client', summary: 'Your command (with an id) was accepted.' },
  { t: 'reject', direction: 'server->client', summary: 'Your command (with an id) was refused; error says why. Nothing changed.' },
  { t: 'adminResult', direction: 'server->client', summary: 'Reply to an admin request: {id, ok, data?, error?}.' },
  { t: 'api', direction: 'server->client', summary: 'Reply to describe (this document).' },
  { t: 'rematch', direction: 'server->client', summary: 'Someone started a rematch of this finished game: {room, by}. Join it with a normal hello {name, room}.' },
  {
    t: 'notice',
    direction: 'server->client',
    summary: 'Announcement from the host or the server operator: {kind, message, build?}. kind "reload" means the game was changed and clients should reload; "restart" means the server is restarting and you will reconnect; "info" is just a message.',
  },
  { t: 'error', direction: 'server->client', summary: 'Bad input, rate limit, protocol mismatch, kicked, etc.: {code, message}.' },
  { t: 'pong', direction: 'server->client', summary: 'Reply to ping.' },
];

export interface AdminDoc {
  action: string;
  summary: string;
  params: ParamDoc[];
  example: Record<string, unknown>;
}

export const ADMIN_DOCS: AdminDoc[] = [
  { action: 'status', summary: 'Connection status of seats, log length and divergence info.', params: [], example: { action: 'status' } },
  { action: 'verify', summary: 'Replay the log and compare it with the live state.', params: [], example: { action: 'verify' } },
  { action: 'inject', summary: 'Append an arbitrary event to the log (recorded in ops.log).', params: [p('event', 'object', true, '{type, ...}, e.g. AdminGrant {player, resources}')], example: { action: 'inject', event: { type: 'AdminGrant', player: 'p1', resources: { wood: 1 } } } },
  { action: 'fork', summary: 'Copy events 1..seq into a new room with the same seat tokens.', params: [p('seq', 'integer')], example: { action: 'fork', seq: 50 } },
  { action: 'botify', summary: 'Hand a seat to a built-in bot.', params: [p('player', 'string'), p('strategy', 'string', false)], example: { action: 'botify', player: 'p2' } },
  { action: 'acceptReplay', summary: 'After a divergence report, accept what the current code makes of the log.', params: [], example: { action: 'acceptReplay' } },
  {
    action: 'announce',
    summary: 'Send a notice to everyone connected to this room. With reload:true their browsers reload (use after changing rules or the client).',
    params: [p('message', 'string', true, 'up to 300 characters'), p('reload', 'boolean', false, 'ask clients to reload (default false)')],
    example: { action: 'announce', message: 'New rules are live', reload: true },
  },
];

export type Role = 'none' | 'player' | 'host';

export interface ApiDescription {
  protocol: number;
  build: string | null;
  you: { role: Role; playerId?: string; room?: string; phase?: string; note?: string };
  messages: (MessageDoc & { available: boolean })[];
  commands: (CommandDoc & { legalNow: boolean; parameterizedNow: boolean })[];
  admin: AdminDoc[];
  enums: { resources: readonly string[]; commodities: readonly string[]; expansions: readonly string[]; maps: { id: string; name: string; description: string; requires?: string }[]; rules: { id: string; description: string }[]; strategies: string[]; devCards: string[] };
  /** Command types you may send right now (from the live legal list). */
  legalNow: { commands: string[]; parameterized: string[] };
}

export interface DescribeContext {
  role: Role;
  build?: string | null;
  strategies?: string[];
  playerId?: string;
  room?: string;
  phase?: string;
  legal?: LegalActions;
}

export function describeApi(ctx: DescribeContext): ApiDescription {
  const { role } = ctx;
  const legalCommands: string[] = [...new Set((ctx.legal?.commands ?? []).map((c) => c.type))];
  const legalParam: string[] = [...new Set((ctx.legal?.parameterized ?? []).map((c) => c.type))];
  const rank: Record<NonNullable<MessageDoc['who']>, number> = { anyone: 0, player: 1, host: 2 };
  const have = role === 'none' ? 0 : role === 'player' ? 1 : 2;
  const msgAvailable = (m: MessageDoc) => m.direction === 'server->client' || rank[m.who ?? 'anyone'] <= have;
  return {
    protocol: PROTOCOL_VERSION,
    build: ctx.build ?? null,
    you: {
      role,
      ...(ctx.playerId ? { playerId: ctx.playerId } : {}),
      ...(ctx.room ? { room: ctx.room } : {}),
      ...(ctx.phase ? { phase: ctx.phase } : {}),
      ...(role === 'none' ? { note: 'Not in a room yet: send hello first. Commands listed are the ones a seated player can use; hostOnly ones are marked.' } : {}),
    },
    messages: MESSAGE_DOCS.filter(msgAvailable).map((m) => ({ ...m, available: true })),
    commands: COMMAND_DOCS.filter((c) => role === 'host' || role === 'none' || !c.hostOnly).map((c) => ({
      ...c,
      legalNow: legalCommands.includes(c.type),
      parameterizedNow: legalParam.includes(c.type),
    })),
    admin: role === 'host' ? ADMIN_DOCS : [],
    enums: {
      resources: RESOURCES,
      commodities: COMMODITIES,
      expansions: EXPANSIONS,
      maps: MAPS.map((m) => ({ id: m.id, name: m.name, description: m.description, ...(m.requires ? { requires: m.requires } : {}) })),
      rules: KNOWN_RULES.map((r) => ({ id: r.id, description: r.description })),
      strategies: ctx.strategies ?? [],
      devCards: ['knight', 'victoryPoint', 'roadBuilding', 'yearOfPlenty', 'monopoly'],
    },
    legalNow: { commands: legalCommands, parameterized: legalParam },
  };
}
