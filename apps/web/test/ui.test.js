import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const jsDir = path.join(webRoot, 'public', 'src', 'js');
const html = fs.readFileSync(path.join(webRoot, 'public', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(webRoot, 'public', 'src', 'css', 'styles.css'), 'utf8');
const modules = new Map(
  fs
    .readdirSync(jsDir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => [file, fs.readFileSync(path.join(jsDir, file), 'utf8')]),
);

const DYNAMIC_CLASS_PREFIXES = ['status-', 'quality-', 'rpe-', 'issue-', 'src-', 'sk-'];

function fakeNode(dataset, classes = []) {
  const applied = {};
  return {
    dataset,
    style: applied,
    applied,
    classList: { contains: (name) => classes.includes(name) },
  };
}

function fakeContainer(nodes) {
  return { querySelectorAll: () => nodes };
}

globalThis.localStorage = { getItem: () => null, setItem: () => {} };

test('applyBarWidths writes widths from data-pct without inline styles', async () => {
  const { applyBarWidths } = await import('../public/src/js/balance.js');
  const fill = fakeNode({ pct: '42.5' });
  const mark = fakeNode({ pct: '12' }, ['balance-mark']);
  const overflow = fakeNode({ pct: '140' });
  const bogus = fakeNode({ pct: 'n/a' });

  const count = applyBarWidths(fakeContainer([fill, mark, overflow, bogus]));

  assert.equal(count, 4);
  assert.equal(fill.applied.width, '42.5%');
  assert.equal(mark.applied.left, '12.0%');
  assert.equal(overflow.applied.width, '100.0%');
  assert.equal(bogus.applied.width, undefined);
});

test('applyBarWidths tolerates a missing container', async () => {
  const { applyBarWidths } = await import('../public/src/js/balance.js');
  assert.equal(applyBarWidths(null), 0);
  assert.equal(applyBarWidths({}), 0);
});

test('no frontend source uses inline style attributes or handlers blocked by the CSP', () => {
  const problems = [];
  for (const [file, source] of modules) {
    for (const match of source.matchAll(/\sstyle="/g)) problems.push(`${file}: inline style attribute`);
    for (const match of source.matchAll(/\son(?:click|load|error|change|input)="/g)) problems.push(`${file}: inline ${match[0].trim()}`);
  }
  for (const match of html.matchAll(/\sstyle="/g)) problems.push('index.html: inline style attribute');
  assert.deepEqual(problems, []);
  assert.ok(!/<style[\s>]/.test(html), 'index.html should not carry inline style blocks');
});

test('the stylesheet parses and every class selector is emitted by the frontend', () => {
  assert.equal(css.split('{').length, css.split('}').length, 'unbalanced braces in styles.css');
  assert.ok(!/@media[^{]*\{\s*\}/.test(css), 'empty media query left behind');

  const blob = `${[...modules.values()].join('\n')}\n${html}`;
  const selectorText = css.replace(/\{[^{}]*\}/g, '');
  const classes = new Set([...selectorText.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1]));
  const dead = [...classes].filter((name) => {
    if (DYNAMIC_CLASS_PREFIXES.some((prefix) => name.startsWith(prefix))) return false;
    return !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(blob);
  });
  assert.deepEqual(dead, []);
});

test('chips and grids keep labels readable instead of breaking words mid-token', () => {
  const valueRule = css.match(/\.measure-chip \.m-value \{[^}]*\}/);
  assert.ok(valueRule, 'missing .measure-chip .m-value rule');
  assert.ok(!/overflow-wrap:\s*anywhere/.test(valueRule[0]), 'chip values must not break mid-number');
  assert.ok(/overflow-wrap:\s*break-word/.test(valueRule[0]));

  const grid = css.match(/\.measure-grid \{[^}]*\}/);
  assert.ok(grid, 'missing .measure-grid rule');
  assert.ok(/minmax\(min\(100%/.test(grid[0]), 'grid tracks must be able to shrink below their minimum');

  const label = css.match(/\.measure-chip \.m-label \{[^}]*\}/);
  assert.ok(/line-clamp:\s*2/.test(label[0]), 'labels may wrap to two lines');

  const controls = css.match(/\.ex-controls \{[^}]*\}/);
  assert.ok(/flex-wrap:\s*wrap/.test(controls[0]), 'exercise controls must wrap on narrow viewports');

  assert.ok(/\.weekday-strip \{[^}]*\}/.test(css), 'missing weekday strip layout');
  assert.ok(/\.balance-head,?\s*\.records-head|\.records-head/.test(css), 'missing table header styling');
  assert.ok(/\.table-scroll \.set-table/.test(css), 'tables need a scroll fallback');
});

test('consistency card renders the weekday strip next to the weekly chart', () => {
  assert.ok(html.includes('id="weekday-strip"'));
  assert.ok(html.includes('class="weekday-strip"'));
  const card = html.slice(html.indexOf('Weekly consistency'), html.indexOf('id="weekday-strip"'));
  assert.ok(card.includes('id="weeks-chart"'));
});
