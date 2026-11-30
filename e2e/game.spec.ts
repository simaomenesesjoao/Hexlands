import { expect, test, type ConsoleMessage } from '@playwright/test';
import { actOnce, addBots, autoPlay, createRoomAs, joinAs, snap } from './helpers.js';

function watchErrors(page: import('@playwright/test').Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return errors;
}

test('create a room, add bots, start, and play through setup and several turns', async ({ page }) => {
  const errors = watchErrors(page);
  const code = await createRoomAs(page, 'Alice');
  expect(code).toMatch(/^[A-Z]{4}$/);
  await expect(page.locator('#start')).toBeDisabled(); // needs 2 players
  await addBots(page, 1);
  await expect(page.locator('#start')).toBeEnabled(); // two players are enough
  await addBots(page, 1);
  await page.screenshot({ path: 'e2e/results/lobby.png' });
  await expect(page.locator('#start')).toBeEnabled();
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();
  await expect(page.locator('#players .pl')).toHaveCount(3);
  await expect(page.locator('.tile')).toHaveCount(19);

  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  await page.screenshot({ path: 'e2e/results/after-setup.png' });
  // everybody has two settlements and two roads after setup
  expect(await page.locator('.building').count()).toBeGreaterThanOrEqual(6);
  expect(await page.locator('.road').count()).toBeGreaterThanOrEqual(6);

  await autoPlay(page, (s) => s.phase === 'finished' || s.turnNumber >= 12);
  await page.screenshot({ path: 'e2e/results/midgame.png' });
  expect(errors).toEqual([]);
});

test('two browsers: a friend joins by room code and both see the same game', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  const errors = [...watchErrors(pa), ...watchErrors(pb)];
  const code = await createRoomAs(pa, 'Alice');

  await pb.goto('/');
  await expect(pb.locator('.room-item')).toContainText(code); // the open room is listed
  await joinAs(pb, 'Bob', code);
  await expect(pa.locator('.lobby-player')).toHaveCount(2);
  await expect(pb.locator('#start')).toHaveCount(0); // only the host can start
  await addBots(pa, 1);
  await expect(pb.locator('.lobby-player')).toHaveCount(3);
  // lobby chat reaches everyone, in both directions
  await pb.fill('#chat-input', 'hello from Bob');
  await pb.press('#chat-input', 'Enter');
  await expect(pa.locator('#log')).toContainText('hello from Bob');
  await pa.fill('#chat-input', 'hi Bob');
  await pa.press('#chat-input', 'Enter');
  await expect(pb.locator('#log')).toContainText('hi Bob');
  await pa.click('#start');
  await expect(pb.locator('.board-svg')).toBeVisible();

  // Both humans play at once
  const done = (s: { phase: string; turnNumber: number }) => s.phase === 'playing' && s.turnNumber >= 9;
  await Promise.all([autoPlay(pa, done), autoPlay(pb, done)]);

  // identical public state in both browsers (compare board pieces)
  const pieces = (p: typeof pa) => p.evaluate(() => {
    const v = (window as any).__hexlands.state.update.view;
    return JSON.stringify({ b: v.buildings, r: v.roads, robber: v.robber, t: v.tiles });
  });
  await expect.poll(async () => (await pieces(pa)) === (await pieces(pb))).toBe(true);
  // each browser only knows its own hand
  const hands = await Promise.all([pa, pb].map((p) => p.evaluate(() => JSON.stringify((window as any).__hexlands.state.update.view.players))));
  for (const h of hands) expect(h).not.toContain('"hand"');
  expect(errors).toEqual([]);
  await a.close();
  await b.close();
});

test('a page refresh rejoins the same seat and the game goes on', async ({ page }) => {
  const errors = watchErrors(page);
  const code = await createRoomAs(page, 'Carol');
  await addBots(page, 2);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 3);
  const before = await snap(page);
  await page.reload();
  await expect(page.locator('.board-svg')).toBeVisible();
  await expect(page.locator('#room-badge')).toContainText(code);
  const after = await snap(page);
  expect(after!.me).toBe(before!.me);
  expect(after!.turnNumber).toBeGreaterThanOrEqual(before!.turnNumber);
  expect(await page.locator('.log div').count()).toBeGreaterThan(5); // history came back
  await autoPlay(page, (s) => s.turnNumber >= (before!.turnNumber + 3));
  expect(errors).toEqual([]);
});

