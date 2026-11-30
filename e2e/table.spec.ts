import { expect, test, type Page } from '@playwright/test';
import { addBots, autoPlay, createRoomAs } from './helpers';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

const admin = (page: Page, request: Record<string, unknown>) => page.evaluate((r) => (window as any).__hexlands.net.admin(r), request);
const me = (page: Page) => page.evaluate(() => (window as any).__hexlands.state.update.view.me as string);

test('the lobby names the bots by difficulty, and a finished game can be played again with the same table', async ({ page }) => {
  const errors = watchErrors(page);
  const code = await createRoomAs(page, 'Rita');
  // the bot list is easiest first, Easy is preselected, and each bot says what it does
  const options = await page.locator('#strategy option').allInnerTexts();
  expect(options.slice(0, 4)).toEqual(['Beginner', 'Easy', 'Medium', 'Hard']);
  expect(options).toContain('Nemesis');
  expect(await page.locator('#strategy').inputValue()).toBe('greedy');
  await expect(page.locator('#bot-help')).toContainText('Builds whatever it can afford');
  await page.selectOption('#strategy', 'planner');
  await expect(page.locator('#bot-help')).toContainText('Plans its settlements');
  await addBots(page, 1);
  await expect(page.locator('.lobby-player .badge').filter({ hasText: 'bot · Hard' })).toHaveCount(1);
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();

  await admin(page, { action: 'inject', event: { type: 'GameWon', player: await me(page), points: 10 } });
  await expect(page.locator('#winner')).toBeVisible();
  await page.click('#rematch');
  // straight into the new room's lobby, as its host, with the same bot
  await expect(page.locator('#room-code')).toBeVisible();
  const next = (await page.locator('#room-code').innerText()).trim();
  expect(next).not.toBe(code);
  await expect(page.locator('.lobby-player .badge').filter({ hasText: 'bot · Hard' })).toHaveCount(1);
  await expect(page.locator('.lobby-player').filter({ hasText: 'Rita' }).locator('.badge.host')).toHaveCount(1);
  await expect(page.locator('#start')).toBeVisible();
  expect(errors).toEqual([]);
});

test('offers from bots can be muted: they are declined for you and not shown', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Mia');
  await addBots(page, 1);
  await page.click('#start');
  // offers only exist in the main step of a turn: wait for mine (nothing moves on while I think)
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'main');
  const bot = await page.evaluate(() => (window as any).__hexlands.state.update.view.players.find((p: any) => p.kind === 'bot').id as string);
  const mine = await me(page);

  await admin(page, { action: 'inject', event: { type: 'TradeProposed', id: 700, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
  await expect(page.locator('[data-trade="700"]')).toBeVisible();
  await page.click('[data-trade="700"] .mute-bots');
  await expect(page.locator('[data-trade="700"]')).toHaveCount(0);
  await expect(page.locator('#bot-offers-toggle')).toHaveClass(/off/);
  await expect.poll(() => page.evaluate((id) => (window as any).__hexlands.state.update.view.trades.find((t: any) => t.id === 700)?.responses[id], mine)).toBe(false);

  // the next one is declined without ever showing
  await admin(page, { action: 'inject', event: { type: 'TradeProposed', id: 701, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
  await expect.poll(() => page.evaluate((id) => (window as any).__hexlands.state.update.view.trades.find((t: any) => t.id === 701)?.responses[id], mine)).toBe(false);
  await expect(page.locator('[data-trade="701"]')).toHaveCount(0);

  // unmuting shows bot offers again
  await page.click('#bot-offers-toggle');
  await expect(page.locator('#bot-offers-toggle')).not.toHaveClass(/off/);
  await admin(page, { action: 'inject', event: { type: 'TradeProposed', id: 702, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
  await expect(page.locator('[data-trade="702"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a player looking at another tab is told when it is their turn and when someone offers them a trade', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Nia');
  await addBots(page, 1);
  // from now on the page believes it is in the background
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.hasFocus = () => false;
  });
  await page.click('#start');
  await expect.poll(() => page.evaluate(() => (window as any).__notified.map((n: any) => n.title)), { timeout: 20_000 }).toContain('● Your turn — Hexlands');
  // the title blinks
  const titles = new Set<string>();
  for (let i = 0; i < 12; i++) {
    titles.add(await page.title());
    await page.waitForTimeout(250);
  }
  expect(titles).toContain('● Your turn — Hexlands');
  expect([...titles].some((t) => t !== '● Your turn — Hexlands')).toBe(true);

  // a trade offer to me while away
  const bot = await page.evaluate(() => (window as any).__hexlands.state.update.view.players.find((p: any) => p.kind === 'bot').id as string);
  await admin(page, { action: 'inject', event: { type: 'TradeProposed', id: 800, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
  await expect.poll(() => page.evaluate(() => (window as any).__notified.map((n: any) => n.title))).toContain('💱 Trade offer — Hexlands');
  const offer = await page.evaluate(() => (window as any).__notified.find((n: any) => n.title.startsWith('💱')).body as string);
  expect(offer).toMatch(/offers 1 .* for 1 /);

  // coming back stops the blinking
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.hasFocus = () => true;
    window.dispatchEvent(new Event('focus'));
  });
  const settled = await page.title();
  await page.waitForTimeout(1300);
  expect(await page.title()).toBe(settled);
  expect(errors).toEqual([]);
});
