import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-sync-api-'));
const SECRET = '0123456789abcdef0123456789abcdef';
const CLIENT_SECRET = 'integration-client-secret';
process.env.DATA_DIR = dataDir;

const { SecureFileStore, JsonCache } = await import('../lib/store.js');
const { mkExercise, mkSet, mkWorkout, TEMPLATES } = await import('./fixtures.js');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

async function waitFor(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

test('sync API survives upstream failures and restarts with durable webhook work', { timeout: 120000 }, async (t) => {
  const oldTimestamp = '2020-01-01T00:00:00.000Z';
  const original = mkWorkout('2025-01-01', [
    mkExercise('Bench Press (Barbell)', [mkSet(80, 8)], { templateId: 'BENCH' }),
  ], { id: 'w1', title: 'Original' });
  const state = {
    workouts: [{ ...original, title: 'Updated' }],
    events: [{ workoutId: 'w1', type: 'workout.updated' }],
    failWorkout: true,
    requests: [],
  };

  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    state.requests.push(`${req.method} ${url.pathname}`);
    if (req.method === 'POST' && url.pathname === '/token') {
      return sendJson(res, 200, { access_token: 'refreshed', refresh_token: 'refresh', expires_in: 3600, user_id: 'user-1' });
    }
    if (url.pathname === '/v1/workouts/count') return sendJson(res, 200, { count: state.workouts.length });
    if (url.pathname === '/v1/workouts/events') return sendJson(res, 200, { page_count: 1, events: state.events });
    if (url.pathname === '/v1/workouts' && req.method === 'GET') {
      return sendJson(res, 200, { page_count: 1, workouts: state.workouts });
    }
    if (url.pathname.startsWith('/v1/workouts/')) {
      if (state.failWorkout) return sendJson(res, 400, { error: 'temporary mock failure' });
      const id = decodeURIComponent(url.pathname.slice('/v1/workouts/'.length));
      const workout = state.workouts.find((entry) => entry.id === id);
      return workout ? sendJson(res, 200, workout) : sendJson(res, 404, { error: 'not found' });
    }
    if (url.pathname === '/v1/body_measurements') {
      return sendJson(res, 200, { page_count: 1, body_measurements: [] });
    }
    if (url.pathname === '/v1/user/info') return sendJson(res, 200, { user: { id: 'user-1', username: 'User' } });
    if (url.pathname === '/v1/exercise_templates') {
      return sendJson(res, 200, { page_count: 1, exercise_templates: TEMPLATES });
    }
    if (url.pathname === '/v1/routines') return sendJson(res, 200, { page_count: 1, routines: [] });
    return sendJson(res, 404, { error: `Unexpected mock route: ${req.method} ${url.pathname}`, raw });
  });
  const upstreamPort = await listen(upstream);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let app = null;
  let logs = [];

  const startApp = async () => {
    logs = [];
    const child = spawn(process.execPath, ['server.js'], {
      cwd: webRoot,
      env: {
        ...process.env,
        SESSION_SECRET: SECRET,
        DATA_DIR: dataDir,
        PORT: String(port),
        HOST: '127.0.0.1',
        HEVY_CLIENT_ID: 'client',
        HEVY_CLIENT_SECRET: CLIENT_SECRET,
        HEVY_REDIRECT_URI: `${base}/oauth/callback`,
        HEVY_API_BASE: `http://127.0.0.1:${upstreamPort}/v1`,
        HEVY_TOKEN_URL: `http://127.0.0.1:${upstreamPort}/token`,
        HEVY_WEBHOOK: '1',
        AUTO_SYNC_STALE_HOURS: '6',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => logs.push(String(chunk)));
    child.stderr.on('data', (chunk) => logs.push(String(chunk)));
    app = { child };
    await waitFor(async () => {
      if (child.exitCode != null) return false;
      try {
        return (await fetch(`${base}/healthz`)).ok;
      } catch {
        return false;
      }
    }, `app startup: ${logs.join('')}`);
  };

  const stopApp = async () => {
    if (!app || app.child.exitCode != null) return;
    const exited = once(app.child, 'exit');
    app.child.kill('SIGTERM');
    await exited;
    app = null;
  };

  t.after(async () => {
    await stopApp();
    await close(upstream);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const sessions = new SecureFileStore('sessions.enc', SECRET);
  sessions.set('sid-sync', {
    tokens: {
      access_token: 'access',
      refresh_token: 'refresh',
      expires_at: Date.now() + 3_600_000,
      user_id: 'user-1',
      username: 'User',
      profile_pic: null,
      weight_unit: 'kg',
    },
    createdAt: Date.now(),
  });
  const cache = new JsonCache('cache.json', SECRET);
  cache.set('user:user-1', {
    workouts: [original],
    measurements: [],
    measurementsSyncedAt: oldTimestamp,
    profile: { weight_unit: 'kg' },
    templates: TEMPLATES,
    templatesSyncedAt: new Date().toISOString(),
    routines: [{ id: 'routine-1', title: 'Push', exercises: [] }],
    routinesSyncedAt: new Date().toISOString(),
    syncedAt: oldTimestamp,
    lastSyncAttemptAt: oldTimestamp,
    lastCompleteSyncAt: oldTimestamp,
    lastEventSync: oldTimestamp,
    remoteCount: 1,
    scopeWarnings: [],
  });

  const api = (pathname, options = {}) => fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      'X-Hevy-Helper-Request': '1',
      Origin: base,
      Cookie: 'hh_sid=sid-sync; malformed=%E0%A4%A',
      ...(options.headers || {}),
    },
  });
  const readCache = () => new JsonCache('cache.json', SECRET).get('user:user-1');
  const readWebhook = () => new SecureFileStore('webhooks.enc', SECRET).get('user-1:w1');

  await startApp();

  await t.test('auto-sync preserves the event watermark on partial failure and advances after recovery', async () => {
    const response = await api('/api/bootstrap?auto=1');
    assert.equal(response.status, 200, logs.join(''));
    const payload = await response.json();
    assert.equal(payload.ready, true);
    assert.equal(payload.syncStatus.syncStatus, 'partial');
    assert.equal(payload.syncStatus.lastEventSync, oldTimestamp);
    assert.notEqual(payload.syncStatus.lastSyncAttemptAt, oldTimestamp);
    assert.ok(payload.syncStatus.syncWarnings.some((warning) => warning.path === '/workouts/events'));
    assert.ok(state.requests.includes('GET /v1/workouts/events'));

    state.failWorkout = false;
    const recovered = await api('/api/sync', { method: 'POST' });
    assert.equal(recovered.status, 200, logs.join(''));
    const recoveredPayload = await recovered.json();
    assert.equal(recoveredPayload.syncStatus.syncStatus, 'complete');
    assert.notEqual(recoveredPayload.syncStatus.lastEventSync, oldTimestamp);
    assert.equal(readCache().workouts[0].title, 'Updated');
  });

  await t.test('malformed cookies, JSON bodies, and query values are handled without crashing', async () => {
    for (const body of ['null', '[]', '"text"', '{bad']) {
      const response = await api('/api/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      assert.equal(response.status, 400, body);
    }
    const defaults = await (await api('/api/workouts?page=NaN&pageSize=Infinity')).json();
    assert.equal(defaults.page, 1);
    assert.equal(defaults.pageSize, 20);
    const clamped = await (await api('/api/workouts?page=-4&pageSize=999')).json();
    assert.equal(clamped.page, 1);
    assert.equal(clamped.pageSize, 50);
    assert.equal((await api('/api/workouts?from=2025-02-30')).status, 400);
    assert.equal((await api('/api/balance?days=NaN')).status, 200);
    assert.equal((await api('/healthz')).status, 200);
  });

  await t.test('webhook acknowledgement is durable and retry completes after an app restart', async () => {
    state.failWorkout = true;
    const raw = JSON.stringify({ type: 'workout.created', workoutId: 'w1', userId: 'user-1' });
    const signature = `sha256=${crypto.createHmac('sha256', CLIENT_SECRET).update(raw).digest('hex')}`;
    const webhook = () => fetch(`${base}/hevy-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Hevy-Signature': signature },
      body: raw,
    });
    const accepted = await webhook();
    assert.equal(accepted.status, 200, logs.join(''));
    assert.deepEqual(await accepted.json(), { ok: true, queued: true, duplicate: false });
    const duplicate = await webhook();
    assert.deepEqual(await duplicate.json(), { ok: true, queued: true, duplicate: true });

    await waitFor(() => {
      const record = readWebhook();
      return record?.attempts >= 1 && record;
    }, 'durable failed webhook attempt');
    const pending = readWebhook();
    assert.equal(pending.status, 'pending');
    assert.equal(pending.userId, 'user-1');
    assert.equal(pending.workoutId, 'w1');
    assert.ok(pending.nextAttemptAt > Date.now());
    const encrypted = fs.readFileSync(path.join(dataDir, 'webhooks.enc'), 'utf8');
    assert.ok(!encrypted.includes('user-1'));
    assert.ok(!encrypted.includes('workout.created'));

    await stopApp();
    state.failWorkout = false;
    await startApp();
    await waitFor(() => readWebhook()?.status === 'completed', 'webhook recovery after restart');
    const completed = readWebhook();
    assert.equal(completed.attempts, 1);
    assert.equal(completed.lastError, null);
    assert.ok(completed.completedAt);
    assert.ok(readCache().lastSyncReasons.includes('webhook'));
  });

  await t.test('the homepage opts into stale auto-sync', async () => {
    const home = fs.readFileSync(path.join(webRoot, 'public/src/js/home.js'), 'utf8');
    assert.match(home, /\/api\/bootstrap\?auto=1/);
  });
});
