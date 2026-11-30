import './style.css';
import { type Command, type GameEvent } from '@hexlands/engine';
import { $, h } from './dom.ts';
import { bundleText, describeEvent, fmtLeft } from './format.ts';
import { Net, type Notice, type Update } from './net.ts';
import { playBell, playDice, playFanfare, playTrade, playYourTurn } from './sound.ts';
import { alertPlayer, botOffersMuted, setBaseTitle } from './notify.ts';
import { newState, zeroBundle, type LogLine, type Modal } from './state.ts';
import { flightsFor, playFlights } from './fly.ts';
import { newStats, recordStats } from './stats.ts';
import { installTips } from './tip.ts';
import { needsConfirm, renderConnect, renderGame, renderLobby, renderModal, renderOverlay, type Actions } from './ui.ts';

installTips();
const state = newState();
const root = $('#app')!;

const pendingAdmin = new Map<number, string>();

// Build this page was served with (the server injects it); a different build in `welcome` means
// the game was updated while this page was open.
const loadedBuild = document.querySelector<HTMLMetaElement>('meta[name="hexlands-build"]')?.content ?? null;
const RELOADED_KEY = 'hexlands.reloaded';

function store(op: 'get' | 'set' | 'del', key: string, value = ''): string | null {
  try {
    if (op === 'set') sessionStorage.setItem(key, value);
    else if (op === 'del') sessionStorage.removeItem(key);
    else return sessionStorage.getItem(key);
  } catch {
    /* storage unavailable: the reload still happens, just without the follow-up message */
  }
  return null;
}

function reloadSoon(message: string, build?: string): void {
  // Guard against a loop if the served files didn't change after reloading.
  if (build && store('get', RELOADED_KEY + '.build') === build) return;
  if (build) store('set', RELOADED_KEY + '.build', build);
  store('set', RELOADED_KEY, message);
  state.notice = { text: `${message} Reloading…`, kind: 'info' };
  render();
  window.setTimeout(() => void reloadWhenUp(), 2500);
}

/** Reload only once the server answers: an update is often followed by a restart, and a reload into a server that is down shows the browser's error page. */
async function reloadWhenUp(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch('/api/info', { cache: 'no-store' });
      if (r.ok) break;
    } catch {
      /* down: try again in a second */
    }
    await new Promise((r) => window.setTimeout(r, 1000));
  }
  location.reload();
}

const afterReload = store('get', RELOADED_KEY);
if (afterReload) {
  store('del', RELOADED_KEY);
  state.notice = { text: `Updated: ${afterReload}`, kind: 'info' };
  window.setTimeout(() => {
    state.notice = null;
    render();
  }, 8000);
}

const net = new Net({
  onConnection(c) {
    state.conn = c;
    render();
  },
  onWelcome(w) {
    state.welcome = w;
    state.restarting = false;
    if (!state.notice || state.notice.kind === 'error') state.notice = null;
    if (loadedBuild && w.build && w.build !== loadedBuild) reloadSoon('The game was updated.', w.build);
    render();
  },
  onNotice(n: Notice) {
    if (n.kind === 'reload') return reloadSoon(n.message, undefined);
    if (n.kind === 'restart') state.restarting = true;
    state.notice = { text: n.message, kind: 'info' };
    render();
    window.setTimeout(() => {
      if (state.notice?.text === n.message) {
        state.notice = null;
        render();
      }
    }, 10000);
  },
  onUpdate(u) {
    ingest(u);
    render();
  },
  onError(code, message) {
    state.notice = { text: message, kind: 'error' };
    if (code === 'bad_token' || code === 'kicked' || code === 'protocol') {
      state.welcome = null;
      state.update = null;
    }
    render();
    window.setTimeout(() => {
      if (state.notice?.text === message) {
        state.notice = null;
        render();
      }
    }, 6000);
  },
  onReply(id, ok, error, data) {
    const label = pendingAdmin.get(id);
    if (label !== undefined) {
      pendingAdmin.delete(id);
      state.adminOut = ok ? `${label}: ok\n${JSON.stringify(data ?? {}, null, 2)}` : `${label}: failed — ${error}`;
      render();
      return;
    }
    if (!ok && error) {
      state.notice = { text: error, kind: 'error' };
      render();
      window.setTimeout(() => {
        if (state.notice?.text === error) {
          state.notice = null;
          render();
        }
      }, 4000);
    }
  },
  onLeft() {
    actions_onLeft();
  },
  onRematch(r) {
    state.rematch = { room: r.room, by: r.by };
    if (state.rematchAsked) actions.joinRematch();
    else render();
  },
});

