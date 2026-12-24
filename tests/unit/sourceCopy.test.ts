import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';

const src = resolve('packages/m-charts/src');

// Simulate the documented minimal source tree, including transitive and type-only
// imports. A host should not need JSX, React, a demo alias, or an adjacent chart.
function checkCopy(label: string, folders: string[], entries: string[], gpu: boolean, examples: string[] = []) {
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: gpu ? ['@webgpu/types'] : [],
  };
  const host = ts.createCompilerHost(options);
  const exists = host.fileExists;
  host.fileExists = (file) => {
    const path = relative(src, file);
    if (!path.startsWith('../') && !folders.some((folder) => path === folder || path.startsWith(folder + '/'))) return false;
    return exists(file);
  };
  const files = entries.map((entry) => resolve(src, entry, 'index.ts'));
  const consumers = new Map(examples.map((example, i) => [resolve(src, `consumer-${i}.ts`), example]));
  const read = host.getSourceFile;
  host.getSourceFile = (file, ...args) => consumers.has(file)
    ? ts.createSourceFile(file, consumers.get(file)!, ts.ScriptTarget.ES2022)
    : read(file, ...args);
  files.push(...consumers.keys());
  const program = ts.createProgram(files, options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, label + '\n' + ts.formatDiagnostics(diagnostics, host));
  assert.deepEqual(program.getSourceFiles().filter((file) => /node_modules\/(@types\/)?react\//.test(file.fileName))
    .map((file) => file.fileName), [], label);
}

const shared = ['plot-engine', 'client-data-view'];
const plots = [...shared, 'xy-plot', 'plot-engine-webgpu', 'plot-link', 'plots'];
for (const name of ['scatter', 'line', 'map', 'parallel', 'histogram']) {
  const common = [`m-${name}/core`, `m-${name}/engine`, ...(name === 'map' ? ['m-map/adapters'] : [])];
  const copied = ['scatter', 'line', 'map'].includes(name) ? [...shared, 'xy-plot'] : shared;
  const gpu = [`m-${name}-webgpu/core`, `m-${name}-webgpu/engine`, `m-${name}-webgpu/adapters`];
  plots.push(...common, ...gpu);
  checkCopy(name, [...copied, ...common], common, false);
  checkCopy(name + ' WebGPU', [...copied, ...common, ...gpu, 'plot-engine-webgpu'], gpu, true);
}
plots.push('m-table');
checkCopy('table', [...shared, 'xy-plot', 'm-table/core', 'm-table/engine'], ['m-table/core', 'm-table/engine'], false);
checkCopy('renderer-neutral plots', plots, ['plots'], true);

// The whole folder with its index.ts, used by the examples of the documentation.
const examples = ['scatter', 'lines', 'map', 'histogram', 'parallel', 'table'].map((name) =>
  readFileSync(resolve('apps/docs/src/examples', `${name}.ts`), 'utf8')
    .replace("'@matthiaslettl/m-charts'", "'./index.js'"));
checkCopy('everything', readdirSync(src), ['.'], true, examples);

// TypeScript 6 has the WebGPU types in its DOM library, TypeScript 5 does not.
for (const folder of [...shared, 'xy-plot', 'm-scatter', 'm-line', 'm-map', 'm-parallel', 'm-histogram', 'm-table']) {
  for (const file of readdirSync(resolve(src, folder), { encoding: 'utf8', recursive: true })) {
    if (!file.endsWith('.ts')) continue;
    const code = readFileSync(resolve(src, folder, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    assert.doesNotMatch(code, /\bGPU[A-Z]\w*|navigator\.gpu/u, `${folder}/${file} needs the WebGPU types.`);
  }
}
