import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const rustupCargo = resolve(homedir(), '.cargo/bin/cargo');
const cargo = existsSync(rustupCargo) ? rustupCargo : 'cargo';

for (const [crate, flags] of [['m-charts-wasm', ''], ['m-charts-kernels', '-Ctarget-feature=+simd128']] as const) {
  const manifest = resolve(root, 'packages', crate, 'Cargo.toml');
  execFileSync(cargo, ['fmt', '--manifest-path', manifest, '--check'], {
    cwd: root,
    stdio: 'inherit',
  });
  execFileSync(cargo, [
    'clippy',
    '--manifest-path',
    manifest,
    '--target',
    'wasm32-unknown-unknown',
    '--release',
    '--',
    '-D',
    'warnings',
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, flags].filter(Boolean).join(' ') } });
}
