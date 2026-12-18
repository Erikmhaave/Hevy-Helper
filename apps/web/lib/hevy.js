const API_BASE = 'https://api.hevyapp.com/v1';
const TOKEN_URL = 'https://hevy.com/api/token';
const AUTHORIZE_URL = 'https://hevy.com/oauth/authorize';

const REQUEST_TIMEOUT_MS = 30_000;
// Hevy rate limit: 1,000 requests per 5 minutes per IP, as a fixed window that
// starts with your first request. 429 responses have an empty body and no
// Retry-After, so the only safe wait is the rest of the window (~5 minutes).
const RATE_LIMIT_WINDOW_MS = 300_000;
const RATE_LIMIT_MAX_RETRIES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function postToken(params, clientId, clientSecret) {
  const body = new URLSearchParams({
    ...params,
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetchWithTimeout(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    throw new Error(`Token request failed (${res.status})`);
  }
  return res.json();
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

export class HevyClient {
  constructor(getTokens, saveTokens, clientId, clientSecret, onAuthFailure) {
    this.getTokens = getTokens;
    this.saveTokens = saveTokens;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.onAuthFailure = onAuthFailure;
    this.refreshing = null;
  }

  async #refresh() {
    if (!this.refreshing) {
      const tokens = this.getTokens();
      this.refreshing = refreshTokens(tokens.refresh_token, this.clientId, this.clientSecret)
        .then((t) => {
          const merged = {
            access_token: t.access_token,
            refresh_token: t.refresh_token,
            expires_at: Date.now() + (t.expires_in ?? 3600) * 1000,
            user_id: tokens.user_id,
            username: tokens.username,
            profile_pic: tokens.profile_pic,
          };
          this.saveTokens(merged);
          return merged.access_token;
        })
        .catch((err) => {
          this.onAuthFailure?.();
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
    const token = await this.#accessToken();
    const url = new URL(API_BASE + pathname);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    const res = await fetchWithTimeout(url, {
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
      const jitter = 5_000 + Math.floor(Math.random() * 10_000);
      await sleep(RATE_LIMIT_WINDOW_MS + jitter);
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
    return res.json();
  }

  getProfile() {
    return this.request('/user/info');
  }

  getWorkoutCount() {
    return this.request('/workouts/count');
  }

  async getWorkoutEvents(since, { pageSize = 10 } = {}) {
    const first = await this.request('/workouts/events', { query: { page: 1, pageSize, since } });
    const pageCount = first.page_count ?? 1;
    const events = [...(first.events ?? [])];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request('/workouts/events', { query: { page, pageSize, since } });
        events.push(...(res.events ?? []));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return events;
  }

  getWorkout(id) {
    return this.request(`/workouts/${id}`);
  }

  /** @param {{ pageSize?: number, onProgress?: (done: number, total: number) => void }} [options] */
  async getAllWorkouts({ pageSize = 10, onProgress } = {}) {
    const first = await this.request('/workouts', { query: { page: 1, pageSize } });
    const pageCount = first.page_count ?? 1;
    const workouts = [...(first.workouts ?? [])];
    const CONCURRENCY = 4;
    let done = 1;
    const total = pageCount;
    const worker = async () => {
      while (done < total) {
        const page = ++done;
        const res = await this.request('/workouts', { query: { page, pageSize } });
        workouts.push(...(res.workouts ?? []));
        if (onProgress) onProgress(done, total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, total - 1)) }, worker));
    return workouts.sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
  }

  async getAllMeasurements({ pageSize = 10 } = {}) {
    const first = await this.request('/body_measurements', { query: { page: 1, pageSize } });
    const pageCount = first.page_count ?? 1;
    const items = [...(first.body_measurements ?? [])];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request('/body_measurements', { query: { page, pageSize } });
        items.push(...(res.body_measurements ?? []));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }

  getExerciseHistory(exerciseTemplateId) {
    return this.request(`/exercise_history/${exerciseTemplateId}`, { scope: 'read-workout' });
  }

  /**
   * @param {string} pathname
   * @param {string} key
   * @param {PagedOptions} [options]
   */
  async getPaged(pathname, key, { pageSize = 10, scope = null } = {}) {
    const first = await this.request(pathname, { query: { page: 1, pageSize }, scope });
    const pageCount = Math.min(60, first?.page_count ?? 1);
    const items = [...(first?.[key] ?? [])];
    let next = 2;
    const worker = async () => {
      while (next <= pageCount) {
        const page = next++;
        const res = await this.request(pathname, { query: { page, pageSize }, scope });
        items.push(...(res?.[key] ?? []));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, pageCount - 1)) }, worker));
    return items;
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