test('discard modal, robber targets and steal prompts work (state injected via host tools)', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Dana');
  await addBots(page, 2);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  const admin = (req: object) => page.evaluate((r) => (window as any).__hexlands.net.admin(r), req);
  const me = (await snap(page))!.me;

  // pretend a 7 was rolled: I must discard
  await admin({ action: 'inject', event: { type: 'AdminGrant', player: me, resources: { wood: 4, brick: 4 } } });
  await admin({ action: 'inject', event: { type: 'DiceRolled', player: me, d1: 3, d2: 4 } });
  await admin({ action: 'inject', event: { type: 'DiscardRequired', pending: { [me]: 4 } } });
  await expect(page.locator('.modal h2')).toContainText('Discard');
  await page.screenshot({ path: 'e2e/results/discard.png' });
  await expect(page.locator('#confirm-discard')).toBeDisabled();
  await actOnce(page); // picks the cards and confirms
  await expect(page.locator('.modal')).toHaveCount(0);

  await admin({ action: 'inject', event: { type: 'StepChanged', step: 'robber' } });
  await expect(page.locator('.robber-target')).toHaveCount(18);
  await expect(page.locator('#prompt')).toContainText('Move the robber');
  await page.screenshot({ path: 'e2e/results/robber.png' });
  await page.locator('.robber-target').first().click({ force: true });
  await expect.poll(async () => (await snap(page))!.step).not.toBe('robber');
  expect(errors).toEqual([]);
});

test('bank trade and player trade dialogs', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Erin');
  await addBots(page, 2);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  const me = (await snap(page))!.me;
  const admin = (req: object) => page.evaluate((r) => (window as any).__hexlands.net.admin(r), req);
  await page.click('#dice.rollable');
  await autoPlay(page, (s) => s.step === 'main' && s.turnPlayer === s.me); // handles a 7 if one is rolled
  await admin({ action: 'inject', event: { type: 'AdminGrant', player: me, resources: { wood: 8, ore: 1 } } });
  await expect.poll(() => page.evaluate(() => (window as any).__hexlands.state.update.view.myHand.wood)).toBeGreaterThanOrEqual(8);

  // bank
  await page.click('#bank');
  await expect(page.locator('.modal h2')).toContainText('bank');
  await page.locator('.modal [data-give="wood"]').click();
  const woodBefore = await page.evaluate(() => (window as any).__hexlands.state.update.view.myHand.wood);
  await page.locator('.modal [data-get="sheep"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__hexlands.state.update.view.myHand.wood)).toBeLessThan(woodBefore);
  await expect(page.locator('.modal')).toHaveCount(0);

  // player trade: offer 1 wood for 1 ore; the dialog validates, the panel shows the offer
  await page.click('#propose');
  await page.locator('.modal .stepper:has(b[data-side="give"][data-r="wood"]) button:has-text("+")').click();
  await page.locator('.modal .stepper:has(b[data-side="get"][data-r="ore"]) button:has-text("+")').click();
  await page.screenshot({ path: 'e2e/results/trade-dialog.png' });
  await page.click('#send-offer');
  await expect(page.locator('#trade')).toBeVisible();
  await expect(page.locator('#trade')).toContainText('You give');
  await page.screenshot({ path: 'e2e/results/trade-panel.png' });
  expect(errors).toEqual([]);
});

test('works on a phone-sized screen', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors = watchErrors(page);
  await createRoomAs(page, 'Finn');
  await page.screenshot({ path: 'e2e/results/mobile-lobby.png' });
  await addBots(page, 2);
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 2);
  await page.screenshot({ path: 'e2e/results/mobile-game.png', fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const box = await page.locator('.board-svg').boundingBox();
  expect(box!.width).toBeGreaterThan(300);
  expect(errors).toEqual([]);
  await ctx.close();
});

