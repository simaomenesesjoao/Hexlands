import {
  COST,
  DISCARD_LIMIT_RANGE,
  KNOWN_RULES,
  MAPS,
  VICTORY_POINTS_RANGE,
  TRACKS,
  hexCenter,
  type Card,
  type Command,
  type Expansion,
  type LegalActions,
  type PlayerView,
  type Resource,
  type Trade,
} from '@hexlands/engine';
import { setSound, soundOn } from './sound.ts';
import { botOffersMuted, canNotify, notifyOn, setBotOffersMuted, setNotify } from './notify.ts';
import { renderBoardSvg } from './board.ts';
import { h, replace } from './dom.ts';
import { costSlots, costTip } from './tip.ts';
import {
  COLOR_HEX,
  DEV_HELP,
  DEV_NAME, DEV_ICON,
  KNIGHT_NAME,
  PROGRESS_INFO,
  RESOURCE_ORDER,
  RES_ICON,
  RES_NAME,
  TRACK_INFO,
  BOT_INFO,
  BOT_ORDER,
  botLabel,
  bundleText,
  cardOrder,
  fmtLeft,
} from './format.ts';
import { fxAge, zeroBundle, type AppState, type Modal } from './state.ts';

export interface Actions {
  createRoom(name: string): void;
  joinRoom(name: string, code: string): void;
  command(cmd: Record<string, unknown> | Command): void;
  /** Send a command without asking for confirmation (used by the confirm dialog). */
  run(cmd: Record<string, unknown> | Command): void;
  addBot(strategy: string): void;
  kick(id: string): void;
  leave(): void;
  setModal(m: Modal | null): void;
  select(sel: { kind: 'knight' | 'ship' | 'inventor'; from: string } | null): void;
  admin(req: Record<string, unknown>): void;
  chat(text: string): void;
  rerender(): void;
  setName(name: string): void;
  /** Bot offers were just muted: decline the open ones. */
  declineMutedOffers(): void;
  /** Ask for a rematch (or join the one someone started). */
  rematch(): void;
  joinRematch(): void;
}

type Body = HTMLElement | false | null | undefined | '';
// Pip positions on a 3×3 grid, per face.
const PIPS: Record<number, [number, number][]> = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]],
};

/** A white die with black pips. */
function die(n: number): HTMLElement {
  const pips = PIPS[n].map(([x, y]) => `<circle cx="${25 + x * 25}" cy="${25 + y * 25}" r="8.5" fill="#111"/>`).join('');
  const el = h('span', { class: 'die' });
  el.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><rect x="3" y="3" width="94" height="94" rx="20" fill="#fff" stroke="#c9ced6" stroke-width="2"/>${pips}</svg>`;
  return el;
}
const has = (legal: LegalActions, type: Command['type']) => legal.commands.some((c) => c.type === type);
const withExp = (view: PlayerView, x: Expansion) => view.settings.expansions.includes(x);
const EXPANSION_INFO: { id: Expansion; name: string; icon: string; blurb: string }[] = [
  { id: 'seafarers', name: 'Seafarers', icon: '⛵', blurb: 'Build ships, sail to new islands for bonus points, find gold and treasure. Unlocks the Treasure Islands map.' },
  { id: 'citiesKnights', name: 'Cities & Knights', icon: '🏰', blurb: 'Commodities, city improvements, knights and progress cards, with barbarians sailing in. Replaces development cards.' },
];
const BANK_SIZE = (c: Card) => (c === 'cloth' || c === 'coin' || c === 'paper' ? 12 : 19);
const cmdsOf = <T extends Command['type']>(legal: LegalActions, type: T) =>
  legal.commands.filter((c) => c.type === type) as Extract<Command, { type: T }>[];

// ------------------------------------------------------------------ connect

export function renderConnect(s: AppState, a: Actions): HTMLElement {
  const nameInput = h('input', { id: 'name', placeholder: 'Your name', value: s.name, maxlength: 24, autocomplete: 'nickname', onInput: (e: Event) => a.setName((e.target as HTMLInputElement).value) });
  const codeInput = h('input', { id: 'code', placeholder: 'ROOM CODE', maxlength: 8, style: { textTransform: 'uppercase', width: '130px' } });
  const name = () => nameInput.value.trim();
  const needName = () => {
    if (!name()) {
      nameInput.focus();
      return false;
    }
    return true;
  };
  return h('div', { class: 'center' },
    h('div', { class: 'title' }, 'Hex', h('span', {}, 'lands')),
    s.notice && h('div', { class: `notice ${s.notice.kind}` }, s.notice.text),
    h('div', { class: 'card' },
      h('h3', {}, 'Who are you?'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, nameInput)),
    ),
    h('div', { class: 'card' },
      h('h3', {}, 'Start a new game'),
      h('button', { class: 'primary', id: 'create', onClick: () => needName() && a.createRoom(name()) }, 'Create room'),
    ),
    h('div', { class: 'card' },
      h('h3', {}, 'Join a game'),
      s.rooms.length === 0 && h('div', { class: 'muted' }, 'No open rooms right now.'),
      s.rooms.map((r) =>
        h('div', { class: 'room-item' },
          h('div', {}, h('b', {}, r.code), ` · ${r.host ?? '—'}'s game · ${r.players.length}/${r.maxPlayers} players`),
          h('button', { disabled: r.players.length >= r.maxPlayers, onClick: () => needName() && a.joinRoom(name(), r.code) }, 'Join'),
        ),
      ),
      h('div', { class: 'row', style: { marginTop: '10px' } }, codeInput, h('button', { id: 'join', onClick: () => needName() && codeInput.value.trim() && a.joinRoom(name(), codeInput.value.trim()) }, 'Join with code')),
    ),
  );
}

// -------------------------------------------------------------------- lobby

export function renderLobby(s: AppState, a: Actions): HTMLElement {
  const u = s.update!;
  const view = u.view;
  const isHost = view.hostId === view.me;
  const offered = s.info?.strategies ?? ['greedy', 'random'];
  const rank = (x: string) => (BOT_ORDER.includes(x) ? BOT_ORDER.indexOf(x) : BOT_ORDER.length);
  const botHelp = h('div', { class: 'muted bot-help', id: 'bot-help' }, BOT_INFO.greedy.help);
  const strategySel = h('select', {
    id: 'strategy', title: 'Which bot to add',
    onChange: (e: Event) => { botHelp.textContent = BOT_INFO[(e.target as HTMLSelectElement).value]?.help ?? ''; },
  }, [...offered].sort((x, y) => rank(x) - rank(y)).map((x) => h('option', { value: x, selected: x === 'greedy' || undefined }, BOT_INFO[x]?.label ?? x)));
  const addrs = (s.info?.addresses ?? []).map((ip) => `http://${ip}:${location.port || 80}`);
  return h('div', { class: 'center' },
    h('div', { class: 'card' },
      h('div', { class: 'muted' }, 'Room code'),
      h('div', { class: 'room-code', id: 'room-code' }, view.gameId),
      h('div', { class: 'muted' }, 'Friends open ', addrs.length ? addrs.map((x, i) => [i ? ' or ' : '', h('b', {}, x)]) : h('b', {}, location.origin), ' and join with this code.'),
    ),
    s.notice && h('div', { class: `notice ${s.notice.kind}` }, s.notice.text),
    h('div', { class: 'card' },
      h('h3', {}, `Players (${view.players.length}/4)`),
      view.players.map((p) =>
        h('div', { class: 'player-line lobby-player' },
          h('span', { class: 'dot', style: { background: COLOR_HEX[p.color] } }),
          h('b', {}, p.name), p.id === view.me && h('span', { class: 'muted' }, '(you)'),
          p.id === view.hostId && h('span', { class: 'badge host' }, 'host'),
          p.kind !== 'human' && h('span', { class: 'badge', title: p.kind === 'bot' ? BOT_INFO[p.strategy ?? '']?.help : undefined }, p.kind === 'bot' ? `bot · ${botLabel(p.strategy)}` : `external${p.strategy ? ': ' + p.strategy : ''}`),
          h('span', { style: { flex: '1' } }),
          isHost && p.id !== view.me && h('button', { class: 'small danger', onClick: () => a.kick(p.id) }, 'Remove'),
        ),
      ),
      isHost && h('div', { class: 'row', style: { marginTop: '10px' } }, strategySel, h('button', { id: 'add-bot', disabled: view.players.length >= 4, onClick: () => a.addBot(strategySel.value) }, 'Add bot')),
      isHost && botHelp,
      h('div', { class: 'muted', style: { marginTop: '8px', fontSize: '13px' } }, 'Your own bot can join with the room code over WebSocket — see docs/protocol.md.'),
    ),
    settingsCard(view, isHost, a),
    KNOWN_RULES.some((r) => r.lobby !== false) && h('div', { class: 'card' },
      h('h3', {}, 'Rules'),
      KNOWN_RULES.filter((r) => r.lobby !== false).map((r) =>
        h('label', { class: 'player-line', style: { cursor: isHost ? 'pointer' : 'default' } },
          h('input', { type: 'checkbox', checked: view.rules.includes(r.id) || undefined, disabled: !isHost, onChange: (e: Event) => a.command({ type: 'SetRule', rule: r.id, enabled: (e.target as HTMLInputElement).checked }) }),
          h('span', {}, h('b', {}, r.id), ' — ', r.description),
        ),
      ),
      !isHost && h('div', { class: 'muted' }, 'Only the host can change rules.'),
    ),
    h('div', { class: 'row' },
      isHost
        ? h('button', { class: 'primary', id: 'start', disabled: !has(u.legal, 'StartGame'), onClick: () => a.command({ type: 'StartGame' }) }, view.players.length < 2 ? 'Need at least 2 players' : 'Start game')
        : h('div', { class: 'muted' }, 'Waiting for the host to start…'),
      h('span', { style: { flex: '1' } }),
      h('button', { onClick: () => a.leave() }, 'Leave'),
    ),
    h('div', { class: 'card' }, h('h3', {}, 'Chat'), logView(s), chatBox(s, a)),
  );
}

const PREVIEW_FILL = ['#4aa84a', '#9fd348', '#f5c24a', '#e8733a', '#bfc1c0'];

