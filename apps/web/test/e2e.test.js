import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const PORT = 4300 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = '0123456789abcdef0123456789abcdef';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-e2e-'));

class StubElement {
  constructor(id = '') {
    this.id = id;
    this.innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.dataset = {};
    this.children = [];
    this.classes = new Set();
    this.style = { setProperty: () => {} };
    this.classList = {
      add: (...names) => names.forEach((name) => this.classes.add(name)),
      remove: (...names) => names.forEach((name) => this.classes.delete(name)),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !this.classes.has(name) : force;
        if (shouldAdd) this.classes.add(name);
        else this.classes.delete(name);
        return shouldAdd;
      },
      contains: (name) => this.classes.has(name),
    };
  }
  addEventListener() {}
  removeEventListener() {}
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  remove() {}
  querySelector() {
    return new StubElement();
  }
  querySelectorAll() {
    return [];
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
}

function installDom() {
  const registry = new Map();
  const get = (id) => {
    if (!registry.has(id)) registry.set(id, new StubElement(id));
    return registry.get(id);
  };
  globalThis.document = {
    getElementById: get,
    createElement: () => new StubElement(),
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
  };
  globalThis.window = {
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    dispatchEvent: () => {},
    innerWidth: 1200,
    innerHeight: 800,
  };
  globalThis.CustomEvent = class {
    constructor(type, detail) {
      this.type = type;
      this.detail = detail;
    }
  };
  globalThis.location = { hash: '#home', search: '' };
  globalThis.history = { pushState: () => {}, replaceState: () => {} };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  return registry;
}

function seedData() {
  fs.mkdirSync(dataDir, { recursive: true });
}

async function writeStores() {
  process.env.DATA_DIR = dataDir;
  const { SecureFileStore, JsonCache } = await import('../lib/store.js');
  const fixtures = await import('./fixtures.js');
  const sessions = new SecureFileStore('sessions.enc', SECRET);
  sessions.set('sid-e2e', {
    tokens: {
      access_token: 'a',
      refresh_token: 'r',
      expires_at: Date.now() + 3_600_000,
      user_id: 'e2e-user',
      username: 'e2e',
      profile_pic: null,
      weight_unit: 'kg',
    },
    createdAt: Date.now(),
  });
  const cache = new JsonCache('cache.json', SECRET);
  cache.set('user:e2e-user', {
    workouts: fixtures.buildPplBlock({ weeks: 8 }),
    measurements: fixtures.recentMeasurements(9),
    templates: fixtures.TEMPLATES,
    templatesSyncedAt: new Date().toISOString(),
    routines: [
      {
        id: 'r1',
        title: 'Push',
        exercises: [
          { title: 'Bench Press (Barbell)', exercise_template_id: 'BENCH', sets: [{ type: 'normal', weight_kg: 80, reps: 8 }] },
          { title: 'Triceps Pushdown', sets: [{ type: 'normal', weight_kg: 30, reps: 12 }] },
        ],
      },
    ],
    routinesSyncedAt: new Date().toISOString(),
    profile: { weight_unit: 'kg' },
    syncedAt: new Date().toISOString(),
    syncMode: 'full',
    remoteCount: 24,
    scopeWarnings: [],
  });
}

async function startServer() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: webRoot,
    env: {
      ...process.env,
      SESSION_SECRET: SECRET,
      DATA_DIR: dataDir,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      HEVY_CLIENT_ID: 'x',
      HEVY_CLIENT_SECRET: 'y',
      HEVY_WRITE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return { child, logs };
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error(`server did not start: ${logs.join('')}`);
}

function installFetch() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const absolute = url.startsWith('http') ? url : `${BASE}${url}`;
    const headers = { 'X-Hevy-Helper-Request': '1', Origin: BASE, ...(init.headers || {}), Cookie: 'hh_sid=sid-e2e' };
    return realFetch(absolute, { ...init, headers });
  };
  return realFetch;
}

