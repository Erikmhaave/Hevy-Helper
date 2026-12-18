import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { authorizeUrl, exchangeCode, HevyClient, ScopeError } from './lib/hevy.js';
import { SecureFileStore, JsonCache } from './lib/store.js';
import { workoutPage } from './lib/analytics.js';
import { SYSTEM_PROMPT, TOOL_DEFINITIONS, createToolRunner, estimateTokens } from './lib/coach.js';
import {
  AiProtocolError,
  MAX_PARALLEL_TOOL_CALLS,
  MIN_TOOL_RESULT_BYTES,
  encodeToolResult,
  readMistralStream,
  validateToolCalls,
} from './lib/ai-protocol.js';
import { getDerived, invalidateDerived } from './lib/derived.js';
import { goalProgress, sanitizeGoals } from './lib/goals.js';
import { buildReportHtml, exportCsvRows, exportJsonChunks } from './lib/report.js';
import { dayKey, todayKey } from './lib/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

function loadEnv() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split('\n')) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
}
loadEnv();

function bool(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value ?? '').toLowerCase());
}

function numberEnv(name, fallback, min, max, integer = false) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${integer ? 'an integer ' : ''}between ${min} and ${max}`);
  }
  return value;
}

function absoluteHttpUrl(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP(S) URL`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${name} must be an absolute HTTP(S) URL`);
  }
  return url.toString().replace(/\/$/, '');
}

const port = numberEnv('PORT', 3000, 1, 65535, true);
const config = {
  clientId: process.env.HEVY_CLIENT_ID || '',
  clientSecret: process.env.HEVY_CLIENT_SECRET || '',
  redirectUri: absoluteHttpUrl(process.env.HEVY_REDIRECT_URI || `http://localhost:${port}/oauth/callback`, 'HEVY_REDIRECT_URI'),
  port,
  host: process.env.HOST || '127.0.0.1',
  sessionSecret: process.env.SESSION_SECRET || '',
  mistralModel: (process.env.MISTRAL_MODEL || 'mistral-small-latest').slice(0, 128),
  mistralMaxTokens: numberEnv('MISTRAL_MAX_TOKENS', 2048, 1, 128000, true),
  mistralBaseUrl: absoluteHttpUrl(process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai', 'MISTRAL_BASE_URL'),
  writeEnabled: bool(process.env.HEVY_WRITE),
  webhookEnabled: bool(process.env.HEVY_WEBHOOK),
  autoSyncStaleHours: numberEnv('AUTO_SYNC_STALE_HOURS', 6, 0, 24 * 30),
  templateTtlDays: numberEnv('TEMPLATE_TTL_DAYS', 30, 0, 3650),
  routineTtlHours: numberEnv('ROUTINE_TTL_HOURS', 12, 0, 24 * 365),
  aiRequestsPerHour: numberEnv('AI_REQUESTS_PER_HOUR', 40, 1, 10000, true),
  aiCostLimitUsd: numberEnv('AI_COST_LIMIT_USD', 5, 0, 10000),
  aiInputCostPer1K: numberEnv('AI_INPUT_COST_PER_1K', 0.0002, 0, 1000),
  aiOutputCostPer1K: numberEnv('AI_OUTPUT_COST_PER_1K', 0.0006, 0, 1000),
  chatHistoryLimit: numberEnv('CHAT_HISTORY_LIMIT', 80, 1, 500, true),
};

if (config.sessionSecret.length < 32) {
  console.error(
    'SESSION_SECRET must contain at least 32 random characters. Generate one with:\n' +
      '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n' +
      'and put it in apps/web/.env. Aborting — weak or missing secrets cannot protect saved sessions and data.',
  );
  process.exit(1);
}

const sessions = new SecureFileStore('sessions.enc', config.sessionSecret);
const cache = new JsonCache('cache.json', config.sessionSecret);
const goalsStore = new SecureFileStore('goals.enc', config.sessionSecret);
const chatStore = new SecureFileStore('chats.enc', config.sessionSecret);
const webhookStore = new SecureFileStore('webhooks.enc', config.sessionSecret);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index > -1) {
      try {
        out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
      } catch {}
    }
  }
  return out;
}

const SESSION_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const clientStates = new Map();

function pruneClientStates() {
  const active = new Set();
  for (const sid of sessions.keys()) {
    const session = sessions.get(sid);
    if (session?.tokens) active.add(userKey(session));
  }
  for (const key of clientStates.keys()) {
    if (!active.has(key)) clientStates.delete(key);
  }
}

function gcSessions() {
  const now = Date.now();
  for (const sid of sessions.keys()) {
    const session = sessions.get(sid);
    if (session?.createdAt && now - session.createdAt > SESSION_MAX_AGE_MS) sessions.delete(sid);
  }
  pruneClientStates();
}
gcSessions();

function getSession(req) {
  const sid = parseCookies(req)['hh_sid'];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.createdAt && Date.now() - session.createdAt > SESSION_MAX_AGE_MS) {
    sessions.deleteAsync(sid).catch((err) => console.error(`Could not remove expired session: ${err?.message ?? 'write failed'}`));
    pruneClientStates();
    return null;
  }
  return { sid, ...session };
}

function makeClient(session) {
  const key = userKey(session);
  let state = clientStates.get(key);
  if (!state) {
    state = { tokens: session.tokens, client: null };
    const client = new HevyClient(
      () => state.tokens,
      async (tokens) => {
        state.tokens = tokens;
        const writes = [];
        for (const sid of sessions.keys()) {
          const current = sessions.get(sid);
          if (current && userKey(current) === key) {
            current.tokens = tokens;
            writes.push(sessions.setAsync(sid, current));
          }
        }
        session.tokens = tokens;
        await Promise.all(writes);
      },
      config.clientId,
      config.clientSecret,
      async () => {
        const writes = [];
        for (const sid of sessions.keys()) {
          const current = sessions.get(sid);
          if (current && userKey(current) === key) writes.push(sessions.deleteAsync(sid));
        }
        clientStates.delete(key);
        await Promise.all(writes);
      },
    );
    state.client = client;
    clientStates.set(key, state);
  }
  session.tokens = state.tokens;
  return state.client;
}

function userKey(session) {
  return `user:${session.tokens?.user_id || session.sid}`;
}

function getCached(session) {
  return cache.get(userKey(session)) ?? null;
}

function setCached(session, value) {
  return cache.setAsync(userKey(session), value);
}

const isHttps = config.redirectUri.startsWith('https://');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https://*.cloudfront.net; style-src 'self'; script-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  ...(isHttps ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};

function cookieFlags() {
  return `HttpOnly; SameSite=Lax; Path=/${isHttps ? '; Secure' : ''}`;
}

function isCrossSiteNavigation(req) {
  const site = req.headers['sec-fetch-site'];
  return !!site && site !== 'same-origin' && site !== 'none';
}

function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function isAllowedOrigin(origin) {
  try {
    const expected = new URL(config.redirectUri);
    const actual = new URL(origin);
    if (actual.origin === expected.origin) return true;
    const expectedPort = expected.port || (expected.protocol === 'https:' ? '443' : '80');
    const actualPort = actual.port || (actual.protocol === 'https:' ? '443' : '80');
    return isLoopbackHostname(expected.hostname) && isLoopbackHostname(actual.hostname) && expected.protocol === actual.protocol && expectedPort === actualPort;
  } catch {
    return false;
  }
}