/** Fold an update into the log, dice and highlight state. */
/** Remember what just happened so the renderer can animate it (see Fx in state.ts). */
function recordFx(events: GameEvent[], view: Update['view'], prev: Update['view'] | undefined): void {
  const me = view.me;
  const name = (id: string) => (id === me ? 'You' : (view.players.find((p) => p.id === id)?.name ?? id));
  let road = prev?.longestRoad.player ?? null;
  let army = prev?.largestArmy.player ?? null;
  const fx = state.fx;
  const now = Date.now();
  for (const e of events) {
    switch (e.type) {
      case 'DiceRolled':
        fx.dice = now;
        break;
      case 'SettlementBuilt':
        fx.built[`v:${e.vertex}:settlement`] = now;
        break;
      case 'CityBuilt':
        fx.built[`v:${e.vertex}:city`] = now;
        break;
      case 'RoadBuilt':
        fx.built[`e:${e.edge}`] = now;
        break;
      case 'RobberMoved':
        fx.robber = now;
        break;
      case 'ShipBuilt':
        fx.built[`e:${e.edge}`] = now;
        break;
      case 'ShipMoved':
        fx.built[`e:${e.to}`] = now;
        break;
      case 'KnightHired':
        fx.built[`k:${e.vertex}`] = now;
        break;
      case 'KnightMoved':
        fx.built[`k:${e.to}`] = now;
        break;
      case 'BarbarianAttack':
        fx.notices.push({ icon: e.won ? '🛡' : '🔥', text: e.won ? `The barbarians are beaten back! (${e.strength} vs ${e.defence})${e.defenders.length ? ` · ${name(e.defenders[0])} is Defender of Catan (+1)` : ''}` : `The barbarians attack and win (${e.strength} vs ${e.defence})${e.pillaged.length ? ` · ${e.pillaged.map(name).join(', ')} lose${e.pillaged.length === 1 && e.pillaged[0] !== me ? 's' : ''} a city` : ''}`, at: now, kind: e.won ? 'award' : 'threat' });
        break;
      case 'MetropolisChanged':
        fx.award[e.player] = now;
        fx.notices.push({ icon: '🏙', text: `${name(e.player)} ${e.player === me ? 'build' : 'builds'} a metropolis (+2 points)`, at: now });
        break;
      case 'TreasureTaken':
        fx.notices.push({ icon: '💎', text: `${name(e.player)} ${e.player === me ? 'find' : 'finds'} a treasure!`, at: now });
        break;
      case 'HexDiscovered':
        fx.built[`h:${e.hex}`] = now;
        break;
      case 'ResourcesProduced':
        // cards fly from their tiles to the players once the dice have settled and the screen is drawn
        window.setTimeout(() => playFlights(flightsFor(view, e), me), e.reason === 'roll' ? 1100 : 0);
        for (const [player, gain] of Object.entries(e.gains)) for (const [res, n] of Object.entries(gain)) if (n) fx.gains.push({ player, res, n, at: now });
        break;
      case 'TurnStarted':
        fx.rows[e.player] = { kind: 'turn', at: now };
        if (e.player === me) fx.banner = { player: e.player, at: now, text: "It's your turn" };
        break;
      case 'TradeCompleted':
        fx.rows[e.from] = { kind: 'trade', at: now };
        fx.rows[e.with] = { kind: 'trade', at: now };
        break;
      case 'ResourceStolen':
        fx.rows[e.from] = { kind: 'stolen', at: now };
        fx.rows[e.to] = { kind: 'steal', at: now };
        break;
      case 'LongestRoadChanged':
      case 'LargestArmyChanged':
        if (e.player) {
          fx.award[e.player] = now;
          const isRoad = e.type === 'LongestRoadChanged';
          const from = isRoad ? road : army;
          const size = e.type === 'LongestRoadChanged' ? `${e.length} roads` : `${e.size} knights`;
          const verb = e.player === me ? 'take' : 'takes';
          fx.notices.push({
            icon: isRoad ? '🛣' : '⚔',
            text: `${name(e.player)} ${verb} the ${isRoad ? 'Longest Road' : 'Largest Army'}${from && from !== e.player ? ` from ${name(from)}` : ''} (${size}) · +2 points`,
            at: now,
          });
        }
        if (e.type === 'LongestRoadChanged') road = e.player;
        else army = e.player;
        break;
      case 'DevCardBought':
        if (e.player === me) fx.dev = now;
        break;
      case 'GameWon':
        fx.won = now;
        fx.rows[e.player] = { kind: 'win', at: now };
        break;
    }
  }
  // Someone drew level with the Longest Road / Largest Army holder: a tie does not take the award,
  // but one more road or knight will, so warn everyone. Worked out from public info, so every client agrees.
  if (prev) {
    const checks = [
      { holder: view.longestRoad.player, size: view.longestRoad.length, stat: (p: Update['view']['players'][number]) => p.roadLength, label: 'Longest Road', unit: 'roads', icon: '🛣' },
      { holder: view.largestArmy.player, size: view.largestArmy.size, stat: (p: Update['view']['players'][number]) => p.knightsPlayed, label: 'Largest Army', unit: 'knights', icon: '⚔' },
    ];
    for (const c of checks) {
      if (!c.holder) continue;
      for (const p of view.players) {
        const before = prev.players.find((x) => x.id === p.id);
        if (p.id === c.holder || !before || c.stat(p) !== c.size || c.stat(before) >= c.size) continue;
        const whose = c.holder === me ? 'your' : `${name(c.holder)}’s`;
        const text = `${name(p.id)} ${p.id === me ? 'catch' : 'catches'} up with ${whose} ${c.label} (${c.size} ${c.unit}). One more and it changes hands!`;
        fx.notices.push({ icon: '⚠', text, at: now, kind: 'threat' });
        state.log.push({ seq: state.lastLogSeq, text: `⚠ ${text}`, kind: 'event' });
      }
    }
  }
  // forget old entries
  fx.gains = fx.gains.filter((g) => now - g.at < 4000);
  fx.notices = fx.notices.filter((n) => now - n.at < 5000);
  for (const k of Object.keys(fx.built)) if (now - fx.built[k] > 4000) delete fx.built[k];
  for (const k of Object.keys(fx.rows)) if (now - fx.rows[k].at > 8000) delete fx.rows[k];
}