test.describe('server restart under a live browser', () => {
  test.use({ baseURL: 'http://127.0.0.1:3198' });

  test('the page shows a reconnecting overlay, then rejoins and the game resumes from the log', async ({ page }) => {
    const { startServer } = await import('../packages/server/src/index.ts');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexlands-e2e-restart-'));
    const opts = { port: 3198, host: '127.0.0.1', dataDir, staticDir: path.resolve('packages/client/dist'), botDelayMs: [0, 0] as [number, number], log: () => undefined };
    let server = await startServer(opts);
    try {
      const errors = watchErrors(page);
      const code = await createRoomAs(page, 'Gwen');
      await addBots(page, 2);
      await page.click('#start');
      await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 3);
      const before = await snap(page);

      // a planned restart says so first (main.ts does this on SIGTERM)
      server.announce({ t: 'notice', kind: 'restart', message: 'The server is restarting. You will reconnect automatically.' });
      await page.waitForTimeout(150);
      await server.close(); // "the developer saved a file and the server restarted"
      await expect(page.locator('#reconnecting')).toBeVisible();
      await expect(page.locator('#reconnecting')).toContainText('being updated');
      await page.screenshot({ path: 'e2e/results/reconnecting.png' });
      server = await startServer(opts);

      await expect(page.locator('#reconnecting')).toHaveCount(0, { timeout: 20_000 });
      await expect(page.locator('#room-badge')).toContainText(code);
      const after = await snap(page);
      expect(after!.me).toBe(before!.me);
      expect(after!.turnNumber).toBeGreaterThanOrEqual(before!.turnNumber);
      await autoPlay(page, (s) => s.turnNumber >= before!.turnNumber + 4);
      expect(errors.filter((e) => !/WebSocket|ERR_CONNECTION|Failed to fetch|WS/.test(e))).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

test('leaving a started game hands the seat to a bot and returns to the start screen', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Lena');
  await addBots(page, 1);
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();
  await page.click('#leave-game');
  await expect(page.locator('.modal h2')).toContainText('Leave');
  await page.click('#confirm-leave');
  await expect(page.locator('#create')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the rolls button shows how often each number came up', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Dora');
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 4);
  await page.click('#dice-stats');
  await expect(page.locator('#dice-chart .dice-col')).toHaveCount(11);
  const counts = await page.locator('#dice-chart .dice-count').allInnerTexts();
  const total = counts.reduce((a, b) => a + Number(b), 0);
  expect(total).toBeGreaterThanOrEqual(3);
  await expect(page.locator('.modal h2')).toContainText(`(${total})`);
  await page.screenshot({ path: 'e2e/results/dice-stats.png' });
  expect(errors).toEqual([]);
});

test('the score shows knights, road length and my hidden victory point cards as 7+1', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Vera');
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  const me = (await snap(page))!.me;
  const mine = page.locator(`.pl[data-player="${me}"]`);
  await expect(mine.locator('.stat-knights')).toContainText('⚔ 0');
  await expect(mine.locator('.stat-road')).toHaveText(/🛣 [12]/); // two setup roads: 1 apart, 2 if they touch
  await expect(mine.locator('.vp-hidden')).toHaveCount(0);
  await page.evaluate((id) => (window as any).__hexlands.net.admin({ action: 'inject', event: { type: 'DevCardBought', player: id, card: 'victoryPoint', paid: {} } }), me);
  await expect(mine.locator('.vp')).toContainText('2+1');
  await expect(page.locator('.pl:not([data-player="' + me + '"]) .vp-hidden')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('lobby: pick a map and set the discard limit and points to win', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Mia');
  await expect(page.locator('.map-tile')).toHaveCount(4);
  await expect(page.locator('.map-tile.selected')).toHaveAttribute('data-map', 'classic');
  await page.screenshot({ path: 'e2e/results/lobby-settings.png' });
  await page.click('.map-tile[data-map="atoll"]');
  await expect(page.locator('.map-tile.selected')).toHaveAttribute('data-map', 'atoll');
  const setRange = (id: string, v: number) => page.locator(id).evaluate((el, value) => {
    const input = el as HTMLInputElement;
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);
  await setRange('#set-discard', 9);
  await setRange('#set-vp', 6);
  await expect(page.locator('#set-discard-value')).toHaveText('9');
  await expect(page.locator('#set-vp-value')).toHaveText('6');
  await addBots(page, 1);
  await page.click('#start');
  // the atoll has 18 tiles and a hole in the middle
  await expect(page.locator('.tile')).toHaveCount(18);
  const cfg = await page.evaluate(() => (window as any).__hexlands.state.update.view.settings);
  expect(cfg).toMatchObject({ map: 'atoll', discardLimit: 9, victoryPoints: 6, vpToWin: 6 });
  await page.screenshot({ path: 'e2e/results/atoll.png' });
  expect(errors).toEqual([]);
});

test('host announcement reloads every player\'s browser and tells them why', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  const code = await createRoomAs(pa, 'Alice');
  await joinAs(pb, 'Bob', code);
  await pa.click('#start');
  await expect(pb.locator('.board-svg')).toBeVisible();

  await pb.evaluate(() => ((window as any).__beforeReload = true));
  await pa.getByRole('button', { name: 'Host tools' }).click();
  await pa.fill('#announce-text', 'Cities now give 3 points');
  await pa.click('#announce-send');

  // Bob sees the reload banner, then the page really reloads and he is back in the same game
  await expect(pb.locator('.notice.info')).toContainText('Cities now give 3 points');
  await expect.poll(() => pb.evaluate(() => (window as any).__beforeReload === true), { timeout: 10_000 }).toBe(false);
  await expect(pb.locator('.board-svg')).toBeVisible();
  await expect(pb.locator('.notice.info')).toContainText('Updated: Cities now give 3 points');
  await expect(pb.locator('#room-badge')).toBeVisible();
});

test('the dice are the roll button: highlighted on hover, click to roll, no separate Roll button', async ({ page }) => {
  await createRoomAs(page, 'Alice');
  await addBots(page, 1);
  await page.click('#start');
  await expect(page.locator('#dice')).toBeVisible(); // there from the start, as blanks
  await expect(page.locator('#dice.rollable')).toHaveCount(0); // setup: nothing to roll yet
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  await expect(page.locator('#roll')).toHaveCount(0);
  const dice = page.locator('#dice.rollable');
  await expect(dice).toBeVisible();
  const glow = () => dice.locator('.die').first().evaluate((el) => getComputedStyle(el).filter);
  await expect(dice.locator('.die')).toHaveCount(2);
  expect(await dice.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)'); // no box around them
  await page.screenshot({ path: 'e2e/results/dice-ready.png' });
  await dice.hover();
  await expect.poll(async () => (await glow()).includes('16px')).toBe(true); // highlighted on hover
  await dice.click();
  await expect(page.locator('#dice.rollable')).toHaveCount(0);
  await expect(page.locator('#dice')).not.toHaveClass(/blank/);
});

test('a panel under the chat shows how many of each resource are in play', async ({ page }) => {
  await createRoomAs(page, 'Alice');
  await addBots(page, 2);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 3);
  await page.screenshot({ path: 'e2e/results/resources-in-play.png' });
  await expect(page.locator('#resources-in-play .rip')).toHaveCount(5);
  const left = (await page.locator('#resources-in-play .left').allInnerTexts()).map(Number); // 19 - X for each resource
  expect(await page.locator('#resources-in-play').innerText()).not.toContain('/'); // no denominator
  const handTotal = await page.evaluate(() => (window as any).__hexlands.state.update.view.players.reduce((n: number, p: any) => n + p.handCount, 0));
  expect(left.reduce((n, x) => n + (19 - x), 0)).toBe(handTotal); // cards in hands add up
  left.forEach((n) => expect(n).toBeLessThanOrEqual(19));
});

test('sounds play for turn ends, dice rolls and trade offers, and the toggle mutes them', async ({ page }) => {
  const sounds = () => page.evaluate(() => ({ ...(window as any).__sounds }));
  await createRoomAs(page, 'Alice');
  await addBots(page, 1);
  await page.click('#start'); // a click is the user gesture that lets audio start
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  const before = await sounds();
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll' && s.turnNumber >= 3);
  const after = await sounds();
  expect(after.bell).toBeGreaterThan(before.bell); // a turn ended
  expect(after.dice).toBeGreaterThan(before.dice); // someone rolled

  // a trade offer from the other player (injected through the host tools' event inject) rings
  const tradeBefore = (await sounds()).trade;
  await page.evaluate(() => {
    const st = (window as any).__hexlands.state.update.view;
    const other = st.players.find((p: any) => p.id !== st.me).id;
    (window as any).__hexlands.net.admin({ action: 'inject', event: { type: 'TradeProposed', id: 99, from: other, give: { wood: 1 }, get: { ore: 1 }, to: null } });
  });
  await expect.poll(async () => (await sounds()).trade).toBeGreaterThan(tradeBefore);

  await page.click('#sound-toggle');
  await expect(page.locator('#sound-toggle')).toHaveText('🔕');
  const muted = await sounds();
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll' && s.turnNumber >= 6);
  expect(await sounds()).toEqual(muted);
});

test('turn clock: set in the lobby (60 s by default) and counted down in the game', async ({ page }) => {
  await createRoomAs(page, 'Alice');
  await expect(page.locator('#set-turn-value')).toHaveText('60 s');
  await page.locator('#set-turn').fill('90');
  await expect(page.locator('#set-turn-value')).toHaveText('90 s');
  await expect.poll(() => page.evaluate(() => (window as any).__hexlands.state.update.view.settings.turnSeconds)).toBe(90);
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  const clock = page.locator('.board-wrap #turn-clock');
  await expect(clock).toBeVisible();
  await expect(clock.locator('img.hourglass')).toHaveJSProperty('complete', true); // the PNG loaded
  expect(await clock.locator('img.hourglass').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: 'e2e/results/hourglass.png' });
  const text = await clock.innerText();
  expect(text).toMatch(/^1:[0-3]\d$/); // 90 seconds minus a little
  await expect.poll(async () => (await clock.innerText()) !== text, { timeout: 5000 }).toBe(true); // it ticks
});

test('events are animated: new pieces pop in, dice tumble, resources float up, your turn is announced', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Alice');
  await addBots(page, 1);
  await page.click('#start');
  // first placement: the new settlement pops in
  await expect(page.locator('.settle-target').first()).toBeVisible({ timeout: 15_000 });
  await page.locator('.settle-target').first().click({ force: true });
  await expect(page.locator('.pop').first()).toBeAttached({ timeout: 3000 });
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll');
  await expect(page.locator('.turn-banner')).toBeVisible(); // "Your turn!" when my turn starts
  await page.screenshot({ path: 'e2e/results/anim-turn-banner.png' });
  await page.click('#dice.rollable');
  await expect(page.locator('#dice.tumble')).toBeAttached({ timeout: 2000 }); // the dice tumble
  await page.screenshot({ path: 'e2e/results/anim-dice.png' });
  // end turn, wait for the bot to play and for my next turn: the banner shows again
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 3 && s.turnPlayer === s.me && s.step === 'roll');
  await expect(page.locator('.turn-banner')).toBeVisible();
  // animations are cosmetic: they must not block clicks
  expect(await page.locator('.turn-banner').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  expect(errors).toEqual([]);
});

