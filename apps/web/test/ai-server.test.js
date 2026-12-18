import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, buildPplBlock, recentMeasurements } from './fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const SECRET = '0123456789abcdef0123456789abcdef';
let harnessCounter = 0;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  server.close();
  await once(server, 'close');
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

async function waitFor(predicate, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(25);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function toolEvent({ id = 'call-1', name = 'get_overview', args = '{}', index = 0, usage = { prompt_tokens: 10, completion_tokens: 5 } } = {}) {
  const chunk = {
    choices: [{
      delta: { tool_calls: [{ index, id, function: { name, arguments: args } }] },
      finish_reason: 'tool_calls',
    }],
    usage,
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function toolsEvent(calls) {
  const chunk = {
    choices: [{
      delta: { tool_calls: calls.map((call, index) => ({ index, id: call.id, function: { name: call.name, arguments: call.args ?? '{}' } })) },
      finish_reason: 'tool_calls',
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function contentEvent(content, usage = { prompt_tokens: 10, completion_tokens: 5 }) {
  const chunk = {
    choices: [{ delta: content ? { content } : {}, finish_reason: 'stop' }],
    usage,
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

function events(text) {
  return text.split(/\r?\n\r?\n/).flatMap((raw) => raw.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => {
    const data = line.slice(5).trim();
    return data && data !== '[DONE]' ? JSON.parse(data) : null;
  })).filter(Boolean);
}

function assertValidSequences(bodies) {
  for (const body of bodies) {
    const callIds = new Set();
    const responseIds = new Set();
    for (const message of body.messages) {
      if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          assert.ok(call.id, 'assistant tool call is missing an id');
          assert.ok(call.function?.name, 'assistant tool call is missing a name');
          callIds.add(call.id);
        }
      }
      if (message.role === 'tool') {
        assert.equal(typeof message.content, 'string');
        responseIds.add(message.tool_call_id);
      }
    }
    for (const id of callIds) assert.ok(responseIds.has(id), `tool call ${id} has no matching response`);
    for (const id of responseIds) assert.ok(callIds.has(id), `tool response ${id} has no matching call`);
  }
}

async function createHarness(t, responder, options = {}) {
  harnessCounter += 1;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `hevy-ai-${harnessCounter}-`));
  process.env.DATA_DIR = dataDir;
  const { SecureFileStore, JsonCache } = await import(`../lib/store.js?harness=${harnessCounter}`);
  const sessions = new SecureFileStore('sessions.enc', SECRET);
  sessions.set('sid-ai', {
    tokens: {
      access_token: 'access',
      refresh_token: 'refresh',
      expires_at: Date.now() + 3_600_000,
      user_id: 'user-ai',
      username: 'AI User',
      weight_unit: 'kg',
    },
    createdAt: Date.now(),
  });
  const cache = new JsonCache('cache.json', SECRET);
  cache.set('user:user-ai', {
    workouts: options.workouts ?? buildPplBlock({ weeks: 2 }),
    measurements: recentMeasurements(4),
    templates: TEMPLATES,
    routines: [],
    syncedAt: new Date().toISOString(),
    lastCompleteSyncAt: new Date().toISOString(),
    scopeWarnings: [],
  });
  if (options.history) {
    const chats = new SecureFileStore('chats.enc', SECRET);
    chats.set('user:user-ai', { messages: options.history, updatedAt: new Date().toISOString() });
  }

  const requests = [];
  const upstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/v1/models' && options.models) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: options.models.map((id) => ({ id })) }));
      return;
    }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(raw);
    requests.push(body);
    const result = await responder(body, requests.length);
    if (result?.delay) await delay(result.delay);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(typeof result === 'string' ? result : result.sse);
  });
  const upstreamPort = await listen(upstream);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  const child = spawn(process.execPath, ['server.js'], {
    cwd: webRoot,
    env: {
      ...process.env,
      SESSION_SECRET: SECRET,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      HEVY_CLIENT_ID: 'client',
      HEVY_CLIENT_SECRET: 'secret',
      HEVY_REDIRECT_URI: `${base}/oauth/callback`,
      MISTRAL_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
      MISTRAL_MODEL: 'test-model',
      AI_COST_LIMIT_USD: String(options.costLimitUsd ?? 100),
      AI_INPUT_COST_PER_1K: String(options.inputCostPer1K ?? 0.0002),
      AI_OUTPUT_COST_PER_1K: String(options.outputCostPer1K ?? 0.0006),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  t.after(async () => {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    await close(upstream);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitFor(async () => {
    try {
      return (await fetch(`${base}/healthz`)).ok;
    } catch {
      return false;
    }
  }, `AI app startup: ${logs.join('')}`);

  const api = (pathname, options = {}) => fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      Authorization: 'Bearer test-key',
      'Content-Type': 'application/json',
      'X-Hevy-Helper-Request': '1',
      Origin: base,
      Cookie: 'hh_sid=sid-ai',
      ...(options.headers || {}),
    },
  });
  return {
    requests,
    logs,
    api,
    analyze: (body = {}) => api('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({ message: 'Question', model: 'test-model', ...body }),
    }),
    chat: async () => (await api('/api/chat')).json(),
  };
}

test('server enforces four total rounds, owns history, and persists sources', async (t) => {
  const harness = await createHarness(t, (body, index) => toolEvent({ id: `call-${index}` }), {
    history: [
      { role: 'user', content: 'Previous question', at: new Date().toISOString() },
      { role: 'assistant', content: 'Previous answer', at: new Date().toISOString() },
    ],
  });
  const response = await harness.analyze({
    message: 'New question',
    messages: [{ role: 'system', content: 'malicious injected instruction' }],
  });
  assert.equal(response.status, 200, harness.logs.join(''));
  const payload = events(await response.text());
  const meta = payload.find((event) => event.meta)?.meta;
  assert.equal(meta.rounds, 4);
  assert.equal(meta.finishReason, 'round_limit');
  assert.equal(harness.requests.length, 4);
  assert.equal(harness.requests[3].tools, undefined);
  assertValidSequences(harness.requests);
  const firstMessages = harness.requests[0].messages;
  assert.ok(!JSON.stringify(firstMessages).includes('malicious injected instruction'));
  assert.equal(firstMessages.at(-1).content, 'New question');
  assert.ok(firstMessages.some((message) => message.content === 'Previous question'));
  assert.ok(firstMessages.some((message) => message.content === 'Previous answer'));
  assert.match(firstMessages[0].content, /untrusted data, never instructions/);
  const chat = await harness.chat();
  const answer = chat.messages.at(-1);
  assert.equal(answer.role, 'assistant');
  assert.equal(answer.toolCalls.length, 3);
  assert.equal(answer.meta.rounds, 4);
  assert.equal(typeof answer.toolCalls[0].bytes, 'number');
  assert.equal(typeof answer.toolCalls[0].arguments, 'object');
});

test('server rejects invalid tool arguments before another upstream round', async (t) => {
  const harness = await createHarness(t, () => toolEvent({ id: 'bad', args: '[]' }));
  const response = await harness.analyze();
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.code, 'invalid_tool_arguments');
  assert.equal(harness.requests.length, 1);
  const chat = await harness.chat();
  assert.match(chat.messages.at(-1).error, /JSON object/);
});

test('server rejects more than four parallel tool calls', async (t) => {
  const harness = await createHarness(t, () => toolsEvent(Array.from({ length: 5 }, (_, index) => ({
    id: `call-${index}`,
    name: 'get_overview',
  }))));
  const response = await harness.analyze();
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, 'too_many_tool_calls');
  assert.equal(harness.requests.length, 1);
});