const DECISIONS = ['GiveCards', 'TakeProgress', 'PickProgressDeck', 'DiscardProgress'];

function ingest(u: Update): void {
  const prev = state.update?.view;
  const name = (id: string) => u.view.players.find((p) => p.id === id)?.name ?? id;
  state.update = u;
  state.timer = Object.fromEntries(Object.entries(u.timer?.deadlines ?? {}).map(([id, at]) => [id, at - u.timer!.now + Date.now()]));
  const fresh = u.events.filter((e) => e.seq > state.lastLogSeq);
  for (const e of fresh) {
    const text = describeEvent(e as GameEvent, name);
    if (text) {
      const kind: LogLine['kind'] = e.type === 'Chat' ? 'chat' : e.type === 'TurnStarted' ? 'turn' : 'event';
      state.log.push({ seq: e.seq, text, kind });
    }
    recordStats(state.stats, e as GameEvent);
    if (e.type === 'BarbarianAttack' && e.won) for (const id of e.defenders) state.defenders[id] = (state.defenders[id] ?? 0) + 1;
    if (e.type === 'DiceRolled') {
      state.dice = { d1: e.d1, d2: e.d2, player: e.player };
      state.rolls.push(e.d1 + e.d2);
    }
    state.lastLogSeq = Math.max(state.lastLogSeq, e.seq);
  }
  if (!u.history) {
    // one bell per update, however many turns passed (bots can finish several quickly)
    recordFx(fresh as GameEvent[], u.view, prev);
    if (fresh.some((e) => e.type === 'DiceRolled')) playDice();
    const me = u.view.me;
    const isBot = (id: string) => u.view.players.find((p) => p.id === id)?.kind === 'bot';
    // offers to me (muted bots' offers are declined below, quietly)
    const offers = fresh.filter((e) => e.type === 'TradeProposed' && e.from !== me && (!e.to || e.to.includes(me)) && !(isBot(e.from) && botOffersMuted()));
    if (offers.length) {
      playTrade();
      const e = offers[offers.length - 1];
      if (e.type === 'TradeProposed') alertPlayer('trade', '💱 Trade offer — Hexlands', `${name(e.from)} offers ${bundleText(e.give)} for ${bundleText(e.get)}`);
    }
    const yes = fresh.find((e) => e.type === 'TradeResponded' && e.accept && prev?.trades.some((t) => t.id === e.id && t.from === me));
    if (yes && yes.type === 'TradeResponded') alertPlayer('trade', '✓ Offer accepted — Hexlands', `${name(yes.player)} accepted your offer: confirm it to trade`);
    if (fresh.some((e) => (e.type === 'LongestRoadChanged' || e.type === 'LargestArmyChanged') && e.player)) playFanfare();
    const myTurn = fresh.some((e) => (e.type === 'TurnStarted' && e.player === me) || (e.type === 'SetupStepStarted' && e.player === me && e.expect === 'settlement'));
    if (myTurn) {
      playYourTurn();
      alertPlayer('turn', '● Your turn — Hexlands', u.view.phase === 'setup' ? 'Place your settlement' : "It's your turn");
    } else if (fresh.some((e) => e.type === 'TurnEnded')) playBell();
    const produced = fresh.filter((e) => e.type === 'ResourcesProduced' && e.reason === 'roll');
    if (produced.length) {
      state.flash = new Set(produced.flatMap((e) => (e.type === 'ResourcesProduced' ? (e.hexes ?? []) : [])));
      window.setTimeout(() => {
        state.flash = new Set();
        render();
      }, 2600);
    }
  }
  if (fresh.length || !prev) armIdleBanner();
  declineMutedOffers(u);
  // Close modals whose purpose has passed.
  const m = state.modal;
  if (m) {
    const legal = u.legal;
    const spec = legal.parameterized.some((p) => p.type === 'Discard');
    if (m.kind === 'discard' && !spec) state.modal = null;
    if (m.kind === 'gold' && !legal.parameterized.some((p) => p.type === 'ChooseGold')) state.modal = null;
    if (m.kind === 'decision' && !legal.commands.some((c) => DECISIONS.includes(c.type))) state.modal = null;
    if (m.kind === 'alchemist' && !legal.commands.some((c) => c.type === 'PlayProgress' && c.card === 'alchemist')) state.modal = null;
    if (m.kind === 'progress' && !legal.commands.some((c) => c.type === 'PlayProgress' && c.card === m.card)) state.modal = null;
    if (m.kind === 'confirm' && (u.view.phase !== 'playing' || u.view.turn?.player !== u.view.me)) state.modal = null;
    if (m.kind === 'steal' && !legal.commands.some((c) => c.type === 'StealFrom')) state.modal = null;
    if (m.kind === 'bank' && !legal.commands.some((c) => c.type === 'BankTrade')) state.modal = null;
    if (m.kind === 'propose' && !legal.parameterized.some((p) => p.type === 'ProposeTrade')) state.modal = null;
    if ((m.kind === 'yop' || m.kind === 'monopoly') && !legal.commands.some((c) => c.type === (m.kind === 'yop' ? 'PlayYearOfPlenty' : 'PlayMonopoly'))) state.modal = null;
  }
  // The victim picker pops up by itself (several players to steal from).
  if (!state.modal && u.legal.commands.some((c) => c.type === 'StealFrom')) state.modal = { kind: 'steal' };
  // The discard prompt pops up by itself.
  if (!state.modal && u.legal.parameterized.some((p) => p.type === 'Discard')) {
    state.modal = { kind: 'discard', counts: zeroBundle() };
  }
  // Decisions that need a pick from a list (cards to give, a progress card to take or discard) pop up by themselves.
  if (!state.modal && u.legal.commands.some((c) => DECISIONS.includes(c.type))) state.modal = { kind: 'decision' };
  // So does the gold picker (Seafarers).
  if (!state.modal && u.legal.parameterized.some((p) => p.type === 'ChooseGold')) {
    state.modal = { kind: 'gold', counts: zeroBundle() };
  }
  // A picked knight or ship is only a pick for as long as it can still do something.
  if (state.select) {
    const sel = state.select;
    const live = u.legal.commands.some((c) => {
      const x = c as { from?: string; vertex?: string };
      if (sel.kind === 'inventor') return u.legal.parameterized.some((p) => p.type === 'Inventor');
      return sel.kind === 'ship' ? c.type === 'MoveShip' && x.from === sel.from : ['MoveKnight', 'ActivateKnight', 'PromoteKnight', 'ChaseRobber'].includes(c.type) && (x.from ?? x.vertex) === sel.from;
    });
    if (!live || (prev && prev.turn?.player !== u.view.turn?.player)) state.select = null;
  }
}