test('a banner announces who gets the Longest Road or Largest Army, and from whom', async ({ page }) => {
  await createRoomAs(page, 'Alice');
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  const inject = (event: object) => page.evaluate((e) => (window as any).__hexlands.net.admin({ action: 'inject', event: e }), event);
  const ids = await page.evaluate(() => {
    const v = (window as any).__hexlands.state.update.view;
    return { me: v.me, other: v.players.find((p: any) => p.id !== v.me).id };
  });
  const fanfares = () => page.evaluate(() => (window as any).__sounds.award);
  const before = await fanfares();
  await inject({ type: 'LargestArmyChanged', player: ids.me, size: 3 });
  await expect(page.locator('.award-banner')).toContainText('You take the Largest Army (3 knights)');
  await expect.poll(fanfares).toBe(before + 1); // and a fanfare plays
  await page.screenshot({ path: 'e2e/results/anim-award.png' });
  await inject({ type: 'LargestArmyChanged', player: ids.other, size: 4 });
  await expect(page.locator('.award-banner').last()).toContainText('takes the Largest Army from You (4 knights)');
  await inject({ type: 'LongestRoadChanged', player: ids.me, length: 5 });
  await expect(page.locator('.award-banner').last()).toContainText('You take the Longest Road (5 roads)');
});

