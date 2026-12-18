import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ownFile = fileURLToPath(import.meta.url);
const files = ['server.js'];
for (const directory of ['lib', 'public/src/js', 'scripts']) {
  for (const entry of fs.readdirSync(path.join(webRoot, directory), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.js')) files.push(path.join(directory, entry.name));
  }
}

const rules = [
  { pattern: /\bdebugger\b/, message: 'debugger statements are not allowed' },
  { pattern: /\beval\s*\(/, message: 'eval is not allowed' },
  { pattern: /\bnew\s+Function\s*\(/, message: 'dynamic Function construction is not allowed' },
  { pattern: /\bdocument\.write\s*\(/, message: 'document.write is not allowed' },
  { pattern: /^(?:<{7}|={7}|>{7})/m, message: 'merge conflict marker found' },
];
const failures = [];
for (const relative of files) {
  const absolute = path.join(webRoot, relative);
  if (absolute === ownFile) continue;
  const source = fs.readFileSync(absolute, 'utf8');
  const activeRules = relative.startsWith('public/')
    ? [...rules, { pattern: /\bconsole\.log\s*\(/, message: 'frontend console.log is not allowed' }, { pattern: /\bprocess\.env\b/, message: 'frontend code cannot read process.env' }]
    : rules;
  for (const rule of activeRules) {
    if (rule.pattern.test(source)) failures.push(`${relative}: ${rule.message}`);
  }
}

const manifest = JSON.parse(fs.readFileSync(path.join(webRoot, 'package.json'), 'utf8'));
if (Object.keys(manifest.dependencies ?? {}).length > 0) failures.push('package.json: runtime dependencies are not allowed');

if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log(`Policy lint passed for ${files.length - 1} modules; runtime dependencies: 0.`);
}