function hasValidCsrfProtection(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method ?? '')) return true;
  if (req.headers['x-hevy-helper-request'] !== '1' || isCrossSiteNavigation(req)) return false;
  const origin = req.headers.origin;
  return !origin || isAllowedOrigin(origin);
}

function rejectInvalidCsrf(req, res) {
  if (hasValidCsrfProtection(req)) return false;
  sendJson(res, 403, { error: 'Invalid or missing request origin protection' });
  return true;
}

function acceptsGzip(req) {
  let gzip = -1;
  let wildcard = -1;
  for (const entry of String(req.headers['accept-encoding'] ?? '').split(',')) {
    const [rawName, ...params] = entry.trim().toLowerCase().split(';');
    const name = rawName.trim();
    const qParam = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const quality = qParam ? Number(qParam.slice(2)) : 1;
    if (name === 'gzip') gzip = Number.isFinite(quality) ? quality : 0;
    else if (name === '*') wildcard = Number.isFinite(quality) ? quality : 0;
  }
  return (gzip >= 0 ? gzip : Math.max(0, wildcard)) > 0;
}

function sendBuffer(req, res, status, body, contentType, headers = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const gzip = buffer.length >= 1024 && acceptsGzip(req);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...SECURITY_HEADERS,
    ...headers,
  });
  if (!gzip) {
    res.end(buffer);
    return;
  }
  zlib.gzip(buffer, (err, compressed) => {
    if (err) {
      res.destroy(err);
      return;
    }
    res.end(compressed);
  });
}

function sendJson(res, status, obj, headers = {}) {
  sendBuffer(res.req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8', headers);
}

function sendText(res, status, text, contentType, headers = {}) {
  sendBuffer(res.req, res, status, text, contentType, headers);
}

async function sendChunks(req, res, chunks) {
  const source = Readable.from(chunks);
  if (acceptsGzip(req)) await pipeline(source, zlib.createGzip(), res);
  else await pipeline(source, res);
}

function readRawBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let rejected = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        /** @type {Error & { statusCode?: number }} */
        const error = new Error('Body too large');
        error.statusCode = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

async function readBody(req, limit = 512 * 1024) {
  const raw = await readRawBody(req, limit);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected an object');
    return parsed;
  } catch {
    /** @type {Error & { statusCode?: number }} */
    const error = new Error('Invalid JSON body; expected an object');
    error.statusCode = 400;
    throw error;
  }
}

const syncInFlight = new Set();

async function syncUserData(session, { reasons = ['manual'] } = {}) {
  const key = userKey(session);
  if (syncInFlight.has(key)) throw Object.assign(new Error('Sync already in progress'), { statusCode: 409 });
  syncInFlight.add(key);
  try {
    return await doSyncUserData(session, reasons);
  } finally {
    syncInFlight.delete(key);
  }
}

function hoursSince(iso) {
  return iso ? (Date.now() - new Date(iso).getTime()) / 3_600_000 : Infinity;
}

async function doSyncUserData(session, reasons) {
  const client = makeClient(session);
  const key = userKey(session);
  const existing = cache.get(key);
  const syncStartedAt = new Date().toISOString();
  const eventsSince = existing?.lastEventSync || existing?.syncedAt || new Date(0).toISOString();
  const currentWarnings = [];
  const warningMap = new Map(
    (Array.isArray(existing?.scopeWarnings) ? existing.scopeWarnings : [])
      .filter((warning) => warning && typeof warning === 'object' && warning.path)
      .map((warning) => [warning.path, warning]),
  );
  const warn = (err, scope, path) => {
    const warning = {
      scope: err instanceof ScopeError ? err.scope : scope,
      path,
      at: new Date().toISOString(),
      message: err?.message ?? 'Sync failed',
    };
    currentWarnings.push(warning);
    warningMap.set(path, warning);
  };
  const clearWarning = (path) => warningMap.delete(path);

  const countRes = await client.getWorkoutCount();
  const remoteCount = typeof countRes === 'number' ? countRes : countRes?.count ?? countRes?.workout_count;
  if (!Number.isInteger(remoteCount) || remoteCount < 0) throw new Error('Invalid workout count response');
  clearWarning('/workouts/count');

  let workouts;
  let syncMode = 'incremental';
  let lastEventSync = existing?.lastEventSync || existing?.syncedAt || null;
  if (!existing || !Array.isArray(existing.workouts) || existing.workouts.length !== remoteCount) {
    syncMode = 'full';
    workouts = await client.getAllWorkouts({ pageSize: 10 });
    lastEventSync = syncStartedAt;
    clearWarning('/workouts');
    clearWarning('/workouts/events');
  } else {
    workouts = [...existing.workouts];
    try {
      const events = await client.getWorkoutEvents(eventsSince);
      const deleted = new Set();
      const updated = new Set();
      let malformed = false;
      for (const event of events) {
        const id = event.workoutId || event.workout_id || event.id;
        if (!id) {
          malformed = true;
          continue;
        }
        if ((event.type || event.event_type || '').includes('deleted')) {
          deleted.add(id);
          updated.delete(id);
        } else if (!deleted.has(id)) {
          updated.add(id);
        }
      }
      if (malformed) warn(new Error('Workout event missing an id'), 'read-workout', '/workouts/events');
      workouts = workouts.filter((workout) => !deleted.has(workout.id));
      const ids = [...updated];
      let next = 0;
      const failures = [];
      const worker = async () => {
        while (next < ids.length) {
          const id = ids[next++];
          try {
            const full = await client.getWorkout(id);
            const index = workouts.findIndex((workout) => workout.id === id);
            if (index >= 0) workouts[index] = full;
            else workouts.push(full);
          } catch (err) {
            failures.push(err);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, Math.max(1, ids.length)) }, worker));
      if (failures.length) warn(failures[0], 'read-workout', '/workouts/events');
      if (!malformed && !failures.length) {
        lastEventSync = syncStartedAt;
        clearWarning('/workouts/events');
      }
      workouts.sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
    } catch (err) {
      warn(err, 'read-workout', '/workouts/events');
    }
  }

  let measurements = Array.isArray(existing?.measurements) ? existing.measurements : [];
  let measurementsSyncedAt = existing?.measurementsSyncedAt ?? null;
  try {
    measurements = await client.getAllMeasurements({ pageSize: 10 });
    measurementsSyncedAt = new Date().toISOString();
    clearWarning('/body_measurements');
  } catch (err) {
    warn(err, 'read-body-measurement', '/body_measurements');
  }

  let profile = existing?.profile ?? null;
  try {
    const info = await client.getProfile();
    if (!info) throw new Error('Invalid profile response');
    profile = info?.user ?? info;
    clearWarning('/user/info');
  } catch (err) {
    warn(err, 'read-profile', '/user/info');
  }

  let templates = Array.isArray(existing?.templates) ? existing.templates : [];
  let templatesSyncedAt = existing?.templatesSyncedAt ?? null;
  if (!templates.length || hoursSince(templatesSyncedAt) > config.templateTtlDays * 24) {
    try {
      templates = await client.getExerciseTemplates({ pageSize: 10 });
      templatesSyncedAt = new Date().toISOString();
      clearWarning('/exercise_templates');
    } catch (err) {
      warn(err, 'read-exercise', '/exercise_templates');
    }
  }

  let routines = Array.isArray(existing?.routines) ? existing.routines : [];
  let routinesSyncedAt = existing?.routinesSyncedAt ?? null;
  if (!routines.length || hoursSince(routinesSyncedAt) > config.routineTtlHours) {
    try {
      routines = await client.getRoutines({ pageSize: 10 });
      routinesSyncedAt = new Date().toISOString();
      clearWarning('/routines');
    } catch (err) {
      warn(err, 'read-routine', '/routines');
    }
  }

  const now = new Date().toISOString();
  const data = {
    workouts,
    measurements,
    measurementsSyncedAt,
    profile,
    templates,
    templatesSyncedAt,
    routines,
    routinesSyncedAt,
    syncedAt: now,
    lastSyncAttemptAt: now,
    lastCompleteSyncAt: currentWarnings.length ? existing?.lastCompleteSyncAt ?? null : now,
    lastEventSync: lastEventSync ?? syncStartedAt,
    syncMode,
    syncStatus: currentWarnings.length ? 'partial' : 'complete',
    syncWarnings: currentWarnings,
    remoteCount,
    scopeWarnings: [...warningMap.values()],
    lastSyncReasons: reasons,
  };
  await cache.setAsync(key, data);
  invalidateDerived(key);
  return data;
}

