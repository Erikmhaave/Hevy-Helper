import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workoutPage } from '../lib/analytics.js';
import { muscleBalance, muscleAttributionForWorkout } from '../lib/balance.js';
import { createTrainingContext } from '../lib/context.js';
import { createDerived } from '../lib/derived.js';
import { muscleSeriesFor } from '../lib/period.js';
import { exportCsv, exportCsvRows, exportJson, exportJsonChunks } from '../lib/report.js';
import { todayKey } from '../lib/util.js';
import { TEMPLATES, buildPplBlock, recentMeasurements } from './fixtures.js';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { api, isStaleRequest } = await import('../public/src/js/core.js');
const { downsamplePoints } = await import('../public/src/js/charts.js');

const SECRET = '0123456789abcdef0123456789abcdef';

test('workout pagination filters first and calculates stats only for the returned page', () => {
  const workouts = Array.from({ length: 30 }, (_, index) => ({
    id: `w-${index}`,
    title: index % 2 ? 'Other' : 'Match',
    start_time: '2025-01-01T10:00:00Z',
    exercises: [],
  }));
  let calculations = 0;
  const ctx = {
    workouts,
    totals(workout) {
      calculations += 1;
      return { workoutId: workout.id, contextTotal: true };
    },
  };
  const result = workoutPage(ctx, { query: 'match', page: 2, pageSize: 5 });
  assert.equal(result.total, 15);
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.workouts.map((workout) => workout.id), ['w-10', 'w-12', 'w-14', 'w-16', 'w-18']);
  assert.equal(calculations, 5);
  assert.ok(result.workouts.every((workout) => workout.stats.contextTotal));
});

test('derived parameterized queries and exercise details reuse cached results', () => {
  const derived = createDerived({
    workouts: buildPplBlock({ weeks: 4 }),
    measurements: recentMeasurements(6),
    templates: TEMPLATES,
  });
  assert.strictEqual(derived.balance(28), derived.balance(28));
  assert.strictEqual(derived.landmarks(28), derived.landmarks(28));
  assert.strictEqual(derived.antagonists(28), derived.antagonists(28));
  assert.strictEqual(derived.gaps(10), derived.gaps(10));
  assert.strictEqual(derived.today(), derived.today());
  assert.strictEqual(derived.timeline(0, 20), derived.timeline(0, 20));
  const key = derived.exercises()[0].key;
  assert.strictEqual(derived.exercise(key), derived.exercise(key));
  assert.strictEqual(derived.exerciseRecords(key), derived.exerciseRecords(key));
});

test('muscle attribution is computed once per workout and optimized series stay equivalent', () => {
  const ctx = createTrainingContext({
    workouts: buildPplBlock({ weeks: 12 }),
    measurements: recentMeasurements(9),
    templates: TEMPLATES,
  });
  const workout = ctx.workouts[0];
  const original = ctx.exerciseTotals.bind(ctx);
  let calculations = 0;
  ctx.exerciseTotals = (workoutArg, exercise) => {
    calculations += 1;
    return original(workoutArg, exercise);
  };
  const first = muscleAttributionForWorkout(ctx, workout);
  const afterFirst = calculations;
  assert.ok(afterFirst > 0);
  assert.strictEqual(muscleAttributionForWorkout(ctx, workout), first);
  assert.equal(calculations, afterFirst);

  const balance = muscleBalance(ctx);
  for (const [muscle, series] of Object.entries(balance.series)) {
    assert.deepEqual(series, muscleSeriesFor(ctx, muscle, 8, todayKey()), muscle);
  }
});

test('async encrypted writes are serialized, coalesced, and durable at acknowledgement', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-performance-store-'));
  const previousDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  const { SecureFileStore } = await import(`../lib/store.js?performance=${Date.now()}`);
  const originalWrite = fs.promises.writeFile;
  let writes = 0;
  fs.promises.writeFile = async (...args) => {
    writes += 1;
    return originalWrite(...args);
  };
  t.after(() => {
    fs.promises.writeFile = originalWrite;
    if (previousDataDir == null) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const store = new SecureFileStore('async.enc', SECRET);
  const pending = [
    store.setAsync('a', { value: 1 }),
    store.setAsync('b', { value: 2 }),
    store.setAsync('c', { value: 3 }),
  ];
  assert.throws(() => store.set('blocked', true), /async write is pending/);
  await Promise.all(pending);
  assert.equal(writes, 2);
  assert.deepEqual(new SecureFileStore('async.enc', SECRET).data, {
    a: { value: 1 },
    b: { value: 2 },
    c: { value: 3 },
  });
});

test('streamed exports are equivalent to the compatible whole-document helpers', () => {
  const cached = {
    workouts: buildPplBlock({ weeks: 2 }),
    measurements: recentMeasurements(4),
    templates: TEMPLATES,
    routines: [],
  };
  const streamed = JSON.parse([...exportJsonChunks(cached)].join(''));
  const compatible = JSON.parse(exportJson(cached));
  delete streamed.exportedAt;
  delete compatible.exportedAt;
  assert.deepEqual(streamed, compatible);
  const ctx = createTrainingContext(cached);
  assert.equal([...exportCsvRows(ctx)].join(''), exportCsv(ctx));
});

test('chart downsampling bounds DOM points and preserves both endpoints', () => {
  const points = Array.from({ length: 1000 }, (_, index) => ({ date: String(index), value: index }));
  const sampled = downsamplePoints(points, 120);
  assert.equal(sampled.length, 120);
  assert.strictEqual(sampled[0], points[0]);
  assert.strictEqual(sampled.at(-1), points.at(-1));
  const small = points.slice(0, 10);
  assert.strictEqual(downsamplePoints(small, 120), small);
});

test('superseded API requests abort and cannot resolve as current data', async (t) => {
  const originalFetch = globalThis.fetch;
  const pending = [];
  globalThis.fetch = (path, init) => new Promise((resolve) => {
    pending.push({ path, init, resolve });
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const first = api('/api/workouts?page=1');
  const second = api('/api/workouts?page=2');
  assert.equal(pending.length, 2);
  assert.equal(pending[0].init.signal.aborted, true);
  assert.equal(pending[1].init.signal.aborted, false);
  pending[1].resolve({ status: 200, ok: true, json: async () => ({ page: 2 }) });
  assert.deepEqual(await second, { page: 2 });
  pending[0].resolve({ status: 200, ok: true, json: async () => ({ page: 1 }) });
  await assert.rejects(first, (err) => isStaleRequest(err));
});
