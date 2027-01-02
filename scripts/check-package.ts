// Packs the library and installs the tarball into a throwaway consumer without
// React. Checks what an npm user gets: the published files, runtime and type
// resolution of every entry on TypeScript 5, 6 and 7, the examples of the docs,
// React-free bundles and the plot bundle budgets.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import ts from 'typescript';
import { MOVED_PACKAGE_FILES, PACKAGE_FILES, SLUGS } from '../apps/docs/pages.ts';
import { createCodeFiles, LIBRARY_ENTRY, readExampleFiles, readExportedNames } from '../apps/docs/scripts/code.ts';
import { readPage } from '../apps/docs/scripts/pages.ts';

const root = resolve(import.meta.dirname, '..');
const packageDir = join(root, 'packages/m-charts');
const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
const name: string = manifest.name;
const skipped = new Set(['./package.json', './webgpu-types', './client-data-view/worker']);
const entries = Object.keys(manifest.exports).filter((key) => !skipped.has(key));
// TypeScript 6 and later declare WebGPU in lib.dom; 5 needs @webgpu/types.
const compilers = { '5': 'typescript@5', '6': '', '7': 'typescript@7' };
const specifier = (key: string) => name + key.slice(1);

// gzip budgets in KiB for the documented root imports, with about 3% headroom.
// Each chart is measured with its default bindings and axes, as documented.
const chart = (kind: string) =>
  `create${kind}Plot, createDefault${kind}Bindings, createDefault${kind}Axes`;
// Maps and tables have no axes.
const map = 'createMapPlot, createDefaultMapBindings, createDefaultMapOverlays, createMapLibreBasemap';
const table = 'createTablePlot, createDefaultTableBindings';
const budgets: Record<string, [string, number]> = {
  scatter: [`export { ${chart('Scatter')} } from '${name}';`, 275],
  line: [`export { ${chart('Line')} } from '${name}';`, 183],
  map: [`export { ${map} } from '${name}';`, 231],
  table: [`export { ${table} } from '${name}';`, 144],
  histogram: [`export { ${chart('Histogram')} } from '${name}';`, 169],
  parallel: [`export { ${chart('Parallel')} } from '${name}';`, 193],
  'all plots': [`export { ${['Scatter', 'Line', 'Histogram', 'Parallel'].map(chart).join(', ')}, ${map}, ${table} } from '${name}';`, 644],
  everything: [`export * from '${name}';`, 780],
};

