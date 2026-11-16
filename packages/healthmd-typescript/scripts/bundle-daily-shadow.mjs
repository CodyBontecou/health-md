import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// The pinned compiler emits actual CommonJS exports, including multiple declarations and
// live property references. Static closures replace its loader: no eval/import/Metro/Node
// or ambient native capability is shipped. Build scratch is owned and always removed.
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'healthmd-shadow-bundle-'));
try {
  cpSync(join(packageRoot, 'src'), join(scratch, 'src'), { recursive: true });
  writeFileSync(join(scratch, 'package.json'), '{"type":"commonjs"}\n');
  const config = JSON.parse(readFileSync(join(packageRoot, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.declaration = false;
  writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify(config));
  const built = spawnSync(join(packageRoot, 'node_modules/.bin/tsc'), ['-p', join(scratch, 'tsconfig.json')], { encoding: 'utf8' });
  if (built.status !== 0 || built.error) throw Error('Daily shadow CommonJS compilation failed\n' + built.stdout + built.stderr);
  const root = join(scratch, 'dist');
  const modules = new Map(); const active = new Set();
  function visit(id) {
    if (modules.has(id)) return;
    if (active.has(id)) throw Error('Daily shadow bundle module cycle');
    active.add(id);
    const path = resolve(root, id);
    if (!path.startsWith(root + sep) || !id.endsWith('.js')) throw Error('Daily shadow module outside package');
    const source = readFileSync(path, 'utf8');
    const dependencies = new Map();
    // All requires here are emitted by the pinned compiler from statically checked TS.
    for (const match of source.matchAll(/\brequire\("([^"\n]+)"\)/g)) {
      if (!match[1].startsWith('.')) throw Error('Daily shadow external runtime dependency');
      const target = relative(root, resolve(path, '..', match[1])).split(sep).join('/');
      dependencies.set(match[1], target); visit(target);
    }
    if (/\bimport\s*\(|\bimport\.meta/.test(source)) throw Error('Daily shadow dynamic runtime dependency');
    const imports = [...dependencies].map(([name, target]) => `case ${JSON.stringify(name)}: return modules[${JSON.stringify(target)}];`).join('\n');
    active.delete(id);
    modules.set(id, `modules[${JSON.stringify(id)}] = (() => {\nconst exports = Object.create(null);\n` +
      `function require(name) { switch (name) {\n${imports}\ndefault: throw new Error("host_unavailable");\n} }\n` +
      source + '\nreturn Object.freeze(exports);\n})();\n');
  }
  visit('operations/android-frozen-daily-shadow.js');
  visit('operations/daily-shadow-control.js');
  writeFileSync(join(packageRoot, 'dist/daily-shadow-host.js'),
    'globalThis.HealthMdDailyShadowHost = (() => {\n"use strict";\nconst modules = Object.create(null);\n' +
    [...modules.values()].join('') +
    '\nreturn Object.freeze({create: modules["operations/android-frozen-daily-shadow.js"].createAndroidFrozenDailyShadowSession, createControl: modules["operations/daily-shadow-control.js"].createDailyShadowControl});\n})();\n');
} finally { rmSync(scratch, { recursive: true, force: true }); }