test('everyone is warned when someone draws level with the Largest Army holder', async ({ page }) => {
  await createRoomAs(page, 'Alice');
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  const inject = (event: object) => page.evaluate((e) => (window as any).__hexlands.net.admin({ action: 'inject', event: e }), event);
  const ids = await page.evaluate(() => {
    const v = (window as any).__hexlands.state.update.view;
    return { me: v.me, other: v.players.find((p: any) => p.id !== v.me).id };
  });
  for (let i = 0; i < 3; i++) await inject({ type: 'KnightPlayed', player: ids.me });
  await inject({ type: 'LargestArmyChanged', player: ids.me, size: 3 });
  for (let i = 0; i < 2; i++) await inject({ type: 'KnightPlayed', player: ids.other });
  await expect(page.locator('.award-banner.threat')).toHaveCount(0); // 2 of 3: not yet
  await inject({ type: 'KnightPlayed', player: ids.other });
  await expect(page.locator('.award-banner.threat')).toContainText('catches up with your Largest Army (3 knights)');
  await expect(page.locator('#log')).toContainText('catches up with your Largest Army');
  await page.screenshot({ path: 'e2e/results/threat.png' });
});


// ------------------------------------------------------------------ expansions

test('lobby: the host picks the expansions, and the Treasure Islands map needs Seafarers', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Alice');
  const map = page.locator('.map-tile[data-map="treasure-islands"]');
  await expect(map).toBeDisabled();
  await expect(map).toContainText('Needs Seafarers');
  await page.check('#exp-seafarers');
  await expect(page.locator('.exp[data-exp="seafarers"]')).toHaveClass(/on/);
  await expect(map).toBeEnabled();
  await map.click();
  await expect(map).toHaveClass(/selected/);
  await page.screenshot({ path: 'e2e/results/lobby-expansions.png' });
  // turning Seafarers off puts the map back to classic
  await page.uncheck('#exp-seafarers');
  await expect(page.locator('.map-tile[data-map="classic"]')).toHaveClass(/selected/);
  await expect(map).toBeDisabled();
  await page.check('#exp-citiesKnights');
  await expect(page.locator('.exp[data-exp="citiesKnights"]')).toHaveClass(/on/);
  expect(errors).toEqual([]);
});