const run = (command: string, args: string[], cwd: string) => {
  try {
    return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (error) {
    process.stderr.write((error as { stdout?: string }).stdout ?? '');
    throw error;
  }
};

// The npm README repeats the user-facing sections of the root README. Blocks
// between `<!-- shared:name -->` and `<!-- /shared:name -->` must match exactly.
const readText = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sharedBlocks = (file: string) => {
  const text = readText(file);
  const blocks = new Map<string, string>();
  for (const match of text.matchAll(/<!-- shared:([\w-]+) -->\n([\s\S]*?)\n<!-- \/shared:\1 -->/g)) {
    blocks.set(match[1]!, match[2]!);
  }
  const opened = text.match(/<!-- shared:/g)?.length ?? 0;
  const closed = text.match(/<!-- \/shared:/g)?.length ?? 0;
  if (opened !== blocks.size || closed !== blocks.size) throw new Error(`${file} has unbalanced shared-section markers.`);
  return blocks;
};
const rootReadme = sharedBlocks(join(root, 'README.md'));
const packageReadme = sharedBlocks(join(packageDir, 'README.md'));
const sharedNames = [...new Set([...rootReadme.keys(), ...packageReadme.keys()])];
const drifted = sharedNames.filter((key) => rootReadme.get(key) !== packageReadme.get(key));
if (!sharedNames.length || drifted.length) {
  throw new Error(`README.md and packages/m-charts/README.md differ in shared sections: ${
    drifted.join(', ') || 'none found'}. Edit README.md and copy each block into the package README.`);
}
console.log(`READMEs: ${sharedNames.length} shared sections match`);
// `pnpm docs:check` compares the code of the documentation with the source. This
// repeats it with the package, without the blocks that need other packages.
const exported = readExportedNames(ts.createProgram([LIBRARY_ENTRY], {
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true,
  target: ts.ScriptTarget.ES2022,
}));
const docExamples = [
  ...[...readText(join(packageDir, 'README.md')).matchAll(/```ts[ \t]*\n([\s\S]*?)```/g)]
    .map((match, index) => ({ code: `${match[1]!}\nexport {};\n`, name: `readme-${index + 1}.ts` })),
  ...createCodeFiles(SLUGS.map((slug) => readPage('en', slug)), exported),
  ...readExampleFiles(),
].filter(({ code }) => !/from '(?:maplibre-gl|react)'/u.test(code));

const work = mkdtempSync(join(tmpdir(), 'm-charts-package-'));
try {
  run('pnpm', ['pack', '--pack-destination', work], packageDir);
  const tarball = join(work, readdirSync(work).find((file) => file.endsWith('.tgz'))!);
  const files = run('tar', ['-tzf', tarball], work).trim().split('\n');
  for (const required of ['package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'dist/plots/index.js',
    'llms.md', ...Object.keys(PACKAGE_FILES), ...Object.keys(MOVED_PACKAGE_FILES)].map((file) => `package/${file}`)) {
    if (!files.includes(required)) throw new Error(`Tarball is missing ${required}.`);
  }
  const targets = (value: unknown): string[] => typeof value === 'string' ? [value]
    : Object.values(value as Record<string, unknown>).flatMap(targets);
  const missing = targets(manifest.exports).map((target) => 'package/' + target.slice(2))
    .filter((target) => !files.includes(target));
  if (missing.length) throw new Error(`Tarball is missing export targets: ${missing.join(', ')}`);
  const unexpected = files.filter((file) => file.endsWith('.map') || file.startsWith('package/src/')
    || file.includes('/testing/'));
  if (unexpected.length) throw new Error(`Tarball contains source files, maps or test helpers: ${unexpected.slice(0, 5).join(', ')}`);
  console.log(`Tarball: ${files.length} files, ${(readFileSync(tarball).length / 1024).toFixed(0)} KiB`);

  const consumer = join(work, 'consumer');
  run('mkdir', [consumer], work);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
  const extraCompilers = Object.entries(compilers).filter(([, spec]) => spec)
    .map(([major, spec]) => `typescript${major}@npm:${spec}`);
  run('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error', tarball,
    ...extraCompilers], consumer);
  if (existsSync(join(consumer, 'node_modules/react'))) throw new Error('Installing the package pulled in React.');

  // Runtime: every entry resolves through the exports map and evaluates.
  writeFileSync(join(consumer, 'runtime.mjs'),
    entries.map((key) => `await import('${specifier(key)}');`).join('\n'));
  run(process.execPath, ['runtime.mjs'], consumer);
  console.log(`Runtime imports: ${entries.length} entries`);

  // Types: strict consumer without skipLibCheck, ambient types or React.
  const exampleFiles = docExamples.map((example) => {
    mkdirSync(dirname(join(consumer, example.name)), { recursive: true });
    writeFileSync(join(consumer, example.name), example.code);
    return example.name;
  });
  writeFileSync(join(consumer, 'types.ts'), [
    ...entries.map((key, index) => `import * as entry${index} from '${specifier(key)}';`),
    `import type { PlotRenderer } from '${name}/plots';`,
    `export const renderer: PlotRenderer = 'auto';`,
    `export const entries = [${entries.map((_, index) => `entry${index}`).join(', ')}];`,
  ].join('\n'));
  for (const [major, spec] of Object.entries(compilers)) {
    const tsc = spec ? join(consumer, `node_modules/typescript${major}/bin/tsc`) : join(root, 'node_modules/.bin/tsc');
    const version = run(spec ? process.execPath : tsc, spec ? [tsc, '-v'] : ['-v'], consumer).trim();
    if (!version.includes(` ${major}.`)) throw new Error(`Expected TypeScript ${major}, got ${version}.`);
    for (const [module, moduleResolution] of [['ESNext', 'Bundler'], ['NodeNext', 'NodeNext']]) {
      writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          strict: true, skipLibCheck: false, noEmit: true, allowImportingTsExtensions: true, types: [], target: 'ES2022',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'], module, moduleResolution,
        },
        files: ['types.ts', ...exampleFiles],
      }));
      run(spec ? process.execPath : tsc, spec ? [tsc, '-p', 'tsconfig.json'] : ['-p', 'tsconfig.json'], consumer);
    }
    console.log(`Types: ${version}, Bundler and NodeNext, without skipLibCheck, ${exampleFiles.length} examples`);
  }

  // Bundles: no entry may need React, and the plot imports stay in budget.
  const bundle = async (contents: string) => {
    const result = await build({
      stdin: { contents, resolveDir: consumer, loader: 'js' }, absWorkingDir: consumer,
      bundle: true, minify: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    });
    return gzipSync(result.outputFiles[0]!.contents).length / 1024;
  };
  const bundled = [...entries, './client-data-view/worker'];
  for (const key of bundled) await bundle(`export * from '${specifier(key)}';`);
  console.log(`Bundles: ${bundled.length} entries bundle without React`);
  const failures: string[] = [];
  for (const [label, [contents, budget]] of Object.entries(budgets)) {
    const size = await bundle(contents);
    console.log(`Size: ${label} ${size.toFixed(1)} KiB gzip (budget ${budget} KiB)`);
    if (size > budget) failures.push(`${label} ${size.toFixed(1)} KiB > ${budget} KiB`);
  }
  if (failures.length) throw new Error(`Bundle budget exceeded: ${failures.join('; ')}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