/** @type {NodeJS.Timeout | null} */
let webhookTimer = null;
let webhookRunning = false;

function scheduleWebhookProcessing(delay = 0) {
  if (webhookTimer || webhookRunning) return;
  webhookTimer = setTimeout(() => {
    webhookTimer = null;
    processWebhookQueue().catch((err) => console.error('Webhook queue processing failed', err?.message ?? err));
  }, Math.max(0, delay));
  webhookTimer.unref();
}

async function processWebhookQueue() {
  if (webhookRunning) return;
  webhookRunning = true;
  let retryAt = Infinity;
  try {
    for (const key of webhookStore.keys()) {
      const record = webhookStore.get(key);
      if (record?.status !== 'pending') continue;
      const now = Date.now();
      if ((record.nextAttemptAt ?? 0) > now) {
        retryAt = Math.min(retryAt, record.nextAttemptAt);
        continue;
      }
      let active = null;
      for (const sid of sessions.keys()) {
        const session = sessions.get(sid);
        if (session?.tokens?.user_id === record.userId) {
          active = { sid, ...session };
          break;
        }
      }
      if (!active) continue;
      try {
        const data = await syncUserData(active, { reasons: ['webhook'] });
        if (data.syncWarnings.some((warning) => warning.path.startsWith('/workouts'))) {
          throw new Error('Workout sync is incomplete');
        }
        await webhookStore.setAsync(key, { ...record, status: 'completed', completedAt: new Date().toISOString(), lastError: null });
      } catch (err) {
        const attempts = (record.attempts ?? 0) + 1;
        const delay = Math.min(900_000, 1000 * 2 ** (attempts - 1));
        const nextAttemptAt = Date.now() + delay;
        retryAt = Math.min(retryAt, nextAttemptAt);
        await webhookStore.setAsync(key, {
          ...record,
          attempts,
          nextAttemptAt,
          lastError: err?.message ?? 'Workout sync failed',
        });
      }
    }
  } finally {
    webhookRunning = false;
    const hasReady = webhookStore.keys().some((key) => {
      const record = webhookStore.get(key);
      return record?.status === 'pending' && (record.nextAttemptAt ?? 0) <= Date.now() && sessions.keys().some((sid) => sessions.get(sid)?.tokens?.user_id === record.userId);
    });
    if (retryAt < Infinity) scheduleWebhookProcessing(retryAt - Date.now());
    else if (hasReady) scheduleWebhookProcessing(0);
  }
}

const MISTRAL_URL = `${config.mistralBaseUrl}/v1/chat/completions`;
const AI_MAX_ROUNDS = 4;
const AI_TOOL_RESULT_BUDGET = 40 * 1024;
const AI_TOOL_RESULT_MAX = 12 * 1024;

const aiUsage = new Map();
const aiActiveConversations = new Set();

function aiBudget(key) {
  const now = Date.now();
  const entry = aiUsage.get(key) ?? { windowStart: now, count: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 };
  if (now - entry.windowStart > 3_600_000) {
    entry.windowStart = now;
    entry.count = 0;
    entry.costUsd = 0;
    entry.inputTokens = 0;
    entry.outputTokens = 0;
  }
  entry.count += 1;
  aiUsage.set(key, entry);
  return {
    allowed: entry.count <= config.aiRequestsPerHour && entry.costUsd < config.aiCostLimitUsd,
    count: entry.count,
    limit: config.aiRequestsPerHour,
    costUsd: entry.costUsd,
    costLimitUsd: config.aiCostLimitUsd,
    entry,
  };
}

async function readErrorDetail(upstream) {
  let raw = '';
  try {
    raw = await upstream.text();
  } catch {
    return '';
  }
  const text = raw.slice(0, 800);
  try {
    const parsed = JSON.parse(text);
    const detail =
      (typeof parsed.message === 'string' && parsed.message) ||
      (typeof parsed.error === 'string' && parsed.error) ||
      (parsed.error && typeof parsed.error.message === 'string' && parsed.error.message) ||
      (typeof parsed.detail === 'string' && parsed.detail) ||
      '';
    return String(detail).replace(/\s+/g, ' ').slice(0, 240);
  } catch {
    return text.replace(/\s+/g, ' ').slice(0, 240);
  }
}

function mistralErrorHint(status) {
  if (status === 401 || status === 403) {
    return 'the API key was rejected — check it in the API key panel; it must be a Mistral API key from console.mistral.ai';
  }
  if (status === 404) return 'model or endpoint not found — pick another model from the dropdown';
  if (status === 422) return 'the selected model rejected these parameters — try mistral-large-2 or a newer model';
  if (status === 429) return 'Mistral rate limit — retry in a moment';
  if (status >= 500) return 'Mistral had a server error — retry in a moment';
  return 'see the message above';
}

function requestMistral({ model, messages, apiKey, signal, tools }) {
  const payload = {
    model,
    messages,
    temperature: 0.2,
    max_tokens: config.mistralMaxTokens,
    stream: true,
  };
  if (tools?.length) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
    payload.parallel_tool_calls = true;
  }
  return fetch(MISTRAL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(payload),
    signal,
  });
}

function resolveMistralKey(req, session) {
  const authHeader = String(req.headers.authorization || '');
  const fromHeader = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return fromHeader || session?.mistralKey || '';
}

function readChat(session) {
  const stored = chatStore.get(userKey(session));
  const messages = (Array.isArray(stored?.messages) ? stored.messages : [])
    .filter((message) => ['user', 'assistant'].includes(message?.role) && typeof message?.content === 'string')
    .map((message) => ({ ...message, content: message.content.slice(0, 4000) }));
  return { messages, updatedAt: stored?.updatedAt ?? null };
}

async function appendChat(session, entries) {
  const current = readChat(session);
  const messages = [...current.messages, ...entries].slice(-config.chatHistoryLimit);
  await chatStore.setAsync(userKey(session), { messages, updatedAt: new Date().toISOString() });
  return messages;
}

async function handleAnalyze(req, res, session) {
  const key = userKey(session);
  if (aiActiveConversations.has(key)) return sendJson(res, 409, { error: 'An AI request is already running for this account' });
  aiActiveConversations.add(key);
  try {
    await runAnalyze(req, res, session);
  } finally {
    aiActiveConversations.delete(key);
  }
}

