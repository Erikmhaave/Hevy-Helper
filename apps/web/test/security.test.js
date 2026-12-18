import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hevy-security-'));
process.env.DATA_DIR = dataDir;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { renderMarkdown } = await import('../public/src/js/markdown.js');
const { isAllowedProfileImage, requestHeaders } = await import('../public/src/js/core.js');
const { csvEscape } = await import('../lib/util.js');
const { SecureFileStore, JsonCache } = await import('../lib/store.js');

const SECRET = '0123456789abcdef0123456789abcdef';
const OTHER_SECRET = 'fedcba9876543210fedcba9876543210';

test('markdown escapes raw HTML and unsafe links while preserving safe formatting', () => {
  const html = renderMarkdown([
    '<img src="https://attacker.invalid/x" onerror="alert(1)">',
    '[<b>label</b>](https://example.com/?a=1&b=2)',
    '[bad](javascript:alert(1))',
    '**safe** and `code`',
  ].join('\n'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('&lt;b&gt;label&lt;/b&gt;'));
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=2"'));
  assert.ok(html.includes('href="#"'));
  assert.ok(html.includes('<strong>safe</strong>'));
  assert.ok(html.includes('<code>code</code>'));
});

test('CSV escapes spreadsheet formulas without changing numeric negatives', () => {
  assert.equal(csvEscape('=1+1'), "'=1+1");
  assert.equal(csvEscape('  @command'), "'  @command");
  assert.equal(csvEscape('-2+3'), "'-2+3");
  assert.equal(csvEscape(-5), '-5');
  assert.equal(csvEscape('a\rb'), '"a\rb"');
});

test('encrypted stores round-trip and refuse wrong keys or plaintext downgrade', (t) => {
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new SecureFileStore('sessions.enc', SECRET);
  store.set('user', { token: 'sensitive-value' });
  const raw = fs.readFileSync(path.join(dataDir, 'sessions.enc'), 'utf8');
  assert.ok(!raw.includes('sensitive-value'));
  assert.equal(new SecureFileStore('sessions.enc', SECRET).get('user').token, 'sensitive-value');
  assert.throws(() => new SecureFileStore('sessions.enc', OTHER_SECRET), /Could not decrypt store/);

  fs.writeFileSync(path.join(dataDir, 'cache.json'), JSON.stringify({ user: { workouts: [] } }));
  assert.throws(() => new JsonCache('cache.json', SECRET), /refusing to use plaintext or discard data/);
  assert.deepEqual(new SecureFileStore('missing.enc', SECRET).keys(), []);
});

test('profile images and request headers enforce their trust boundaries', () => {
  assert.equal(isAllowedProfileImage('https://d2l9nsnmtah87f.cloudfront.net/avatar.jpg'), true);
  assert.equal(isAllowedProfileImage('https://attacker.invalid/avatar.jpg'), false);
  assert.equal(isAllowedProfileImage('javascript:alert(1)'), false);
  assert.deepEqual(requestHeaders({ Authorization: 'Bearer x' }), {
    'Content-Type': 'application/json',
    'X-Hevy-Helper-Request': '1',
    Authorization: 'Bearer x',
  });
});

test('container runs as an unprivileged user', () => {
  const dockerfile = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../deploy/docker/Dockerfile.web'), 'utf8');
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^HEALTHCHECK /m);
});