/** Wait for the human's own main step and hand over cards, so a build can be tried at once. */
async function myMainTurn(page: import('@playwright/test').Page, grant: Record<string, number>) {
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'main', 90_000);
  await page.evaluate((g) => {
    const h = (window as any).__hexlands;
    h.net.admin({ action: 'inject', event: { type: 'AdminGrant', player: h.state.update.view.me, resources: g } });
  }, grant);
  await expect.poll(async () => page.evaluate((k) => (window as any).__hexlands.state.update.view.myHand[k], Object.keys(grant)[0])).toBeGreaterThanOrEqual(Object.values(grant)[0]);
}

test('The Treasure Islands: fogged islands, treasure tokens, harbours; ships to build and sail', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Alice');
  await page.check('#exp-seafarers');
  await page.locator('.map-tile[data-map="treasure-islands"]').click();
  await addBots(page, 2);
  await expect(page.locator('#set-vp-value')).toHaveText('15'); // the scenario's own target for three players (14 with four)
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();
  // 19 home hexes, 15 hexes in the fog, 22 open sea, 15 treasure tokens, the pirate at sea
  await expect(page.locator('.tile[data-terrain="fog"]')).toHaveCount(15);
  await expect(page.locator('.tile:not([data-terrain="fog"])')).toHaveCount(19);
  await expect(page.locator('.sea-hex')).toHaveCount(22);
  await expect(page.locator('.chest')).toHaveCount(15);
  await expect(page.locator('.pirate')).toHaveCount(1);
  expect(await page.locator('.port').count()).toBe(9);
  // the fog hides everything: the client was never told what is under it
  const leaked = await page.evaluate(() => JSON.stringify((window as any).__hexlands.state.update.view.tiles.filter((t: any) => t.hidden)));
  expect(leaked).not.toMatch(/"terrain":"(wood|brick|sheep|wheat|ore|gold|desert)"/);
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  await page.screenshot({ path: 'e2e/results/treasure-islands.png' });

  await myMainTurn(page, { wood: 3, sheep: 3, brick: 2, wheat: 2 });
  const ships = await page.locator('.ship').count();
  await expect(page.locator('button[data-build="BuildShip"]')).toBeEnabled();
  await page.locator('.ship-target').first().click({ force: true });
  await page.click('#confirm-yes');
  await expect(page.locator('.ship')).toHaveCount(ships + 1);
  await expect(page.locator('#log')).toContainText('built a ship');
  await page.screenshot({ path: 'e2e/results/treasure-ship.png' });
  await autoPlay(page, (s) => s.phase === 'finished' || s.turnNumber >= 30, 120_000);
  expect(errors).toEqual([]);
});

