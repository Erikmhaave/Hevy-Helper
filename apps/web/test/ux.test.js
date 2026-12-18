import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

class FakeClassList {
  constructor() {
    this.names = new Set();
  }
  add(...names) {
    names.forEach((name) => this.names.add(name));
  }
  remove(...names) {
    names.forEach((name) => this.names.delete(name));
  }
  contains(name) {
    return this.names.has(name);
  }
  toggle(name, force) {
    const enabled = force === undefined ? !this.names.has(name) : force;
    if (enabled) this.names.add(name);
    else this.names.delete(name);
    return enabled;
  }
}

class FakeElement {
  constructor(id = '', tagName = 'div') {
    this.id = id;
    this.tagName = tagName;
    this.value = '';
    this.textContent = '';
    this.disabled = false;
    this.checked = false;
    this.dataset = {};
    this.children = [];
    this.options = [];
    this.attributes = {};
    this.classList = new FakeClassList();
    this.className = '';
    this.parentElement = null;
    this.queries = new Map();
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.focused = false;
    this._innerHTML = '';
  }
  set innerHTML(value) {
    this._innerHTML = String(value);
    if (value === '') {
      this.children = [];
      if (this.tagName === 'select') this.options = [];
    }
  }
  get innerHTML() {
    return this._innerHTML;
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    if (this.tagName === 'select' && child.tagName === 'option') this.options.push(child);
    return child;
  }
  querySelector(selector) {
    if (!this.queries.has(selector)) this.queries.set(selector, new FakeElement());
    return this.queries.get(selector);
  }
  querySelectorAll() {
    return [];
  }
  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  focus() {
    this.focused = true;
  }
  remove() {}
}

const registry = new Map();
const get = (id) => {
  if (!registry.has(id)) registry.set(id, new FakeElement(id, id === 'mistral-model' ? 'select' : 'div'));
  return registry.get(id);
};

globalThis.document = {
  getElementById: get,
  createElement: (tagName) => new FakeElement('', tagName),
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
globalThis.location = { hash: '#ai', search: '' };
globalThis.history = { pushState: () => {}, replaceState: () => {} };
globalThis.requestAnimationFrame = (callback) => {
  callback();
  return 1;
};
globalThis.CustomEvent = class {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};
const localValues = new Map();
globalThis.localStorage = {
  getItem: (key) => localValues.get(key) ?? null,
  setItem: (key, value) => localValues.set(key, String(value)),
  removeItem: (key) => localValues.delete(key),
};

const core = await import('../public/src/js/core.js');
const home = await import('../public/src/js/home.js');
const charts = await import('../public/src/js/charts.js');
const ai = await import('../public/src/js/ai.js');
const here = path.dirname(fileURLToPath(import.meta.url));

function reset() {
  registry.clear();
  localValues.clear();
  core.state.currentPage = 'ai';
  core.state.unit = 'kg';
  core.state.goals = null;
}

test('missing values stay distinct from numeric zero', () => {
  reset();
  assert.equal(core.fmtInt(null), '—');
  assert.equal(core.fmtInt(0), '0');
  assert.equal(core.fmtCompact(undefined), '—');
  assert.equal(core.fmtCompact(0), '0');
  assert.equal(core.fmtVolume(null), '—');
  assert.equal(core.fmtVolume(0), '0 kg');
  assert.equal(core.fmtHours(null), '—');
  assert.equal(core.fmtHours(0), '0m');
});

test('goal forms convert display units but submit canonical kg values', () => {
  reset();
  core.state.goals = {
    goals: {
      heightCm: 180,
      bodyweightGoalKg: 80,
      bodyFatGoalPct: 20,
      targetDate: null,
      weeklySessionTarget: 3,
      deloadEveryWeeks: 6,
      liftGoals: [{ exercise: 'Bench Press', targetKg: 100, targetDate: null }],
    },
  };
  home.fillGoalForm(core.state.goals);
  assert.equal(get('goal-bodyweight').value, '80');
  core.state.unit = 'lb';
  home.handleGoalUnitChange('kg');
  assert.equal(get('goal-bodyweight-unit').textContent, 'lb');
  assert.ok(Math.abs(Number(get('goal-bodyweight').value) - 176.37) < 0.001);
  assert.equal(core.state.goals.goals.bodyweightGoalKg, 80);
  const payload = home.goalFormPayload();
  assert.ok(Math.abs(payload.bodyweightGoalKg - 80) < 0.01);
  assert.equal(payload.liftGoals[0].targetKg, 100);
  assert.ok(get('lift-goals').innerHTML.includes('lb'));
});

test('line charts use elapsed time rather than point index for x coordinates', () => {
  reset();
  const el = new FakeElement();
  charts.renderLineChart(el, [
    { date: '2025-01-01', value: 10 },
    { date: '2025-01-02', value: 20 },
    { date: '2025-01-21', value: 30 },
  ]);
  const line = el.innerHTML.match(/<polyline points="([^"]+)"/)[1];
  const xs = line.split(' ').map((point) => Number(point.split(',')[0]));
  assert.deepEqual(xs, [58, 90.4, 706]);

  charts.renderLineChart(el, [
    { date: '2025-01-01', value: 10 },
    { date: '2025-01-21', value: 30 },
  ], { projection: 35, projectionDays: 84, projectionLabel: '12-week projection' });
  const projectedLine = el.innerHTML.match(/<polyline points="([^"]+)"/)[1];
  const projectedXs = projectedLine.split(' ').map((point) => Number(point.split(',')[0]));
  assert.ok(projectedXs.at(-1) < 706);
  assert.ok(el.innerHTML.includes('x2="706.0"'));
  assert.ok(el.innerHTML.includes('12-week projection'));
});

