import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const directory = 'apps/demo/dist';
const limit = 20_000_000;
let bytes = 0;
for (const file of await readdir(directory, { recursive: true, withFileTypes: true })) {
  if (file.isFile()) bytes += (await stat(join(file.parentPath, file.name))).size;
}
console.log(`Static demo output: ${bytes} bytes (limit ${limit})`);
if (bytes > limit) throw new Error('Demo exceeds 20 MB. Check for bundled datasets.');