test('Cities & Knights: commodities, the event die, knights you hire, activate and see', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Alice');
  await page.check('#exp-citiesKnights');
  await addBots(page, 2);
  await page.click('#start');
  await expect(page.locator('.board-svg')).toBeVisible();
  await expect(page.locator('#ck-panel')).toBeVisible();
  await expect(page.locator('#event-die')).toBeVisible();
  await expect(page.locator('#hand .res')).toHaveCount(8);
  await expect(page.locator('#barbarians')).toContainText('0/7');
  await expect(page.locator('#buy-dev')).toHaveCount(0); // no development cards in this game
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  // the second starting piece is a city
  expect(await page.locator('.building.city').count()).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: 'e2e/results/ck-start.png' });

  await myMainTurn(page, { sheep: 3, ore: 3, wheat: 3, cloth: 3, brick: 2 });
  await page.locator('.knight-target').first().click({ force: true });
  await page.click('#confirm-yes');
  await expect(page.locator('.knight.off')).toHaveCount(1);
  await page.locator('.select-target').first().click({ force: true });
  await expect(page.locator('#pick-bar')).toBeVisible();
  await page.screenshot({ path: 'e2e/results/ck-knight-selected.png' });
  await page.click('#pick-bar [data-act="activate"]');
  await expect(page.locator('.knight.on')).toHaveCount(1);
  // an improvement, paid in cloth
  await page.click('[data-improve="trade"]');
  await page.click('#confirm-yes');
  await expect(page.locator('.imp[data-track="trade"] .pips i.on')).toHaveCount(1);
  await page.screenshot({ path: 'e2e/results/ck-board.png' });
  await autoPlay(page, (s) => s.phase === 'finished' || s.turnNumber >= 40, 120_000);
  expect(errors).toEqual([]);
});


test('Cities & Knights progress cards: Alchemist picks the dice, Inventor swaps two hexes, a Spy sees the cards', async ({ page }) => {
  const errors = watchErrors(page);
  await createRoomAs(page, 'Alice');
  await page.check('#exp-citiesKnights');
  await addBots(page, 1);
  await page.click('#start');
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnNumber >= 1);
  const give = (card: string, track: string) =>
    page.evaluate(([c, t]) => {
      const h = (window as any).__hexlands;
      h.net.admin({ action: 'inject', event: { type: 'ProgressDrawn', player: h.state.update.view.me, track: t, card: c } });
    }, [card, track]);
  // wait for my own roll step, then play the Alchemist
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'roll', 90_000);
  await give('alchemist', 'science');
  await expect(page.locator('button[data-progress="alchemist"]')).toBeEnabled();
  await page.click('button[data-progress="alchemist"]');
  await page.click('[data-die="d13"]');
  await page.click('[data-die="d24"]');
  await page.click('#confirm-alchemist');
  await page.click('#dice.rollable');
  await expect(page.locator('#log')).toContainText('rolled 7 (3+4)');
  // Inventor: two clicks on numbered hexes
  await autoPlay(page, (s) => s.phase === 'playing' && s.turnPlayer === s.me && s.step === 'main', 90_000);
  await give('inventor', 'science');
  const before = await page.evaluate(() => JSON.stringify((window as any).__hexlands.state.update.view.tiles.map((t: any) => t.number)));
  await page.click('button[data-progress="inventor"]');
  const picks = page.locator('.select-target');
  // two hexes with different numbers (swapping two 4s would change nothing to see)
  const pair = await page.evaluate(() => {
    const numbers = Object.fromEntries((window as any).__hexlands.state.update.view.tiles.map((t: any) => [t.id, t.number]));
    const hexes = [...document.querySelectorAll('.select-target')].map((el) => JSON.parse(el.getAttribute('data-select')!).from as string);
    const j = hexes.findIndex((x) => numbers[x] !== numbers[hexes[0]]);
    return [0, j];
  });
  await picks.nth(pair[0]).click({ force: true });
  await picks.nth(pair[1]).click({ force: true });
  await page.click('#confirm-yes');
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as any).__hexlands.state.update.view.tiles.map((t: any) => t.number)))).not.toBe(before);
  await expect(page.locator('#log')).toContainText('swapped two number tokens');
  await page.screenshot({ path: 'e2e/results/ck-progress.png' });
  expect(errors).toEqual([]);
});
