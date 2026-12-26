import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

/** Builds the CSV reader of the demo. With `--check` it only tells whether the committed binary is up to date. */
const root = resolve(import.meta.dirname, '..');
const crate = resolve(root, 'apps/demo/csv-wasm');
const output = resolve(root, 'apps/demo/src/data/csvWasmBinary.ts');
const rustupCargo = resolve(homedir(), '.cargo/bin/cargo');
execFileSync(existsSync(rustupCargo) ? rustupCargo : 'cargo', ['build', '--target', 'wasm32-unknown-unknown', '--release'], {
  cwd: crate, env: { ...process.env, CARGO_TARGET_DIR: resolve(crate, 'target') }, stdio: 'inherit',
});
const binary = readFileSync(resolve(crate, 'target/wasm32-unknown-unknown/release/m_charts_demo_csv_wasm.wasm'));
const lines = binary.toString('base64').match(/.{1,120}/gu) ?? [];
const source = `// Generated from apps/demo/csv-wasm. Run pnpm build:csv-wasm; do not edit.\nexport const CSV_WASM = [\n${
  lines.map((line) => `  '${line}',`).join('\n')}\n].join('');\n`;
if (!process.argv.includes('--check')) writeFileSync(output, source);
else if (readFileSync(output, 'utf8') !== source) throw new Error('The CSV reader is stale. Run pnpm build:csv-wasm.');
console.log(`csv-wasm: ${binary.length} bytes`);