/** Large flat preview of a map layout (no resources: just the shape of the land). */
function mapIcon(spec: (typeof MAPS)[number]): string {
  if (spec.cells) return layoutIcon(spec.cells());
  const coords = spec.coords();
  const pts = coords.map(([q, r]) => hexCenter(q, r));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1, minY = Math.min(...ys) - 1, maxY = Math.max(...ys) + 1;
  const poly = (c: { x: number; y: number }) =>
    [0, 1, 2, 3, 4, 5].map((i) => {
      const a = ((60 * i - 30) * Math.PI) / 180;
      return `${(c.x + 0.94 * Math.cos(a)).toFixed(2)},${(c.y + 0.94 * Math.sin(a)).toFixed(2)}`;
    }).join(' ');
  // the first `deserts` tiles in the middle of the map are drawn sand-coloured
  const mid = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  const desertIdx = new Set(pts.map((p, i) => ({ i, d: Math.hypot(p.x - mid.x, p.y - mid.y) })).sort((a, b) => a.d - b.d).slice(0, spec.deserts).map((x) => x.i));
  const body = pts.map((p, i) => `<polygon points="${poly(p)}" fill="${desertIdx.has(i) ? '#ebe1b9' : PREVIEW_FILL[(i * 3) % PREVIEW_FILL.length]}" stroke="#f0d79a" stroke-width="0.18" stroke-linejoin="round"/>`).join('');
  return `<svg viewBox="${(minX - 0.2).toFixed(2)} ${(minY - 0.2).toFixed(2)} ${(maxX - minX + 0.4).toFixed(2)} ${(maxY - minY + 0.4).toFixed(2)}" class="map-icon" aria-hidden="true">${body}</svg>`;
}

/** Preview of the Treasure Islands: the home island in green, the fogged treasure islands pale, over open sea. */
function layoutIcon(layout: { q: number; r: number; kind: string }[]): string {
  const cells = layout.map((c) => ({ ...c, p: hexCenter(c.q, c.r) }));
  const xs = cells.map((c) => c.p.x), ys = cells.map((c) => c.p.y);
  const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1, minY = Math.min(...ys) - 1, maxY = Math.max(...ys) + 1;
  const poly = (c: { x: number; y: number }) =>
    [0, 1, 2, 3, 4, 5].map((i) => {
      const a = ((60 * i - 30) * Math.PI) / 180;
      return `${(c.x + 0.94 * Math.cos(a)).toFixed(2)},${(c.y + 0.94 * Math.sin(a)).toFixed(2)}`;
    }).join(' ');
  const fill: Record<string, string> = { h: '#4aa84a', t: '#c9d6e0' };
  const body = cells.filter((c) => c.kind !== 's').map((c) => `<polygon points="${poly(c.p)}" fill="${fill[c.kind]}" stroke="#f0d79a" stroke-width="0.18" stroke-linejoin="round"/>`).join('');
  return `<svg viewBox="${(minX - 0.2).toFixed(2)} ${(minY - 0.2).toFixed(2)} ${(maxX - minX + 0.4).toFixed(2)} ${(maxY - minY + 0.4).toFixed(2)}" class="map-icon sea-preview" aria-hidden="true">${body}</svg>`;
}

/**
 * Hourglass with the time left on the turn clock, top right of the board. Shows my own clock when I am on it
 * (e.g. I owe a discard), otherwise the soonest one. Kept up to date by a timer in main.ts.
 */
function clock(s: AppState, view: PlayerView): HTMLElement | false {
  const ids = Object.keys(s.timer);
  if (ids.length === 0) return false;
  const id = ids.includes(view.me) ? view.me : ids.sort((x, y) => s.timer[x] - s.timer[y])[0];
  const at = s.timer[id];
  const left = at - Date.now();
  const who = view.players.find((p) => p.id === id)?.name ?? id;
  return h('div', { class: `countdown${left <= 10_000 ? ' low' : ''}`, id: 'turn-clock', 'data-deadline': String(at), title: `${id === view.me ? 'Your' : `${who}’s`} time left on the turn clock. When it runs out the server plays for them.` }, h('img', { class: 'hourglass', src: '/hourglass.png', alt: 'Time left', width: '28', height: '28' }), h('span', { class: 't' }, fmtLeft(left)));
}

/** Paper confetti raining over the winner overlay (deterministic layout; the delay keeps it going across re-renders). */
function confetti(age: number): HTMLElement {
  const colors = ['#f0b429', '#ef5b5b', '#4aa8ff', '#5ad17a', '#c78bff', '#ffffff'];
  return h('div', { class: 'confetti', 'aria-hidden': 'true' }, Array.from({ length: 48 }, (_, i) => {
    const r = (k: number) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
    return h('i', { style: { left: `${r(1) * 100}%`, background: colors[i % colors.length], animationDuration: `${2.6 + r(2) * 2}s`, animationDelay: `${r(3) * 1.2 - age / 1000}s`, '--spin': `${360 + r(4) * 720}deg`, '--drift': `${(r(5) - 0.5) * 160}px` } });
  }));
}

function settingsCard(view: PlayerView, isHost: boolean, a: Actions): HTMLElement {
  const cfg = view.settings;
  const slider = (id: string, label: string, hint: string, [lo, hi]: readonly [number, number], value: number, key: 'discardLimit' | 'victoryPoints' | 'turnSeconds', step = 1, fmt: (v: number) => string = String) => {
    const out = h('b', { id: `${id}-value` }, fmt(value));
    const input = h('input', { id, type: 'range', min: String(lo), max: String(hi), step: String(step), value: String(value), disabled: !isHost }) as HTMLInputElement;
    input.addEventListener('input', () => (out.textContent = fmt(Number(input.value))));
    input.addEventListener('change', () => a.command({ type: 'SetSettings', [key]: Number(input.value) }));
    return h('label', { class: 'setting' }, h('div', { class: 'setting-head' }, h('span', {}, label), out), input, h('div', { class: 'muted', style: { fontSize: '12px' } }, hint));
  };
  const exps = cfg.expansions;
  const toggleExp = (id: Expansion, on: boolean) => a.command({ type: 'SetSettings', expansions: on ? [...exps, id] : exps.filter((x) => x !== id) });
  return h('div', { class: 'card', id: 'settings' },
    h('h3', {}, 'Game settings'),
    h('div', { class: 'expansions' },
      EXPANSION_INFO.map((x) =>
        h('label', { class: `exp${exps.includes(x.id) ? ' on' : ''}`, 'data-exp': x.id, title: x.blurb },
          h('input', { type: 'checkbox', id: `exp-${x.id}`, checked: exps.includes(x.id) || undefined, disabled: !isHost, onChange: (e: Event) => toggleExp(x.id, (e.target as HTMLInputElement).checked) }),
          h('span', { class: 'exp-ico' }, x.icon),
          h('span', {}, h('b', {}, x.name), h('span', { class: 'muted' }, x.blurb)),
        ),
      ),
    ),
    h('div', { class: 'maps' },
      MAPS.map((m) => {
        const locked = !!m.requires && !exps.includes(m.requires);
        const tile = h('button', { class: `map-tile${cfg.map === m.id ? ' selected' : ''}${locked ? ' locked' : ''}`, 'data-map': m.id, disabled: !isHost || locked, title: locked ? `Needs the ${EXPANSION_INFO.find((x) => x.id === m.requires)?.name} expansion: switch it on above` : m.description, onClick: () => a.command({ type: 'SetSettings', map: m.id }) },
          h('div', { class: 'map-icon-wrap' }), h('b', {}, m.name), h('span', { class: 'muted' }, locked ? `Needs ${EXPANSION_INFO.find((x) => x.id === m.requires)?.name}` : m.description));
        (tile.querySelector('.map-icon-wrap') as HTMLElement).innerHTML = mapIcon(m);
        return tile;
      }),
    ),
    slider('set-discard', 'Discard limit', `Holding more than ${cfg.discardLimit} cards when a 7 is rolled means discarding half.`, DISCARD_LIMIT_RANGE, cfg.discardLimit, 'discardLimit'),
    slider('set-vp', 'Victory points to win', view.rules.includes('short-game') && cfg.vpToWin < cfg.victoryPoints ? `The short-game rule caps this at ${cfg.vpToWin}.` : 'First to reach this on their own turn wins.', VICTORY_POINTS_RANGE, cfg.victoryPoints, 'victoryPoints'),
    slider('set-turn', 'Time per turn', cfg.turnSeconds === 0 ? 'No clock: players can take as long as they like.' : `Each player gets ${cfg.turnSeconds} seconds for their turn; when it runs out the server plays for them.`, [0, 300], cfg.turnSeconds, 'turnSeconds', 15, (v) => (v === 0 ? 'No limit' : `${v} s`)),
    !isHost && h('div', { class: 'muted' }, 'Only the host can change settings.'),
  );
}

function chatBox(s: AppState, a: Actions): HTMLElement {
  const input = h('input', { id: 'chat-input', placeholder: 'Say something…', maxlength: 300, style: { flex: '1', minWidth: '0' } });
  const send = () => {
    const text = input.value.trim();
    if (text) {
      a.chat(text);
      input.value = '';
    }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && send());
  return h('div', { class: 'row' }, input, h('button', { onClick: send }, 'Send'));
}

// --------------------------------------------------------------------- game

