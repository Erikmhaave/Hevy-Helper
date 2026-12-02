import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorizeUrl, exchangeCode, HevyClient } from './lib/hevy.js';
import { SecureFileStore, JsonCache } from './lib/store.js';
import { computeOverview, buildAiContext, workoutStats } from './lib/analytics.js';
import { computeProgress } from './lib/progress.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

function loadEnv() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
}
loadEnv();

const config = {
  clientId: process.env.HEVY_CLIENT_ID || '',
  clientSecret: process.env.HEVY_CLIENT_SECRET || '',
  redirectUri: process.env.HEVY_REDIRECT_URI || `http://localhost:${process.env.PORT || 3000}/oauth/callback`,
  port: Number(process.env.PORT || 3000),
  sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  mistralModel: process.env.MISTRAL_MODEL || 'mistral-small-latest',
};

const sessions = new SecureFileStore('sessions.enc', config.sessionSecret);
const cache = new JsonCache('cache.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

const SESSION_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

function getSession(req) {
  const sid = parseCookies(req)['hh_sid'];
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  if (s.createdAt && Date.now() - s.createdAt > SESSION_MAX_AGE_MS) {
    sessions.delete(sid);
    return null;
  }
  return { sid, ...s };
}

function makeClient(session) {
  return new HevyClient(
    () => session.tokens,
    (tokens) => {
      session.tokens = tokens;
      sessions.set(session.sid, session);
    },
    config.clientId,
    config.clientSecret,
    () => sessions.delete(session.sid),
  );
}

function cacheKey(session) {
  return `user:${session.tokens?.user_id || session.sid}`;
}

function getCached(session) {
  return cache.get(cacheKey(session)) ?? null;
}

function setCached(session, value) {
  cache.set(cacheKey(session), value);
}

const isHttps = config.redirectUri.startsWith('https://');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  ...(isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};

function cookieFlags() {
  return `HttpOnly; SameSite=Lax; Path=/${isHttps ? '; Secure' : ''}`;
}

function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('Body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function syncUserData(session) {
  const client = makeClient(session);
  const key = cacheKey(session);
  const existing = cache.get(key);
  const eventsSince = existing?.lastEventSync || existing?.syncedAt || new Date(0).toISOString();

  const countRes = await client.getWorkoutCount();
  const remoteCount = typeof countRes === 'number' ? countRes : countRes?.count ?? countRes?.workout_count ?? 0;

  let workouts;
  let syncMode = 'incremental';
  let lastEventSync = existing?.lastEventSync || existing?.syncedAt || null;
  if (!existing || !Array.isArray(existing.workouts) || existing.workouts.length !== remoteCount) {
    syncMode = 'full';
    workouts = await client.getAllWorkouts({ pageSize: 10 });
  } else {
    workouts = [...existing.workouts];
    try {
      const events = await client.getWorkoutEvents(eventsSince);
      for (const ev of events) {
        const id = ev.workoutId || ev.workout_id || ev.id;
        if (!id) continue;
        const type = ev.type || ev.event_type || '';
        if (type.includes('deleted')) {
          workouts = workouts.filter((w) => w.id !== id);
        } else {
          try {
            const full = await client.getWorkout(id);
            const idx = workouts.findIndex((w) => w.id === id);
            if (idx >= 0) workouts[idx] = full;
            else workouts.push(full);
          } catch {}
        }
      }
      workouts.sort((a, b) => new Date(b.start_time) - new Date(a.start_time));
      lastEventSync = new Date().toISOString();
    } catch {}
  }

  const measurements = await client.getAllMeasurements({ pageSize: 10 }).catch(() => existing?.measurements ?? []);

  const now = new Date().toISOString();
  const data = {
    workouts,
    measurements,
    syncedAt: now,
    lastEventSync: lastEventSync ?? now,
    syncMode,
    remoteCount,
  };
  cache.set(key, data);
  return data;
}

async function handleAnalyze(req, res, session) {
  const body = await readBody(req);
  const mistralKey = String(body.mistralKey || '').trim();
  const model = String(body.model || config.mistralModel || 'mistral-small-latest').slice(0, 64);
  const history = Array.isArray(body.messages)
    ? body.messages
        .slice(-30)
        .map((m) => ({
          role: m && m.role === 'assistant' ? 'assistant' : 'user',
          content: String((m && m.content) || '').slice(0, 4000),
        }))
        .filter((m) => m.content)
    : [];
  if (!mistralKey) return sendJson(res, 400, { error: 'Mistral API key is required' });
  if (!history.length) return sendJson(res, 400, { error: 'Message is required' });

  const cached = getCached(session);
  if (!cached) return sendJson(res, 409, { error: 'Sync your Hevy data first' });

  const overview = computeOverview(cached.workouts);
  const context = {
    ...buildAiContext(cached.workouts, cached.measurements, overview),
    progress: computeProgress(cached.workouts, cached.measurements),
  };

  const system = [
    'You are Hevy Helper, a concise strength-training coach.',
    "You receive a JSON snapshot of the user's Hevy data (workouts, monthly trend, exercise progress, body measurements) plus the conversation so far, so answer follow-up questions in context.",
    'Answer in Markdown. Be specific: cite numbers from the data. Keep it focused and actionable.',
    'Weights are in kg. If data is missing or ambiguous, say so instead of inventing it.',
    `Hevy data snapshot (JSON):\n${JSON.stringify(context)}`,
  ].join(' ');

  const messages = [{ role: 'system', content: system }, ...history];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const resM = await fetch('https://api.mistral.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${mistralKey}`,
      },
      body: JSON.stringify({ model, messages, temperature: 0.4, stream: true }),
      signal: controller.signal,
    });
    if (!resM.ok) {
      const detail = await resM.text().catch(() => '');
      return sendJson(res, 502, { error: `Mistral request failed (HTTP ${resM.status})${detail ? `: ${detail.slice(0, 200)}` : ''}` });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...SECURITY_HEADERS,
    });
    res.write(`data: ${JSON.stringify({ model })}\n\n`);
    const reader = resM.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const finish = () => {
      res.write('data: [DONE]\n\n');
      res.end();
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            finish();
            return;
          }
          try {
            const chunk = JSON.parse(data);
            const delta = chunk.choices?.[0]?.delta?.content;
            if (delta) res.write(`data: ${JSON.stringify({ delta })}\n\n`);
          } catch {
            // ignore keep-alive comments
          }
        }
      }
    }
    finish();
  } catch (err) {
    const msg = err.name === 'AbortError' ? 'Mistral request timed out' : 'Mistral request failed';
    if (!res.headersSent) {
      sendJson(res, 502, { error: msg });
    } else {
      res.write(`data: ${JSON.stringify({ error: msg })}\n\n`);
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
}

const routes = {
  'GET /api/me': (req, res, session) => {
    sendJson(res, 200, {
      loggedIn: true,
      username: session.tokens?.username ?? null,
      profilePic: session.tokens?.profile_pic ?? null,
    });
  },

  'POST /api/sync': async (req, res, session) => {
    try {
      const data = await syncUserData(session);
      const overview = computeOverview(data.workouts);
      sendJson(res, 200, {
        syncedAt: data.syncedAt,
        mode: data.syncMode,
        workouts: data.workouts.length,
        measurements: data.measurements.length,
        overview,
      });
    } catch (err) {
      sendJson(res, 502, { error: err.message });
    }
  },

  'GET /api/overview': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    sendJson(res, 200, {
      syncedAt: cached.syncedAt,
      overview: computeOverview(cached.workouts),
      measurements: cached.measurements,
    });
  },

  'GET /api/workouts': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const page = Math.max(1, Number(url.searchParams.get('page') || 1));
    const pageSize = Math.min(50, Math.max(5, Number(url.searchParams.get('pageSize') || 20)));
    let list = cached.workouts.map((w) => ({ ...w, stats: workoutStats(w) }));
    if (q) {
      list = list.filter(
        (w) =>
          (w.title || '').toLowerCase().includes(q) ||
          (w.exercises ?? []).some((e) => (e.title || '').toLowerCase().includes(q)),
      );
    }
    const start = (page - 1) * pageSize;
    sendJson(res, 200, {
      total: list.length,
      page,
      pageSize,
      pageCount: Math.max(1, Math.ceil(list.length / pageSize)),
      workouts: list.slice(start, start + pageSize),
    });
  },

  'GET /api/exercises': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    sendJson(res, 200, { topExercises: computeOverview(cached.workouts).topExercises });
  },

  'GET /api/progress': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    sendJson(res, 200, computeProgress(cached.workouts, cached.measurements));
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathName = url.pathname;

  try {
    if (pathName === '/auth/login') {
      if (!config.clientId || !config.clientSecret) {
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent('HEVY_CLIENT_ID / HEVY_CLIENT_SECRET not configured in .env')}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      const state = crypto.randomBytes(24).toString('hex');
      const sid = crypto.randomUUID();
      sessions.set(sid, { tokens: null, state, createdAt: Date.now() });
      res.writeHead(302, {
        Location: authorizeUrl(config.clientId, config.redirectUri, state),
        'Set-Cookie': `hh_sid=${sid}; ${cookieFlags()}; Max-Age=86400`,
        ...SECURITY_HEADERS,
      });
      return res.end();
    }

    if (pathName === '/oauth/callback') {
      const session = getSession(req);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const error = url.searchParams.get('error');
      if (error) {
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent(`Hevy login failed: ${error}`)}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      const stateOk =
        session?.state &&
        state &&
        session.state.length === state.length &&
        crypto.timingSafeEqual(Buffer.from(session.state), Buffer.from(state));
      if (!stateOk) {
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent('Invalid OAuth state — try logging in again')}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      if (!code) {
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent('Missing authorization code from Hevy')}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      let tokens;
      try {
        tokens = await exchangeCode(code, config.clientId, config.clientSecret);
      } catch (err) {
        console.error(err);
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent('Token exchange with Hevy failed — check HEVY_CLIENT_ID/HEVY_CLIENT_SECRET/HEVY_REDIRECT_URI in .env')}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      session.tokens = {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: Date.now() + (tokens.expires_in ?? 3600) * 1000,
        user_id: tokens.user_id,
        username: tokens.username,
        profile_pic: tokens.profile_pic ?? null,
      };
      delete session.state;
      sessions.set(session.sid, session);
      res.writeHead(302, { Location: '/', ...SECURITY_HEADERS });
      return res.end();
    }

    if (pathName === '/auth/logout') {
      const session = getSession(req);
      if (session) sessions.delete(session.sid);
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `hh_sid=; ${cookieFlags()}; Max-Age=0`,
        ...SECURITY_HEADERS,
      });
      return res.end();
    }

    const session = getSession(req);
    const authed = session && session.tokens;

    if (pathName.startsWith('/api/')) {
      if (!authed) return sendJson(res, 401, { error: 'Not logged in' });
      if (pathName === '/api/analyze' && req.method === 'POST') {
        return await handleAnalyze(req, res, session);
      }
      const handler = routes[`${req.method} ${pathName}`];
      if (handler) return await handler(req, res, session, url);
      return sendJson(res, 404, { error: 'Not found' });
    }

    let filePath = pathName === '/' ? '/index.html' : pathName;
    const resolved = path.normalize(path.join(PUBLIC_DIR, filePath));
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    fs.readFile(resolved, (err, content) => {
      if (err) {
        if (!authed) {
          res.writeHead(302, { Location: '/', ...SECURITY_HEADERS });
          return res.end();
        }
        res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS });
        return res.end('Not found');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(resolved)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ...SECURITY_HEADERS,
      });
      res.end(content);
    });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: status === 500 ? 'Internal error' : err.message });
    } else {
      res.end();
    }
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`Hevy Helper running at http://localhost:${config.port}`);
});
