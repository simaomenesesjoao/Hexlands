import { COST, canAfford, total } from './resources.ts';
import { losableCities, metropolisBlocked, metropolisVertices, placementsLeft, shipEdgesLeft } from './decide-ext.ts';
import {
  bankRatio,
  citiesKnights,
  improveCost,
  improvementLevel,
  knightCount,
  knightReach,
  knightsOfPlayer,
  knightsOf,
  movableShips,
  openEnds,
  placeSpots,
  shipsOf,
  edgeSurface,
  networkVertices,
  playableDev,
  player,
  publicVictoryPoints,
  seafarers,
  shipMoveError,
  tileOf,
  topo,
  validCities,
  validEdges,
  validShipEdges,
  validVertices,
  vertexFree,
  victimsAt,
  wallsOf,
  IMPROVE_MAX,
  KNIGHTS_PER_LEVEL,
  MAX_OPEN_TRADES,
  MIGHTY_KNIGHT_POLITICS,
  minPlayersOf,
} from './rules.ts';
import {
  CARDS,
  COMMODITIES,
  RESOURCES,
  TRACKS,
  type Card,
  type Command,
  type GameState,
  type Res,
  type Pending,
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
        // on the coast a ship may stand in for the road
        if (seafarers(s) && st.lastSettlement) {
          for (const edge of topo(s).vertexEdges[st.lastSettlement]) if (!s.roads[edge] && !shipsOf(s)[edge] && edgeSurface(s, edge).sea) commands.push({ type: 'BuildShip', player: id, edge });
        }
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
  if (turn.step === 'gold' && turn.gold?.[id] !== undefined) {
    parameterized.push({ type: 'ChooseGold', count: turn.gold[id] });
  }
  const pend = turn.step === 'choice' ? turn.pending?.[0] : undefined;
  if (pend && pend.player === id) decisionMoves(s, id, pend, commands, parameterized);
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

  /** Cities & Knights: knights, walls, improvements and progress cards. */
  const ckMoves = () => {
    const mineK = knightsOfPlayer(s, id);
    if (canAfford(p.hand, COST.knight) && knightCount(s, id, 1) < KNIGHTS_PER_LEVEL) {
      for (const vertex of networkVertices(s, id)) {
        if (vertexFree(s, vertex) && topo(s).vertexHexes[vertex].some((h) => tileOf(s, h)!.terrain !== 'sea')) commands.push({ type: 'HireKnight', player: id, vertex });
      }
    }
    for (const [vertex, k] of mineK) {
      if (!k.active && canAfford(p.hand, COST.activate)) commands.push({ type: 'ActivateKnight', player: id, vertex });
      const target = k.level + 1;
      const free = (turn.freePromotions ?? 0) > 0;
      if (k.level < 3 && !turn.knightsPromoted?.includes(vertex) && (free || canAfford(p.hand, COST.knight)) && knightCount(s, id, (target as 2 | 3)) < KNIGHTS_PER_LEVEL && (target < 3 || improvementLevel(p, 'politics') >= MIGHTY_KNIGHT_POLITICS)) {
        commands.push({ type: 'PromoteKnight', player: id, vertex });
      }
      if (k.active && !turn.knightsUsed?.includes(vertex) && !turn.knightsFresh?.includes(vertex)) {
        const reach = knightReach(s, id, vertex);
        for (const to of [...reach.free, ...reach.displace]) commands.push({ type: 'MoveKnight', player: id, from: vertex, to });
      }
    }
    if (canAfford(p.hand, COST.wall) && p.pieces.wall > 0) {
      for (const [vertex, b] of Object.entries(s.buildings)) {
        if (b.owner === id && b.kind === 'city' && !wallsOf(s)[vertex]) commands.push({ type: 'BuildWall', player: id, vertex });
      }
    }
    if (Object.values(s.buildings).some((b) => b.owner === id && b.kind === 'city')) {
      for (const track of TRACKS) {
        if (improvementLevel(p, track) < IMPROVE_MAX && canAfford(p.hand, improveCost(s, p, track)) && !metropolisBlocked(s, id, track, improvementLevel(p, track) + 1)) commands.push({ type: 'Improve', player: id, track });
      }
    }
    const my = publicVictoryPoints(s, id);
    const others = s.players.filter((o) => o.id !== id);
    const richer = others.filter((o) => publicVictoryPoints(s, o.id) > my);
    const levelOrRicher = others.filter((o) => publicVictoryPoints(s, o.id) >= my);
    const t = topo(s);
    for (const card of new Set(p.progress.map((c) => c.card))) {
      const play = (extra: Partial<Extract<Command, { type: 'PlayProgress' }>> = {}) => commands.push({ type: 'PlayProgress', player: id, card, ...extra });
      switch (card) {
        case 'irrigation': case 'mining': case 'medicine': case 'crane': case 'smith':
          play();
          break;
        case 'warlord':
          if (mineK.length > 0) play();
          break;
        case 'buildRoads':
          if ((p.pieces.road > 0 || p.pieces.ship > 0) && (validEdges(s, id, false).length > 0 || shipEdgesLeft(s, id))) play();
          break;
        case 'bishop':
          if (s.barbarians.attacks > 0) play();
          break;
        case 'saboteur':
          if (levelOrRicher.some((o) => total(o.hand) >= 2)) play();
          break;
        case 'wedding':
          if (richer.some((o) => total(o.hand) > 0)) play();
          break;
        case 'resourceMonopoly':
          for (const resource of RESOURCES) play({ resource });
          break;
        case 'tradeMonopoly':
          for (const resource of COMMODITIES) play({ resource });
          break;
        case 'merchantFleet':
          for (const resource of CARDS) play({ resource });
          break;
        case 'masterMerchant':
          // the cards are the player's pick from the victim's hand, which the card lets them see
          for (const o of richer) for (const cards of handsOf(o.hand, Math.min(2, total(o.hand)))) if (total(cards) > 0) play({ victim: o.id, cards });
          break;
        case 'engineer':
          if (p.pieces.wall > 0) for (const [vertex, b] of Object.entries(s.buildings)) if (b.owner === id && b.kind === 'city' && !wallsOf(s)[vertex]) play({ vertex });
          break;
        case 'inventor': {
          const hexes = s.tiles.filter((x) => !x.hidden && x.number !== null && ![2, 12, 6, 8].includes(x.number)).map((x) => x.id);
          if (hexes.length >= 2) parameterized.push({ type: 'Inventor', hexes });
          break;
        }
        case 'diplomat':
          for (const edge of t.edges) if ((s.roads[edge] || shipsOf(s)[edge]) && openEnds(s, edge)) play({ edge });
          break;
        case 'intrigue':
          for (const v of networkVertices(s, id)) if (knightsOf(s)[v] && knightsOf(s)[v].owner !== id) play({ vertex: v });
          break;
        case 'spy':
          for (const o of others) if (o.progress.length > 0) play({ victim: o.id });
          break;
        case 'deserter':
          for (const o of others) if (knightsOfPlayer(s, o.id).length > 0) play({ victim: o.id });
          break;
        case 'merchant':
          for (const x of s.tiles) if (!x.hidden && x.terrain !== 'sea' && x.terrain !== 'gold' && t.hexVertices[x.id].some((v) => s.buildings[v]?.owner === id)) play({ hexes: [x.id] });
          break;
        case 'commercialHarbor':
          if (others.some((o) => COMMODITIES.some((c) => o.hand[c] > 0))) for (const resource of RESOURCES) if (p.hand[resource] > 0) play({ resource });
          break;
      }
    }
  };

  /** Cities & Knights: an active knight next to the robber may chase it off. */
  const chaseMoves = () => {
    if (!citiesKnights(s) || s.barbarians.attacks === 0) return;
    for (const piece of ['robber', 'pirate'] as const) {
      const at = piece === 'robber' ? s.robber : s.pirate;
      if (!at) continue;
      const around = new Set(topo(s).hexVertices[at]);
      for (const [vertex, k] of knightsOfPlayer(s, id)) {
        if (k.active && around.has(vertex) && !turn.knightsUsed?.includes(vertex) && !turn.knightsFresh?.includes(vertex)) {
          commands.push(piece === 'pirate' ? { type: 'ChaseRobber', player: id, vertex, pirate: true } : { type: 'ChaseRobber', player: id, vertex });
        }
      }
    }
  };

  switch (turn.step) {
    case 'roll':
      commands.push({ type: 'RollDice', player: id });
      devMoves();
      chaseMoves();
      // the Alchemist is played before rolling: any pair of dice
      if (citiesKnights(s) && p.progress.some((c) => c.card === 'alchemist') && !turn.fixedDice) {
        for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) commands.push({ type: 'PlayProgress', player: id, card: 'alchemist', dice: [a, b] });
      }
      break;
    case 'robber':
      // land hexes move the robber, water hexes the pirate (fogged hexes are neither)
      // after a knight chased one of them away, or a Bishop card, only that piece may move
      for (const t of s.tiles) {
        if (t.id === s.robber || t.id === s.pirate || t.hidden) continue;
        const sea = t.terrain === 'sea';
        if ((turn.bishop || turn.chase === 'robber') && sea) continue;
        if (turn.chase === 'pirate' && !sea) continue;
        commands.push({ type: 'MoveRobber', player: id, hex: t.id });
      }
      break;
    case 'steal':
      for (const victim of victimsAt(s, turn.stealHex ?? s.robber!, id)) commands.push({ type: 'StealFrom', player: id, victim });
      break;
    case 'roadBuilding':
      if (turn.freeKind !== 'ship') for (const edge of validEdges(s, id, false)) commands.push({ type: 'BuildRoad', player: id, edge });
      if (turn.freeKind !== 'road' && p.pieces.ship > 0) for (const edge of validShipEdges(s, id)) commands.push({ type: 'BuildShip', player: id, edge });
      break;
    case 'main': {
      if (canAfford(p.hand, COST.road)) {
        for (const edge of validEdges(s, id, false)) commands.push({ type: 'BuildRoad', player: id, edge });
      }
      if (canAfford(p.hand, COST.settlement)) {
        for (const vertex of validVertices(s, id, false)) commands.push({ type: 'BuildSettlement', player: id, vertex });
      }
      if (canAfford(p.hand, turn.cityDiscount ? COST.cityMedicine : COST.city)) {
        for (const vertex of validCities(s, id)) commands.push({ type: 'BuildCity', player: id, vertex });
      }
      if (canAfford(p.hand, COST.dev) && s.devDeck.length > 0) commands.push({ type: 'BuyDevCard', player: id });
      devMoves();
      if (seafarers(s)) {
        if (canAfford(p.hand, COST.ship) && p.pieces.ship > 0) {
          for (const edge of validShipEdges(s, id)) commands.push({ type: 'BuildShip', player: id, edge });
        }
        if (!turn.shipMoved) {
          const to = topo(s).edges;
          for (const from of movableShips(s, id)) {
            for (const edge of to) if (shipMoveError(s, id, from, edge) === null) commands.push({ type: 'MoveShip', player: id, from, to: edge });
          }
        }
      }
      if (citiesKnights(s)) ckMoves();
      chaseMoves();
      for (const give of CARDS) {
        const ratio = bankRatio(s, id, give);
        if (p.hand[give] < ratio) continue;
        for (const get of CARDS) {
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
  } else if (s.turn.step === 'gold') {
    order.push(...Object.keys(s.turn.gold ?? {}));
  } else if (s.turn.step === 'choice') {
    const first = s.turn.pending?.[0];
    if (first) order.push(first.player);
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


/** Every way to pick `n` cards from a hand (as a bundle). */
function handsOf(hand: Res, n: number): Res[] {
  const kinds = CARDS.filter((c) => (hand[c] ?? 0) > 0);
  const out: Res[] = [];
  const rec = (i: number, left: number, acc: Res) => {
    if (left === 0) return void out.push({ ...acc });
    if (i >= kinds.length) return;
    const k = kinds[i];
    for (let take = Math.min(hand[k] ?? 0, left); take >= 0; take--) rec(i + 1, left - take, take ? { ...acc, [k]: take } : acc);
  };
  rec(0, n, {});
  return out;
}

/** The moves that answer a pending decision. */
function decisionMoves(s: GameState, id: PlayerId, pend: Pending, commands: Command[], parameterized: ParamSpec[]) {
  const me = player(s, id)!;
  switch (pend.kind) {
    case 'place':
      // Treason may set down a weaker knight; the plain command places the strongest one available, `level` picks another
      for (const vertex of placeSpots(s, id)) commands.push({ type: 'PlaceKnight', player: id, vertex });
      break;
    case 'giveKnight':
      for (const [vertex] of knightsOfPlayer(s, id)) commands.push({ type: 'GiveKnight', player: id, vertex });
      break;
    case 'loseCity':
      for (const vertex of losableCities(s, id)) commands.push({ type: 'LoseCity', player: id, vertex });
      break;
    case 'progressPick':
      for (const track of TRACKS) if (s.progressDecks[track].length > 0) commands.push({ type: 'PickProgressDeck', player: id, track });
      break;
    case 'progressOverflow':
      for (const card of new Set(me.progress.map((c) => c.card))) commands.push({ type: 'DiscardProgress', player: id, card });
      break;
    case 'giveCards': {
      const need = pend.commodityOnly ? (COMMODITIES.some((c) => me.hand[c] > 0) ? 1 : 0) : Math.min(pend.count, total(me.hand));
      for (const cards of handsOf(me.hand, need)) {
        if (pend.commodityOnly && RESOURCES.some((r) => cards[r])) continue;
        commands.push({ type: 'GiveCards', player: id, cards });
      }
      break;
    }
    case 'spy':
      for (const card of new Set(player(s, pend.victim)!.progress.map((c) => c.card))) commands.push({ type: 'TakeProgress', player: id, card });
      break;
    case 'metropolis': {
      const used = metropolisVertices(s);
      for (const [vertex, b] of Object.entries(s.buildings)) if (b.owner === id && b.kind === 'city' && !used.has(vertex)) commands.push({ type: 'ChooseMetropolis', player: id, vertex });
      break;
    }
    case 'pick':
      parameterized.push({ type: 'ChooseGold', count: pend.count, allowed: pend.allowed });
      break;
  }
}
void ({} as Card);
void placementsLeft;
