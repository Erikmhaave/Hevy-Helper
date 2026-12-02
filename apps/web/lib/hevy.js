const API_BASE = 'https://api.hevyapp.com/v1';
const TOKEN_URL = 'https://hevy.com/api/token';
const AUTHORIZE_URL = 'https://hevy.com/oauth/authorize';

const REQUEST_TIMEOUT_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  async request(pathname, { method = 'GET', query, body, retry = 0 } = {}) {
    const token = await this.#accessToken();
    const url = new URL(API_BASE + pathname);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, v);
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

    if (res.status === 429) {
      if (retry >= 4) throw new Error('Hevy rate limit hit, please wait a few minutes');
      const wait = 65_000 * (retry + 1);
      await sleep(wait);
      return this.request(pathname, { method, query, body, retry: retry + 1 });
    }
    if (res.status === 401 && retry < 2) {
      await this.#refresh();
      return this.request(pathname, { method, query, body, retry: retry + 1 });
    }
    if (res.status >= 500 && retry < 2) {
      await sleep(2000 * (retry + 1));
      return this.request(pathname, { method, query, body, retry: retry + 1 });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Hevy API ${pathname} -> ${res.status} ${text.slice(0, 200)}`);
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
    for (let page = 2; page <= pageCount; page++) {
      const res = await this.request('/workouts/events', { query: { page, pageSize, since } });
      events.push(...(res.events ?? []));
    }
    return events;
  }

  getWorkout(id) {
    return this.request(`/workouts/${id}`);
  }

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
    return workouts.sort((a, b) => new Date(b.start_time) - new Date(a.start_time));
  }

  async getAllMeasurements({ pageSize = 10 } = {}) {
    const first = await this.request('/body_measurements', { query: { page: 1, pageSize } });
    const pageCount = first.page_count ?? 1;
    const items = [...(first.body_measurements ?? [])];
    for (let page = 2; page <= pageCount; page++) {
      const res = await this.request('/body_measurements', { query: { page, pageSize } });
      items.push(...(res.body_measurements ?? []));
    }
    return items.sort((a, b) => new Date(b.date) - new Date(a.date));
  }

  getExerciseHistory(exerciseTemplateId) {
    return this.request(`/exercise_history/${exerciseTemplateId}`);
  }
}
