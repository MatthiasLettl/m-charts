import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const check = process.argv.includes('--check');
const rustupCargo = resolve(homedir(), '.cargo/bin/cargo');
// Dependency panic locations include the local Cargo registry path in the WASM.
const cargoHome = process.env.CARGO_HOME || resolve(homedir(), '.cargo');
const registry = resolve(cargoHome, 'registry', 'src');
// Cargo runs from the workspace root, outside the crate's .cargo config.
// Explicit environment flags take precedence over Cargo config files.
const rustFlags = process.env.CARGO_ENCODED_RUSTFLAGS ??
  process.env.RUSTFLAGS?.trim().split(/\s+/u).join('\x1f');
const encodedFlags = [rustFlags, `--remap-path-prefix=${registry}=/cargo/registry/src`]
  .filter(Boolean).join('\x1f');

interface Binary {
  readonly crate: string;
  readonly features: string;
  readonly output: string;
  toSource(base64: string, hash: string): string;
}

const toLines = (base64: string) => (base64.match(/.{1,100}/gu) ?? []).map((chunk) => `  '${chunk}',`).join('\n');

const binaries: readonly Binary[] = [
  {
    crate: 'm-charts-wasm',
    features: '',
    output: 'aggregationWasmBinary.ts',
    toSource: (base64, hash) => `// Generated shared aggregation binary. Run pnpm build:aggregation-wasm; do not edit.\n` +
      `export const M_CHARTS_AGGREGATION_WASM_SHA256 = '${hash}';\n` +
      `export const M_CHARTS_AGGREGATION_WASM_BASE64 = [\n` +
      toLines(base64) +
      `\n].join('');\n` +
      `// Compatibility names retained for the existing scatter WebGPU backend.\n` +
      `export const FAST_SCATTER_AGGREGATION_WASM_SHA256 = M_CHARTS_AGGREGATION_WASM_SHA256;\n` +
      `export const FAST_SCATTER_AGGREGATION_WASM_BASE64 = M_CHARTS_AGGREGATION_WASM_BASE64;\n`,
  },
  {
    // Its own binary, as a browser without SIMD refuses all of it.
    crate: 'm-charts-kernels',
    features: '-Ctarget-feature=+simd128',
    output: 'rowKernelsBinary.ts',
    toSource: (base64) => `// Generated from packages/m-charts-kernels. Run pnpm build:aggregation-wasm; do not edit.\n` +
      `export const ROW_KERNELS_WASM_BASE64 = [\n${toLines(base64)}\n].join('');\n`,
  },
];

for (const { crate, features, output, toSource } of binaries) {
  execFileSync(existsSync(rustupCargo) ? rustupCargo : 'cargo', [
    'build',
    '--manifest-path',
    resolve(root, 'packages', crate, 'Cargo.toml'),
    '--target',
    'wasm32-unknown-unknown',
    '--release',
  ], {
    cwd: root, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: [encodedFlags, features].filter(Boolean).join('\x1f') },
  });
  const binary = readFileSync(resolve(
    root, 'packages', crate, 'target/wasm32-unknown-unknown/release', `${crate.replaceAll('-', '_')}.wasm`,
  ));
  const hash = createHash('sha256').update(binary).digest('hex');
  const source = toSource(binary.toString('base64'), hash);
  const outputPath = resolve(root, 'packages/m-charts/src/plot-engine/core', output);
  if (check) {
    if (readFileSync(outputPath, 'utf8') !== source) {
      throw new Error(`${output} is stale. Run pnpm build:aggregation-wasm.`);
    }
    console.log(`${crate}: verified ${binary.length} bytes (${hash})`);
  } else {
    writeFileSync(outputPath, source);
    console.log(`${crate}: wrote ${binary.length} bytes (${hash})`);
  }
}
