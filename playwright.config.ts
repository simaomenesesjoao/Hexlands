import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3199;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexlands-e2e-'));

// Prefer the system Chromium so no browser download is needed.
const systemChromium = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  webServer: {
    // `npm run e2e` builds first, so this runs the same bundle as production
    command: 'node --enable-source-maps packages/server/dist/main.js',
    url: `http://127.0.0.1:${PORT}/api/info`,
    reuseExistingServer: false,
    timeout: 30_000,
    // the scripted players never answer trade offers: don't let bots wait long for them
    env: { PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, BOT_DELAY_MS: '0', OFFER_WAIT_MS: '1500' },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    ...devices['Desktop Chrome'],
    launchOptions: { executablePath: systemChromium, args: ['--no-sandbox'] },
    screenshot: 'only-on-failure',
  },
  outputDir: 'e2e/results',
});