export function prompt(view: PlayerView, legal: LegalActions): { text: string; mine: boolean } {
  const name = (id: string) => view.players.find((p) => p.id === id)?.name ?? id;
  if (view.phase === 'finished') return { text: `${view.winner ? name(view.winner) : 'Someone'} won the game!`, mine: false };
  if (view.setup) {
    const cur = view.setup.currentPlayer;
    const second = view.setup.round === 2 && withExp(view, 'citiesKnights');
    const what = view.setup.expect === 'settlement' ? (second ? 'a city (your second piece is a city)' : 'a settlement') : `a road next to the new ${second ? 'city' : 'settlement'}${withExp(view, 'seafarers') ? ' (on the coast a ship will do)' : ''}`;
    return cur === view.me ? { text: `Place ${what}`, mine: true } : { text: `${name(cur)} is placing ${what}…`, mine: false };
  }
  const t = view.turn;
  if (!t) return { text: '', mine: false };
  const mine = t.player === view.me;
  switch (t.step) {
    case 'roll':
      return mine ? { text: 'Your turn: roll the dice', mine } : { text: `${name(t.player)} is about to roll…`, mine };
    case 'discard': {
      const need = t.discards[view.me];
      if (need !== undefined) return { text: `A 7 was rolled: discard ${need} cards`, mine: true };
      return { text: `Waiting for ${Object.keys(t.discards).map(name).join(', ')} to discard…`, mine: false };
    }
    case 'gold': {
      const need = t.gold?.[view.me];
      if (need !== undefined) return { text: `Gold! Choose ${need} free resource${need === 1 ? '' : 's'}`, mine: true };
      return { text: `Waiting for ${Object.keys(t.gold ?? {}).map(name).join(', ')} to choose gold…`, mine: false };
    }
    case 'choice': {
      const pend = t.pending?.[0];
      if (!pend) return { text: '', mine: false };
      const who = pend.player === view.me;
      const nm = name(pend.player);
      const text: Record<string, [string, string]> = {
        place: ['Set your knight down on one of the highlighted spots', `${nm} is placing a knight…`],
        giveKnight: ['Treason! Choose one of your knights to remove (click it)', `${nm} must give up a knight…`],
        loseCity: ['The barbarians won: choose a city to fall back to a settlement (click it)', `${nm} is choosing a city to lose…`],
        progressPick: ['Choose a deck to take a progress card from', `${nm} is choosing a progress card…`],
        progressOverflow: ['You hold five progress cards: discard one', `${nm} must discard a progress card…`],
        giveCards: [pend.kind === 'giveCards' && pend.commodityOnly ? 'Commercial Harbor: give one commodity for the resource offered' : `Give ${pend.kind === 'giveCards' ? pend.count : 0} cards of your choice`, `${nm} is choosing cards to give…`],
        spy: ['Espionage: take one of their progress cards', `${nm} is looking at ${pend.kind === 'spy' ? name(pend.victim) : ''}'s progress cards…`],
        metropolis: ['Choose the city that becomes the metropolis (click it)', `${nm} is choosing a metropolis…`],
        pick: [`Treasure! Choose ${pend.kind === 'pick' ? pend.count : 0} free resource${pend.kind === 'pick' && pend.count === 1 ? '' : 's'}`, `${nm} is choosing a prize…`],
      };
      const [mineText, otherText] = text[pend.kind];
      return who ? { text: mineText, mine: true } : { text: otherText, mine: false };
    }
    case 'robber': {
      const sea = view.tiles.some((x) => x.terrain === 'sea');
      return mine ? { text: sea ? 'Move the robber (a land hex) or the pirate (a sea hex): click a hex' : 'Move the robber: click a hex', mine } : { text: `${name(t.player)} is moving the robber…`, mine };
    }
    case 'steal':
      return mine ? { text: 'Choose who to steal from', mine } : { text: `${name(t.player)} is choosing a victim…`, mine };
    case 'roadBuilding':
      return mine ? { text: `Place a free road (${t.freeRoads} left)`, mine } : { text: `${name(t.player)} is building roads…`, mine };
    case 'main':
      return mine ? { text: 'Your turn: build, trade, or end your turn', mine } : { text: `${name(t.player)} is playing…`, mine };
  }
  void legal;
  return { text: '', mine };
}

export function renderGame(s: AppState, a: Actions): HTMLElement {
  const u = s.update!;
  const { view, legal } = u;
  const name = (id: string) => view.players.find((p) => p.id === id)?.name ?? id;
  const pr = prompt(view, legal);
  const ck = withExp(view, 'citiesKnights');
  const sf = withExp(view, 'seafarers');
  const currentPlayer = view.setup?.currentPlayer ?? view.turn?.player;
  const isHost = view.hostId === view.me;

  // The dice are the roll button: clickable on my turn when a roll is due. They always show, as blanks before the first roll.
  const canRoll = has(legal, 'RollDice');
  const tumbleAt = fxAge(s.fx.dice, 1200);
  const dice = h('div', {
    class: `dice${canRoll ? ' rollable' : ''}${s.dice ? '' : ' blank'}${tumbleAt === null ? '' : ' tumble'}`,
    id: 'dice',
    style: tumbleAt === null ? undefined : { animationDelay: `-${tumbleAt}ms`, '--d': `-${tumbleAt}ms` },
    title: canRoll ? 'Click to roll the dice' : s.dice ? `Last roll: ${s.dice.d1 + s.dice.d2} (${name(s.dice.player)})` : 'The dice',
    ...(canRoll ? { role: 'button', tabindex: 0, 'aria-label': 'Roll the dice', onClick: () => a.command({ type: 'RollDice' }), onKeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); a.command({ type: 'RollDice' }); } } } : {}),
  }, die(s.dice?.d1 ?? 6), die(s.dice?.d2 ?? 6), ck && eventDie(view));
  const boardWrap = h('div', { class: 'board-wrap', id: 'board' });
  boardWrap.innerHTML = renderBoardSvg(view, legal, { flash: s.flash, fx: s.fx, select: s.select });
  boardWrap.append(dice);
  const selectBar = pickBar(s, view, legal, a);
  if (selectBar) boardWrap.append(selectBar);
  if (ck) boardWrap.append(barbarianHud(view));
  const turnClock = clock(s, view);
  if (turnClock) boardWrap.append(turnClock);
  s.fx.notices.forEach((n, i) => {
    const age = fxAge(n.at, 4200);
    if (age !== null) boardWrap.append(h('div', { class: `award-banner${n.kind === 'threat' ? ' threat' : ''}`, style: { '--fx-d': `-${age}ms`, top: `${96 + i * 62}px` } }, h('span', { class: 'ico' }, n.icon), n.text));
  });
  const bannerAge = s.fx.banner ? fxAge(s.fx.banner.at, 1000) : null;
  if (bannerAge !== null) boardWrap.append(h('div', { class: 'turn-banner', style: { '--fx-d': `-${bannerAge}ms` } }, s.fx.banner?.text ?? "It's your turn"));
  const fromBot = (t: Trade) => view.players.find((p) => p.id === t.from)?.kind === 'bot';
  const shown = view.trades.filter((t) => !(botOffersMuted() && t.from !== view.me && fromBot(t)));
  if (shown.length > 0) boardWrap.append(h('div', { class: 'trade-stack' }, shown.map((t, i) => tradePanel(view, legal, a, t, i === 0))));
  boardWrap.addEventListener('click', (e) => {
    const pick = (e.target as Element).closest('[data-select]');
    if (pick) {
      const sel = JSON.parse(pick.getAttribute('data-select')!) as NonNullable<AppState['select']>;
      if (sel.kind === 'inventor' && s.select?.kind === 'inventor' && s.select.from !== sel.from) return a.command({ type: 'PlayProgress', card: 'inventor', hexes: [s.select.from, sel.from] });
      return a.select(s.select && s.select.kind === sel.kind && s.select.from === sel.from ? null : sel);
    }
    const el = (e.target as Element).closest('[data-cmd]');
    if (!el) return;
    a.command(JSON.parse(el.getAttribute('data-cmd')!));
  });

  const top = h('div', { class: 'topbar' },
    h('b', { style: { fontSize: '18px' } }, 'Hex', h('span', { style: { color: 'var(--accent)' } }, 'lands')),
    h('button', { class: 'small', id: 'dice-stats', title: 'Distribution of the dice rolled so far', onClick: () => a.setModal({ kind: 'dice' }) }, '🎲 Rolls'),
    h('span', { class: 'badge', id: 'room-badge', title: 'Room code: friends and bots join with this' }, `Room ${view.gameId}`),
    view.rules.length > 0 && h('span', { class: 'badge', title: 'Experimental rules in effect' }, view.rules.join(', ')),
    h('span', { class: 'spacer' }),
    h('button', {
      class: 'small', id: 'sound-toggle',
      title: soundOn() ? 'Turn bell off' : 'Turn bell on', 'aria-label': 'Toggle the turn bell',
      onClick: (e: Event) => {
        const b = e.currentTarget as HTMLElement;
        setSound(!soundOn());
        b.textContent = soundOn() ? '🔔' : '🔕';
        b.title = soundOn() ? 'Turn bell off' : 'Turn bell on';
      },
    }, soundOn() ? '🔔' : '🔕'),
    canNotify() && h('button', {
      class: `small${notifyOn() ? '' : ' off'}`, id: 'notify-toggle',
      title: notifyOn() ? 'Browser notifications are on (your turn, trade offers): click to turn off' : 'Get a browser notification when it is your turn or someone offers you a trade',
      'aria-label': 'Toggle browser notifications',
      onClick: () => void setNotify(!notifyOn()).then(() => a.rerender()),
    }, '📣'),
    h('button', {
      class: `small${botOffersMuted() ? ' off' : ''}`, id: 'bot-offers-toggle',
      title: botOffersMuted() ? 'Bot trade offers are muted (declined for you): click to see them again' : 'Mute trade offers from bots (they are declined for you)',
      'aria-label': 'Mute or unmute bot trade offers',
      onClick: () => {
        setBotOffersMuted(!botOffersMuted());
        a.declineMutedOffers();
      },
    }, '🤖'),
    isHost && h('button', { class: 'small', onClick: () => a.setModal({ kind: 'host' }) }, 'Host tools'),
    h('button', { class: 'small', onClick: () => a.setModal({ kind: 'help' }) }, 'Costs & rules'),
    h('button', { class: 'small danger', id: 'leave-game', onClick: () => a.setModal({ kind: 'leave' }) }, 'Leave game'),
  );

  const players = h('div', { class: 'players-col', id: 'players' },
    view.players.map((p) => {
      // victory point cards in my own hand: shown only to me, as 7+1
      const hidden = p.id === view.me ? Math.max(0, view.myPoints - p.points) : 0;
      const row = s.fx.rows[p.id];
      const rowAge = row ? fxAge(row.at, row.kind === 'win' ? 4000 : 1200) : null;
      const gained = s.fx.gains.filter((x) => x.player === p.id && fxAge(x.at, 1500) !== null);
      const gainAge = gained.length ? fxAge(gained[0].at, 1500)! : null;
      const awardAge = fxAge(s.fx.award[p.id], 1200);
      const hasRoad = view.longestRoad.player === p.id;
      const hasArmy = view.largestArmy.player === p.id;
      const defenders = s.defenders[p.id] ?? 0;
      const award = awardAge === null ? '' : ' fx-award';
      const awardStyle = awardAge === null ? undefined : { '--fx-d': `-${awardAge}ms` };
      return h('div', { class: `pl${p.id === currentPlayer ? ' turn' : ''}${p.id === view.me ? ' me' : ''}${rowAge === null ? '' : ` fx-${row.kind}`}`, 'data-player': p.id, style: { ...(rowAge === null ? {} : { '--fx-d': `-${rowAge}ms` }), '--c': COLOR_HEX[p.color] } },
        h('div', { class: 'pl-head' },
          h('span', { class: 'name', title: `${p.name}'s colour is on the left edge` }, p.name, p.id === view.me && h('span', { class: 'muted' }, ' (you)')),
          p.kind !== 'human' && h('span', { class: 'badge', title: p.kind === 'bot' ? 'Played by a built-in bot' : 'Played by an external bot over the API' }, p.kind === 'bot' ? 'bot' : 'ext'),
          p.id === currentPlayer && h('span', { class: 'turnflag' }, 'TURN'),
          h('div', { class: 'vp', title: hidden > 0 ? `${p.points} visible victory points + ${hidden} hidden victory point card${hidden === 1 ? '' : 's'} (only you can see these)` : 'Victory points' },
            String(p.points), hidden > 0 && h('span', { class: 'vp-hidden' }, `+${hidden}`))),
        h('div', { class: 'stats' },
          h('span', { title: 'Resource cards', class: 'cards' }, `🂠 ${p.handCount}`, gainAge !== null && h('span', { class: 'pl-gain', style: { '--fx-d': `-${gainAge}ms` } }, `+${gained.reduce((n, x) => n + x.n, 0)}`)),
          ck && h('span', { title: 'Progress cards in hand' }, `📜 ${p.progressCount}`),
          ck && h('span', { class: 'stat-strength', title: 'Strength of active knights (basic 1, strong 2, mighty 3): what the barbarians must get past' }, `⚔ ${p.knightStrength}`),
          !ck && h('span', { title: 'Development cards' }, `🃏 ${p.devCount}`),
          !ck && h('span', { class: `stat-knights${hasArmy ? ` gold${award}` : ''}`, style: hasArmy ? awardStyle : undefined, title: hasArmy ? 'Largest army: 2 victory points' : 'Knights played (3 or more can win Largest Army)' }, `⚔ ${p.knightsPlayed}`),
          h('span', { class: `stat-road${hasRoad ? ` gold${award}` : ''}`, style: hasRoad ? awardStyle : undefined, title: hasRoad ? 'Longest road: 2 victory points' : sf ? 'Longest continuous route of roads and ships (5 or more can win Longest Road)' : 'Longest continuous road (5 or more can win Longest Road)' }, `🛣 ${p.roadLength}`),
          sf && h('span', { class: 'stat-ships', title: 'Ships built' }, `⛵ ${15 - p.ships}`),
          view.merchant?.player === p.id && h('span', { class: 'stat-merchant gold', title: 'Holds the Merchant: 1 victory point, and the resource of its hex trades 2:1' }, '🧳 Merchant'),
          ck && h('span', { class: `stat-defender${defenders > 0 ? ' gold' : ''}`, title: 'Defender of Catan points: 1 victory point each, for leading the defence against the barbarians' }, `🛡 ${defenders}`)),
        ck && h('div', { class: 'imps-mini' }, TRACKS.map((t) => {
          const info = TRACK_INFO[t];
          const holder = view.metropolis[t]?.player === p.id;
          return h('div', { class: 'imp-row', title: `${info.name}: level ${p.improvements[t]} of 5${holder ? ' (metropolis: 2 points)' : ''}` },
            h('span', { class: 'imp-ico' }, info.icon),
            h('span', { class: 'pips' }, Array.from({ length: 5 }, (_, i) => h('i', { class: `${i < p.improvements[t] ? 'on' : ''}${i === 3 && holder ? ' m' : ''}`, style: i < p.improvements[t] ? { background: info.color, borderColor: info.color } : undefined }))),
            h('span', { class: 'metro' }, holder ? '🏙 +2' : ''));
        })),
      );
    }),
  );

  const turnbar = h('div', { class: 'panel' },
    h('div', { class: `prompt${pr.mine ? ' mine' : ''}`, id: 'prompt' }, pr.text),
  );

  const hand = h('div', { class: 'panel', id: 'hand' },
    h('div', { class: `hand${ck ? ' wide' : ''}` }, cardOrder(ck).map((r) => {
      const g = s.fx.gains.filter((x) => x.player === view.me && x.res === r && fxAge(x.at, 1500) !== null);
      const age = g.length ? fxAge(g[0].at, 1500)! : null;
      return h('div', { class: `res${view.myHand[r] ? '' : ' zero'}${age === null ? '' : ' fx-gain'}`, 'data-res': r, title: RES_NAME[r], style: age === null ? undefined : { '--fx-d': `-${age}ms` } },
        h('div', { class: 'i' }, RES_ICON[r]), h('div', { class: 'n' }, String(view.myHand[r])),
        age !== null && h('span', { class: 'gain' }, `+${g.reduce((n, x) => n + x.n, 0)}`));
    })),
  );

  const devPanel = ck ? null : h('div', { class: 'panel', id: 'dev-cards' },
    h('h3', {}, 'Development cards'),
    view.myDev.length > 0 ? h('div', { class: `dev${fxAge(s.fx.dev, 900) === null ? '' : ' fx-dev'}`, style: fxAge(s.fx.dev, 900) === null ? undefined : { '--fx-d': `-${fxAge(s.fx.dev, 900)}ms` } }, devCards(view, legal, a)) : h('div', { class: 'muted', style: { fontSize: '12px' } }, 'None yet'));
  const actions = h('div', { class: 'panel', id: 'actions' }, actionButtons(view, legal, a));
  const logPanel = h('div', { class: 'panel' }, h('h3', {}, 'Log'), logView(s), chatBox(s, a));

  // Cards of each type that players hold in total (the bank starts with 19 of each, so it is public) and what the bank has left.
  const inPlay = h('div', { class: 'panel', id: 'resources-in-play' },
    h('h3', {}, 'Bank resources'),
    h('div', { class: `hand${ck ? ' wide' : ''}` }, cardOrder(ck).map((r) => {
      const bank = view.bank[r];
      const held = Math.max(0, BANK_SIZE(r) - bank);
      return h('div', { class: `res rip${bank ? '' : ' zero'}`, 'data-res': r, title: `${RES_NAME[r]}: ${held} in players' hands, ${bank} left in the bank` },
        h('div', { class: 'i' }, RES_ICON[r]), h('div', { class: 'n left' }, String(bank)));
    })),
  );

  return h('div', { class: 'game-root' },
    top,
    s.notice && h('div', { class: `notice toast ${s.notice.kind}`, id: 'toast' }, s.notice.text),
    h('div', { class: 'game' },
      players,
      h('div', { class: 'main' }, boardWrap, h('div', { class: `bottom${devPanel ? ' with-dev' : ''}` }, hand, devPanel, actions)),
      h('div', { class: 'side' }, logPanel, inPlay, ck && ckPanel(view, legal, a), turnbar),
    ),
  );
}