/** Offers from bots, when muted: decline each once, without showing it. */
const declined = new Set<number>();
function declineMutedOffers(u: Update): void {
  if (!botOffersMuted()) return;
  const me = u.view.me;
  for (const t of u.view.trades) {
    if (t.from === me || declined.has(t.id) || t.responses[me] !== undefined || (t.to && !t.to.includes(me))) continue;
    if (u.view.players.find((p) => p.id === t.from)?.kind !== 'bot') continue;
    if (!u.legal.commands.some((c) => c.type === 'RespondTrade' && c.tradeId === t.id && !c.accept)) continue;
    declined.add(t.id);
    net.command({ type: 'RespondTrade', tradeId: t.id, accept: false });
  }
}

const actions: Actions = {
  createRoom(name) {
    saveName(name);
    state.notice = null;
    net.join({ name, create: true });
  },
  joinRoom(name, code) {
    saveName(name);
    state.notice = null;
    net.join({ name, room: code.toUpperCase() });
  },
  command(cmd) {
    const view = state.update?.view;
    if (view && needsConfirm(view, cmd)) {
      state.select = null;
      state.modal = { kind: 'confirm', cmd: cmd as Command };
      render();
      return;
    }
    actions.run(cmd);
  },
  run(cmd) {
    state.select = null;
    if (state.modal?.kind === 'confirm') state.modal = null;
    armIdleBanner();
    net.command(cmd);
  },
  select(sel) {
    state.select = sel;
    render();
  },
  addBot(strategy) {
    net.addBot(strategy);
  },
  kick(id) {
    net.kick(id);
  },
  leave() {
    net.command({ type: 'LeaveGame' });
    net.leaveLocally();
    actions_onLeft();
  },
  setModal(m: Modal | null) {
    state.modal = m;
    render();
  },
  admin(req) {
    const id = net.admin(req);
    pendingAdmin.set(id, String(req.action));
  },
  chat(text) {
    net.command({ type: 'Chat', text });
  },
  rerender: () => render(),
  declineMutedOffers() {
    if (state.update) declineMutedOffers(state.update);
    render();
  },
  rematch() {
    if (state.rematch) return actions.joinRematch();
    state.rematchAsked = true;
    net.rematch();
    render();
  },
  joinRematch() {
    const r = state.rematch;
    if (!r) return;
    const me = state.update?.view.players.find((p) => p.id === state.update?.view.me)?.name ?? state.name;
    resetGame();
    state.notice = null;
    net.join({ name: me, room: r.room });
  },
  setName(name) {
    state.name = name;
    saveName(name);
  },
};

