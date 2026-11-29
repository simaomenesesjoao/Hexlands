import { expect, type Page } from '@playwright/test';

export async function createRoomAs(page: Page, name: string): Promise<string> {
  await page.goto('/');
  await page.fill('#name', name);
  await page.click('#create');
  await expect(page.locator('#room-code')).toBeVisible();
  return (await page.locator('#room-code').innerText()).trim();
}

export async function joinAs(page: Page, name: string, code: string): Promise<void> {
  await page.goto('/');
  await page.fill('#name', name);
  await page.fill('#code', code);
  await page.click('#join');
  await expect(page.locator('#room-code')).toHaveText(code);
}

export async function addBots(page: Page, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const before = await page.locator('.lobby-player').count();
    await page.click('#add-bot');
    await expect.poll(async () => page.locator('.lobby-player').count()).toBeGreaterThan(before);
  }
}

export interface Snapshot {
  phase: string;
  step: string | null;
  turnPlayer: string | null;
  me: string;
  turnNumber: number;
}
export async function snap(page: Page): Promise<Snapshot | null> {
  return page.evaluate(() => {
    const st = (window as any).__hexlands?.state;
    const v = st?.update?.view;
    if (!v) return null;
    return { phase: v.phase, step: v.turn?.step ?? null, turnPlayer: v.turn?.player ?? null, me: v.me, turnNumber: v.turn?.number ?? 0 };
  });
}

/** One scripted move for a human seat; returns true if it clicked something. */
export async function actOnce(page: Page): Promise<boolean> {
  const modalTitle = page.locator('.modal h2');
  if (await modalTitle.count()) {
    const title = await modalTitle.first().innerText();
    if (title.startsWith('Steal a card')) {
      await page.locator('.modal .steal-btn').first().click({ timeout: 1500 }).catch(() => undefined);
      return true;
    }
    if (await page.locator('.modal .decision-btn').count()) {
      await page.locator('.modal .decision-btn').first().click({ timeout: 1500 }).catch(() => undefined);
      return true;
    }
    const gold = title.match(/Take (\d+) free resource/);
    if (gold) {
      let need = Number(gold[1]);
      const bank = await page.evaluate(() => (window as any).__hexlands.state.update.view.bank);
      for (const r of ['wood', 'brick', 'sheep', 'wheat', 'ore']) {
        while (need > 0 && bank[r] > 0) {
          await page.locator(`.modal .stepper:has(b[data-r="${r}"]) button:has-text("+")`).click({ timeout: 3000 });
          bank[r]--;
          need--;
        }
      }
      await page.click('#confirm-gold', { timeout: 3000 });
      return true;
    }
    const m = title.match(/^Discard (\d+) cards/);
    if (m) {
      let need = Number(m[1]);
      const resources = ['wood', 'brick', 'sheep', 'wheat', 'ore', 'cloth', 'coin', 'paper'];
      // add cards from whichever resources we hold until the count is met
      const haves = await page.evaluate(() => (window as any).__hexlands.state.update.view.myHand);
      for (const r of resources) {
        while (need > 0 && haves[r] > 0) {
          await page.locator(`.modal .stepper:has(b[data-r="${r}"]) button:has-text("+")`).click({ timeout: 3000 });
          haves[r]--;
          need--;
        }
      }
      await page.click('#confirm-discard', { timeout: 3000 });
      return true;
    }
    if (await page.locator('#confirm-yes').count()) {
      await page.click('#confirm-yes', { timeout: 1500 }).catch(() => undefined);
      return true;
    }
    await page.locator('.modal button:has-text("Close")').first().click({ timeout: 1500 }).catch(() => undefined);
    return true;
  }
  const clickFirst = async (sel: string) => {
    const loc = page.locator(sel);
    if (await loc.count()) {
      try {
        await loc.first().click({ force: true, timeout: 1500 });
        return true;
      } catch {
        return false; // the UI re-rendered under us; the next loop iteration will look again
      }
    }
    return false;
  };
  if (await clickFirst('#confirm-yes')) return true; // paid builds and progress cards ask first
  if (await clickFirst('.knight-dest')) return true; // set a knight down, give one up, lose a city
  if (await clickFirst('.robber-target')) return true;
  if (await page.locator('.pirate-target').count() && !(await page.locator('.robber-target').count())) return clickFirst('.pirate-target');
  if (await page.locator('.steal-btn').count()) return clickFirst('.steal-btn');
  if (await clickFirst('.settle-target')) return true;
  if (await clickFirst('.city-target')) return true;
  if (await clickFirst('.road-target')) return true;
  if (await clickFirst('#dice.rollable')) return true;
  if (await clickFirst('#end-turn:not([disabled])')) return true;
  return false;
}

/** Drive one human seat until `done` is true. */
export async function autoPlay(page: Page, done: (s: Snapshot) => boolean, maxMs = 90_000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const s = await snap(page);
    if (s && done(s)) return;
    if (Date.now() - t0 > maxMs) throw new Error(`autoPlay timed out; last state ${JSON.stringify(s)}`);
    const acted = await actOnce(page);
    await page.waitForTimeout(acted ? 40 : 100);
  }
}
