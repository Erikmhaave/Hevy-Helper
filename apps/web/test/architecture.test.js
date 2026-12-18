import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateCachedData, validateChat, validateGoals, validateSession, validateWebhook } from '../lib/schemas.js';
import { createWebhookRegistrar } from '../lib/webhook-registration.js';

const SECRET = '0123456789abcdef0123456789abcdef';

test('runtime schemas and transactional stores preserve valid committed data', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-architecture-'));
  const previousDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  const { JsonCache, SecureFileStore } = await import(`../lib/store.js?architecture=${Date.now()}`);
  t.after(() => {
    if (previousDataDir == null) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test('validators accept current records and reject malformed boundary data', () => {
    const valid = [
      [validateCachedData, { workouts: [{ id: 'w1', start_time: '2025-01-01T10:00:00Z', exercises: [] }], measurements: [], templates: [], routines: [] }],
      [validateSession, { tokens: { access_token: 'access', refresh_token: 'refresh' }, createdAt: Date.now() }],
      [validateGoals, { weeklySessionTarget: 3, liftGoals: [{ exercise: 'Bench Press', targetKg: 100 }] }],
      [validateChat, { messages: [{ role: 'user', content: 'How is my balance?' }], updatedAt: new Date().toISOString() }],
      [validateWebhook, { userId: 'u1', workoutId: 'w1', status: 'pending', attempts: 0 }],
    ];
    for (const [validate, value] of valid) assert.doesNotThrow(() => validate(value));

    const invalid = [
      [validateCachedData, { workouts: [{ id: 'w1' }] }],
      [validateSession, { tokens: { access_token: 'access' } }],
      [validateGoals, { weeklySessionTarget: 'three' }],
      [validateChat, { messages: [{ role: 'system', content: 'injected' }] }],
      [validateWebhook, { userId: 'u1', workoutId: 'w1', status: 'unknown' }],
    ];
    for (const [validate, value] of invalid) assert.throws(() => validate(value));
  });

  await t.test('invalid writes and invalid existing files are rejected without replacement', () => {
    const goals = new JsonCache('validated-goals.json', '', validateGoals);
    const valid = { weeklySessionTarget: 3, liftGoals: [] };
    goals.set('user:u1', valid);
    const before = fs.readFileSync(goals.file, 'utf8');
    assert.throws(() => goals.set('user:u1', { weeklySessionTarget: 'three' }), /finite number/);
    assert.throws(() => goals.setAsync('user:u1', { weeklySessionTarget: 'three' }), /finite number/);
    assert.deepEqual(goals.get('user:u1'), valid);
    assert.equal(fs.readFileSync(goals.file, 'utf8'), before);

    const unvalidated = new JsonCache('invalid-goals.json');
    unvalidated.set('user:u1', { weeklySessionTarget: 'three' });
    assert.throws(() => new JsonCache('invalid-goals.json', '', validateGoals), /finite number/);
    assert.equal(JSON.parse(fs.readFileSync(unvalidated.file, 'utf8'))['user:u1'].weeklySessionTarget, 'three');
  });

  await t.test('readers see the old committed snapshot until an async write finishes', async () => {
    const cache = new JsonCache('isolated.json');
    cache.set('key', { value: 'before' });
    const before = fs.readFileSync(cache.file, 'utf8');
    const originalWrite = fs.promises.writeFile;
    let announceWrite;
    let releaseWrite;
    const started = new Promise((resolve) => { announceWrite = resolve; });
    const gate = new Promise((resolve) => { releaseWrite = resolve; });
    fs.promises.writeFile = async (...args) => {
      announceWrite();
      await gate;
      return originalWrite(...args);
    };
    try {
      const pending = cache.setAsync('key', { value: 'after' });
      await started;
      assert.deepEqual(cache.get('key'), { value: 'before' });
      assert.equal(fs.readFileSync(cache.file, 'utf8'), before);
      releaseWrite();
      await pending;
      assert.deepEqual(cache.get('key'), { value: 'after' });
      assert.deepEqual(new JsonCache('isolated.json').get('key'), { value: 'after' });
    } finally {
      fs.promises.writeFile = originalWrite;
      releaseWrite();
    }
  });

  await t.test('writes arriving during writer cleanup are durable before acknowledgement', async () => {
    const store = new SecureFileStore('cleanup-race.enc', SECRET);
    const originalRm = fs.promises.rm;
    let second;
    let scheduled = false;
    fs.promises.rm = async (...args) => {
      const result = await originalRm(...args);
      if (!scheduled && String(args[0]).includes('.tmp')) {
        scheduled = true;
        let chain = Promise.resolve();
        for (let index = 0; index < 3; index += 1) chain = chain.then(() => {});
        chain.then(() => { second = store.setAsync('second', { value: 2 }); });
      }
      return result;
    };
    const first = store.setAsync('first', { value: 1 });
    try {
      await first;
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(second);
      await second;
      assert.deepEqual(new SecureFileStore('cleanup-race.enc', SECRET).data, {
        first: { value: 1 },
        second: { value: 2 },
      });
    } finally {
      await new Promise((resolve) => setImmediate(resolve));
      if (second) await second.catch(() => {});
      fs.promises.rm = originalRm;
    }
  });

  await t.test('failed sync and async writes roll back memory and leave disk unchanged', async () => {
    const syncCache = new JsonCache('sync-rollback.json');
    syncCache.set('key', { value: 'before' });
    const syncBefore = fs.readFileSync(syncCache.file, 'utf8');
    const originalSyncWrite = fs.writeFileSync;
    fs.writeFileSync = () => { throw new Error('injected sync failure'); };
    try {
      assert.throws(() => syncCache.set('key', { value: 'after' }), /injected sync failure/);
    } finally {
      fs.writeFileSync = originalSyncWrite;
    }
    assert.deepEqual(syncCache.get('key'), { value: 'before' });
    assert.equal(fs.readFileSync(syncCache.file, 'utf8'), syncBefore);

    const asyncStore = new SecureFileStore('async-rollback.enc', SECRET);
    asyncStore.set('key', { value: 'before' });
    const asyncBefore = fs.readFileSync(asyncStore.file, 'utf8');
    const originalWrite = fs.promises.writeFile;
    fs.promises.writeFile = async () => { throw new Error('injected async failure'); };
    try {
      await assert.rejects(asyncStore.setAsync('key', { value: 'after' }), /injected async failure/);
    } finally {
      fs.promises.writeFile = originalWrite;
    }
    assert.deepEqual(asyncStore.get('key'), { value: 'before' });
    assert.equal(fs.readFileSync(asyncStore.file, 'utf8'), asyncBefore);
    assert.deepEqual(new SecureFileStore('async-rollback.enc', SECRET).get('key'), { value: 'before' });
  });

  await t.test('concurrent duplicate webhook registrations share one durable write', async () => {
    const store = new SecureFileStore('registration.enc', SECRET, validateWebhook);
    const register = createWebhookRegistrar(store);
    const originalWrite = fs.promises.writeFile;
    let announceWrite;
    let releaseWrite;
    let writes = 0;
    const started = new Promise((resolve) => { announceWrite = resolve; });
    const gate = new Promise((resolve) => { releaseWrite = resolve; });
    const registrations = [];
    fs.promises.writeFile = async (...args) => {
      writes += 1;
      announceWrite();
      await gate;
      return originalWrite(...args);
    };
    try {
      registrations.push(...Array.from({ length: 6 }, () => register('u1', 'w1')));
      await started;
      assert.deepEqual(store.keys(), []);
      releaseWrite();
      const results = await Promise.all(registrations);
      assert.equal(results.filter((duplicate) => !duplicate).length, 1);
      assert.equal(results.filter((duplicate) => duplicate).length, 5);
      assert.equal(writes, 1);
      assert.deepEqual(store.keys(), ['u1:w1']);
      assert.deepEqual(new SecureFileStore('registration.enc', SECRET).keys(), ['u1:w1']);
      assert.equal(await register('u1', 'w1'), true);
    } finally {
      releaseWrite();
      fs.promises.writeFile = originalWrite;
      await Promise.allSettled(registrations);
    }
  });

  await t.test('coalesced updates and deletes preserve every accepted mutation', async () => {
    const store = new SecureFileStore('coalesced.enc', SECRET);
    await Promise.all([
      store.setAsync('first', { value: 1 }),
      store.setAsync('second', { value: 2 }),
      store.deleteAsync('first'),
      store.setAsync('third', { value: 3 }),
    ]);
    assert.deepEqual(store.data, { second: { value: 2 }, third: { value: 3 } });
    assert.deepEqual(new SecureFileStore('coalesced.enc', SECRET).data, { second: { value: 2 }, third: { value: 3 } });
  });
});