/** The event die of Cities & Knights: a barbarian ship, or a coloured gate (which hands out progress cards). */
function eventDie(view: PlayerView): HTMLElement {
  const face = view.turn?.rolled ? view.turn.event : undefined;
  const info = face && face !== 'ship' ? TRACK_INFO[face] : null;
  return h('span', {
    class: `event-die${face ? ` ev-${face}` : ' blank'}`,
    id: 'event-die',
    title: !face ? 'The event die: a barbarian ship, or a coloured gate that gives progress cards' : face === 'ship' ? 'Barbarian ship: the barbarians move one step closer' : `${info!.name} gate: players with enough ${info!.name} improvements draw a progress card`,
    style: info ? { background: info.color } : undefined,
  }, face === 'ship' ? '⛵' : face ? '🏰' : '?');
}

/** Bar shown over the board while a knight or ship is picked: what it can do, and how to give it a destination. */
function pickBar(s: AppState, view: PlayerView, legal: LegalActions, a: Actions): HTMLElement | null {
  const sel = s.select;
  if (!sel) return null;
  const strip = stripPlayerCmd;
  if (sel.kind === 'ship') {
    if (!legal.commands.some((c) => c.type === 'MoveShip' && c.from === sel.from)) return null;
    return h('div', { class: 'pick-bar', id: 'pick-bar' }, h('span', {}, '⛵ Click a highlighted edge to move this ship'), h('button', { class: 'small', onClick: () => a.select(null) }, 'Cancel'));
  }
  const k = view.knights[sel.from];
  if (!k) return null;
  const mine = (type: string) => legal.commands.find((c) => c.type === type && ((c as { vertex?: string }).vertex === sel.from)) as Command | undefined;
  const act = mine('ActivateKnight');
  const promote = mine('PromoteKnight');
  const chase = mine('ChaseRobber');
  const moves = legal.commands.filter((c) => c.type === 'MoveKnight' && c.from === sel.from).length;
  return h('div', { class: 'pick-bar', id: 'pick-bar' },
    h('b', {}, `🛡️ ${KNIGHT_NAME[k.level]} (${k.active ? 'active' : 'inactive'})`),
    act && h('button', { class: 'small primary', 'data-act': 'activate', title: 'Activate: it counts against the barbarians and can act. Costs 1 wheat.', onClick: () => a.command(strip(act)) }, 'Activate 🌾'),
    promote && h('button', { class: 'small', 'data-act': 'promote', title: `Promote to ${KNIGHT_NAME[k.level + 1].toLowerCase()}`, onClick: () => a.command(strip(promote)) }, `Promote${(view.turn?.freePromotions ?? 0) > 0 ? ' (free)' : ' 🐑⛰️'}`),
    chase && h('button', { class: 'small', 'data-act': 'chase', title: 'Chase the robber off this hex (the knight becomes inactive)', onClick: () => a.command(strip(chase)) }, 'Chase robber'),
    moves > 0 && h('span', { class: 'muted' }, 'or click a highlighted spot to move'),
    h('button', { class: 'small', onClick: () => a.select(null) }, 'Close'),
  );
}

/** The barbarians' approach, kept in view at the top left of the board. */
function barbarianHud(view: PlayerView): HTMLElement {
  const b = view.barbarians;
  const danger = b.defence < b.cities;
  const close = b.pos >= b.steps - 2;
  return h('div', { class: `barb barb-hud${danger ? ' danger' : ''}${close ? ' close' : ''}`, id: 'barbarians', title: `The barbarians sail closer each time the event die shows a ship. At ${b.steps} they attack with strength ${b.cities} (one per city). Active knights defend: ${b.defence} now.` },
    h('div', { class: 'barb-title' }, '⛵ Barbarians', h('span', { class: 'barb-count' }, `${b.pos}/${b.steps}`)),
    h('div', { class: 'barb-track' }, Array.from({ length: b.steps }, (_, i) => h('span', { class: `step${i < b.pos ? ' on' : ''}${i === b.pos - 1 ? ' now' : ''}` }, i === b.pos - 1 ? '⛵' : String(i + 1)))),
    h('div', { class: `barb-line${danger ? ' danger' : ''}` }, `attack ${b.cities} vs. knights ${b.defence}`, b.attacks === 0 && ' · robber asleep'));
}

