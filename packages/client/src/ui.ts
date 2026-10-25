import {
  DISCARD_LIMIT_RANGE,
  KNOWN_RULES,
  MAPS,
  VICTORY_POINTS_RANGE,
  hexCenter,
  type Command,
  type LegalActions,
  type PlayerView,
  type Resource,
  type Trade,
} from '@hexlands/engine';
import { setSound, soundOn } from './sound.ts';
import { renderBoardSvg } from './board.ts';
import { h, replace } from './dom.ts';
import {
  COLOR_HEX,
  DEV_HELP,
  DEV_NAME, DEV_ICON,
  RESOURCE_ORDER,
  RES_ICON,
  RES_NAME,
  bundleText,
  fmtLeft,
} from './format.ts';
import { fxAge, zeroBundle, type AppState, type Modal } from './state.ts';

export interface Actions {
  createRoom(name: string): void;
  joinRoom(name: string, code: string): void;
  command(cmd: Record<string, unknown> | Command): void;
  addBot(strategy: string): void;
  kick(id: string): void;
  leave(): void;
  setModal(m: Modal | null): void;
  admin(req: Record<string, unknown>): void;
  chat(text: string): void;
  rerender(): void;
  setName(name: string): void;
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
  const strategySel = h('select', { id: 'strategy' }, [...(s.info?.strategies ?? ['greedy', 'random'])].sort((x, y) => (x === 'greedy' ? -1 : y === 'greedy' ? 1 : 0)).map((x) => h('option', { value: x }, x === 'greedy' ? 'bot (smart)' : x === 'random' ? 'bot (random)' : x)));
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
          p.kind !== 'human' && h('span', { class: 'badge' }, p.kind === 'bot' ? 'bot' : `external${p.strategy ? ': ' + p.strategy : ''}`),
          h('span', { style: { flex: '1' } }),
          isHost && p.id !== view.me && h('button', { class: 'small danger', onClick: () => a.kick(p.id) }, 'Remove'),
        ),
      ),
      isHost && h('div', { class: 'row', style: { marginTop: '10px' } }, strategySel, h('button', { id: 'add-bot', disabled: view.players.length >= 4, onClick: () => a.addBot(strategySel.value) }, 'Add bot')),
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
  return h('div', { class: 'card', id: 'settings' },
    h('h3', {}, 'Game settings'),
    h('div', { class: 'maps' },
      MAPS.map((m) => {
        const tile = h('button', { class: `map-tile${cfg.map === m.id ? ' selected' : ''}`, 'data-map': m.id, disabled: !isHost, title: m.description, onClick: () => a.command({ type: 'SetSettings', map: m.id }) },
          h('div', { class: 'map-icon-wrap' }), h('b', {}, m.name), h('span', { class: 'muted' }, m.description));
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
    const what = view.setup.expect === 'settlement' ? 'a settlement' : 'a road next to the new settlement';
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
    case 'robber':
      return mine ? { text: 'Move the robber: click a hex', mine } : { text: `${name(t.player)} is moving the robber…`, mine };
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
  const currentPlayer = view.setup?.currentPlayer ?? view.turn?.player;
  const isHost = view.hostId === view.me;

  // The dice are the roll button: clickable on my turn when a roll is due. They always show, as blanks before the first roll.
  const canRoll = has(legal, 'RollDice');
  const tumbleAt = fxAge(s.fx.dice, 800);
  const dice = h('div', {
    class: `dice${canRoll ? ' rollable' : ''}${s.dice ? '' : ' blank'}${tumbleAt === null ? '' : ' tumble'}`,
    id: 'dice',
    style: tumbleAt === null ? undefined : { animationDelay: `-${tumbleAt}ms`, '--d': `-${tumbleAt}ms` },
    title: canRoll ? 'Click to roll the dice' : s.dice ? `Last roll: ${s.dice.d1 + s.dice.d2} (${name(s.dice.player)})` : 'The dice',
    ...(canRoll ? { role: 'button', tabindex: 0, 'aria-label': 'Roll the dice', onClick: () => a.command({ type: 'RollDice' }), onKeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); a.command({ type: 'RollDice' }); } } } : {}),
  }, die(s.dice?.d1 ?? 6), die(s.dice?.d2 ?? 6));
  const boardWrap = h('div', { class: 'board-wrap', id: 'board' });
  boardWrap.innerHTML = renderBoardSvg(view, legal, { flash: s.flash, fx: s.fx });
  boardWrap.append(dice);
  const turnClock = clock(s, view);
  if (turnClock) boardWrap.append(turnClock);
  s.fx.notices.forEach((n, i) => {
    const age = fxAge(n.at, 4200);
    if (age !== null) boardWrap.append(h('div', { class: `award-banner${n.kind === 'threat' ? ' threat' : ''}`, style: { '--fx-d': `-${age}ms`, top: `${96 + i * 62}px` } }, h('span', { class: 'ico' }, n.icon), n.text));
  });
  const bannerAge = s.fx.banner ? fxAge(s.fx.banner.at, 1800) : null;
  if (bannerAge !== null) boardWrap.append(h('div', { class: 'turn-banner', style: { '--fx-d': `-${bannerAge}ms` } }, 'Your turn!'));
  if (view.trades.length > 0) boardWrap.append(h('div', { class: 'trade-stack' }, view.trades.map((t, i) => tradePanel(view, legal, a, t, i === 0))));
  boardWrap.addEventListener('click', (e) => {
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
    isHost && h('button', { class: 'small', onClick: () => a.setModal({ kind: 'host' }) }, 'Host tools'),
    h('button', { class: 'small', onClick: () => a.setModal({ kind: 'help' }) }, 'Costs & rules'),
    h('button', { class: 'small danger', id: 'leave-game', onClick: () => a.setModal({ kind: 'leave' }) }, 'Leave game'),
  );

  const players = h('div', { class: 'panel', id: 'players' },
    view.players.map((p) => {
      // victory point cards in my own hand: shown only to me, as 7+1
      const hidden = p.id === view.me ? Math.max(0, view.myPoints - p.points) : 0;
      const row = s.fx.rows[p.id];
      const rowAge = row ? fxAge(row.at, row.kind === 'win' ? 4000 : 1200) : null;
      const gained = s.fx.gains.filter((x) => x.player === p.id && fxAge(x.at, 1500) !== null);
      const gainAge = gained.length ? fxAge(gained[0].at, 1500)! : null;
      const awardAge = fxAge(s.fx.award[p.id], 1200);
      return h('div', { class: `pl${p.id === currentPlayer ? ' turn' : ''}${rowAge === null ? '' : ` fx-${row.kind}`}`, 'data-player': p.id, style: rowAge === null ? undefined : { '--fx-d': `-${rowAge}ms` } },
        h('span', { class: 'dot', title: `${p.name}'s colour`, style: { background: COLOR_HEX[p.color] } }),
        h('div', {},
          h('div', { class: 'name' }, p.name, p.id === view.me && h('span', { class: 'muted' }, ' (you)'), ' ', p.kind !== 'human' && h('span', { class: 'badge', title: p.kind === 'bot' ? 'Played by a built-in bot' : 'Played by an external bot over the API' }, p.kind === 'bot' ? 'bot' : 'ext')),
          h('div', { class: 'stats' },
            h('span', { title: 'Resource cards', class: 'cards' }, `🂠 ${p.handCount}`, gainAge !== null && h('span', { class: 'pl-gain', style: { '--fx-d': `-${gainAge}ms` } }, `+${gained.reduce((n, x) => n + x.n, 0)}`)),
            h('span', { title: 'Development cards' }, `🃏 ${p.devCount}`),
            h('span', { class: 'stat-knights', title: 'Knights played (3 or more can win Largest Army)' }, `⚔ ${p.knightsPlayed}`),
            h('span', { class: 'stat-road', title: 'Longest continuous road (5 or more can win Longest Road)' }, `🛣 ${p.roadLength}`),
          ),
          (view.longestRoad.player === p.id || view.largestArmy.player === p.id) && h('div', { class: `award${awardAge === null ? '' : ' fx-award'}`, style: awardAge === null ? undefined : { '--fx-d': `-${awardAge}ms` }, title: 'Each award is worth 2 victory points' },
            view.longestRoad.player === p.id && `🛣 Longest road (${view.longestRoad.length}) `,
            view.largestArmy.player === p.id && `⚔ Largest army (${view.largestArmy.size})`,
          ),
        ),
        h('div', { class: 'vp', title: hidden > 0 && p.id === view.me ? `${p.points} visible victory points + ${hidden} hidden victory point card${hidden === 1 ? '' : 's'} (only you can see these)` : 'Victory points' },
          String(p.points), hidden > 0 && p.id === view.me && h('span', { class: 'vp-hidden' }, `+${hidden}`)),
      );
    }),
  );

  const turnbar = h('div', { class: 'panel' },
    h('div', { class: `prompt${pr.mine ? ' mine' : ''}`, id: 'prompt' }, pr.text),
  );

  const hand = h('div', { class: 'panel', id: 'hand' },
    h('div', { class: 'hand' }, RESOURCE_ORDER.map((r) => {
      const g = s.fx.gains.filter((x) => x.player === view.me && x.res === r && fxAge(x.at, 1500) !== null);
      const age = g.length ? fxAge(g[0].at, 1500)! : null;
      return h('div', { class: `res${view.myHand[r] ? '' : ' zero'}${age === null ? '' : ' fx-gain'}`, 'data-res': r, title: RES_NAME[r], style: age === null ? undefined : { '--fx-d': `-${age}ms` } },
        h('div', { class: 'i' }, RES_ICON[r]), h('div', { class: 'n' }, String(view.myHand[r])),
        age !== null && h('span', { class: 'gain' }, `+${g.reduce((n, x) => n + x.n, 0)}`));
    })),
    view.myDev.length > 0 && h('div', { class: `dev${fxAge(s.fx.dev, 900) === null ? '' : ' fx-dev'}`, style: fxAge(s.fx.dev, 900) === null ? undefined : { '--fx-d': `-${fxAge(s.fx.dev, 900)}ms` } }, devCards(view, legal, a)),
  );

  const actions = h('div', { class: 'panel', id: 'actions' }, actionButtons(view, legal, a));
  const logPanel = h('div', { class: 'panel' }, h('h3', {}, 'Log'), logView(s), chatBox(s, a));

  // Cards of each type that players hold in total (the bank starts with 19 of each, so it is public) and what the bank has left.
  const inPlay = h('div', { class: 'panel', id: 'resources-in-play' },
    RESOURCE_ORDER.map((r) => {
      const bank = view.bank[r];
      const held = Math.max(0, 19 - bank);
      return h('div', { class: 'rip', 'data-res': r, title: `${RES_NAME[r]}: ${held} in players' hands, ${bank} left in the bank` },
        h('span', { class: 'i' }, RES_ICON[r]), h('b', { class: 'left' }, String(bank)));
    }),
  );

  return h('div', { class: 'game-root' },
    top,
    s.notice && h('div', { class: `notice toast ${s.notice.kind}`, id: 'toast' }, s.notice.text),
    h('div', { class: 'game' },
      h('div', { class: 'main' }, boardWrap, h('div', { class: 'bottom' }, hand, actions)),
      h('div', { class: 'side' }, logPanel, inPlay, players, turnbar),
    ),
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
function buildButtons(legal: LegalActions, a: Actions): HTMLElement[] {
  const kinds = [
    { type: 'BuildRoad', label: '🛣', name: 'Build a road', cost: '🌲 🧱', cls: 'road-target' },
    { type: 'BuildSettlement', label: '🏠', name: 'Build a settlement', cost: '🌲 🧱 🐑 🌾', cls: 'settle-target' },
    { type: 'BuildCity', label: '🏰', name: 'Upgrade a settlement to a city', cost: '🌾🌾 ⛰️⛰️⛰️', cls: 'city-target' },
  ] as const;
  return kinds.map((k) => {
    const cmds = legal.commands.filter((c) => c.type === k.type);
    return h('button', {
      class: 'build icon', 'data-build': k.type, 'aria-label': k.name, disabled: cmds.length === 0, title: `${k.name}\nCost: ${k.cost}${cmds.length === 0 ? '\n(not available right now)' : ''}`,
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
  const left: HTMLElement[] = [
    h('button', { id: 'bank', class: 'icon', 'aria-label': 'Bank trade', disabled: !has(legal, 'BankTrade'), title: `Bank trade\nSwap resources with the bank or a port (4:1, 3:1 or 2:1)${has(legal, 'BankTrade') ? '' : '\n(not available right now)'}`, onClick: () => a.setModal({ kind: 'bank' }) }, '🏦'),
    h('button', { id: 'propose', class: 'icon', 'aria-label': 'Trade with players', disabled: !canPropose, title: `Trade with players\nPropose a swap to the other players${canPropose ? '' : '\n(not available right now)'}`, onClick: () => a.setModal({ kind: 'propose', give: zeroBundle(), get: zeroBundle(), to: [] }) }, '🤝'),
    ...buildButtons(legal, a),
    h('button', { id: 'buy-dev', class: 'icon', 'aria-label': 'Buy a development card', disabled: !has(legal, 'BuyDevCard'), title: `Buy a development card\nCost: 🐑 🌾 ⛰️${has(legal, 'BuyDevCard') ? '' : '\n(not available right now)'}`, onClick: () => a.command({ type: 'BuyDevCard' }) }, '🃏'),
  ];
  // Rolling is done by clicking the dice on the board; End is the far-right button.
  const right = [
    h('button', { class: 'primary wide', id: 'end-turn', disabled: !has(legal, 'EndTurn'), title: 'End your turn', onClick: () => a.command({ type: 'EndTurn' }) }, 'End'),
  ];
  return h('div', { class: 'actions' }, left, h('span', { class: 'grow' }), right);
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
              ]
            : h('span', { class: 'muted' }, t.responses[view.me] ? 'You accepted. Waiting for the proposer…' : 'You declined.'),
        ),
  );
}

// ------------------------------------------------------------------- modals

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
    case 'bank': {
      const trades = cmdsOf(legal, 'BankTrade');
      const gives = RESOURCE_ORDER.filter((r) => trades.some((t) => t.give === r));
      const gets = m.give ? RESOURCE_ORDER.filter((r) => trades.some((t) => t.give === m.give && t.get === r)) : [];
      if (gives.length === 0) return wrap('Bank trade', h('div', { class: 'muted' }, 'You do not have enough of any resource to trade with the bank.'));
      return wrap('Trade with the bank',
        h('div', { class: 'muted' }, 'Give:'),
        h('div', { class: 'actions' }, gives.map((r) => h('button', { class: m.give === r ? 'primary' : '', 'data-give': r, onClick: () => a.setModal({ kind: 'bank', give: r }) }, `${view.myRatios[r]} × ${RES_ICON[r]} ${RES_NAME[r]}`))),
        m.give && h('div', { class: 'muted', style: { marginTop: '10px' } }, 'Get one:'),
        m.give && h('div', { class: 'actions' }, gets.map((r) => h('button', { 'data-get': r, onClick: () => { a.command({ type: 'BankTrade', give: m.give, get: r }); close(); } }, `1 × ${RES_ICON[r]} ${RES_NAME[r]}`))),
      );
    }
    case 'propose': {
      const stepper = (side: 'give' | 'get', r: Resource) => {
        const max = side === 'give' ? view.myHand[r] : 9;
        const set = (d: number) => a.setModal({ ...m, [side]: { ...m[side], [r]: Math.max(0, Math.min(max, m[side][r] + d)) } } as Modal);
        return h('div', { class: 'stepper' }, h('span', {}, RES_ICON[r]), h('button', { class: 'small', onClick: () => set(-1) }, '−'), h('b', { 'data-side': side, 'data-r': r }, String(m[side][r])), h('button', { class: 'small', onClick: () => set(1) }, '+'));
      };
      const sum = (b: Record<Resource, number>) => RESOURCE_ORDER.reduce((x, r) => x + b[r], 0);
      const overlap = RESOURCE_ORDER.some((r) => m.give[r] > 0 && m.get[r] > 0);
      const others = view.players.filter((p) => p.id !== view.me);
      const toggle = (id: string) => a.setModal({ ...m, to: m.to.includes(id) ? m.to.filter((x) => x !== id) : [...m.to, id] });
      const ok = sum(m.give) > 0 && sum(m.get) > 0 && !overlap;
      const send = () => {
        const bundle = (b: Record<Resource, number>) => Object.fromEntries(RESOURCE_ORDER.filter((r) => b[r] > 0).map((r) => [r, b[r]]));
        a.command({ type: 'ProposeTrade', give: bundle(m.give), get: bundle(m.get), ...(m.to.length ? { to: m.to } : {}) });
        close();
      };
      return wrap('Offer a trade',
        h('div', { class: 'cols' },
          h('div', {}, h('div', { class: 'muted' }, 'You give'), RESOURCE_ORDER.map((r) => stepper('give', r))),
          h('div', {}, h('div', { class: 'muted' }, 'You want'), RESOURCE_ORDER.map((r) => stepper('get', r))),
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
      const picked = RESOURCE_ORDER.reduce((x, r) => x + m.counts[r], 0);
      const set = (r: Resource, d: number) => a.setModal({ kind: 'discard', counts: { ...m.counts, [r]: Math.max(0, Math.min(view.myHand[r], m.counts[r] + d)) } });
      return h('div', { class: 'modal-bg' }, h('div', { class: 'modal' },
        h('h2', {}, `Discard ${spec.count} cards`),
        h('div', { class: 'muted' }, `Selected ${picked} of ${spec.count}`),
        RESOURCE_ORDER.map((r) => h('div', { class: 'stepper', style: { margin: '6px 0' } }, h('span', {}, `${RES_ICON[r]} ${RES_NAME[r]} (have ${view.myHand[r]})`), h('span', { style: { flex: '1' } }), h('button', { class: 'small', onClick: () => set(r, -1) }, '−'), h('b', { 'data-r': r }, String(m.counts[r])), h('button', { class: 'small', onClick: () => set(r, 1) }, '+'))),
        h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'primary', id: 'confirm-discard', disabled: picked !== spec.count, onClick: () => { a.command({ type: 'Discard', resources: Object.fromEntries(RESOURCE_ORDER.filter((r) => m.counts[r] > 0).map((r) => [r, m.counts[r]])) }); close(); } }, 'Discard')),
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
        const [x, y] = [m.first, r].sort((p, q) => RESOURCE_ORDER.indexOf(p) - RESOURCE_ORDER.indexOf(q));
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
    return h('div', { class: 'overlay', id: 'reconnecting' }, h('div', { class: 'box' }, h('div', { class: 'spinner' }), h('h2', {}, 'Reconnecting…'), h('div', { class: 'muted' }, 'Your seat is kept. The game continues when the connection is back.')));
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
      h('div', { class: 'row', style: { justifyContent: 'center' } }, h('button', { onClick: () => a.setModal({ kind: 'help' }) }, 'Close'), h('button', { class: 'primary', onClick: () => a.leave() }, 'Back to start')),
    ));
  }
  return null;
}

export { replace };
