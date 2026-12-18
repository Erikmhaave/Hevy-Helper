const API_BASE = (process.env.HEVY_API_BASE || 'https://api.hevyapp.com/v1').replace(/\/+$/, '');
const TOKEN_URL = process.env.HEVY_TOKEN_URL || 'https://hevy.com/api/token';
const AUTHORIZE_URL = 'https://hevy.com/oauth/authorize';

const REQUEST_TIMEOUT_MS = 30_000;
// Hevy rate limit: 1,000 requests per 5 minutes per IP, as a fixed window that
// starts with your first request. 429 responses have an empty body and no
// Retry-After, so the only safe wait is the rest of the window (~5 minutes).
const RATE_LIMIT_WINDOW_MS = 300_000;
const RATE_LIMIT_MAX_RETRIES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, max = 1000, now = Date.now, sleepFn = sleep, jitterFn = () => 0 } = {}) {
  let windowStart = 0;
  let count = 0;
  let blockedUntil = 0;
  let queue = Promise.resolve();
  const reserve = () => {
    const run = queue.then(async () => {
      while (true) {
        const current = now();
        if (current - windowStart >= windowMs) {
          windowStart = current;
          count = 0;
        }
        if (count < max && current >= blockedUntil) {
          count += 1;
          return;
        }
        const wakeAt = Math.max(windowStart + windowMs, blockedUntil);
        await sleepFn(Math.max(1, wakeAt - current + Math.floor(jitterFn())));
      }
    });
    queue = run.catch(() => {});
    return run;
  };
  return {
    reserve,
    block() {
      blockedUntil = Math.max(blockedUntil, now() + windowMs);
    },
  };
}

const defaultRateLimiter = createRateLimiter();

/**
 * @typedef {object} RequestOptions
 * @property {'GET' | 'POST' | 'PUT' | 'DELETE'} [method]
 * @property {Record<string, string | number | null | undefined>} [query]
 * @property {unknown} [body]
 * @property {number} [retry]
 * @property {string | null} [scope]
 */

/**
 * @typedef {object} PagedOptions
 * @property {number} [pageSize]
 * @property {string | null} [scope]
 */

export function authorizeUrl(clientId, redirectUri, state) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