async function runAnalyze(req, res, session) {
  const key = userKey(session);
  const budget = aiBudget(key);
  if (!budget.allowed) {
    return sendJson(res, 429, {
      error: `AI request budget exhausted (${budget.limit}/hour or $${budget.costLimitUsd} estimated cost). Try again later.`,
    });
  }
  const body = await readBody(req);
  const mistralKey = resolveMistralKey(req, session);
  const model = String(body.model || config.mistralModel || 'mistral-small-latest');
  const rawMessage = typeof body.message === 'string' ? body.message : '';
  const message = rawMessage.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!mistralKey) return sendJson(res, 400, { error: 'Mistral API key is required' });
  if (!message || rawMessage.length > 4000) return sendJson(res, 400, { error: 'A message between 1 and 4000 characters is required' });
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)) return sendJson(res, 400, { error: 'Invalid model identifier' });

  const cached = getCached(session);
  if (!cached) return sendJson(res, 409, { error: 'Sync your Hevy data first' });

  const goals = goalStoreFor(session);
  const runner = createToolRunner(cached, { userKey: key, goals });
  const ownedMessages = (await appendChat(session, [
    { role: 'user', content: message, at: new Date().toISOString() },
  ])).filter((entry) => entry.content).slice(-30).map((entry) => ({ role: entry.role, content: entry.content }));
  /** @type {Array<Record<string, unknown>>} */
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...ownedMessages];

  const controller = new AbortController();
  let timedOut = false;
  let clientCancelled = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 180_000);
  res.on('close', () => {
    if (!res.writableEnded) {
      clientCancelled = true;
      controller.abort();
    }
  });

  const toolLog = [];
  let budgetBytes = AI_TOOL_RESULT_BUDGET;
  let promptChars = 0;
  let rounds = 0;
  let streamStarted = false;
  let latestContent = '';
  let lastFinishReason = null;
  /** @type {string | null} */
  let localFinish = null;
  let requestCost = 0;
  let requestInputTokens = 0;
  let requestOutputTokens = 0;

  const canWrite = () => !res.writableEnded && !res.destroyed;
  const startStream = () => {
    if (streamStarted || !canWrite()) return;
    streamStarted = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...SECURITY_HEADERS,
    });
    res.write(`data: ${JSON.stringify({ model })}\n\n`);
  };
  const emit = (payload) => {
    startStream();
    if (canWrite()) res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
  const meta = () => ({
    rounds,
    toolCalls: toolLog.length,
    promptTokensEst: estimateTokens(promptChars),
    promptChars,
    toolResultBytes: AI_TOOL_RESULT_BUDGET - budgetBytes,
    dataSyncedAt: cached.syncedAt ?? null,
    finishReason: localFinish ?? lastFinishReason,
    inputTokens: requestInputTokens,
    outputTokens: requestOutputTokens,
    costUsd: Math.round(requestCost * 1_000_000) / 1_000_000,
    budget: {
      used: budget.count,
      limit: budget.limit,
      costUsd: Math.round(budget.entry.costUsd * 1_000_000) / 1_000_000,
      costLimitUsd: config.aiCostLimitUsd,
    },
  });

  const recordUsage = (round, requestChars) => {
    const upstreamInput = Number(round.usage?.prompt_tokens);
    const upstreamOutput = Number(round.usage?.completion_tokens);
    const inputTokens = Number.isFinite(upstreamInput) && upstreamInput >= 0 ? upstreamInput : estimateTokens(requestChars);
    const outputTokens = Number.isFinite(upstreamOutput) && upstreamOutput >= 0
      ? upstreamOutput
      : estimateTokens(JSON.stringify({ content: round.content, toolCalls: round.toolCalls }));
    const cost = (inputTokens / 1000) * config.aiInputCostPer1K + (outputTokens / 1000) * config.aiOutputCostPer1K;
    requestInputTokens += inputTokens;
    requestOutputTokens += outputTokens;
    requestCost += cost;
    budget.entry.inputTokens += inputTokens;
    budget.entry.outputTokens += outputTokens;
    budget.entry.costUsd += cost;
    if (budget.entry.costUsd > config.aiCostLimitUsd) {
      throw new AiProtocolError(`AI estimated cost limit of $${config.aiCostLimitUsd} reached`, 'cost_limit', 429);
    }
  };

  const runRound = async (tools) => {
    if (budget.entry.costUsd >= config.aiCostLimitUsd) {
      throw new AiProtocolError(`AI estimated cost limit of $${config.aiCostLimitUsd} reached`, 'cost_limit', 429);
    }
    const requestChars = JSON.stringify({ messages, tools: tools ?? null }).length;
    promptChars += requestChars;
    rounds += 1;
    const upstream = await requestMistral({ model, messages, apiKey: mistralKey, signal: controller.signal, tools });
    if (!upstream.ok) {
      const detail = await readErrorDetail(upstream);
      const message =
        `Mistral request failed (HTTP ${upstream.status})` +
        (detail ? `: ${detail}` : '') +
        ` — ${mistralErrorHint(upstream.status)}`;
      throw Object.assign(new Error(message), { statusCode: 502 });
    }
    let sawToolCall = false;
    let emittedText = false;
    const round = await readMistralStream(upstream, {
      onToolCall: () => {
        if (sawToolCall) return;
        sawToolCall = true;
        if (emittedText) emit({ reset: true });
        emittedText = false;
      },
      onText: (text) => {
        if (sawToolCall) return;
        emittedText = true;
        emit({ delta: text });
      },
    });
    latestContent = round.content;
    lastFinishReason = round.finishReason;
    recordUsage(round, requestChars);
    return round;
  };

  try {
    let round = await runRound(TOOL_DEFINITIONS);
    while (round.toolCalls.length) {
      if (rounds >= AI_MAX_ROUNDS) {
        localFinish = 'round_limit';
        break;
      }
      const calls = validateToolCalls(round.toolCalls, runner.names());
      if (budgetBytes < calls.length * MIN_TOOL_RESULT_BYTES) {
        localFinish = 'tool_budget';
        break;
      }
      messages.push({
        role: 'assistant',
        content: round.content || '',
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      });
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        const reserve = (calls.length - index - 1) * MIN_TOOL_RESULT_BYTES;
        const cap = Math.min(AI_TOOL_RESULT_MAX, budgetBytes - reserve);
        const result = runner.call(call.name, call.args);
        const encoded = encodeToolResult(result, call, cap);
        budgetBytes = Math.max(0, budgetBytes - encoded.bytes);
        const entry = {
          name: call.name,
          arguments: call.args,
          bytes: encoded.bytes,
          fullBytes: encoded.fullBytes,
          truncated: encoded.truncated,
        };
        toolLog.push(entry);
        emit({ tool: entry });
        messages.push({ role: 'tool', name: call.name, tool_call_id: call.id, content: encoded.payload });
      }
      round = await runRound(rounds + 1 === AI_MAX_ROUNDS ? null : TOOL_DEFINITIONS);
    }
    const answer = round.content || (localFinish === 'round_limit'
      ? 'I reached the tool-round limit before I could verify a complete answer. Narrow the question or ask me to continue with a smaller request.'
      : localFinish === 'tool_budget'
        ? 'I reached the tool-result budget before I could verify a complete answer. Narrow the question or request fewer details.'
        : '');
    latestContent = answer;
    const responseMeta = meta();
    await appendChat(session, [
      { role: 'assistant', content: answer, at: new Date().toISOString(), toolCalls: toolLog, meta: responseMeta },
    ]);
    emit({ meta: responseMeta });
    if (canWrite()) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  } catch (err) {
    const cancelled = clientCancelled && err.name === 'AbortError';
    if (cancelled) localFinish = 'cancelled';
    const message = timedOut
      ? 'Mistral request timed out'
      : err.name === 'AbortError'
        ? 'Mistral request cancelled'
        : err instanceof AiProtocolError || err.statusCode === 502
          ? err.message
          : 'Mistral request failed';
    const responseMeta = meta();
    await appendChat(session, [
      {
        role: 'assistant',
        content: latestContent,
        ...(cancelled ? { cancelled: true } : { error: message }),
        at: new Date().toISOString(),
        toolCalls: toolLog,
        meta: responseMeta,
      },
    ]);
    if (cancelled) return;
    if (!streamStarted && !res.headersSent) {
      sendJson(res, err.statusCode || 502, { error: message, code: err.code ?? 'ai_request_failed' });
    } else if (canWrite()) {
      emit({ error: message, code: err.code ?? 'ai_request_failed', meta: responseMeta });
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
}

async function handleVerifyKey(req, res, session) {
  const mistralKey = resolveMistralKey(req, session);
  if (!mistralKey) return sendJson(res, 400, { error: 'Mistral API key is required' });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const upstream = await fetch(`${config.mistralBaseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${mistralKey}` },
      signal: controller.signal,
    });
    if (!upstream.ok) {
      const detail = await readErrorDetail(upstream);
      return sendJson(res, 200, {
        ok: false,
        status: upstream.status,
        message: detail || `HTTP ${upstream.status}`,
        hint: mistralErrorHint(upstream.status),
      });
    }
    const body = await upstream.json().catch(() => ({}));
    const modelIds = [...new Set(
      (Array.isArray(body.data) ? body.data : [])
        .map((entry) => String(entry?.id ?? ''))
        .filter((id) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)),
    )];
    const models = modelIds.slice(0, 100);
    return sendJson(res, 200, { ok: true, status: upstream.status, models: modelIds.length, modelIds: models, sample: models.slice(0, 6) });
  } catch (err) {
    const message = err.name === 'AbortError' ? 'Key check timed out' : 'Could not reach the Mistral API';
    return sendJson(res, 200, { ok: false, status: 0, message });
  } finally {
    clearTimeout(timer);
  }
}

