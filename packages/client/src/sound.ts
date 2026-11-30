/** Turn bell, synthesised with Web Audio so there is no sound file to ship. */
const KEY = 'hexlands.sound';
let ctx: AudioContext | null = null;
/** How many times each sound actually played (for tests and debugging). */
export const played = { bell: 0, dice: 0, trade: 0, award: 0, yourTurn: 0 };
(window as unknown as { __sounds: typeof played }).__sounds = played;

export function soundOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSound(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* storage unavailable: the choice just won't be remembered */
  }
}

// Browsers only allow audio after a user gesture, so create/resume the context on the first one.
function unlock(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    ctx = null;
  }
}
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, unlock, { passive: true });

/** A soft, low bell: a few inharmonic partials with a gentle attack and a medium decay. */
export function playBell(): void {
  if (!soundOn() || !ctx || ctx.state !== 'running') return;
  played.bell++;
  const t0 = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(0.11, t0 + 0.02);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.3);
  out.connect(ctx.destination);
  for (const [ratio, level] of [[1, 1], [2.4, 0.3], [4.1, 0.1]] as const) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 392 * ratio; // G4
    g.gain.value = level;
    osc.connect(g).connect(out);
    osc.start(t0);
    osc.stop(t0 + 1.4);
  }
}

/** Dice rattling on a table: a handful of short filtered-noise clicks that thin out, then a last tap. */
export function playDice(): void {
  if (!soundOn() || !ctx || ctx.state !== 'running') return;
  played.dice++;
  const c = ctx;
  const t0 = c.currentTime;
  const len = Math.floor(c.sampleRate * 0.05);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
  const click = (at: number, gain: number, freq: number) => {
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 1.2;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(filter).connect(g).connect(c.destination);
    src.start(t0 + at);
  };
  let at = 0;
  for (let i = 0; i < 9; i++) {
    click(at, 0.5 * (1 - i / 12), 900 + Math.random() * 1800);
    at += 0.035 + i * 0.012 + Math.random() * 0.02; // the rattle slows down
  }
  click(at + 0.05, 0.6, 500);
}

/** Two quick rising plucks, like a shop counter: someone wants to trade. */
export function playTrade(): void {
  if (!soundOn() || !ctx || ctx.state !== 'running') return;
  played.trade++;
  const c = ctx;
  const t0 = c.currentTime;
  for (const [i, freq] of [523.25, 783.99].entries()) {
    const at = t0 + i * 0.13;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.09, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.35);
    osc.connect(g).connect(c.destination);
    osc.start(at);
    osc.stop(at + 0.4);
  }
}

/** A short rising fanfare (C–E–G–C): someone took the Longest Road or the Largest Army. */
export function playFanfare(): void {
  if (!soundOn() || !ctx || ctx.state !== 'running') return;
  played.award++;
  const c = ctx;
  const t0 = c.currentTime;
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((freq, i) => {
    const at = t0 + i * 0.11;
    const len = i === notes.length - 1 ? 0.7 : 0.2;
    for (const [type, level] of [['triangle', 0.1], ['square', 0.018]] as const) {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(level, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, at + len);
      osc.connect(g).connect(c.destination);
      osc.start(at);
      osc.stop(at + len + 0.05);
    }
  });
}

/** Two bright notes, higher than the turn bell: it is your turn now. */
export function playYourTurn(): void {
  if (!soundOn() || !ctx || ctx.state !== 'running') return;
  played.yourTurn++;
  const c = ctx;
  const t0 = c.currentTime;
  for (const [i, freq] of [659.25, 987.77].entries()) {
    const at = t0 + i * 0.16;
    for (const [ratio, level] of [[1, 0.1], [2, 0.025]] as const) {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq * ratio;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(level, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
      osc.connect(g).connect(c.destination);
      osc.start(at);
      osc.stop(at + 1);
    }
  }
}