/** Cities & Knights panel: barbarians, city improvements, progress cards. */
function ckPanel(view: PlayerView, legal: LegalActions, a: Actions): HTMLElement {
  const me = view.players.find((p) => p.id === view.me);
  const improve = TRACKS.map((t) => {
    const info = TRACK_INFO[t];
    const level = me?.improvements[t] ?? 0;
    const cmd = legal.commands.find((c) => c.type === 'Improve' && c.track === t);
    const holder = view.metropolis[t];
    return h('div', { class: 'imp', 'data-track': t, title: `${info.name}: ${info.perk}. Level 4 earns a metropolis worth 2 points.` },
      h('span', { class: 'imp-name', style: { color: info.color } }, `${info.icon} ${info.name}`),
      h('span', { class: 'pips' }, Array.from({ length: 5 }, (_, i) => h('i', { class: i < level ? 'on' : '', style: i < level ? { background: info.color } : undefined }))),
      holder && h('span', { class: 'metro', title: `${view.players.find((p) => p.id === holder.player)?.name} holds the ${info.name} metropolis` }, holder.player === view.me ? '🏙 you' : '🏙'),
      h('button', { class: 'small', 'data-improve': t, disabled: !cmd, ...(level >= 5 ? { title: 'Complete' } : { 'data-tip': costTip(view, `${info.name} → level ${level + 1}`, { [info.card]: Math.max(1, level + 1 - (view.turn?.player === view.me && view.turn.improveDiscount ? 1 : 0)) }, !!cmd, 'Needs a city without a metropolis') }), onClick: () => cmd && a.command(stripPlayerCmd(cmd)) }, level >= 5 ? 'max' : `+ ${level + 1}${RES_ICON[info.card]}`));
  });
  const owned = new Map<string, number>();
  for (const c of view.myProgress) owned.set(c.card, (owned.get(c.card) ?? 0) + 1);
  // cards that point at something on the board: clicking the card lights up the spots
  const onBoard: Partial<Record<string, string>> = { engineer: '.wall-target', intrigue: '.knight-dest', merchant: '.robber-target', diplomat: '.ship-target.push', inventor: '.select-target' };
  const cards = [...owned.entries()].map(([card, n]) => {
    const info = PROGRESS_INFO[card as keyof typeof PROGRESS_INFO];
    const plays = legal.commands.filter((c) => c.type === 'PlayProgress' && c.card === card);
    const inventor = card === 'inventor' && legal.parameterized.some((x) => x.type === 'Inventor');
    const playable = plays.length > 0 || inventor;
    const click = () => {
      const sel = onBoard[card];
      if (sel) {
        document.querySelectorAll(sel).forEach((el) => {
          el.classList.add('hint');
          setTimeout(() => el.classList.remove('hint'), 2500);
        });
        if (plays.length === 1) a.command(stripPlayerCmd(plays[0]));
        return;
      }
      if (card === 'alchemist') return a.setModal({ kind: 'alchemist', d1: 1, d2: 1 });
      const needsChoice = plays.length > 1 || plays.some((c) => c.type === 'PlayProgress' && (c.resource || c.victim));
      return needsChoice ? a.setModal({ kind: 'progress', card: card as never }) : a.command(stripPlayerCmd(plays[0]));
    };
    return h('button', { class: 'progress-card icon', 'data-progress': card, disabled: !playable, title: `${info.name}${n > 1 ? ` ×${n}` : ''}\n${info.help}${playable ? `\nClick to play${onBoard[card] ? ' (then click the spot on the board)' : ''}` : '\nNot playable right now'}`,
      style: { borderColor: TRACK_INFO[info.track].color }, onClick: click }, info.icon, n > 1 && h('sup', {}, String(n)));
  });
  return h('div', { class: 'panel', id: 'ck-panel' },
    h('div', { class: 'imps' }, improve),
    h('div', { class: 'progress-row' }, cards.length ? cards : h('span', { class: 'muted', style: { fontSize: '12px' } }, 'No progress cards. Improve a track, then watch for its gate on the event die.')),
  );
}

function logView(s: AppState): HTMLElement {
  const el = h('div', { class: 'log', id: 'log' }, s.log.slice(-150).map((l) => h('div', { class: l.kind }, l.text)));
  queueMicrotask(() => (el.scrollTop = el.scrollHeight));
  return el;
}

function devCards(view: PlayerView, legal: LegalActions, a: Actions) {
  const turn = view.turn?.number ?? 0;
  const counts = new Map<string, { n: number; fresh: number }>();
  for (const d of view.myDev) {
    const c = counts.get(d.card) ?? { n: 0, fresh: 0 };
    c.n++;
    if (d.turn >= turn) c.fresh++;
    counts.set(d.card, c);
  }
  return [...counts.entries()].map(([card, c]) => {
    let play: (() => void) | null = null;
    if (card === 'knight' && has(legal, 'PlayKnight')) play = () => a.command({ type: 'PlayKnight' });
    if (card === 'roadBuilding' && has(legal, 'PlayRoadBuilding')) play = () => a.command({ type: 'PlayRoadBuilding' });
    if (card === 'yearOfPlenty' && has(legal, 'PlayYearOfPlenty')) play = () => a.setModal({ kind: 'yop' });
    if (card === 'monopoly' && has(legal, 'PlayMonopoly')) play = () => a.setModal({ kind: 'monopoly' });
    const note = card === 'victoryPoint' ? 'Counted automatically' : play ? 'Click to play' : c.fresh === c.n ? 'Bought this turn, playable next turn' : 'Not playable right now';
    return h('button', {
      class: 'icon devcard', 'data-card': card, disabled: !play, 'aria-label': DEV_NAME[card],
      title: `${DEV_NAME[card]} ×${c.n}${c.fresh > 0 ? ` (${c.fresh} new)` : ''}\n${DEV_HELP[card]}\n${note}`,
      onClick: play ?? undefined,
    }, DEV_ICON[card] ?? '🃏', c.n > 1 && h('sup', {}, String(c.n)));
  });
}

/** Build buttons: always listed (greyed out when impossible). One legal spot builds right away, several highlight the spots on the board. */
function buildButtons(view: PlayerView, legal: LegalActions, a: Actions): HTMLElement[] {
  const kinds = [
    { type: 'BuildRoad', label: '🛣', name: 'Build a road', cost: COST.road, cls: 'road-target' },
    { type: 'BuildSettlement', label: '🏠', name: 'Build a settlement', cost: COST.settlement, cls: 'settle-target' },
    { type: 'BuildCity', label: '🏰', name: 'Upgrade a settlement to a city', cost: view.turn?.player === view.me && view.turn.cityDiscount ? COST.cityMedicine : COST.city, cls: 'city-target' },
    ...(withExp(view, 'seafarers') ? [{ type: 'BuildShip', label: '⛵', name: 'Build a ship', cost: COST.ship, cls: 'ship-target' }] : []),
    ...(withExp(view, 'citiesKnights')
      ? [
          { type: 'HireKnight', label: '🛡️', name: 'Hire a knight (starts inactive)', cost: COST.knight, cls: 'knight-target' },
          { type: 'BuildWall', label: '🧱', name: 'Build a city wall (+2 cards before a 7 bites)', cost: COST.wall, cls: 'wall-target' },
        ]
      : []),
  ] as { type: Command['type']; label: string; name: string; cost: Partial<Record<Card, number>>; cls: string }[];
  return kinds.map((k) => {
    const cmds = legal.commands.filter((c) => c.type === k.type);
    return h('button', {
      class: 'build icon', 'data-build': k.type, 'aria-label': k.name, disabled: cmds.length === 0, 'data-tip': costTip(view, k.name, k.cost, cmds.length > 0, 'No free place for it'),
      onClick: () => {
        if (cmds.length === 1) return a.command(stripPlayerCmd(cmds[0]));
        document.querySelectorAll(`.${k.cls}`).forEach((el) => {
          el.classList.add('hint');
          setTimeout(() => el.classList.remove('hint'), 2000);
        });
      },
    }, k.label);
  });
}

function stripPlayerCmd(c: Command): Command {
  const { player: _p, ...rest } = c as unknown as Record<string, unknown>;
  return rest as unknown as Command;
}

function actionButtons(view: PlayerView, legal: LegalActions, a: Actions): HTMLElement {
  const canPropose = legal.parameterized.some((p) => p.type === 'ProposeTrade');
  const left = [
    h('button', { id: 'bank', class: 'icon', 'aria-label': 'Bank trade', disabled: !has(legal, 'BankTrade'), title: `Bank trade\nSwap resources with the bank or a port (4:1, 3:1 or 2:1)${has(legal, 'BankTrade') ? '' : '\n(not available right now)'}`, onClick: () => a.setModal({ kind: 'bank' }) }, '🏦'),
    h('button', { id: 'propose', class: 'icon', 'aria-label': 'Trade with players', disabled: !canPropose, title: `Trade with players\nPropose a swap to the other players${canPropose ? '' : '\n(not available right now)'}`, onClick: () => a.setModal({ kind: 'propose', give: zeroBundle(), get: zeroBundle(), to: [] }) }, '🤝'),
    ...buildButtons(view, legal, a),
    !withExp(view, 'citiesKnights') && h('button', { id: 'buy-dev', class: 'icon', 'aria-label': 'Buy a development card', disabled: !has(legal, 'BuyDevCard'), 'data-tip': costTip(view, 'Buy a development card', COST.dev, has(legal, 'BuyDevCard'), 'Deck is empty'), onClick: () => a.command({ type: 'BuyDevCard' }) }, '🃏'),
  ];
  // Rolling is done by clicking the dice on the board; End is the far-right button.
  const right = [
    h('button', { class: 'primary wide', id: 'end-turn', disabled: !has(legal, 'EndTurn'), title: 'End your turn', onClick: () => a.command({ type: 'EndTurn' }) }, 'End'),
  ];
  return h('div', { class: 'actions' }, left.filter(Boolean) as HTMLElement[], h('span', { class: 'grow' }), right);
}

function tradePanel(view: PlayerView, legal: LegalActions, a: Actions, t: Trade, first: boolean): HTMLElement {
  const name = (id: string) => view.players.find((p) => p.id === id)?.name ?? id;
  const mine = t.from === view.me;
  const others = view.players.filter((p) => p.id !== t.from && (!t.to || t.to.includes(p.id)));
  const confirms = cmdsOf(legal, 'ConfirmTrade').filter((c) => c.tradeId === t.id);
  const canAccept = legal.commands.some((c) => c.type === 'RespondTrade' && c.tradeId === t.id && c.accept);
  return h('div', { class: 'trade-card', id: first ? 'trade' : undefined, 'data-trade': String(t.id) },
    h('div', {}, mine ? 'You give ' : `${name(t.from)} gives `, h('b', {}, bundleText(t.give)), ' and wants ', h('b', {}, bundleText(t.get))),
    mine
      ? h('div', {},
          others.map((p) => {
            const r = t.responses[p.id];
            const confirm = confirms.find((c) => c.with === p.id);
            return h('div', { class: 'mini', style: { marginTop: '6px' } },
              h('span', { class: 'dot', style: { background: COLOR_HEX[p.color] } }), p.name,
              r === undefined ? h('span', { class: 'muted' }, 'thinking…') : r ? h('span', { style: { color: 'var(--good)' } }, '✓ accepts') : h('span', { style: { color: 'var(--bad)' } }, '✗ declines'),
              confirm && h('button', { class: 'small primary', onClick: () => a.command({ type: 'ConfirmTrade', tradeId: t.id, with: p.id }) }, 'Trade with them'),
            );
          }),
          h('div', { style: { marginTop: '8px' } }, h('button', { class: 'small', onClick: () => a.command({ type: 'CancelTrade', tradeId: t.id }) }, 'Cancel offer')),
        )
      : h('div', { class: 'mini', style: { marginTop: '8px' } },
          t.responses[view.me] === undefined
            ? [
                h('button', { class: 'primary trade-accept', disabled: !canAccept, onClick: () => a.command({ type: 'RespondTrade', tradeId: t.id, accept: true }) }, 'Accept'),
                h('button', { class: 'trade-decline', onClick: () => a.command({ type: 'RespondTrade', tradeId: t.id, accept: false }) }, 'Decline'),
                !canAccept && h('span', { class: 'muted' }, 'you cannot afford this'),
                view.players.find((p) => p.id === t.from)?.kind === 'bot' && h('button', { class: 'small mute-bots', title: 'Decline every offer from bots from now on (undo with 🤖 in the top bar)', onClick: () => { setBotOffersMuted(true); a.declineMutedOffers(); } }, 'Mute bot offers'),
              ]
            : h('span', { class: 'muted' }, t.responses[view.me] ? 'You accepted. Waiting for the proposer…' : 'You declined.'),
        ),
  );
}