function goalStoreFor(session) {
  const stored = goalsStore.get(userKey(session));
  return sanitizeGoals(stored ?? {}, {});
}

function goalsPayload(session, cached) {
  const derived = getDerived(cached, userKey(session));
  const goals = goalStoreFor(session);
  const progress = derived.progress({ heightCm: goals.heightCm, targetWeightKg: goals.bodyweightGoalKg });
  const payload = goalProgress({
    goals,
    overview: derived.overview(),
    weight: progress.weight,
    composition: progress.composition,
    measurements: progress.measurements,
    exercises: derived.exercises(),
  });
  return payload;
}

function features(session) {
  return {
    writeEnabled: config.writeEnabled,
    webhookEnabled: config.webhookEnabled,
    chatPersistence: true,
    autoSyncStaleHours: config.autoSyncStaleHours,
    templateTtlDays: config.templateTtlDays,
    routineTtlHours: config.routineTtlHours,
    aiRequestsPerHour: config.aiRequestsPerHour,
    keyInSession: !!session.mistralKey,
    units: getCached(session)?.profile?.weight_unit ?? session.tokens?.weight_unit ?? null,
  };
}

function cachedSummary(cached) {
  return {
    syncedAt: cached.syncedAt ?? null,
    lastSyncAttemptAt: cached.lastSyncAttemptAt ?? cached.syncedAt ?? null,
    lastCompleteSyncAt: cached.lastCompleteSyncAt ?? null,
    lastEventSync: cached.lastEventSync ?? null,
    syncMode: cached.syncMode ?? null,
    syncStatus: cached.syncStatus ?? 'complete',
    syncWarnings: cached.syncWarnings ?? [],
    measurementsSyncedAt: cached.measurementsSyncedAt ?? null,
    remoteCount: cached.remoteCount ?? null,
    workouts: cached.workouts?.length ?? 0,
    measurements: cached.measurements?.length ?? 0,
    templates: cached.templates?.length ?? 0,
    templatesSyncedAt: cached.templatesSyncedAt ?? null,
    routines: cached.routines?.length ?? 0,
    routinesSyncedAt: cached.routinesSyncedAt ?? null,
    staleHours: cached.syncedAt ? Math.round((Date.now() - new Date(cached.syncedAt).getTime()) / 3_600_000) : null,
    scopeWarnings: cached.scopeWarnings ?? [],
  };
}

async function handleBootstrap(req, res, session, url) {
  const auto = url.searchParams.get('auto') === '1';
  let cached = getCached(session);
  let syncError = null;
  const lastAttempt = cached?.lastSyncAttemptAt ?? cached?.syncedAt;
  const staleHours = lastAttempt ? (Date.now() - new Date(lastAttempt).getTime()) / 3_600_000 : Infinity;
  if (auto && (!cached || staleHours > config.autoSyncStaleHours)) {
    try {
      cached = await syncUserData(session, { reasons: [cached ? 'auto-stale' : 'auto-first'] });
    } catch (err) {
      syncError = err.message;
      cached = getCached(session);
    }
  }
  if (!cached) {
    return sendJson(res, 200, {
      loggedIn: true,
      ready: false,
      syncStatus: { syncedAt: null, workouts: 0 },
      syncError,
      features: features(session),
    });
  }
  const derived = getDerived(cached, userKey(session));
  return sendJson(res, 200, {
    loggedIn: true,
    ready: true,
    me: { username: session.tokens?.username ?? null, profilePic: session.tokens?.profile_pic ?? null },
    overview: derived.overview(),
    compare: derived.compare(28),
    syncStatus: cachedSummary(cached),
    syncError,
    features: features(session),
  });
}

function handleUserInfo(req, res, session) {
  sendJson(res, 200, {
    loggedIn: true,
    username: session.tokens?.username ?? null,
    profilePic: session.tokens?.profile_pic ?? null,
    features: features(session),
    syncStatus: getCached(session) ? cachedSummary(getCached(session)) : null,
  });
}

function isPlainRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isCalendarDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function numberInRange(value, min, max, integer = false) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max && (!integer || Number.isInteger(number));
}