test('quality issues render instead of a false all-checks-pass message', () => {
  reset();
  home.renderQuality({
    score: 75,
    grade: 'C',
    issues: [{ code: 'warn', id: 'rpe', label: 'RPE', detail: 'Missing RPE', fix: 'Log RPE' }],
  });
  assert.ok(get('quality-card').innerHTML.includes('Missing RPE'));
  assert.ok(!get('quality-card').innerHTML.includes('All checks pass'));
  home.renderQuality({ score: 100, grade: 'A', issues: [] });
  assert.ok(get('quality-card').innerHTML.includes('All checks pass'));
});

test('partial sync status exposes affected data and last complete sync', () => {
  reset();
  home.setSyncStatus({
    syncedAt: '2025-01-02T00:00:00Z',
    lastCompleteSyncAt: '2025-01-01T00:00:00Z',
    workouts: 4,
    staleHours: 1,
    syncStatus: 'partial',
    syncWarnings: [{ path: '/workouts/events', message: 'Temporary failure', scope: 'read-workout' }],
    scopeWarnings: [],
  });
  assert.ok(get('sync-status').textContent.startsWith('Partial sync'));
  assert.equal(get('sync-warnings').classList.contains('hidden'), false);
  assert.ok(get('sync-warnings').innerHTML.includes('/workouts/events'));
  assert.ok(get('sync-warnings').innerHTML.includes('Temporary failure'));
  assert.ok(get('sync-warnings').innerHTML.includes('Last complete sync'));
  home.setSyncStatus({ syncedAt: '2025-01-02T00:00:00Z', workouts: 4, staleHours: 1, syncStatus: 'complete', syncWarnings: [], scopeWarnings: [] });
  assert.equal(get('sync-warnings').classList.contains('hidden'), true);
});

test('model options come from the key while preserving a valid saved selection', () => {
  reset();
  const select = get('mistral-model');
  select.value = 'mistral-small-latest';
  localValues.set('hh_mistral_model', 'saved-model');
  ai.setModelOptions(['model-b', 'model-a', 'bad id']);
  assert.deepEqual(select.options.map((option) => option.value), ['saved-model', 'model-b', 'model-a']);
  assert.equal(select.value, 'saved-model');
  ai.ensureModelOption('model-c');
  assert.ok(select.options.some((option) => option.value === 'model-c'));
  ai.ensureModelOption('bad id');
  assert.ok(!select.options.some((option) => option.value === 'bad id'));
});

