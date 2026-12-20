// Declarations that use WebGPU types load them through the version-conditional
// ./webgpu-types export: @webgpu/types on TypeScript 5, nothing on 6 and later.
// Added after tsc so copied source stays free of package self-references.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const reference = '/// <reference types="@matthiaslettl/m-charts/webgpu-types" />\n';
let count = 0;
for (const entry of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.d.ts')) continue;
  const path = join(entry.parentPath ?? entry.path, entry.name);
  const source = await readFile(path, 'utf8');
  if (!/\bGPU[A-Z]\w*/u.test(source)) continue;
  if (!source.startsWith(reference)) await writeFile(path, reference + source);
  count += 1;
}
console.log(`webgpu-types: referenced from ${count} declaration files`);
