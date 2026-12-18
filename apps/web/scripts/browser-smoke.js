import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { buildPplBlock, recentMeasurements, TEMPLATES } from '../test/fixtures.js';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-browser-'));
const secret = '0123456789abcdef0123456789abcdef';
process.env.DATA_DIR = dataDir;
const { SecureFileStore, JsonCache } = await import('../lib/store.js');

const reservation = http.createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
reservation.close();
await once(reservation, 'close');
const base = `http://127.0.0.1:${port}`;
const now = new Date().toISOString();
const workouts = buildPplBlock({ weeks: 8 });

const sessions = new SecureFileStore('sessions.enc', secret);
sessions.set('sid-browser', {
  tokens: {
    access_token: 'access',
    refresh_token: 'refresh',
    expires_at: Date.now() + 3_600_000,
    user_id: 'browser-user',
    username: 'Browser User',
    profile_pic: null,
    weight_unit: 'kg',
  },
  createdAt: Date.now(),
});
const cache = new JsonCache('cache.json', secret);
cache.set('user:browser-user', {
  workouts,
  measurements: recentMeasurements(9),
  templates: TEMPLATES,
  templatesSyncedAt: now,
  routines: [],
  routinesSyncedAt: now,
  profile: { weight_unit: 'kg' },
  syncedAt: now,
  lastSyncAttemptAt: now,
  lastCompleteSyncAt: now,
  syncMode: 'full',
  syncStatus: 'complete',
  remoteCount: workouts.length,
  scopeWarnings: [],
  syncWarnings: [],
});

let child;
let browser;
const logs = [];
try {
  child = spawn(process.execPath, ['server.js'], {
    cwd: webRoot,
    env: {
      ...process.env,
      SESSION_SECRET: secret,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      HEVY_CLIENT_ID: 'browser-client',
      HEVY_CLIENT_SECRET: 'browser-secret',
      HEVY_REDIRECT_URI: `${base}/oauth/callback`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));

  const deadline = Date.now() + 15_000;
  while (true) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {}
    if (child.exitCode != null || Date.now() > deadline) throw new Error(`Server startup failed: ${logs.join('')}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: 'hh_sid', value: 'sid-browser', url: base, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#app').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const stats = document.querySelector('#stat-grid')?.textContent ?? '';
    const quality = document.querySelector('#quality-badge')?.textContent ?? '';
    return stats.includes('Workouts') && quality.includes('/100');
  });
  assert.equal(await page.title(), 'Hevy Helper');
  assert.match(await page.locator('#stat-grid').textContent(), /Week streak/);
  assert.equal(await page.locator('#volume-chart svg').count(), 1);

  await page.locator('[data-page="today"]').click();
  await page.locator('#page-today').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#today-exercises .ex-card'));
  assert.match(await page.locator('#today-focus').textContent(), /sets\/wk/);

  await page.locator('[data-page="balance"]').click();
  await page.locator('#page-balance').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#balance-table .balance-row'));
  assert.equal(await page.locator('[data-page="balance"]').getAttribute('aria-current'), 'page');

  await page.locator('#unit-btn').click();
  await page.waitForFunction(() => localStorage.getItem('hh_unit') === 'lb');
  assert.equal((await page.locator('#unit-btn').textContent()).trim(), 'lb');
  assert.deepEqual(errors, []);
  console.log('Browser smoke passed: home, today, balance, charts, and unit toggle.');
} finally {
  if (browser) await browser.close();
  if (child && child.exitCode == null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
}