function clampInt(value, fallback, min, max) {
  if (value == null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

const MEASUREMENT_LIMITS = {
  weight_kg: [1, 500],
  fat_percent: [1, 70],
  neck_cm: [1, 100],
  shoulders_cm: [1, 300],
  chest_cm: [1, 300],
  left_bicep_cm: [1, 150],
  right_bicep_cm: [1, 150],
  left_forearm_cm: [1, 150],
  right_forearm_cm: [1, 150],
  waist_cm: [1, 300],
  hips_cm: [1, 300],
  left_thigh_cm: [1, 250],
  right_thigh_cm: [1, 250],
  left_calf_cm: [1, 200],
  right_calf_cm: [1, 200],
};

const ROUTINE_SET_TYPES = new Set(['normal', 'warmup', 'dropset', 'failure']);

const routes = {
  'POST /api/analyze/verify': (req, res, session) => handleVerifyKey(req, res, session),
  'POST /api/analyze': (req, res, session) => handleAnalyze(req, res, session),

  'GET /api/bootstrap': (req, res, session, url) => handleBootstrap(req, res, session, url),

  'GET /api/analyze/preview': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const syncedAt = cached.syncedAt ?? null;
    const ageHours = syncedAt ? Math.round((Date.now() - new Date(syncedAt).getTime()) / 3_600_000) : null;
    const contract = { systemPrompt: SYSTEM_PROMPT, tools: TOOL_DEFINITIONS };
    const chars = JSON.stringify(contract).length;
    sendJson(res, 200, {
      model: config.mistralModel,
      maxTokens: config.mistralMaxTokens,
      systemPrompt: SYSTEM_PROMPT,
      tools: TOOL_DEFINITIONS.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      })),
      toolCount: TOOL_DEFINITIONS.length,
      contractChars: chars,
      contractTokensEst: estimateTokens(chars),
      limits: {
        maxRounds: AI_MAX_ROUNDS,
        maxParallelToolCalls: MAX_PARALLEL_TOOL_CALLS,
        toolResultBudgetBytes: AI_TOOL_RESULT_BUDGET,
        perToolResultMaxBytes: AI_TOOL_RESULT_MAX,
        minToolResultBytes: MIN_TOOL_RESULT_BYTES,
        requestsPerHour: config.aiRequestsPerHour,
        costLimitUsd: config.aiCostLimitUsd,
        estimatedInputCostPer1K: config.aiInputCostPer1K,
        estimatedOutputCostPer1K: config.aiOutputCostPer1K,
      },
      privacy: {
        sendsToMistral: 'system prompt, your messages, tool schema and only the tool results the model asks for',
        keyStorage: session.mistralKey ? 'this browser session keeps the key server-side (encrypted with SESSION_SECRET)' : 'the key lives in your browser and is sent per request',
        chatPersistence: 'answers are stored in data/chats.enc on this device so a reload keeps the conversation',
      },
      data: {
        workouts: cached.workouts?.length ?? 0,
        measurements: cached.measurements?.length ?? 0,
        templates: cached.templates?.length ?? 0,
        routines: cached.routines?.length ?? 0,
        syncedAt,
        ageHours,
        stale: ageHours == null || ageHours > 24,
        syncMode: cached.syncMode ?? null,
        cachedBytes: JSON.stringify(cached).length,
      },
    });
  },

  'GET /api/me': (req, res, session) => handleUserInfo(req, res, session),

  'POST /api/sync': async (req, res, session) => {
    try {
      const data = await syncUserData(session, { reasons: ['manual'] });
      const derived = getDerived(data, userKey(session));
      sendJson(res, 200, {
        syncedAt: data.syncedAt,
        mode: data.syncMode,
        workouts: data.workouts.length,
        measurements: data.measurements.length,
        templates: data.templates?.length ?? 0,
        routines: data.routines?.length ?? 0,
        overview: derived.overview(),
        syncStatus: cachedSummary(data),
      });
    } catch (err) {
      sendJson(res, err.statusCode || 502, { error: err.message });
    }
  },

  'GET /api/overview': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const days = clampInt(url.searchParams.get('compareDays'), 28, 7, 180);
    sendJson(res, 200, {
      syncedAt: cached.syncedAt,
      overview: derived.overview(),
      compare: derived.compare(days),
      measurements: cached.measurements,
      syncStatus: cachedSummary(cached),
      quality: { score: derived.quality().score, grade: derived.quality().grade },
    });
  },

  'GET /api/workouts': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const ctx = derived.ctx;
    const query = (url.searchParams.get('q') || '').slice(0, 200).toLowerCase();
    const from = url.searchParams.get('from') || '';
    const to = url.searchParams.get('to') || '';
    if ((from && !isCalendarDay(from)) || (to && !isCalendarDay(to))) {
      return sendJson(res, 400, { error: 'from and to must be valid YYYY-MM-DD dates' });
    }
    const page = clampInt(url.searchParams.get('page'), 1, 1, 100000);
    const pageSize = clampInt(url.searchParams.get('pageSize'), 20, 5, 50);
    sendJson(res, 200, workoutPage(ctx, { query, from, to, page, pageSize }));
  },

  'GET /api/workouts/detail': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const id = url.searchParams.get('id') || '';
    const workout = derived.ctx.workouts.find((entry) => entry.id === id);
    if (!workout) return sendJson(res, 404, { error: 'Workout not found' });
    sendJson(res, 200, {
      workout,
      stats: derived.ctx.totals(workout),
      exercises: (workout.exercises ?? []).map((exercise) => ({
        title: exercise.title,
        notes: exercise.notes ?? '',
        stats: derived.ctx.exerciseTotals(workout, exercise),
        sets: exercise.sets ?? [],
      })),
    });
  },

  'GET /api/exercises': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    sendJson(res, 200, {
      exercises: derived.exercises(),
      taxonomy: derived.ctx.taxonomy.coverage,
      muscles: derived.ctx.taxonomy.hasTemplateData ? 'hevy' : 'inferred',
    });
  },

  'GET /api/exercises/detail': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const key = url.searchParams.get('key') || '';
    const detail = derived.exercise(key);
    if (!detail) return sendJson(res, 404, { error: 'Exercise not found' });
    sendJson(res, 200, { ...detail, records: derived.exerciseRecords(key) });
  },

  'GET /api/records': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const days = clampInt(url.searchParams.get('days'), 0, 0, 3650);
    sendJson(res, 200, {
      recent: derived.timeline(days, 20),
      allTime: derived.records(),
    });
  },

  'GET /api/progress': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const goals = goalStoreFor(session);
    sendJson(res, 200, {
      ...derived.progress({ heightCm: goals.heightCm, targetWeightKg: goals.bodyweightGoalKg }),
      relativeStrength: derived.relative(),
    });
  },

  'GET /api/balance': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const days = clampInt(url.searchParams.get('days'), 28, 7, 120);
    sendJson(res, 200, {
      balance: derived.balance(days),
      landmarks: derived.landmarks(days),
      antagonists: derived.antagonists(days),
      split: derived.split(),
      gaps: derived.gaps(),
      relativeStrength: derived.relative(),
    });
  },

  'GET /api/today': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const forceType = url.searchParams.get('type');
    const allowed = ['push', 'pull', 'legs', 'upper', 'lower', 'full'];
    sendJson(res, 200, derived.today(allowed.includes(forceType) ? forceType : null));
  },

  'GET /api/compare': (req, res, session, url) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const days = clampInt(url.searchParams.get('days'), 28, 7, 180);
    sendJson(res, 200, derived.compare(days));
  },

  'GET /api/quality': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    sendJson(res, 200, derived.quality());
  },

  'GET /api/routines': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    sendJson(res, 200, derived.routines());
  },

  'GET /api/goals': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    sendJson(res, 200, goalsPayload(session, cached));
  },

  'PUT /api/goals': async (req, res, session) => {
    const cached = getCached(session);
    const body = await readBody(req);
    const previous = goalsStore.get(userKey(session)) ?? {};
    const next = sanitizeGoals(body ?? {}, previous);
    await goalsStore.setAsync(userKey(session), next);
    sendJson(res, 200, cached ? goalsPayload(session, cached) : { goals: next, hasGoals: true });
  },

  'GET /api/chat': (req, res, session) => {
    sendJson(res, 200, readChat(session));
  },

  'DELETE /api/chat': async (req, res, session) => {
    if (aiActiveConversations.has(userKey(session))) return sendJson(res, 409, { error: 'Stop the active AI request before clearing the conversation' });
    await chatStore.deleteAsync(userKey(session));
    sendJson(res, 200, { ok: true });
  },

  'POST /api/key': async (req, res, session) => {
    const body = await readBody(req);
    if (!isPlainRecord(body)) return sendJson(res, 400, { error: 'JSON body must be an object' });
    const key = String(body.key ?? '').trim();
    if (!key || key.length > 512) return sendJson(res, 400, { error: 'A key between 1 and 512 characters is required' });
    session.mistralKey = key;
    await sessions.setAsync(session.sid, session);
    sendJson(res, 200, { ok: true, keyInSession: true });
  },

  'DELETE /api/key': async (req, res, session) => {
    delete session.mistralKey;
    await sessions.setAsync(session.sid, session);
    sendJson(res, 200, { ok: true });
  },

  'GET /api/export.json': async (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="hevy-helper-${todayKey()}.json"`,
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
      ...(acceptsGzip(req) ? { 'Content-Encoding': 'gzip' } : {}),
      ...SECURITY_HEADERS,
    });
    await sendChunks(req, res, exportJsonChunks(cached));
  },

  'GET /api/export.csv': async (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="hevy-helper-sets-${todayKey()}.csv"`,
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
      ...(acceptsGzip(req) ? { 'Content-Encoding': 'gzip' } : {}),
      ...SECURITY_HEADERS,
    });
    await sendChunks(req, res, exportCsvRows(derived.ctx));
  },

  'GET /api/report.html': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    const goals = goalStoreFor(session);
    const html = buildReportHtml({
      overview: derived.overview(),
      progress: derived.progress({ heightCm: goals.heightCm, targetWeightKg: goals.bodyweightGoalKg }),
      balance: derived.balance(),
      quality: derived.quality(),
      goals: goalsPayload(session, cached),
      routines: derived.routines(),
      records: derived.timeline(0, 12),
      compare: derived.compare(28),
    });
    sendText(res, 200, html, 'text/html; charset=utf-8', {
      'Content-Disposition': `attachment; filename="hevy-helper-report-${todayKey()}.html"`,
    });
  },

  'POST /api/measurements': async (req, res, session) => {
    if (!config.writeEnabled) {
      return sendJson(res, 403, { error: 'Write access is disabled. Set HEVY_WRITE=1 and add the modify-body-measurement scope.' });
    }
    const body = await readBody(req);
    if (!isPlainRecord(body)) return sendJson(res, 400, { error: 'JSON body must be an object' });
    const date = String(body.date ?? todayKey());
    if (!isCalendarDay(date)) return sendJson(res, 400, { error: 'date must be a valid YYYY-MM-DD date' });
    const measurement = { date };
    for (const [field, value] of Object.entries(body)) {
      if (field === 'date') continue;
      const limits = MEASUREMENT_LIMITS[field];
      if (!limits) return sendJson(res, 400, { error: `Unknown measurement field: ${field}` });
      if (!numberInRange(value, limits[0], limits[1])) {
        return sendJson(res, 400, { error: `${field} must be between ${limits[0]} and ${limits[1]}` });
      }
      measurement[field] = Number(value);
    }
    if (Object.keys(measurement).length < 2) return sendJson(res, 400, { error: 'Provide at least one measurement value' });
    const client = makeClient(session);
    try {
      const result = await client.createBodyMeasurement(measurement);
      let saved = measurement;
      let cacheWarning = '';
      try {
        const refreshed = await client.getBodyMeasurement(date);
        const candidate = refreshed?.body_measurement ?? refreshed?.measurement ?? refreshed;
        if (!isPlainRecord(candidate) || !candidate.date) throw new Error('Invalid measurement response');
        saved = candidate;
      } catch {
        cacheWarning = 'Measurement saved in Hevy, but the local cache could not be refreshed. Sync again.';
      }
      const cached = getCached(session);
      if (cached && !cacheWarning) {
        const measurements = [saved, ...(cached.measurements ?? []).filter((entry) => dayKey(entry.date) !== date)].sort(
          (a, b) => String(b.date).localeCompare(String(a.date)),
        );
        await setCached(session, { ...cached, measurements, measurementsSyncedAt: new Date().toISOString(), syncedAt: cached.syncedAt });
        invalidateDerived(userKey(session));
      } else if (cached) {
        await setCached(session, { ...cached, measurementsSyncedAt: null });
        invalidateDerived(userKey(session));
      }
      sendJson(res, 200, { ok: true, measurement: saved, upstream: result ?? null, cacheWarning: cacheWarning || null });
    } catch (err) {
      sendJson(res, err.code === 'missing_scope' ? 403 : 502, {
        error: err.code === 'missing_scope' ? 'The OAuth app needs the modify-body-measurement scope for this.' : err.message,
      });
    }
  },

  'POST /api/routines': async (req, res, session) => {
    if (!config.writeEnabled) {
      return sendJson(res, 403, { error: 'Write access is disabled. Set HEVY_WRITE=1 and add the modify-routine scope.' });
    }
    const cached = getCached(session);
    if (!cached?.templates?.length) return sendJson(res, 409, { error: 'Sync exercise templates before creating a routine' });
    const body = await readBody(req);
    if (!isPlainRecord(body)) return sendJson(res, 400, { error: 'JSON body must be an object' });
    const title = String(body.title ?? '').trim();
    const notes = String(body.notes ?? '');
    if (!title || title.length > 80) return sendJson(res, 400, { error: 'title is required and must be at most 80 characters' });
    if (notes.length > 500) return sendJson(res, 400, { error: 'notes must be at most 500 characters' });
    if (!Array.isArray(body.exercises) || body.exercises.length < 1 || body.exercises.length > 30) {
      return sendJson(res, 400, { error: 'Provide between 1 and 30 exercises' });
    }
    const known = new Set(cached.templates.map((template) => template.id));
    const exercises = [];
    for (const exercise of body.exercises) {
      if (!isPlainRecord(exercise)) return sendJson(res, 400, { error: 'Each exercise must be an object' });
      const templateId = String(exercise.templateId ?? exercise.exercise_template_id ?? '');
      if (!known.has(templateId)) return sendJson(res, 400, { error: `Unknown exercise template id: ${templateId}` });
      const exerciseNotes = String(exercise.notes ?? '');
      if (exerciseNotes.length > 300) return sendJson(res, 400, { error: 'Exercise notes must be at most 300 characters' });
      if (!numberInRange(exercise.restSeconds ?? 90, 0, 3600, true)) {
        return sendJson(res, 400, { error: 'restSeconds must be an integer between 0 and 3600' });
      }
      if (!Array.isArray(exercise.sets) || exercise.sets.length < 1 || exercise.sets.length > 10) {
        return sendJson(res, 400, { error: 'Each exercise needs between 1 and 10 sets' });
      }
      const sets = [];
      for (const set of exercise.sets) {
        if (!isPlainRecord(set)) return sendJson(res, 400, { error: 'Each set must be an object' });
        const type = String(set.type ?? 'normal');
        if (!ROUTINE_SET_TYPES.has(type)) return sendJson(res, 400, { error: `Invalid set type: ${type}` });
        if (!numberInRange(set.weightKg ?? set.weight_kg ?? 0, 0, 1000)) {
          return sendJson(res, 400, { error: 'Set weight must be between 0 and 1000 kg' });
        }
        if (!numberInRange(set.reps ?? 8, 1, 100, true)) {
          return sendJson(res, 400, { error: 'Set reps must be an integer between 1 and 100' });
        }
        sets.push({ type, weight_kg: Number(set.weightKg ?? set.weight_kg ?? 0), reps: Number(set.reps ?? 8) });
      }
      exercises.push({
        exercise_template_id: templateId,
        rest_seconds: Number(exercise.restSeconds ?? 90),
        notes: exerciseNotes,
        sets,
      });
    }
    const client = makeClient(session);
    try {
      const result = await client.createRoutine({ routine: { title, notes, exercises } });
      await setCached(session, { ...cached, routinesSyncedAt: null });
      invalidateDerived(userKey(session));
      sendJson(res, 200, { ok: true, routine: result ?? null });
    } catch (err) {
      sendJson(res, err.code === 'missing_scope' ? 403 : 502, {
        error: err.code === 'missing_scope' ? 'The OAuth app needs the modify-routine scope for this.' : err.message,
      });
    }
  },

  'GET /api/taxonomy': (req, res, session) => {
    const cached = getCached(session);
    if (!cached) return sendJson(res, 404, { error: 'No data yet — sync first' });
    const derived = getDerived(cached, userKey(session));
    sendJson(res, 200, {
      coverage: derived.ctx.taxonomy.coverage,
      hasTemplateData: derived.ctx.taxonomy.hasTemplateData,
      templates: (cached.templates ?? []).slice(0, 400),
    });
  },
};

