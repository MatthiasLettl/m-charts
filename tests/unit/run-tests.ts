import { execFileSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const testFiles = (await readdir(testDir))
  .filter((file) => file.endsWith('.test.ts'))
  .sort();

for (const testFile of testFiles) {
  const path = join(testDir, testFile);
  // Keep the 16 ms first-hover budget independent of garbage collection
  // from the TypeScript compiler programs loaded by the API checks.
  if (testFile === 'scatterFastHoverLookup.test.ts') {
    execFileSync(process.execPath, ['--import', 'tsx', path], { stdio: 'inherit' });
  } else {
    await import(pathToFileURL(path).href);
  }
}

console.log(`Ran ${testFiles.length} unit test files.`);