/** Forget everything about the game this page was showing. */
function resetGame(): void {
  state.welcome = null;
  state.update = null;
  state.log = [];
  state.lastLogSeq = 0;
  state.defenders = {};
  state.stats = newStats();
  state.dice = null;
  state.rolls = [];
  state.modal = null;
  state.select = null;
  state.rematch = null;
  state.rematchAsked = false;
  declined.clear();
}

function actions_onLeft(): void {
  resetGame();
  render();
}

function saveName(name: string): void {
  state.name = name;
  try {
    localStorage.setItem('hexlands.name', name);
  } catch {
    /* ignore */
  }
}

// ----------------------------------------------------------------- rendering

/** Re-rendering replaces the DOM, so keep text the user is typing and their focus. */
function snapshotInputs() {
  const saved = new Map<string, { value: string; focus: boolean; start: number | null; end: number | null }>();
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[id], textarea[id]').forEach((el) => {
    saved.set(el.id, { value: el.value, focus: document.activeElement === el, start: el.selectionStart, end: el.selectionEnd });
  });
  return saved;
}
function restoreInputs(saved: ReturnType<typeof snapshotInputs>) {
  for (const [id, s] of saved) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!el || el.type === 'checkbox' || el.type === 'number') continue;
    if (!el.value) el.value = s.value;
    if (s.focus) {
      el.focus();
      try {
        el.setSelectionRange(s.start, s.end);
      } catch {
        /* not all input types support selection */
      }
    }
  }
}

