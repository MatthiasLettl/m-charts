import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
/** `--shard=2/4` runs the second of four parts, so that several processes can share the work. */
const [part = 1, partCount = 1] = process.argv.find((arg) => arg.startsWith('--shard='))?.slice(8).split('/').map(Number) ?? [];
const testFiles = (await readdir(testDir))
  .filter((file) => file.endsWith('.test.ts'))
  .sort()
  .filter((_, index) => index % partCount === part - 1);

const globals = new Set(Reflect.ownKeys(globalThis));
for (const testFile of testFiles) {
  const path = join(testDir, testFile);
  // Keep the 16 ms first-hover budget independent of garbage collection
  // from the TypeScript compiler programs loaded by the API checks. The other
  // one looks at what happens when a page loads the library.
  if (testFile === 'scatterFastHoverLookup.test.ts' || testFile === 'importMemory.test.ts') {
    execFileSync(process.execPath, ['--import', 'tsx', path], { stdio: 'inherit' });
  } else {
    await import(pathToFileURL(path).href);
    // Some tests leave parts of a page behind that have only what they need.
    for (const key of Reflect.ownKeys(globalThis)) if (!globals.has(key)) Reflect.deleteProperty(globalThis, key);
  }
}

console.log(`Ran ${testFiles.length} unit test files.`);
