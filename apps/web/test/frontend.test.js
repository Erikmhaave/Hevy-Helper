import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const jsDir = path.join(webRoot, 'public', 'src', 'js');
const html = fs.readFileSync(path.join(webRoot, 'public', 'index.html'), 'utf8');
const modules = new Map(
  fs
    .readdirSync(jsDir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => [file, fs.readFileSync(path.join(jsDir, file), 'utf8')]),
);

function exportedNames(source) {
  const names = new Set();
  for (const match of source.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g)) names.add(match[1]);
  for (const match of source.matchAll(/export\s+(?:const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) names.add(match[1]);
  for (const match of source.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name.trim());
    }
  }
  return names;
}

test('index.html loads the module entry point once', () => {
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(scripts, ['/src/js/main.js']);
  assert.ok(html.includes('type="module"'));
});

test('every named import resolves to an export in the target module', () => {
  const problems = [];
  for (const [file, source] of modules) {
    for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*'\.\/([^']+)'/g)) {
      const target = modules.get(match[2]);
      if (!target) {
        problems.push(`${file}: missing module ${match[2]}`);
        continue;
      }
      const names = exportedNames(target);
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (!name) continue;
        if (!names.has(name)) problems.push(`${file}: ${name} not exported by ${match[2]}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('no module imports a name it never uses', () => {
  const problems = [];
  for (const [file, source] of modules) {
    const body = source.replace(/^import[^;]+;\s*$/gm, '');
    for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop().trim();
        if (!name) continue;
        if (!new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(body)) {
          problems.push(`${file}: ${name} imported from ${match[2]} but unused`);
        }
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('every element id used by the frontend exists in index.html', () => {
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
  const missing = [];
  for (const [file, source] of modules) {
    for (const match of source.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)) {
      if (!ids.has(match[1])) missing.push(`${file}: #${match[1]}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('page sections and nav items stay in sync with the router', () => {
  const router = modules.get('main.js');
  const pageList = router.match(/const PAGES = \[([^\]]+)\]/)[1].split(',').map((entry) => entry.trim().replace(/'/g, ''));
  const navPages = [...html.matchAll(/data-page="([^"]+)"/g)].map((match) => match[1]);
  const sections = [...html.matchAll(/<section class="page[^"]*" id="page-([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(navPages)].sort(), [...pageList].sort());
  assert.deepEqual(sections.sort(), [...pageList].sort());
});

test('static assets referenced by the html exist on disk', () => {
  for (const match of html.matchAll(/(?:href|src)="(\/[^"]+)"/g)) {
    const asset = match[1];
    if (asset.startsWith('/api/') || asset.startsWith('/auth/') || asset.startsWith('/oauth/')) continue;
    const filePath = path.join(webRoot, 'public', asset);
    assert.ok(fs.existsSync(filePath), `missing static asset ${asset}`);
  }
});

test('no frontend module reaches for a removed single-file bundle', () => {
  for (const [file, source] of modules) {
    assert.ok(!/src\/js\/app\.js/.test(source), `${file} still references app.js`);
  }
  assert.ok(!fs.existsSync(path.join(jsDir, 'app.js')), 'app.js should be gone');
});