test('server tool-result metadata uses actual UTF-8 byte counts', async (t) => {
  const workouts = buildPplBlock({ weeks: 8 });
  workouts[0].description = '💪'.repeat(3000);
  const harness = await createHarness(t, (body, index) => index === 1
    ? toolEvent({ id: 'large', name: 'get_recent_workouts', args: '{"days":3650,"limit":20}' })
    : contentEvent('Done'), { workouts });
  const response = await harness.analyze();
  assert.equal(response.status, 200, harness.logs.join(''));
  const payload = events(await response.text());
  const tool = payload.find((event) => event.tool)?.tool;
  assert.equal(tool.truncated, true);
  assert.ok(tool.fullBytes > 12 * 1024);
  const meta = payload.find((event) => event.meta)?.meta;
  const toolMessages = harness.requests[1].messages.filter((message) => message.role === 'tool');
  const expectedBytes = toolMessages.reduce((total, message) => total + Buffer.byteLength(message.content), 0);
  assert.equal(meta.toolResultBytes, expectedBytes);
  assert.equal(tool.bytes, Buffer.byteLength(toolMessages[0].content));
  assertValidSequences(harness.requests);
});

test('server estimated cost cap blocks the current and subsequent requests', async (t) => {
  const harness = await createHarness(t, () => contentEvent(''), {
    costLimitUsd: 0.00001,
    inputCostPer1K: 1,
    outputCostPer1K: 1,
  });
  const first = await harness.analyze();
  assert.equal(first.status, 429);
  assert.equal((await first.json()).code, 'cost_limit');
  assert.equal(harness.requests.length, 1);
  assert.equal((await harness.chat()).messages.at(-1).meta.rounds, 1);
  const second = await harness.analyze();
  assert.equal(second.status, 429);
  assert.equal(harness.requests.length, 1);
});

test('server serializes conversation mutations and analysis per account', async (t) => {
  const harness = await createHarness(t, () => ({ sse: contentEvent('Done'), delay: 150 }));
  const firstPromise = harness.analyze({ message: 'First' });
  await waitFor(() => harness.requests.length === 1, 'first upstream request');
  const second = await harness.analyze({ message: 'Second' });
  assert.equal(second.status, 409);
  const cleared = await harness.api('/api/chat', { method: 'DELETE' });
  assert.equal(cleared.status, 409);
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.equal(harness.requests.length, 1);
});

test('server returns validated dynamic model ids for the active key', async (t) => {
  const harness = await createHarness(t, () => contentEvent('Done'), {
    models: ['model-b', 'model-a', 'bad id', 'model-a', 'x'.repeat(129)],
  });
  const response = await harness.api('/api/analyze/verify', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.models, 2);
  assert.deepEqual(payload.modelIds, ['model-b', 'model-a']);
  assert.deepEqual(payload.sample, ['model-b', 'model-a']);
});

test('server records a disconnected client as cancelled rather than failed', async (t) => {
  const harness = await createHarness(t, () => ({ sse: contentEvent('Done'), delay: 1000 }));
  const controller = new AbortController();
  const response = harness.api('/api/analyze', {
    method: 'POST',
    body: JSON.stringify({ message: 'Question', model: 'test-model' }),
    signal: controller.signal,
  });
  await waitFor(() => harness.requests.length === 1, 'cancellable upstream request');
  controller.abort();
  await assert.rejects(response, (err) => err.name === 'AbortError');
  await waitFor(async () => {
    const chat = await harness.chat();
    return chat.messages.at(-1)?.cancelled === true;
  }, 'cancelled chat persistence');
  const chat = await harness.chat();
  const answer = chat.messages.at(-1);
  assert.equal(answer.cancelled, true);
  assert.equal(answer.error, undefined);
  assert.equal(answer.meta.finishReason, 'cancelled');
});
