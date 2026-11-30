/**
 * Telling a player something needs them when they are looking elsewhere: the tab title blinks while the
 * page is in the background, and (if they allow it) the browser shows a notification. Both stop as soon
 * as the page is looked at again.
 */
const NOTIFY_KEY = 'hexlands.notify';
const MUTE_BOTS_KEY = 'hexlands.muteBotOffers';

/** Notifications sent (for tests and debugging). */
export const notified: { title: string; body: string }[] = [];
(window as unknown as { __notified: typeof notified }).__notified = notified;

function get(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function put(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice just won't be remembered */
  }
}

export const canNotify = (): boolean => typeof Notification !== 'undefined';

/** Browser notifications are on when the player turned them on and the browser allows them. */
export function notifyOn(): boolean {
  return canNotify() && get(NOTIFY_KEY) === 'on' && Notification.permission === 'granted';
}

/** Turn browser notifications on or off (turning on asks the browser for permission, so call it from a click). */
export async function setNotify(on: boolean): Promise<boolean> {
  if (!on || !canNotify()) {
    put(NOTIFY_KEY, 'off');
    return false;
  }
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  put(NOTIFY_KEY, perm === 'granted' ? 'on' : 'off');
  return perm === 'granted';
}

/** Offers from bots are declined without asking, and not shown. */
export function botOffersMuted(): boolean {
  return get(MUTE_BOTS_KEY) === 'on';
}
export function setBotOffersMuted(on: boolean): void {
  put(MUTE_BOTS_KEY, on ? 'on' : 'off');
}

// ---------------------------------------------------------------- the tab title

let blink: { text: string; timer: number } | null = null;
let base = 'Hexlands';

/** The title the page shows when nothing is blinking (set on every render). */
export function setBaseTitle(title: string): void {
  base = title;
  if (!blink) document.title = title;
}

function startBlink(text: string): void {
  stopBlink();
  let on = true;
  document.title = text;
  blink = {
    text,
    timer: window.setInterval(() => {
      on = !on;
      document.title = on ? text : base;
    }, 1000),
  };
}

function stopBlink(): void {
  if (!blink) return;
  window.clearInterval(blink.timer);
  blink = null;
  document.title = base;
}

const away = () => document.visibilityState === 'hidden' || !document.hasFocus();
document.addEventListener('visibilitychange', () => {
  if (!away()) stopBlink();
});
window.addEventListener('focus', stopBlink);

/** Get the player's attention if they are looking elsewhere: blink the title, and notify if allowed. */
export function alertPlayer(kind: 'turn' | 'trade', title: string, body: string): void {
  if (!away()) return;
  startBlink(title);
  notified.push({ title, body });
  if (!notifyOn()) return;
  try {
    const n = new Notification(title, { body, tag: `hexlands-${kind}` });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker: the blinking title still works */
  }
}
