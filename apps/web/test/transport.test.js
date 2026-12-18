import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createHttpTransport } from '../lib/http-transport.js';
import { createStaticTransport } from '../lib/static-transport.js';

test('HTTP and static transports preserve compression, validation, and file boundaries', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-transport-'));
  const publicDir = path.join(tempDir, 'public');
  fs.mkdirSync(publicDir);
  fs.writeFileSync(path.join(publicDir, 'asset.js'), 'const value = "asset";\n'.repeat(100));
  fs.writeFileSync(path.join(tempDir, 'secret.txt'), 'not public');
  const securityHeaders = { 'X-Content-Type-Options': 'nosniff' };
  const { sendJson, readBody } = createHttpTransport(securityHeaders);
  const serveStatic = createStaticTransport(publicDir, securityHeaders);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    try {
      if (url.pathname === '/json') {
        sendJson(res, 200, { value: 'x'.repeat(2048) });
        return;
      }
      if (url.pathname === '/body') {
        const body = await readBody(req, 32);
        sendJson(res, 200, body);
        return;
      }
      if (url.pathname === '/traversal') {
        await serveStatic(req, res, '/../secret.txt', true);
        return;
      }
      await serveStatic(req, res, url.pathname, true);
    } catch (err) {
      sendJson(res, err.statusCode ?? 500, { error: err.message });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await once(server, 'close');
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  await t.test('JSON responses use gzip and retain security headers', async () => {
    const response = await fetch(`${base}/json`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await response.json()).value.length, 2048);
  });

  await t.test('body parsing rejects malformed and oversized JSON', async () => {
    const valid = await fetch(`${base}/body`, { method: 'POST', body: '{"ok":true}' });
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { ok: true });
    const malformed = await fetch(`${base}/body`, { method: 'POST', body: '[]' });
    assert.equal(malformed.status, 400);
    const oversized = await fetch(`${base}/body`, { method: 'POST', body: '{"value":"this body is much too large"}' });
    assert.equal(oversized.status, 413);
  });

  await t.test('static files support gzip and ETag revalidation', async () => {
    const first = await fetch(`${base}/asset.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-encoding'), 'gzip');
    assert.match(await first.text(), /const value = "asset"/);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const revalidated = await fetch(`${base}/asset.js`, { headers: { 'If-None-Match': `W/${etag}` } });
    assert.equal(revalidated.status, 304);
    assert.equal(revalidated.headers.get('etag'), etag);
  });

  await t.test('static resolution refuses paths outside the public root', async () => {
    const response = await fetch(`${base}/traversal`);
    assert.equal(response.status, 403);
    assert.equal(await response.text(), 'Forbidden');
  });
});
