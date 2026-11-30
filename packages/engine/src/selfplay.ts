import { chooseCommand, STRATEGIES } from './bots.ts';
import { Ledger } from './ledger.ts';
import { decide } from './decide.ts';
import { stateHash } from './hash.ts';
import { legalCommands, playersToAct } from './legal.ts';
import { applyEvent, initialState, replay } from './reducer.ts';
import { CARDS, type Command, type GameEvent, type GameState, type PlayerId, type SettingsPatch } from './types.ts';
import { mulberry32, type Rng } from './rng.ts';
import { bankSize } from './resources.ts';
import { longestRoadLength, player, topo } from './rules.ts';
import { viewFor } from './views.ts';

export interface RunOptions {
  seed: number;
  /** One strategy id per seat. */
  strategies: string[];
  maxSteps?: number;
  /** Rules enabled at the start (or via `togglesAt`). */
  rules?: string[];
  /** Enable rules mid-game: event index -> rule ids. */
  togglesAt?: Record<number, string[]>;
  /** Called after every accepted command. */
  onStep?: (state: GameState, events: GameEvent[], cmd: Command) => void;
  /** Minimum players setting (tests use 2 or 3). */
  minPlayers?: number;
  /** Lobby settings to apply before the game starts (map, discard limit, points to win). */
  settings?: SettingsPatch;
}

export interface RunResult {
  events: GameEvent[];
  state: GameState;
  steps: number;
  turns: number;
  finished: boolean;
  stuck: boolean;
}

export function runGame(opts: RunOptions): RunResult {
  const rng = mulberry32(opts.seed);
  const botRng = mulberry32(opts.seed ^ 0x9e3779b9);
  const events: GameEvent[] = [];
  let state = initialState();
  const push = (evs: GameEvent[]) => {
    for (const e of evs) {
      events.push(e);
      state = applyEvent(state, e);
    }
  };
  const n = opts.strategies.length;
  const mustOk = (cmd: Command) => {
    const d = decide(state, cmd, { rng });
    if (!d.ok) throw new Error(`lobby command rejected: ${d.error}`);
    events.push(...d.events);
    state = d.state;
  };
  push([
    {
      type: 'GameCreated',
      gameId: `sim-${opts.seed}`,
      settings: { minPlayers: opts.minPlayers ?? 2, maxPlayers: Math.max(4, n) },
    },
  ]);
  const ids: PlayerId[] = [];
  opts.strategies.forEach((strategy, i) => {
    const id = `p${i + 1}`;
    ids.push(id);
    mustOk({ type: 'JoinGame', player: id, name: `Bot ${i + 1}`, kind: 'bot', strategy });
  });
  // Make sure there is a host even though everyone is a bot.
  push([{ type: 'PlayerControllerChanged', player: ids[0], kind: 'human', strategy: opts.strategies[0] }]);
  for (const r of opts.rules ?? []) mustOk({ type: 'SetRule', player: ids[0], rule: r, enabled: true });
  if (opts.settings) mustOk({ type: 'SetSettings', player: ids[0], ...opts.settings });
  mustOk({ type: 'StartGame', player: ids[0] });

  const maxSteps = opts.maxSteps ?? 20000;
  const ledgers = new Map<PlayerId, Ledger>();
  let steps = 0;
  let stuck = false;
  while (state.phase !== 'finished' && steps < maxSteps) {
    const toggles = opts.togglesAt?.[events.length];
    if (toggles) for (const r of toggles) mustOk({ type: 'SetRule', player: ids[0], rule: r, enabled: true });

    let acted = false;
    for (const id of playersToAct(state)) {
      const legal = legalCommands(state, id);
      if (legal.commands.length === 0 && legal.parameterized.length === 0) continue;
      const seatStrategy = STRATEGIES[player(state, id)!.strategy ?? 'random'] ?? STRATEGIES.random;
      const view = viewFor(state, id);
      const ledger = ledgers.get(id) ?? ledgers.set(id, new Ledger(id)).get(id)!;
      ledger.sync(events);
      const cmd = chooseCommand(seatStrategy, view, legal, botRng, ledger);
      if (!cmd) continue;
      const d = decide(state, cmd, { rng });
      if (!d.ok) throw new Error(`bot command rejected: ${d.error} ${JSON.stringify(cmd)}`);
      events.push(...d.events);
      state = d.state;
      opts.onStep?.(state, d.events, cmd);
      steps++;
      acted = true;
      break;
    }
    if (!acted) {
      stuck = true;
      break;
    }
  }
  return {
    events,
    state,
    steps,
    turns: state.turn?.number ?? 0,
    finished: state.phase === 'finished',
    stuck,
  };
}

// ------------------------------------------------------------- invariants

/**
 * Throws with a descriptive message when the state violates an invariant. `structural` checks
 * (conservation, pieces, distance rule) hold after every single event; the full set (awards, step
 * consistency) only holds at command boundaries, where derived events have been emitted.
 */