function prepareChat() {
  reset();
  ai.setServerKeyAvailable(true);
  get('mistral-key').value = '';
  get('key-in-session').checked = true;
  get('mistral-model').value = 'model-a';
  get('mistral-model').options = [{ value: 'model-a' }];
  get('ai-prompt').value = 'Question';
  get('ai-stop-btn').classList.add('hidden');
}

function pendingStream() {
  const encoder = new TextEncoder();
  let reads = 0;
  let signal = null;
  let markSecondRead;
  const secondRead = new Promise((resolve) => {
    markSecondRead = resolve;
  });
  const response = {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read() {
            reads += 1;
            if (reads === 1) {
              return Promise.resolve({ done: false, value: encoder.encode('data: {"delta":"Partial"}\n\n') });
            }
            markSecondRead();
            return new Promise((resolve, reject) => {
              signal.addEventListener('abort', () => {
                const error = new Error('Aborted');
                error.name = 'AbortError';
                reject(error);
              }, { once: true });
            });
          },
        };
      },
    },
  };
  return {
    response,
    secondRead,
    setSignal(value) {
      signal = value;
    },
  };
}

test('Stop aborts the active stream and preserves partial content without stale UI updates', async (t) => {
  prepareChat();
  const originalFetch = globalThis.fetch;
  const stream = pendingStream();
  let signal = null;
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/analyze');
    signal = init.signal;
    stream.setSignal(signal);
    return stream.response;
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    ai.stopChat();
  });

  const sending = ai.sendChat();
  await stream.secondRead;
  ai.stopChat();
  await sending;
  assert.equal(signal.aborted, true);
  assert.equal(get('ai-status').textContent, 'Stopped');
  assert.equal(get('ai-stop-btn').classList.contains('hidden'), true);
  assert.equal(get('analyze-btn').classList.contains('hidden'), false);
  assert.equal(get('ai-prompt').disabled, false);
  const log = get('chat-log');
  assert.equal(log.children.length, 2);
  assert.ok(log.children[1].querySelector('.msg-body').innerHTML.includes('Partial'));
  assert.ok(log.children[1].querySelector('.msg-body').innerHTML.includes('Stopped'));
});

test('New chat cancels the old generation before clearing history', async (t) => {
  prepareChat();
  const originalFetch = globalThis.fetch;
  const stream = pendingStream();
  let signal = null;
  let deleted = false;
  globalThis.fetch = async (path, init) => {
    if (path === '/api/analyze') {
      signal = init.signal;
      stream.setSignal(signal);
      return stream.response;
    }
    if (path === '/api/chat' && init.method === 'DELETE') {
      deleted = true;
      return { ok: true, status: 200 };
    }
    throw new Error(`Unexpected fetch: ${path}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    ai.stopChat();
  });

  const sending = ai.sendChat();
  await stream.secondRead;
  const clearing = ai.newChat();
  await clearing;
  await sending;
  assert.equal(signal.aborted, true);
  assert.equal(deleted, true);
  assert.equal(get('chat-log').innerHTML, '');
  assert.equal(get('ai-status').textContent, '');
  assert.equal(get('ai-prompt').disabled, false);
});

test('pre-stream key errors keep their specific status and release the active session', async () => {
  prepareChat();
  get('key-in-session').checked = false;
  await ai.sendChat();
  assert.equal(get('ai-status').textContent, 'Enter your Mistral API key first');
  assert.equal(get('ai-prompt').disabled, false);
  assert.equal(get('analyze-btn').classList.contains('hidden'), false);
});

test('router and disclosure accessibility hooks are present', () => {
  const html = fs.readFileSync(path.join(here, '../public/index.html'), 'utf8');
  const main = fs.readFileSync(path.join(here, '../public/src/js/main.js'), 'utf8');
  const progress = fs.readFileSync(path.join(here, '../public/src/js/progress.js'), 'utf8');
  assert.ok(html.includes('class="skip-link"'));
  assert.ok(html.includes('id="ai-stop-btn"'));
  assert.ok(html.includes('role="log"'));
  assert.ok(main.includes("event.key === 'ArrowDown'"));
  assert.ok(main.includes('focus({ preventScroll: true })'));
  assert.ok(progress.includes('aria-expanded'));
  assert.ok(progress.includes("event.key === 'Enter' || event.key === ' '"));
});