// ------------------------------------------------------------------- modals

const BUILD_COST: Partial<Record<Command['type'], keyof typeof COST>> = {
  BuildRoad: 'road', BuildSettlement: 'settlement', BuildCity: 'city', BuildShip: 'ship', BuildWall: 'wall', HireKnight: 'knight', BuyDevCard: 'dev',
};
const BUILD_NAME: Partial<Record<Command['type'], string>> = {
  BuildRoad: 'Build a road', BuildSettlement: 'Build a settlement', BuildCity: 'Upgrade to a city', BuildShip: 'Build a ship', BuildWall: 'Build a city wall',
  HireKnight: 'Hire a knight', BuyDevCard: 'Buy a development card',
};

/** What a confirmed action costs right now (discounts applied); null when it costs nothing or needs no confirmation. */
function costOf(view: PlayerView, cmd: Command): Partial<Record<Card, number>> | null {
  if (cmd.type === 'Improve') {
    const me = view.players.find((p) => p.id === view.me);
    const level = me?.improvements[cmd.track] ?? 0;
    return { [TRACK_INFO[cmd.track].card]: Math.max(1, level + 1 - (view.turn?.improveDiscount ? 1 : 0)) };
  }
  const k = BUILD_COST[cmd.type];
  if (!k) return null;
  if (k === 'city' && view.turn?.cityDiscount) return COST.cityMedicine;
  return COST[k];
}

/** Paid builds, improvements and progress cards ask first. Free placements (setup, Road Building, rewards) don't. */
export function needsConfirm(view: PlayerView, cmd: Record<string, unknown> | Command): boolean {
  const c = cmd as Command;
  if (view.phase !== 'playing') return false;
  if (c.type === 'PlayProgress') return true;
  const cost = costOf(view, c);
  if (!cost) return false;
  return Object.entries(cost).every(([card, n]) => ((view.myHand as Record<string, number>)[card] ?? 0) >= (n ?? 0));
}