test('end-to-end: server plus every dashboard page renders with real payloads', { timeout: 120_000 }, async (t) => {
  seedData();
  await writeStores();
  const { child, logs } = await startServer();
  const realFetch = installFetch();
  const registry = installDom();
  t.after(() => {
    child.kill();
    globalThis.fetch = realFetch;
  });

  await import(pathToFileURL(path.join(webRoot, 'public', 'src', 'js', 'main.js')).href);
  const main = await import(pathToFileURL(path.join(webRoot, 'public', 'src', 'js', 'main.js')).href);

  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`timed out waiting for ${label}`);
  };

  await waitFor(
    () => registry.get('stat-grid')?.innerHTML.includes('Workouts') &&
      registry.get('quality-badge')?.textContent.includes('/100') &&
      registry.get('goals-card')?.innerHTML.length > 0,
    'dashboard stats and lazy cards',
  );

  assert.ok(registry.get('stat-grid').innerHTML.includes('Week streak'));
  assert.ok(registry.get('compare-deltas').innerHTML.includes('Sessions'));
  assert.ok(registry.get('volume-chart').innerHTML.includes('<svg'));
  assert.ok(registry.get('quality-badge').textContent.includes('/100'));
  assert.ok(registry.get('goals-card').innerHTML.length > 0);

  for (const page of ['today', 'history', 'exercises', 'balance', 'measurements', 'progress', 'records']) {
    main.showPage(page);
    await new Promise((resolve) => setTimeout(resolve, 350));
  }

  assert.ok(registry.get('today-focus').innerHTML.includes('sets/wk'), 'today page renders focus muscles');
  assert.ok(registry.get('today-exercises').innerHTML.includes('ex-card'), 'today page suggests exercises');
  assert.ok(registry.get('workout-list').innerHTML.includes('workout-head'), 'history renders workouts');
  assert.ok(registry.get('exercise-browser').innerHTML.includes('ex-card'), 'exercise browser renders cards');
  assert.ok(registry.get('balance-table').innerHTML.includes('balance-row'), 'balance renders muscle rows');
  assert.ok(registry.get('composition').innerHTML.includes('Latest weight'), 'measurements render composition');
  assert.ok(registry.get('weight-chart').innerHTML.includes('<svg'), 'measurement chart renders');
  assert.ok(registry.get('load-chips').innerHTML.includes('ACWR'), 'load chips render');
  assert.ok(registry.get('exercise-progress').innerHTML.includes('progress-card'), 'progress cards render');
  assert.ok(registry.get('records-table').innerHTML.includes('records-row'), 'records table renders');
  assert.ok(registry.get('records-timeline').innerHTML.includes('timeline-item'), 'PR timeline renders');

  const weekdayStrip = registry.get('weekday-strip').innerHTML;
  assert.equal([...weekdayStrip.matchAll(/class="weekday-cell"/g)].length, 7, 'weekday strip shows all seven days');
  const balanceTable = registry.get('balance-table').innerHTML;
  assert.ok(balanceTable.includes('balance-head'), 'balance table has a column header row');
  assert.ok(balanceTable.includes('data-pct='), 'balance bars expose their width as data-pct');
  assert.ok(!/style="/.test(balanceTable), 'balance table renders no inline styles');
  assert.ok(registry.get('records-table').innerHTML.includes('records-head'), 'records table has a header row');
  assert.ok(registry.get('workout-list').innerHTML.includes('table-scroll'), 'session tables scroll horizontally');
  assert.ok(registry.get('exercise-progress').innerHTML.includes('progress-card-head'), 'progress cards use the styled header');

  const listPayload = await (await fetch(`${BASE}/api/exercises`)).json();
  const firstKey = listPayload.exercises[0].key;
  const detailPayload = await (await fetch(`${BASE}/api/exercises/detail?key=${encodeURIComponent(firstKey)}`)).json();
  assert.ok(Array.isArray(detailPayload.warmup), `detail.warmup must be an array, got ${typeof detailPayload.warmup}`);
  assert.equal(typeof detailPayload.lastWorkingWeightKg, 'number');
  const { renderExerciseDetail } = await import(
    pathToFileURL(path.join(webRoot, 'public', 'src', 'js', 'exercises.js')).href
  );
  const card = new StubElement();
  renderExerciseDetail(card, detailPayload);
  assert.ok(card.innerHTML.includes('Warm-up ramp'), 'exercise detail must render the warm-up ramp');
  assert.ok(card.innerHTML.includes('Recent sessions'));

  const shapes = [
    ['/api/balance', (payload) => Array.isArray(payload.balance.muscles) && Array.isArray(payload.gaps)],
    ['/api/today', (payload) => Array.isArray(payload.focus) && Array.isArray(payload.exercises) && Array.isArray(payload.rationale)],
    ['/api/progress', (payload) => Array.isArray(payload.exercises) && Array.isArray(payload.load.weeklySeries) && Array.isArray(payload.measurements.fields)],
    ['/api/records', (payload) => Array.isArray(payload.recent) && Array.isArray(payload.allTime)],
    ['/api/routines', (payload) => Array.isArray(payload.routines)],
    ['/api/quality', (payload) => Array.isArray(payload.checks) && Array.isArray(payload.issues)],
    ['/api/compare?days=28', (payload) => Array.isArray(payload.liftShift) && Array.isArray(payload.muscleShift)],
    ['/api/exercises', (payload) => Array.isArray(payload.exercises)],
    ['/api/workouts?page=1&pageSize=5', (payload) => Array.isArray(payload.workouts)],
  ];
  for (const [path, isValid] of shapes) {
    const payload = await (await fetch(`${BASE}${path}`)).json();
    assert.ok(isValid(payload), `${path} payload shape drifted`);
  }

  const gzipOverview = await fetch(`${BASE}/api/overview`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gzipOverview.headers.get('content-encoding'), 'gzip');
  const gzipPayload = await gzipOverview.json();
  assert.ok(gzipPayload.overview);
  assert.ok(gzipPayload.compare);

  const asset = await fetch(`${BASE}/src/js/core.js`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(asset.status, 200);
  const etag = asset.headers.get('etag');
  assert.ok(etag);
  await asset.text();
  const revalidated = await fetch(`${BASE}/src/js/core.js`, { headers: { 'If-None-Match': etag } });
  assert.equal(revalidated.status, 304);
  assert.equal(await revalidated.text(), '');
  const gzipAsset = await fetch(`${BASE}/src/js/core.js`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gzipAsset.headers.get('content-encoding'), 'gzip');
  assert.ok((await gzipAsset.text()).includes('pendingRequests'));

  const goalsPut = await fetch(`${BASE}/api/goals`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bodyweightGoalKg: 77, liftGoals: [{ exercise: 'Bench Press', targetKg: 120 }] }),
  });
  assert.equal(goalsPut.status, 200);
  const goals = await goalsPut.json();
  assert.equal(goals.hasGoals, true);
  assert.equal(goals.lifts[0].matched, true);

  const missingCsrf = await realFetch(`${BASE}/api/goals`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: 'hh_sid=sid-e2e' },
    body: JSON.stringify({ weeklySessionTarget: 5 }),
  });
  assert.equal(missingCsrf.status, 403);
  const foreignOrigin = await fetch(`${BASE}/api/goals`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ weeklySessionTarget: 5 }),
  });
  assert.equal(foreignOrigin.status, 403);

  const invalidDate = await fetch(`${BASE}/api/measurements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2025-02-30', weight_kg: 80 }),
  });
  assert.equal(invalidDate.status, 400);
  const unknownMeasurement = await fetch(`${BASE}/api/measurements`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2025-02-28', admin: true }),
  });
  assert.equal(unknownMeasurement.status, 400);
  const invalidRoutine = await fetch(`${BASE}/api/routines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Invalid', exercises: [{ templateId: 'BENCH', sets: [{ reps: -1, weightKg: 80 }] }] }),
  });
  assert.equal(invalidRoutine.status, 400);
  const logoutGet = await fetch(`${BASE}/auth/logout`);
  assert.equal(logoutGet.status, 405);

  const report = await fetch(`${BASE}/api/report.html`);
  assert.equal(report.status, 200);
  assert.match(report.headers.get('content-security-policy') ?? '', /form-action 'none'/);
  assert.match(report.headers.get('content-security-policy') ?? '', /object-src 'none'/);
  const html = await report.text();
  assert.ok(html.includes('Hevy Helper training report'));
  assert.ok(html.includes('Weekly sets per muscle'));

  const csvResponse = await fetch(`${BASE}/api/export.csv`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(csvResponse.headers.get('content-encoding'), 'gzip');
  const csv = await csvResponse.text();
  assert.ok(csv.split('\n').length > 10);
  const jsonResponse = await fetch(`${BASE}/api/export.json`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(jsonResponse.headers.get('content-encoding'), 'gzip');
  const exported = await jsonResponse.json();
  assert.equal(exported.schemaVersion, 2);
  assert.ok(Array.isArray(exported.workouts));
  assert.ok(exported.workouts.length > 0);

  const chat = await (await fetch(`${BASE}/api/chat`)).json();
  assert.deepEqual(chat.messages, []);

  assert.equal(child.exitCode, null, `server exited unexpectedly: ${logs.join('')}`);
});