async function fetchResponse(url, options = {}, maxBytes = 16 * 1024 * 1024) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.body) return { res, text: '' };
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw Object.assign(new Error('Upstream response too large'), { code: 'response_too_large' });
      }
      chunks.push(value);
    }
    return { res, text: Buffer.concat(chunks).toString('utf8') };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text, description) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Invalid JSON in ${description}`);
  }
}

export class TokenError extends Error {
  constructor(status, code) {
    super(`Token request failed (${status})${code ? `: ${code}` : ''}`);
    this.name = 'TokenError';
    this.status = status;
    this.code = code || 'token_error';
    this.authFailure = status === 401 || ['invalid_grant', 'invalid_token'].includes(this.code);
  }
}

async function postToken(params, clientId, clientSecret) {
  const body = new URLSearchParams({
    ...params,
    client_id: clientId,
    client_secret: clientSecret,
  });
  const { res, text } = await fetchResponse(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  }, 64 * 1024);
  let payload;
  try {
    payload = parseJson(text, 'token response');
  } catch (err) {
    if (!res.ok) throw new TokenError(res.status, 'invalid_response');
    throw err;
  }
  if (!res.ok) {
    const code = typeof payload?.error === 'string' ? payload.error : payload?.error?.code;
    throw new TokenError(res.status, code);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid token response');
  return payload;
}

export function exchangeCode(code, clientId, clientSecret) {
  return postToken({ grant_type: 'authorization_code', code }, clientId, clientSecret);
}

export function refreshTokens(refreshToken, clientId, clientSecret) {
  return postToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, clientId, clientSecret);
}

export class ScopeError extends Error {
  constructor(scope, pathname) {
    super(`Missing Hevy scope for ${pathname} (needs ${scope})`);
    this.name = 'ScopeError';
    this.scope = scope;
    this.code = 'missing_scope';
  }
}

function pageCountOf(response) {
  const count = Number(response?.page_count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 100000) throw new Error('Invalid pagination response');
  return count;
}

function pageItems(response, key) {
  const items = response?.[key] ?? [];
  if (!Array.isArray(items)) throw new Error(`Invalid pagination response: ${key} must be an array`);
  return items;
}

function dedupeBy(items, key) {
  const seen = new Set();
  return items.filter((item) => {
    const value = item?.[key];
    if (value == null) return true;
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

export class HevyClient {
  constructor(getTokens, saveTokens, clientId, clientSecret, onAuthFailure, rateLimiter = defaultRateLimiter) {
    this.getTokens = getTokens;
    this.saveTokens = saveTokens;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.onAuthFailure = onAuthFailure;
    this.rateLimiter = rateLimiter;
    this.refreshing = null;
  }

  async #refresh() {
    if (!this.refreshing) {
      const tokens = this.getTokens();
      this.refreshing = refreshTokens(tokens.refresh_token, this.clientId, this.clientSecret)
        .then(async (t) => {
          const expiresIn = Number(t.expires_in ?? 3600);
          if (!t.access_token || !(t.refresh_token ?? tokens.refresh_token) || !Number.isFinite(expiresIn) || expiresIn <= 0) {
            throw new Error('Invalid refreshed token response');
          }
          const merged = {
            ...tokens,
            access_token: t.access_token,
            refresh_token: t.refresh_token ?? tokens.refresh_token,
            expires_at: Date.now() + expiresIn * 1000,
          };
          await this.saveTokens(merged);
          return merged.access_token;
        })
        .catch(async (err) => {
          if (err?.authFailure) await this.onAuthFailure?.(err);
          throw err;
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  async #accessToken() {
    const tokens = this.getTokens();
    if (!tokens) throw new Error('Not authenticated with Hevy');
    if (tokens.expires_at && tokens.expires_at - 60_000 > Date.now()) {
      return tokens.access_token;
    }
    return this.#refresh();
  }

  /**
   * @param {string} pathname
   * @param {RequestOptions} [options]
   */
  async request(pathname, { method = 'GET', query, body, retry = 0, scope = null } = {}) {
    await this.rateLimiter.reserve();
    const token = await this.#accessToken();
    const url = new URL(API_BASE + pathname);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    const { res, text } = await fetchResponse(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    const canRetry = method === 'GET';
    if (res.status === 429) {
      if (!canRetry || retry >= RATE_LIMIT_MAX_RETRIES) {
        throw new Error('Hevy rate limit hit (1,000 requests / 5 min per IP) — please wait a few minutes and sync again');
      }
      this.rateLimiter.block();
      return this.request(pathname, { method, query, body, retry: retry + 1, scope });
    }
    if (res.status === 401 && canRetry && retry < 2) {
      await this.#refresh();
      return this.request(pathname, { method, query, body, retry: retry + 1, scope });
    }
    if (res.status >= 500 && canRetry && retry < 2) {
      await sleep(2000 * (retry + 1));
      return this.request(pathname, { method, query, body, retry: retry + 1, scope });
    }
    if (res.status === 403 && scope) {
      throw new ScopeError(scope, pathname);
    }
    if (!res.ok) {
      throw new Error(`Hevy API request to ${pathname} failed (HTTP ${res.status})`);
    }
    if (res.status === 204) return null;
    return parseJson(text, pathname);
  }

  getProfile() {
    return this.request('/user/info', { scope: 'read-profile' });
  }

  getWorkoutCount() {
    return this.request('/workouts/count', { scope: 'read-workout' });
  }

  async getWorkoutEvents(since, { pageSize = 10 } = {}) {
    const first = await this.request('/workouts/events', { query: { page: 1, pageSize, since }, scope: 'read-workout' });
    const pageCount = pageCountOf(first);
    const events = [...pageItems(first, 'events')];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request('/workouts/events', { query: { page, pageSize, since }, scope: 'read-workout' });
        events.push(...pageItems(res, 'events'));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return dedupeBy(events, 'workoutId');
  }

  getWorkout(id) {
    return this.request(`/workouts/${encodeURIComponent(id)}`, { scope: 'read-workout' });
  }

  /** @param {{ pageSize?: number, onProgress?: (done: number, total: number) => void }} [options] */
  async getAllWorkouts({ pageSize = 10, onProgress } = {}) {
    const first = await this.request('/workouts', { query: { page: 1, pageSize }, scope: 'read-workout' });
    const pageCount = pageCountOf(first);
    const workouts = [...pageItems(first, 'workouts')];
    const CONCURRENCY = 4;
    let nextPage = 2;
    let completed = 1;
    const total = pageCount;
    const worker = async () => {
      while (nextPage <= total) {
        const page = nextPage++;
        const res = await this.request('/workouts', { query: { page, pageSize }, scope: 'read-workout' });
        workouts.push(...pageItems(res, 'workouts'));
        completed += 1;
        if (onProgress) onProgress(completed, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, total - 1)) }, worker));
    return dedupeBy(workouts, 'id').sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
  }

  async getAllMeasurements({ pageSize = 10 } = {}) {
    const first = await this.request('/body_measurements', { query: { page: 1, pageSize }, scope: 'read-body-measurement' });
    const pageCount = pageCountOf(first);
    const items = [...pageItems(first, 'body_measurements')];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request('/body_measurements', { query: { page, pageSize }, scope: 'read-body-measurement' });
        items.push(...pageItems(res, 'body_measurements'));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return dedupeBy(items, 'date').sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }

  getExerciseHistory(exerciseTemplateId) {
    return this.request(`/exercise_history/${encodeURIComponent(exerciseTemplateId)}`, { scope: 'read-workout' });
  }

  /**
   * @param {string} pathname
   * @param {string} key
   * @param {PagedOptions} [options]
   */
  async getPaged(pathname, key, { pageSize = 10, scope = null } = {}) {
    const first = await this.request(pathname, { query: { page: 1, pageSize }, scope });
    const pageCount = pageCountOf(first);
    const items = [...pageItems(first, key)];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request(pathname, { query: { page, pageSize }, scope });
        items.push(...pageItems(res, key));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return dedupeBy(items, 'id');
  }

  getExerciseTemplates({ pageSize = 10 } = {}) {
    return this.getPaged('/exercise_templates', 'exercise_templates', { pageSize, scope: 'read-exercise' });
  }

  getRoutines({ pageSize = 10 } = {}) {
    return this.getPaged('/routines', 'routines', { pageSize, scope: 'read-routine' });
  }

  getRoutineFolders({ pageSize = 10 } = {}) {
    return this.getPaged('/routine_folders', 'routine_folders', { pageSize, scope: 'read-routine' });
  }

  getBodyMeasurement(date) {
    return this.request(`/body_measurements/${encodeURIComponent(date)}`, { scope: 'read-body-measurement' });
  }

  createBodyMeasurement(measurement) {
    return this.request('/body_measurements', { method: 'POST', body: measurement, scope: 'modify-body-measurement' });
  }

  createRoutine(routine) {
    return this.request('/routines', { method: 'POST', body: routine, scope: 'modify-routine' });
  }

  createWorkout(workout) {
    return this.request('/workouts', { method: 'POST', body: workout, scope: 'modify-workout' });
  }
}