export function checkInvariants(s: GameState, level: 'full' | 'structural' = 'full'): void {
  const fail = (m: string): never => {
    throw new Error(`invariant violated: ${m}`);
  };
  if (s.phase === 'lobby') return;
  for (const r of CARDS) {
    let sum = s.bank[r];
    if (s.bank[r] < 0) fail(`bank ${r} negative`);
    for (const p of s.players) {
      if (p.hand[r] < 0) fail(`${p.id} has negative ${r}`);
      sum += p.hand[r];
    }
    if (sum !== bankSize(r)) fail(`resource ${r} not conserved: ${sum}`);
  }
  for (const p of s.players) {
    let settlements = 0;
    let cities = 0;
    for (const b of Object.values(s.buildings)) {
      if (b.owner !== p.id) continue;
      if (b.kind === 'settlement' && !b.fallen) settlements++;
      else cities++; // a fallen city is still a city piece
    }
    const roads = Object.values(s.roads).filter((o) => o === p.id).length;
    if (p.pieces.road + roads !== 15) fail(`${p.id} road pieces off`);
    if (p.pieces.ship + Object.values(s.ships).filter((o) => o === p.id).length !== 15) fail(`${p.id} ship pieces off`);
    if (p.pieces.wall + Object.keys(s.walls).filter((v) => s.buildings[v]?.owner === p.id).length !== 3) fail(`${p.id} wall pieces off`);
    for (const v of Object.keys(s.walls)) if (s.buildings[v]?.kind !== 'city') fail(`wall without a city at ${v}`);
    for (const v of Object.keys(s.knights)) {
      if (s.buildings[v]) fail(`knight on a building at ${v}`);
    }
    for (const level of [1, 2, 3]) {
      if (Object.values(s.knights).filter((k) => k.owner === p.id && k.level === level).length > 2) fail(`${p.id} has too many level ${level} knights`);
    }
    if (p.pieces.settlement + settlements !== 5) fail(`${p.id} settlement pieces off`);
    if (p.pieces.city + cities !== 4) fail(`${p.id} city pieces off`);
    if (p.pieces.road < 0 || p.pieces.settlement < 0 || p.pieces.city < 0) fail(`${p.id} negative pieces`);
    if (p.knightsPlayed < 0) fail('negative knights');
  }
  // distance rule
  const t = topo(s);
  for (const v of Object.keys(s.buildings)) {
    for (const nb of t.vertexNeighbors[v]) if (s.buildings[nb]) fail(`adjacent buildings at ${v}`);
  }
  if (level === 'structural') return;
  // awards
  if (s.longestRoad.player) {
    const len = longestRoadLength(s, s.longestRoad.player);
    if (len < 5 || len !== s.longestRoad.length) fail('longest road holder length mismatch');
    for (const p of s.players) if (longestRoadLength(s, p.id) > len) fail('someone has a longer road');
  } else {
    for (const p of s.players) {
      // nobody holds it: either no one has 5, or there is an unresolved tie
      const len = longestRoadLength(s, p.id);
      if (len >= 5) {
        const same = s.players.filter((q) => longestRoadLength(s, q.id) === len).length;
        const longer = s.players.some((q) => longestRoadLength(s, q.id) > len);
        if (!longer && same === 1) fail('unawarded longest road');
      }
    }
  }
  if (s.largestArmy.player) {
    const k = player(s, s.largestArmy.player)!.knightsPlayed;
    if (k < 3) fail('largest army below 3');
    for (const p of s.players) if (p.knightsPlayed > k) fail('someone has a bigger army');
  }
  const devInHands = s.players.reduce((a, p) => a + p.dev.length, 0);
  if (s.devDeck.length + devInHands > 25) fail('too many dev cards');
  if (s.trades.length > 0 && s.turn && s.turn.step !== 'main') fail('trade pending outside main step');
  if (s.turn && s.turn.step === 'discard' && Object.keys(s.turn.discards).length === 0) fail('empty discard step');
  if (s.turn && s.turn.step === 'choice' && !(s.turn.pending && s.turn.pending.length > 0)) fail('choice step without a decision waiting');
  if (s.turn && s.turn.step !== 'choice' && s.turn.pending && s.turn.pending.length > 0) fail('decision waiting outside the choice step');
  if (s.turn && s.turn.step === 'gold' && Object.keys(s.turn.gold ?? {}).length === 0) fail('empty gold step');
  for (const t of s.tiles) if (t.hidden && t.terrain !== 'sea' && Object.keys(s.buildings).some((v) => topo(s).vertexHexes[v].includes(t.id))) fail(`building next to the fog at ${t.id}`);
}

export function checkReplay(events: readonly GameEvent[], state: GameState): void {
  const again = replay(events);
  if (stateHash(again) !== stateHash(state)) throw new Error('replay hash differs from live state');
}

export type { Rng };
