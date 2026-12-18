import test from 'node:test';
import assert from 'node:assert/strict';

process.env.HEVY_API_BASE = 'https://hevy.test/v1';
process.env.HEVY_TOKEN_URL = 'https://hevy.test/token';

const { HevyClient, TokenError, createRateLimiter } = await import('../lib/hevy.js');
const realFetch = globalThis.fetch;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setupClient(t, fetchImpl, { expired = false, onAuthFailure = () => {} } = {}) {
  globalThis.fetch = fetchImpl;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  let tokens = {
    access_token: 'old-access',
    refresh_token: 'saved-refresh',
    expires_at: expired ? Date.now() - 1000 : Date.now() + 3_600_000,
    user_id: 'user-1',
    username: 'user',
    profile_pic: 'picture',
    weight_unit: 'kg',
    custom_metadata: 'preserved',
  };
  const saved = [];
  const client = new HevyClient(
    () => tokens,
    (next) => {
      tokens = next;
      saved.push(next);
    },
    'client',
    'secret',
    onAuthFailure,
    createRateLimiter({ max: 100000, windowMs: 1000 }),
  );
  return { client, saved, tokens: () => tokens };
}

test('pagination retrieves every page and deduplicates workout events', async (t) => {
  const pages = new Set();
  const { client } = setupClient(t, async (input) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get('page'));
    pages.add(page);
    return jsonResponse({
      page_count: 61,
      workouts: [{ id: `workout-${page}`, start_time: new Date(Date.UTC(2025, 0, page)).toISOString() }],
    });
  });
  const progress = [];
  const workouts = await client.getAllWorkouts({ onProgress: (done, total) => progress.push([done, total]) });
  assert.equal(pages.size, 61);
  assert.equal(workouts.length, 61);
  assert.deepEqual(progress.at(-1), [61, 61]);

  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get('page'));
    return jsonResponse({
      page_count: 2,
      events: page === 1 ? [{ workoutId: 'one' }] : [{ workoutId: 'one' }, { workoutId: 'two' }],
    });
  };
  assert.deepEqual(await client.getWorkoutEvents('2025-01-01T00:00:00Z'), [{ workoutId: 'one' }, { workoutId: 'two' }]);
});

test('pagination rejects malformed page counts and item collections', async (t) => {
  const { client } = setupClient(t, async () => jsonResponse({ page_count: 0, workouts: [] }));
  await assert.rejects(client.getAllWorkouts(), /Invalid pagination response/);
  globalThis.fetch = async () => jsonResponse({ page_count: 1, workouts: {} });
  await assert.rejects(client.getAllWorkouts(), /workouts must be an array/);
});

test('concurrent expired-token requests share one refresh and preserve metadata', async (t) => {
  let tokenCalls = 0;
  let apiCalls = 0;
  const { client, saved, tokens } = setupClient(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/token') {
      tokenCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse({ access_token: 'new-access', expires_in: 3600 });
    }
    apiCalls += 1;
    assert.equal(url.pathname, '/v1/user/info');
    return jsonResponse({ user: { id: 'user-1' } });
  }, { expired: true });
  await Promise.all([client.getProfile(), client.getProfile(), client.getProfile()]);
  assert.equal(tokenCalls, 1);
  assert.equal(apiCalls, 3);
  assert.equal(saved.length, 1);
  assert.equal(tokens().access_token, 'new-access');
  assert.equal(tokens().refresh_token, 'saved-refresh');
  assert.equal(tokens().custom_metadata, 'preserved');
  assert.equal(tokens().weight_unit, 'kg');
});

test('transient refresh failures do not log out and a later retry can succeed', async (t) => {
  let tokenCalls = 0;
  let authFailures = 0;
  const { client, saved } = setupClient(t, async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/token') {
      tokenCalls += 1;
      if (tokenCalls === 1) return jsonResponse({ error: 'temporarily_unavailable' }, 503);
      return jsonResponse({ access_token: 'recovered', refresh_token: 'new-refresh', expires_in: 3600 });
    }
    return jsonResponse({ user: { id: 'user-1' } });
  }, { expired: true, onAuthFailure: () => { authFailures += 1; } });
  await assert.rejects(client.getProfile(), (err) => err instanceof TokenError && err.status === 503 && !err.authFailure);
  assert.equal(authFailures, 0);
  assert.equal(saved.length, 0);
  await client.getProfile();
  assert.equal(tokenCalls, 2);
  assert.equal(authFailures, 0);
  assert.equal(saved.length, 1);
});

test('only definitive refresh failures trigger the auth-failure callback', async (t) => {
  let authFailures = 0;
  const { client } = setupClient(t, async () => jsonResponse({ error: 'invalid_grant' }, 400), {
    expired: true,
    onAuthFailure: () => { authFailures += 1; },
  });
  await assert.rejects(client.getProfile(), (err) => err instanceof TokenError && err.authFailure);
  assert.equal(authFailures, 1);
});

test('rate limiter serializes reservations and waits for fixed-window capacity', async () => {
  let now = 0;
  const sleeps = [];
  const limiter = createRateLimiter({
    windowMs: 1000,
    max: 1,
    now: () => now,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  });
  await Promise.all([limiter.reserve(), limiter.reserve(), limiter.reserve()]);
  assert.deepEqual(sleeps, [1000, 1000]);
  limiter.block();
  await limiter.reserve();
  assert.equal(sleeps.at(-1), 1000);
});

test('workout identifiers are encoded before joining the upstream path', async (t) => {
  let pathname = '';
  const { client } = setupClient(t, async (input) => {
    pathname = new URL(String(input)).pathname;
    return jsonResponse({ id: 'a/b ?' });
  });
  await client.getWorkout('a/b ?');
  assert.equal(pathname, '/v1/workouts/a%2Fb%20%3F');
});