export function renderModal(s: AppState, a: Actions): HTMLElement | null {
  const m = s.modal;
  const u = s.update;
  if (!m || !u) return null;
  const { view, legal } = u;
  const close = () => a.setModal(null);
  const wrap = (title: string, ...body: Body[]) =>
    h('div', { class: 'modal-bg', onClick: (e: Event) => e.target === e.currentTarget && close() },
      h('div', { class: 'modal' }, h('h2', {}, title), ...body, h('div', { class: 'row', style: { marginTop: '12px', justifyContent: 'flex-end' } }, h('button', { onClick: close }, 'Close'))));

  switch (m.kind) {
    case 'stats': {
      const ck = view.settings.expansions.includes('citiesKnights');
      const sf = view.settings.expansions.includes('seafarers');
      const ps = [...view.players].sort((x, y) => y.points - x.points);
      const g = (id: string) => s.stats.players[id];
      const rolls = s.rolls;
      const counts = Array.from({ length: 11 }, (_, i) => rolls.filter((r) => r === i + 2).length);
      const maxCount = Math.max(1, ...counts);
      const common = counts.indexOf(Math.max(...counts)) + 2;
      const cardKinds = cardOrder(ck);
      type Row = { label: string; vals: number[]; hide?: boolean };
      const sum = (r: Partial<Record<Card, number>>) => Object.values(r).reduce((n, x) => n + (x ?? 0), 0);
      const sections: { title: string; rows: Row[] }[] = [
        { title: 'Score', rows: [
          { label: 'Victory points', vals: ps.map((p) => p.id === view.me ? view.myPoints : p.points) },
          { label: 'Longest road', vals: ps.map((p) => p.roadLength) },
        ] },
        { title: 'Resources received', rows: [
          { label: 'Total', vals: ps.map((p) => sum(g(p.id)?.gained ?? {})) },
          ...cardKinds.map((c) => ({ label: `${RES_ICON[c]} ${RES_NAME[c]}`, vals: ps.map((p) => g(p.id)?.gained[c] ?? 0) })),
        ] },
        { title: 'Robber and trading', rows: [
          { label: 'Robber moves', vals: ps.map((p) => g(p.id)?.robberMoves ?? 0) },
          { label: 'Cards taken from others', vals: ps.map((p) => g(p.id)?.stolen ?? 0) },
          { label: 'Cards taken from them', vals: ps.map((p) => g(p.id)?.robbed ?? 0) },
          { label: 'Discarded to a 7', vals: ps.map((p) => g(p.id)?.discarded ?? 0) },
          { label: 'Trades with players', vals: ps.map((p) => g(p.id)?.trades ?? 0) },
          { label: 'Trades with the bank', vals: ps.map((p) => g(p.id)?.bankTrades ?? 0) },
        ] },
        { title: 'Built', rows: [
          { label: '🛣 Roads', vals: ps.map((p) => g(p.id)?.built.road ?? 0) },
          { label: '🏠 Settlements', vals: ps.map((p) => g(p.id)?.built.settlement ?? 0) },
          { label: '🏰 Cities', vals: ps.map((p) => g(p.id)?.built.city ?? 0) },
          { label: '⛵ Ships', vals: ps.map((p) => g(p.id)?.built.ship ?? 0), hide: !sf },
          { label: '🛡️ Knights hired', vals: ps.map((p) => g(p.id)?.built.knight ?? 0), hide: !ck },
          { label: '⚔ Knights played', vals: ps.map((p) => g(p.id)?.knightsPlayed ?? 0), hide: ck },
        ] },
      ];
      const cell = (row: Row, i: number) => {
        const best = Math.max(...row.vals);
        return h('td', { class: row.vals[i] === best && best > 0 ? 'best' : '' }, String(row.vals[i]));
      };
      return h('div', { class: 'modal-bg', onClick: (e: Event) => e.target === e.currentTarget && close() },
        h('div', { class: 'modal stats-modal', id: 'stats' },
          h('h2', {}, '📊 Game statistics'),
          h('div', { class: 'muted' }, `${s.stats.turns} turns · ${rolls.length} dice rolls${rolls.length ? ` · most often ${common} (${counts[common - 2]}×) · ${counts[5]} sevens` : ''}`),
          h('div', { class: 'dice-hist' }, counts.map((c, i) => h('div', { class: 'dice-col', title: `${i + 2}: ${c} time${c === 1 ? '' : 's'}` }, h('div', { class: `bar${i === 5 ? ' seven' : ''}`, style: { height: `${Math.round((100 * c) / maxCount)}%` } }), h('span', {}, String(i + 2))))),
          h('table', { class: 'stats-table' },
            h('thead', {}, h('tr', {}, h('th', {}), ps.map((p) => h('th', {}, h('span', { class: 'dot', style: { background: COLOR_HEX[p.color] } }), ' ', p.name, p.id === view.winner && ' 🏆')))),
            sections.map((sec) => h('tbody', {}, h('tr', { class: 'sec' }, h('th', { colspan: String(ps.length + 1) }, sec.title)),
              sec.rows.filter((r) => !r.hide).map((r) => h('tr', {}, h('td', { class: 'lbl' }, r.label), ps.map((_, i) => cell(r, i))))))),
          h('div', { class: 'row', style: { marginTop: '12px', justifyContent: 'flex-end' } }, h('button', { class: 'primary', onClick: close }, 'Back'))));
    }
    case 'confirm': {
      const c = m.cmd;
      const cost = costOf(view, c);
      const info = c.type === 'PlayProgress' ? PROGRESS_INFO[c.card] : null;
      const title = info ? `${info.icon} Play ${info.name}?` : `${c.type === 'Improve' ? `${TRACK_INFO[c.track].name} → level ${(view.players.find((p) => p.id === view.me)?.improvements[c.track] ?? 0) + 1}` : BUILD_NAME[c.type] ?? c.type}?`;
      const need = cost ? cardOrder(true).filter((r) => (cost[r] ?? 0) > 0).map((r) => [r, cost[r]!] as [Card, number]) : [];
      return h('div', { class: 'modal-bg', onClick: (e: Event) => e.target === e.currentTarget && close() },
        h('div', { class: 'modal confirm', role: 'dialog', onKeydown: (e: KeyboardEvent) => e.key === 'Escape' && close() },
          h('h2', {}, title),
          info && h('div', { class: 'muted' }, info.help),
          need.length > 0 && h('div', { class: 'tip-cost confirm-cost' }, costSlots(need, view.myHand)),
          h('div', { class: 'row', style: { marginTop: '12px', justifyContent: 'flex-end' } },
            h('button', { onClick: close }, 'Cancel'),
            h('button', { class: 'primary', id: 'confirm-yes', autofocus: true, onClick: () => a.run(c) }, 'Confirm'))));
    }
    case 'bank': {
      const trades = cmdsOf(legal, 'BankTrade');
      const gives = cardOrder(true).filter((r) => trades.some((t) => t.give === r));
      const gets = m.give ? cardOrder(true).filter((r) => trades.some((t) => t.give === m.give && t.get === r)) : [];
      if (gives.length === 0) return wrap('Bank trade', h('div', { class: 'muted' }, 'You do not have enough of any resource to trade with the bank.'));
      return wrap('Trade with the bank',
        h('div', { class: 'muted' }, 'Give:'),
        h('div', { class: 'actions' }, gives.map((r) => h('button', { class: m.give === r ? 'primary' : '', 'data-give': r, onClick: () => a.setModal({ kind: 'bank', give: r }) }, `${view.myRatios[r]} × ${RES_ICON[r]} ${RES_NAME[r]}`))),
        m.give && h('div', { class: 'muted', style: { marginTop: '10px' } }, 'Get one:'),
        m.give && h('div', { class: 'actions' }, gets.map((r) => h('button', { 'data-get': r, onClick: () => { a.command({ type: 'BankTrade', give: m.give, get: r }); close(); } }, `1 × ${RES_ICON[r]} ${RES_NAME[r]}`))),
      );
    }
    case 'propose': {
      const order = cardOrder(withExp(view, 'citiesKnights'));
      const stepper = (side: 'give' | 'get', r: Card) => {
        const max = side === 'give' ? view.myHand[r] : 9;
        const set = (d: number) => a.setModal({ ...m, [side]: { ...m[side], [r]: Math.max(0, Math.min(max, m[side][r] + d)) } } as Modal);
        return h('div', { class: 'stepper' }, h('span', {}, RES_ICON[r]), h('button', { class: 'small', onClick: () => set(-1) }, '−'), h('b', { 'data-side': side, 'data-r': r }, String(m[side][r])), h('button', { class: 'small', onClick: () => set(1) }, '+'));
      };
      const sum = (b: Record<Card, number>) => order.reduce((x, r) => x + b[r], 0);
      const overlap = order.some((r) => m.give[r] > 0 && m.get[r] > 0);
      const others = view.players.filter((p) => p.id !== view.me);
      const toggle = (id: string) => a.setModal({ ...m, to: m.to.includes(id) ? m.to.filter((x) => x !== id) : [...m.to, id] });
      const ok = sum(m.give) > 0 && sum(m.get) > 0 && !overlap;
      const send = () => {
        const bundle = (b: Record<Card, number>) => Object.fromEntries(order.filter((r) => b[r] > 0).map((r) => [r, b[r]]));
        a.command({ type: 'ProposeTrade', give: bundle(m.give), get: bundle(m.get), ...(m.to.length ? { to: m.to } : {}) });
        close();
      };
      return wrap('Offer a trade',
        h('div', { class: 'cols' },
          h('div', {}, h('div', { class: 'muted' }, 'You give'), order.map((r) => stepper('give', r))),
          h('div', {}, h('div', { class: 'muted' }, 'You want'), order.map((r) => stepper('get', r))),
        ),
        h('div', { class: 'muted', style: { marginTop: '10px' } }, 'Offer to (nobody selected = everyone):'),
        h('div', { class: 'actions' }, others.map((p) => h('button', { class: m.to.includes(p.id) ? 'primary' : '', onClick: () => toggle(p.id) }, p.name))),
        overlap && h('div', { class: 'notice error', style: { marginTop: '8px' } }, 'You cannot ask for the same resource you give.'),
        h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'primary', id: 'send-offer', disabled: !ok, onClick: send }, 'Send offer')),
      );
    }
    case 'discard': {
      const spec = legal.parameterized.find((p) => p.type === 'Discard');
      if (!spec || spec.type !== 'Discard') return null;
      const order = cardOrder(withExp(view, 'citiesKnights'));
      const picked = order.reduce((x, r) => x + m.counts[r], 0);
      const set = (r: Card, d: number) => a.setModal({ kind: 'discard', counts: { ...m.counts, [r]: Math.max(0, Math.min(view.myHand[r], m.counts[r] + d)) } });
      return h('div', { class: 'modal-bg' }, h('div', { class: 'modal' },
        h('h2', {}, `Discard ${spec.count} cards`),
        h('div', { class: 'muted' }, `Selected ${picked} of ${spec.count}`),
        order.map((r) => h('div', { class: 'stepper', style: { margin: '6px 0' } }, h('span', {}, `${RES_ICON[r]} ${RES_NAME[r]} (have ${view.myHand[r]})`), h('span', { style: { flex: '1' } }), h('button', { class: 'small', onClick: () => set(r, -1) }, '−'), h('b', { 'data-r': r }, String(m.counts[r])), h('button', { class: 'small', onClick: () => set(r, 1) }, '+'))),
        h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'primary', id: 'confirm-discard', disabled: picked !== spec.count, onClick: () => { a.command({ type: 'Discard', resources: Object.fromEntries(order.filter((r) => m.counts[r] > 0).map((r) => [r, m.counts[r]])) }); close(); } }, 'Discard')),
      ));
    }
    case 'gold': {
      const spec = legal.parameterized.find((p) => p.type === 'ChooseGold');
      if (!spec || spec.type !== 'ChooseGold') return null;
      const choices = spec.allowed ?? RESOURCE_ORDER;
      const picked = RESOURCE_ORDER.reduce((x, r) => x + m.counts[r], 0);
      const set = (r: Card, d: number) => a.setModal({ kind: 'gold', counts: { ...m.counts, [r]: Math.max(0, Math.min(view.bank[r], m.counts[r] + d)) } });
      return h('div', { class: 'modal-bg' }, h('div', { class: 'modal', id: 'gold-modal' },
        h('h2', {}, `${view.turn?.step === 'choice' ? '💎 Treasure' : '💰 Gold'}! Take ${spec.count} free resource${spec.count === 1 ? '' : 's'}`),
        h('div', { class: 'muted' }, `Selected ${picked} of ${spec.count}`),
        choices.map((r) => h('div', { class: 'stepper', style: { margin: '6px 0' } }, h('span', {}, `${RES_ICON[r]} ${RES_NAME[r]} (bank has ${view.bank[r]})`), h('span', { style: { flex: '1' } }), h('button', { class: 'small', onClick: () => set(r, -1) }, '−'), h('b', { 'data-r': r }, String(m.counts[r])), h('button', { class: 'small', onClick: () => set(r, 1) }, '+'))),
        h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'primary', id: 'confirm-gold', disabled: picked !== spec.count, onClick: () => { a.command({ type: 'ChooseGold', resources: Object.fromEntries(RESOURCE_ORDER.filter((r) => m.counts[r] > 0).map((r) => [r, m.counts[r]])) }); close(); } }, 'Take')),
      ));
    }
    case 'progress': {
      const info = PROGRESS_INFO[m.card];
      const plays = legal.commands.filter((c) => c.type === 'PlayProgress' && c.card === m.card);
      if (plays.length === 0) return null;
      return wrap(`${info.icon} ${info.name}`,
        h('div', { class: 'muted' }, info.help),
        h('div', { class: 'actions', style: { marginTop: '10px' } }, plays.map((c) => {
          if (c.type !== 'PlayProgress') return null;
          const who = c.victim ? (view.players.find((p) => p.id === c.victim)?.name ?? c.victim) : '';
          const label = c.resource ? `${RES_ICON[c.resource]} ${RES_NAME[c.resource]}` : c.cards ? `${who}: take ${bundleText(c.cards)}` : who || 'Play';
          return h('button', { class: 'primary', onClick: () => { a.run(stripPlayerCmd(c)); close(); } }, label);
        })),
      );
    }
    case 'alchemist': {
      const play = legal.commands.find((c) => c.type === 'PlayProgress' && c.card === 'alchemist');
      if (!play) return null;
      const row = (label: string, key: 'd1' | 'd2') => h('div', { class: 'actions', style: { margin: '6px 0' } }, h('span', { class: 'muted', style: { width: '90px' } }, label), [1, 2, 3, 4, 5, 6].map((n) => h('button', { class: m[key] === n ? 'primary' : '', 'data-die': `${key}${n}`, onClick: () => a.setModal({ ...m, [key]: n }) }, String(n))));
      return wrap('⚗️ Alchemist: choose the dice',
        h('div', { class: 'muted' }, 'Both dice are yours to pick for this roll. The event die is still rolled.'),
        row('White die', 'd1'), row('Red die', 'd2'),
        h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'primary', id: 'confirm-alchemist', onClick: () => { a.run({ type: 'PlayProgress', card: 'alchemist', dice: [m.d1, m.d2] }); close(); } }, `Use ${m.d1} + ${m.d2} = ${m.d1 + m.d2}`)));
    }
    case 'decision': {
      const opts = legal.commands.filter((c) => ['GiveCards', 'TakeProgress', 'PickProgressDeck', 'DiscardProgress'].includes(c.type));
      if (opts.length === 0) return null;
      const first = opts[0].type;
      const title = ({ GiveCards: 'Choose the cards to give', TakeProgress: '🕵️ Espionage: take a progress card', PickProgressDeck: 'Take a progress card: choose a deck', DiscardProgress: 'Discard a progress card' } as Record<string, string>)[first];
      const label = (c: Command) => {
        if (c.type === 'GiveCards') return `Give ${bundleText(c.cards)}`;
        if (c.type === 'TakeProgress' || c.type === 'DiscardProgress') return `${PROGRESS_INFO[c.card].icon} ${PROGRESS_INFO[c.card].name}`;
        if (c.type === 'PickProgressDeck') return `${TRACK_INFO[c.track].icon} ${TRACK_INFO[c.track].name} (${view.progressDecks[c.track]} left)`;
        return 'Choose';
      };
      return h('div', { class: 'modal-bg' }, h('div', { class: 'modal', id: 'decision-modal' },
        h('h2', {}, title),
        first === 'TakeProgress' && h('div', { class: 'muted' }, 'You can see all of their progress cards.'),
        h('div', { class: 'column', style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' } },
          opts.map((c) => h('button', { class: 'primary decision-btn', title: c.type === 'TakeProgress' || c.type === 'DiscardProgress' ? PROGRESS_INFO[c.card].help : undefined, onClick: () => { a.command(stripPlayerCmd(c)); close(); } }, label(c)))),
      ));
    }
    case 'dice': {
      const counts = new Map<number, number>();
      for (let n = 2; n <= 12; n++) counts.set(n, 0);
      for (const r of s.rolls) counts.set(r, (counts.get(r) ?? 0) + 1);
      const total = s.rolls.length;
      const max = Math.max(1, ...counts.values());
      const ways = (n: number) => 6 - Math.abs(n - 7);
      return wrap(`Dice rolls so far (${total})`,
        h('div', { class: 'dice-chart', id: 'dice-chart' },
          [...counts.entries()].map(([n, c]) =>
            h('div', { class: 'dice-col', 'data-roll': String(n), title: `${n}: ${c} time${c === 1 ? '' : 's'}${total ? ` (${Math.round((100 * c) / total)}%), expected ${Math.round((100 * ways(n)) / 36)}%` : ''}` },
              h('div', { class: 'dice-count' }, String(c)),
              h('div', { class: 'dice-bar-wrap' },
                h('div', { class: 'dice-expected', style: { height: `${total ? ((total * ways(n)) / 36 / max) * 100 : 0}%` } }),
                h('div', { class: `dice-bar${n === 6 || n === 8 ? ' hot' : ''}`, style: { height: `${(c / max) * 100}%` } }),
              ),
              h('div', { class: 'dice-label' }, String(n)),
            ),
          ),
        ),
        h('div', { class: 'muted', style: { marginTop: '8px', fontSize: '13px' } }, total ? 'Bars show actual rolls; the outlines show what chance alone would predict.' : 'No dice have been rolled yet.'),
      );
    }
    case 'leave':
      return wrap('Leave the game?',
        h('div', {}, view.phase === 'finished' ? 'You will return to the start screen.' : 'A bot will take over your seat and play on for you. You will not be able to rejoin.'),
        h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'danger', id: 'confirm-leave', onClick: () => { close(); a.leave(); } }, 'Leave')),
      );
    case 'steal': {
      const victims = cmdsOf(legal, 'StealFrom');
      if (victims.length === 0) return null;
      return h('div', { class: 'modal-bg' }, h('div', { class: 'modal', id: 'steal-modal' },
        h('h2', {}, 'Steal a card from…'),
        h('div', { class: 'column', style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' } },
          victims.map((c) => {
            const p = view.players.find((x) => x.id === c.victim);
            return h('button', { class: 'primary steal-btn', 'data-victim': c.victim, onClick: () => { a.command({ type: 'StealFrom', victim: c.victim }); close(); } },
              h('span', { class: 'dot', style: { background: p ? COLOR_HEX[p.color] : '#888', marginRight: '8px' } }), `${p?.name ?? c.victim} · ${p?.handCount ?? '?'} cards`);
          }),
        ),
      ));
    }
    case 'yop': {
      const combos = cmdsOf(legal, 'PlayYearOfPlenty');
      const pick = (r: Resource) => {
        if (!m.first) return a.setModal({ kind: 'yop', first: r });
        const [x, y] = ([m.first, r] as Resource[]).sort((p, q) => RESOURCE_ORDER.indexOf(p) - RESOURCE_ORDER.indexOf(q));
        a.command({ type: 'PlayYearOfPlenty', resources: [x, y] });
        close();
      };
      const usable = (r: Resource) => combos.some((c) => (m.first ? [c.resources[0], c.resources[1]].sort().join() === [m.first, r].sort().join() : c.resources.includes(r)));
      return wrap(`Year of plenty: pick ${m.first ? 'the second' : 'the first'} resource`, h('div', { class: 'actions' }, RESOURCE_ORDER.map((r) => h('button', { disabled: !usable(r), onClick: () => pick(r) }, `${RES_ICON[r]} ${RES_NAME[r]}`))));
    }
    case 'monopoly': {
      const options = cmdsOf(legal, 'PlayMonopoly');
      return wrap('Monopoly: pick a resource to take from everyone', h('div', { class: 'actions' }, options.map((c) => h('button', { onClick: () => { a.command({ type: 'PlayMonopoly', resource: c.resource }); close(); } }, `${RES_ICON[c.resource]} ${RES_NAME[c.resource]}`))));
    }
    case 'help':
      return wrap('Costs & rules',
        h('div', {}, '🛣 Road: 🌲 🧱', h('br'), '🏠 Settlement: 🌲 🧱 🐑 🌾', h('br'), '🏰 City: 🌾🌾 ⛰️⛰️⛰️', h('br'), '🃏 Development card: 🐑 🌾 ⛰️'),
        h('p', { class: 'muted' }, 'Settlement 1 point, city 2, longest road (5+) 2, largest army (3+ knights) 2, victory point cards 1. First to ', String(view.settings.vpToWin), ' points on their own turn wins. Ports: 3:1 or 2:1 for one resource; otherwise the bank takes 4:1.'),
        withExp(view, 'seafarers') && h('p', { class: 'muted' }, '⛵ Seafarers: a ship (🌲 🐑) goes on a water edge next to your settlement or ship; roads and ships join into one route only at your own settlement. A ship with an open end can sail once per turn (not the turn it was built). The first settlement on each new island is worth 1 point; gold fields pay any resource you choose; treasure chests go to whoever settles beside them first. A 7 or a knight moves the robber on land or the pirate at sea. On the Treasure Islands the islands are hidden in fog: a ship or road next to a fogged hex lifts it (a land hex pays one of its resource, a gold field any one, desert and sea give a treasure token), and one next to a treasure token claims it at once.'),
        withExp(view, 'citiesKnights') && h('p', { class: 'muted' }, '🏰 Cities & Knights: cities on forest, pasture and mountains also give paper, cloth and coin. Spend commodities on improvements (level n costs n). Knights (🐑 ⛰️) are activated with 🌾 and defend against the barbarians, who attack when the event die has shown 7 ships: if the cities outnumber the active knights the weakest defenders lose a city. There are no development cards; progress cards come from the event die gates. Your second starting piece is a city.'),
        h('p', { class: 'muted' }, 'Full rules as implemented: RULES.md in the project folder.'),
      );
    case 'host':
      return renderHostTools(s, a, wrap);
  }
}

