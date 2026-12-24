import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve('packages/m-charts/src');

/** The chart folders that a folder may use besides itself. */
const allowed: Record<string, readonly string[]> = {
  'xy-plot': [],
  'm-scatter': ['xy-plot'],
  'm-line': ['xy-plot'],
  'm-line-webgpu': ['m-line', 'xy-plot'],
  'm-map': ['xy-plot'],
  'm-map-webgpu': ['m-map', 'xy-plot'],
  'm-table': ['xy-plot'],
};

for (const [folder, charts] of Object.entries(allowed)) {
  for (const file of readdirSync(resolve(src, folder), { encoding: 'utf8', recursive: true })) {
    if (!file.endsWith('.ts')) continue;
    const code = readFileSync(resolve(src, folder, file), 'utf8');
    for (const [, path] of code.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      assert.ok(path!.startsWith('.'), `${folder}/${file} must not import the package ${path}.`);
      const target = resolve(src, folder, file, '..', path!).slice(src.length + 1).split('/')[0]!;
      if (!target.startsWith('m-') && target !== 'xy-plot') continue;
      assert.ok(target === folder || charts.includes(target), `${folder}/${file} must not import ${target}.`);
    }
    assert.doesNotMatch(code, /import\.meta\.env|process\.env/u, `${folder}/${file} must not read environment setup.`);
  }
}

console.log('X/Y plot boundary tests passed');
