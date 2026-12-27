import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Only small tables may exist before an application creates a chart. */
const MAX_BYTES = 65_536;
const sizes: string[] = [];
const watch = (name: 'ArrayBuffer' | 'Float32Array' | 'Float64Array' | 'Int32Array' | 'SharedArrayBuffer' | 'Uint8Array' | 'Uint16Array' | 'Uint32Array') => {
  const target = globalThis[name];
  const unit = 'BYTES_PER_ELEMENT' in target ? target.BYTES_PER_ELEMENT : 1;
  Object.assign(globalThis, { [name]: new Proxy(target, {
    construct(own, values: unknown[], newTarget) {
      if (typeof values[0] === 'number' && values[0] * unit > MAX_BYTES) sizes.push(new Error(`${name} of ${values[0] * unit} bytes`).stack!);
      return Reflect.construct(own, values, newTarget) as object;
    },
  }) });
  return () => { Object.assign(globalThis, { [name]: target }); };
};
const restore = (['ArrayBuffer', 'Float32Array', 'Float64Array', 'Int32Array', 'SharedArrayBuffer', 'Uint8Array', 'Uint16Array', 'Uint32Array'] as const).map(watch);
const source = new URL('../../packages/m-charts/src/', import.meta.url);
const entries = globSync('**/index.ts', { cwd: fileURLToPath(source) });
assert.ok(entries.length > 10);
for (const entry of entries) await import(new URL(entry, source).href);
for (const back of restore) back();
assert.deepEqual(sizes, [], 'Importing the library reserves memory.');

console.log('import memory tests passed');