function renderHostTools(
  s: AppState,
  a: Actions,
  wrap: (title: string, ...body: Body[]) => HTMLElement,
): HTMLElement {
  const view = s.update!.view;
  const seqInput = h('input', { id: 'fork-seq', type: 'number', min: 1, value: String(s.update!.seq), style: { width: '100px' } });
  const injectArea = h('textarea', { id: 'inject-json', rows: 3, style: { width: '100%' }, placeholder: '{"type":"AdminGrant","player":"p1","resources":{"wood":2}}' });
  const announceText = h('input', { id: 'announce-text', type: 'text', maxlength: 300, placeholder: 'e.g. New rule enabled: …', style: { flex: '1', minWidth: '0' } });
  const announceReload = h('input', { id: 'announce-reload', type: 'checkbox', checked: true });
  const sendAnnounce = () => {
    const message = announceText.value.trim();
    if (message) a.admin({ action: 'announce', message, reload: announceReload.checked });
  };
  return wrap('Host tools',
    s.update!.status === 'diverged' && h('div', { class: 'notice error' }, 'The saved log and snapshot disagree, so the game is paused. Review with “Verify”, then accept the replayed state.'),
    h('div', { class: 'row' },
      h('button', { onClick: () => a.admin({ action: 'verify' }) }, 'Verify log'),
      h('button', { onClick: () => a.admin({ action: 'status' }) }, 'Status'),
      s.update!.status === 'diverged' && h('button', { class: 'danger', onClick: () => a.admin({ action: 'acceptReplay' }) }, 'Accept replayed state'),
    ),
    h('h3', { style: { marginTop: '12px' } }, 'Notify players'),
    h('div', { class: 'row' }, announceText, h('label', { class: 'muted' }, announceReload, ' reload'), h('button', { id: 'announce-send', onClick: sendAnnounce }, 'Send')),
    h('h3', { style: { marginTop: '12px' } }, 'Fork from an earlier event'),
    h('div', { class: 'row' }, seqInput, h('button', { onClick: () => a.admin({ action: 'fork', seq: Number(seqInput.value) }) }, 'Fork into new room'), h('span', { class: 'muted' }, `(log has ${s.update!.seq} events)`)),
    h('h3', { style: { marginTop: '12px' } }, 'Inject an event'),
    injectArea,
    h('div', { class: 'row', style: { marginTop: '6px' } }, h('button', { onClick: () => { try { a.admin({ action: 'inject', event: JSON.parse(injectArea.value) }); } catch { a.admin({ action: 'status' }); } } }, 'Inject')),
    h('h3', { style: { marginTop: '12px' } }, 'Let a bot take over a seat'),
    h('div', { class: 'actions' }, view.players.filter((p) => p.kind !== 'bot').map((p) => h('button', { class: 'small', onClick: () => a.admin({ action: 'botify', player: p.id }) }, p.name))),
    s.adminOut && h('pre', { class: 'out', id: 'admin-out' }, s.adminOut),
  );
}

// ------------------------------------------------------------------ overlays

export function renderOverlay(s: AppState, a: Actions): HTMLElement | null {
  const u = s.update;
  if (s.welcome && s.conn !== 'open') {
    return h('div', { class: 'overlay', id: 'reconnecting' }, h('div', { class: 'box' }, h('div', { class: 'spinner' }),
      s.restarting
        ? [h('h2', {}, 'Hexlands is being updated…'), h('div', { class: 'muted' }, 'Back in a few seconds. Your seat and the game are kept; this page reconnects by itself.')]
        : [h('h2', {}, 'Reconnecting…'), h('div', { class: 'muted' }, 'Your seat is kept. The game continues when the connection is back.')]));
  }
  if (u && u.status === 'diverged' && s.modal?.kind !== 'host') {
    const isHost = u.view.hostId === u.view.me;
    return h('div', { class: 'overlay' }, h('div', { class: 'box' }, h('h2', {}, 'Game paused'), h('div', { class: 'muted' }, 'The saved log and snapshot disagree (the rules code probably changed). The host has to review it.'), isHost && h('div', { style: { marginTop: '12px' } }, h('button', { class: 'primary', onClick: () => a.setModal({ kind: 'host' }) }, 'Open host tools'))));
  }
  if (u && u.view.phase === 'finished' && s.modal === null) {
    const v = u.view;
    const ranking = [...v.players].sort((x, y) => y.points - x.points);
    const confettiAge = fxAge(s.fx.won, 6000);
    return h('div', { class: 'overlay', id: 'winner' }, confettiAge !== null && confetti(confettiAge), h('div', { class: 'box' },
      h('h2', {}, `🏆 ${v.players.find((p) => p.id === v.winner)?.name ?? 'Someone'} wins!`),
      h('div', { class: 'scoreboard' }, ranking.map((p) => h('div', { class: 'player-line' }, h('span', { class: 'dot', style: { background: COLOR_HEX[p.color] } }), h('b', {}, p.name), h('span', { style: { flex: '1' } }), `${p.points} points`))),
      s.rematch && h('div', { class: 'muted', id: 'rematch-note', style: { textAlign: 'center', marginBottom: '8px' } }, `${s.rematch.by} started a rematch (room ${s.rematch.room}).`),
      h('div', { class: 'row', style: { justifyContent: 'center' } },
        h('button', { id: 'show-stats', onClick: () => a.setModal({ kind: 'stats' }) }, '📊 Statistics'),
        h('button', { onClick: () => a.setModal({ kind: 'help' }) }, 'Close'),
        h('button', { onClick: () => a.leave() }, 'Back to start'),
        h('button', { class: 'primary', id: 'rematch', disabled: (s.rematchAsked && !s.rematch) || undefined, title: 'A new game with the same settings and bots; everyone here is invited', onClick: () => a.rematch() }, s.rematch ? '🔁 Join the rematch' : s.rematchAsked ? 'Starting…' : '🔁 Rematch'),
      ),
    ));
  }
  return null;
}

export { replace };
