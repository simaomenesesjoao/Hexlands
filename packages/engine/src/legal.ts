import { COST, canAfford, total } from './resources.ts';
import {
  bankRatio,
  playableDev,
  player,
  validCities,
  validEdges,
  validVertices,
  victimsAt,
  MAX_OPEN_TRADES,
  minPlayersOf,
} from './rules.ts';
import {
  RESOURCES,
  type Command,
  type GameState,
  type LegalActions,
  type ParamSpec,
  type PlayerId,
} from './types.ts';

/**
 * Everything `player` may do right now. Enumerable commands are listed concretely; commands whose
 * parameters are free-form are listed as `parameterized` specs. Host-only `SetRule` is deliberately
 * not listed: rule toggles are a host/admin action, never something a bot should do on its own.
 */
export function legalCommands(s: GameState, id: PlayerId): LegalActions {
  const commands: Command[] = [];
  const parameterized: ParamSpec[] = [];
  const p = player(s, id);
  if (!p || s.phase === 'finished') return { commands, parameterized };

  if (s.phase === 'lobby') {
    commands.push({ type: 'LeaveGame', player: id });
    if (s.hostId === id) {
      if (s.players.length >= minPlayersOf(s)) commands.push({ type: 'StartGame', player: id });
    }
    return { commands, parameterized };
  }

  if (s.phase === 'setup') {
    const st = s.setup!;
    if (st.order[st.index] === id) {
      if (st.expect === 'settlement') {
        for (const vertex of validVertices(s, id, true)) commands.push({ type: 'BuildSettlement', player: id, vertex });
      } else {
        for (const edge of validEdges(s, id, true)) commands.push({ type: 'BuildRoad', player: id, edge });
      }
    }
    return { commands, parameterized };
  }

  const turn = s.turn!;
  // Responses to a pending trade are available to non-proposers.
  for (const t of s.trades) {
    if (t.from === id || (t.to && !t.to.includes(id)) || t.responses[id] !== undefined) continue;
    commands.push({ type: 'RespondTrade', player: id, tradeId: t.id, accept: false });
    if (canAfford(p.hand, t.get)) commands.push({ type: 'RespondTrade', player: id, tradeId: t.id, accept: true });
  }
  if (turn.step === 'discard' && turn.discards[id] !== undefined) {
    parameterized.push({ type: 'Discard', count: turn.discards[id] });
  }
  if (turn.player !== id) return { commands, parameterized };

  const devMoves = () => {
    if (playableDev(s, id, 'knight')) commands.push({ type: 'PlayKnight', player: id });
    if (playableDev(s, id, 'roadBuilding') && p.pieces.road > 0 && validEdges(s, id, false).length > 0) {
      commands.push({ type: 'PlayRoadBuilding', player: id });
    }
    if (playableDev(s, id, 'yearOfPlenty')) {
      for (let i = 0; i < RESOURCES.length; i++) {
        for (let j = i; j < RESOURCES.length; j++) {
          const a = RESOURCES[i];
          const b = RESOURCES[j];
          const need = a === b ? { [a]: 2 } : { [a]: 1, [b]: 1 };
          if (canAfford(s.bank, need)) {
            commands.push({ type: 'PlayYearOfPlenty', player: id, resources: [a, b] });
          }
        }
      }
    }
    if (playableDev(s, id, 'monopoly')) {
      for (const resource of RESOURCES) commands.push({ type: 'PlayMonopoly', player: id, resource });
    }
  };

  switch (turn.step) {
    case 'roll':
      commands.push({ type: 'RollDice', player: id });
      devMoves();
      break;
    case 'robber':
      for (const t of s.tiles) if (t.id !== s.robber) commands.push({ type: 'MoveRobber', player: id, hex: t.id });
      break;
    case 'steal':
      for (const victim of victimsAt(s, s.robber!, id)) commands.push({ type: 'StealFrom', player: id, victim });
      break;
    case 'roadBuilding':
      for (const edge of validEdges(s, id, false)) commands.push({ type: 'BuildRoad', player: id, edge });
      break;
    case 'main': {
      if (canAfford(p.hand, COST.road)) {
        for (const edge of validEdges(s, id, false)) commands.push({ type: 'BuildRoad', player: id, edge });
      }
      if (canAfford(p.hand, COST.settlement)) {
        for (const vertex of validVertices(s, id, false)) commands.push({ type: 'BuildSettlement', player: id, vertex });
      }
      if (canAfford(p.hand, COST.city)) {
        for (const vertex of validCities(s, id)) commands.push({ type: 'BuildCity', player: id, vertex });
      }
      if (canAfford(p.hand, COST.dev) && s.devDeck.length > 0) commands.push({ type: 'BuyDevCard', player: id });
      devMoves();
      for (const give of RESOURCES) {
        const ratio = bankRatio(s, id, give);
        if (p.hand[give] < ratio) continue;
        for (const get of RESOURCES) {
          if (get !== give && s.bank[get] >= 1) commands.push({ type: 'BankTrade', player: id, give, get });
        }
      }
      const mine = s.trades.filter((t) => t.from === id);
      if (total(p.hand) > 0 && mine.length < MAX_OPEN_TRADES) parameterized.push({ type: 'ProposeTrade' });
      for (const t of mine) {
        commands.push({ type: 'CancelTrade', player: id, tradeId: t.id });
        for (const [other, ok] of Object.entries(t.responses)) {
          const o = player(s, other);
          if (ok && o && canAfford(p.hand, t.give) && canAfford(o.hand, t.get)) {
            commands.push({ type: 'ConfirmTrade', player: id, tradeId: t.id, with: other });
          }
        }
      }
      commands.push({ type: 'EndTurn', player: id });
      break;
    }
  }
  return { commands, parameterized };
}


/**
 * Seats that currently have something they are expected to do, most urgent first. Used by the bot
 * driver and the simulator: setup placements, discards, trade responses, then the turn player.
 */
export function playersToAct(s: GameState): PlayerId[] {
  if (s.phase === 'setup' && s.setup) return [s.setup.order[s.setup.index]];
  if (s.phase !== 'playing' || !s.turn) return [];
  const order: PlayerId[] = [];
  if (s.turn.step === 'discard') {
    order.push(...Object.keys(s.turn.discards));
  } else {
    for (const t of s.trades) {
      for (const p of s.players) {
        if (p.id !== t.from && t.responses[p.id] === undefined && (!t.to || t.to.includes(p.id)) && !order.includes(p.id)) {
          order.push(p.id);
        }
      }
    }
    order.push(s.turn.player);
  }
  return order;
}