const IDLE_BANNER_MS = 25_000;
let idleTimer: number | undefined;
/** (Re)start the inactivity clock: if it is still my turn after 25s without activity, flash "It's still your turn". */
function armIdleBanner(): void {
  window.clearTimeout(idleTimer);
  const v = state.update?.view;
  if (!v || v.phase !== 'playing' || v.turn?.player !== v.me) return;
  idleTimer = window.setTimeout(() => {
    const cur = state.update?.view;
    if (!cur || cur.phase !== 'playing' || cur.turn?.player !== cur.me) return;
    state.fx.banner = { player: cur.me, at: Date.now(), text: "It's still your turn" };
    render();
    window.setTimeout(render, 1050);
    armIdleBanner();
  }, IDLE_BANNER_MS);
}

let renderQueued = false;
// Countdowns tick without re-rendering the whole page.
window.setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('.countdown[data-deadline]')) {
    const left = Number(el.dataset.deadline) - Date.now();
    const t = el.querySelector('.t');
    if (t) t.textContent = fmtLeft(left);
    el.classList.toggle('low', left <= 10_000);
  }
}, 250);

function render(): void {
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => {
    renderQueued = false;
    draw();
  });
}

function draw(): void {
  const saved = snapshotInputs();
  const u = state.update;
  let screen: HTMLElement;
  if (!state.welcome || !u) screen = renderConnect(state, actions);
  else if (u.view.phase === 'lobby') screen = renderLobby(state, actions);
  else screen = renderGame(state, actions);
  const modal = renderModal(state, actions);
  const overlay = renderOverlay(state, actions);
  const logEl = root.querySelector('#log') as HTMLElement | null;
  const wasAtBottom = !logEl || logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 30;
  root.replaceChildren(screen, ...(modal ? [modal] : []), ...(overlay ? [overlay] : []));
  restoreInputs(saved);
  const newLog = root.querySelector('#log') as HTMLElement | null;
  if (newLog && wasAtBottom) newLog.scrollTop = newLog.scrollHeight;
  setBaseTitle(u?.view.turn?.player === u?.view.me && u?.view.phase === 'playing' ? '● Your turn — Hexlands' : 'Hexlands');
}

// --------------------------------------------------------------------- start

async function refreshRooms(): Promise<void> {
  if (state.welcome) return;
  try {
    state.rooms = await (await fetch('/api/rooms')).json();
    if (!state.info) state.info = await (await fetch('/api/info')).json();
  } catch {
    /* server not reachable yet */
  }
  if (!state.welcome) render();
}
async function loadInfo(): Promise<void> {
  try {
    state.info = await (await fetch('/api/info')).json();
  } catch {
    /* ignore */
  }
}

void loadInfo();
setInterval(refreshRooms, 2500);
void refreshRooms();
if (net.hasSession) net.resume();
render();

// Handy for tests and debugging in the browser console.
(window as unknown as { __hexlands: unknown }).__hexlands = { state, net };
void h;