/**
 * @type {Array<[string, string, (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, url: URL) => unknown]>}
 */
const HELP_ROUTES = [
  ['GET', '/healthz', (req, res) => sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) })],
  [
    'POST',
    '/hevy-webhook',
    async (req, res) => {
      if (!config.webhookEnabled || !config.clientSecret) return sendJson(res, 404, { error: 'Webhook disabled' });
      const raw = await readRawBody(req, 64 * 1024);
      const expected = `sha256=${crypto.createHmac('sha256', config.clientSecret).update(raw).digest('hex')}`;
      const received = String(req.headers['hevy-signature'] ?? '');
      const valid =
        received.length === expected.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
      if (!valid) return sendJson(res, 401, { error: 'Invalid signature' });
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON' });
      }
      const { workoutId, userId, type } = payload ?? {};
      if (type !== 'workout.created' || typeof workoutId !== 'string' || !workoutId || typeof userId !== 'string' || !userId) {
        return sendJson(res, 400, { error: 'Expected a workout.created event with workoutId and userId' });
      }
      if (workoutId.length > 200 || userId.length > 200) return sendJson(res, 400, { error: 'Webhook identifiers are too long' });
      const key = `${userId}:${workoutId}`;
      const existing = webhookStore.get(key);
      if (!existing) {
        await webhookStore.setAsync(key, {
          userId,
          workoutId,
          status: 'pending',
          attempts: 0,
          receivedAt: new Date().toISOString(),
          nextAttemptAt: 0,
          lastError: null,
        });
      }
      sendJson(res, 200, { ok: true, queued: true, duplicate: !!existing });
      scheduleWebhookProcessing(0);
    },
  ],
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);
  const pathName = url.pathname;

  try {
    for (const [method, routePath, handler] of HELP_ROUTES) {
      if (req.method === method && pathName === routePath) return await handler(req, res, url);
    }

    if (pathName === '/auth/login') {
      if (isCrossSiteNavigation(req)) {
        res.writeHead(403, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS });
        return res.end('Cross-site login attempts are blocked. Open the app directly and click Connect with Hevy.');
      }
      if (!config.clientId || !config.clientSecret) {
        res.writeHead(302, {
          Location: `/?auth_error=${encodeURIComponent('HEVY_CLIENT_ID / HEVY_CLIENT_SECRET not configured in .env')}`,
          ...SECURITY_HEADERS,
        });
        return res.end();
      }
      const state = crypto.randomBytes(24).toString('hex');
      const sid = crypto.randomUUID();
      await sessions.setAsync(sid, { tokens: null, state, createdAt: Date.now() });
      res.writeHead(302, {
        Location: authorizeUrl(config.clientId, config.redirectUri, state),
        'Set-Cookie': `hh_sid=${sid}; ${cookieFlags()}; Max-Age=${SESSION_MAX_AGE_MS / 1000}`,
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
        session?.state && state && session.state.length === state.length && crypto.timingSafeEqual(Buffer.from(session.state), Buffer.from(state));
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
      const authenticatedSid = crypto.randomUUID();
      await sessions.deleteAsync(session.sid);
      await sessions.setAsync(authenticatedSid, {
        tokens: {
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          expires_at: Date.now() + (tokens.expires_in ?? 3600) * 1000,
          user_id: tokens.user_id,
          username: tokens.username,
          profile_pic: tokens.profile_pic ?? null,
          weight_unit: tokens.weight_unit ?? null,
        },
        createdAt: Date.now(),
      });
      scheduleWebhookProcessing(1000);
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': `hh_sid=${authenticatedSid}; ${cookieFlags()}; Max-Age=${SESSION_MAX_AGE_MS / 1000}`,
        ...SECURITY_HEADERS,
      });
      return res.end();
    }

    if (pathName === '/auth/logout') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      if (rejectInvalidCsrf(req, res)) return;
      const session = getSession(req);
      if (session) await sessions.deleteAsync(session.sid);
      pruneClientStates();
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
      if (rejectInvalidCsrf(req, res)) return;
      const key = `${req.method} ${pathName}`;
      const handler = routes[key];
      if (handler) return await handler(req, res, session, url);
      return sendJson(res, 404, { error: 'Not found' });
    }

    const filePath = pathName === '/' ? '/index.html' : pathName;
    const resolved = path.normalize(path.join(PUBLIC_DIR, filePath));
    if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    fs.stat(resolved, (err, stat) => {
      if (err || !stat?.isFile()) {
        if (!authed) {
          res.writeHead(302, { Location: '/', ...SECURITY_HEADERS });
          return res.end();
        }
        res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS });
        return res.end('Not found');
      }
      const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const revalidated = String(req.headers['if-none-match'] ?? '')
        .split(',')
        .map((value) => value.trim().replace(/^W\//, ''))
        .some((value) => value === '*' || value === etag);
      if (revalidated) {
        res.writeHead(304, { 'Cache-Control': 'no-cache', ETag: etag, ...SECURITY_HEADERS });
        res.end();
        return;
      }
      const extension = path.extname(resolved);
      const compressible = ['.html', '.js', '.css', '.svg', '.json', '.webmanifest'].includes(extension);
      const gzip = compressible && stat.size >= 1024 && acceptsGzip(req);
      res.writeHead(200, {
        'Content-Type': MIME[extension] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ETag: etag,
        Vary: 'Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : { 'Content-Length': stat.size }),
        ...SECURITY_HEADERS,
      });
      const source = fs.createReadStream(resolved);
      const streaming = gzip ? pipeline(source, zlib.createGzip(), res) : pipeline(source, res);
      streaming.catch((streamError) => {
        if (!res.destroyed) res.destroy(streamError);
      });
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

scheduleWebhookProcessing(1000);

server.listen(config.port, config.host, () => {
  if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
    console.warn(
      `WARNING: binding to ${config.host} exposes Hevy Helper to the network. ` +
        'Only do this behind a TLS-terminating reverse proxy with authentication.',
    );
  }
  if (config.writeEnabled) {
    console.warn('HEVY_WRITE is enabled: measurement and routine write endpoints are active (needs modify-* scopes).');
  }
  console.log(`Hevy Helper running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  const results = await Promise.allSettled([
    sessions.flush(),
    cache.flush(),
    goalsStore.flush(),
    chatStore.flush(),
    webhookStore.flush(),
  ]);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) console.error(`Failed to flush data during shutdown: ${failure.reason?.message ?? 'unknown error'}`);
  process.exit(failure ? 1 : 0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
