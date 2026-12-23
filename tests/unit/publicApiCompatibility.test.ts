import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import type { DefaultScatterAxes, FastScatterPlotInstance, ScatterPlotCommands } from '../../packages/m-charts/src/index.js';
import { FastScatterWebgpuRenderer } from '../../packages/m-charts/src/m-scatter-webgpu/index.js';

// The requests were inline types in 0.2.0, so they fit where any record is accepted.
type SelectionRequest = Parameters<ScatterPlotCommands['selectLasso' | 'selectRectangle']>[0];
((request: SelectionRequest): Record<string, unknown> => request) satisfies unknown;
// Lines may leave out the column, but callers of the scatter plot read it.
((request: Parameters<ScatterPlotCommands['selectLasso' | 'selectLassoAsync']>[0]): string => request.yKey) satisfies unknown;
((request: Parameters<ScatterPlotCommands['selectRectangle' | 'selectRectangleAsync']>[0]): string => request.bounds.yKey) satisfies unknown;
((plot: Parameters<DefaultScatterAxes['attach']>[0]): FastScatterPlotInstance => plot) satisfies unknown;
// A subclass can have had a method with the name of the internal one.
(class extends FastScatterWebgpuRenderer { selectRows(rows: number[]) { return rows; } }) satisfies unknown;

// Captured from the published surface before renderer selection (86e3936).
// Only additions are free. The WebGPU entries also inherit their WebGL2 contract.
// The React-only ./m-scatter/react entry was removed before the first npm release.
type Surface = Record<string, string[]>;
const baseline: Record<string, Surface> = JSON.parse(readFileSync(
  new URL('./fixtures/plot-api.json', import.meta.url), 'utf8',
));
const root = resolve('packages/m-charts');
const paths = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).exports;
const entry = (key: string) => resolve(root, paths[key].types);
const program = ts.createProgram(Object.keys(baseline).map(entry), {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext, skipLibCheck: true,
});
const checker = program.getTypeChecker();
const names = (lines: string[]) => lines.flatMap((line) => line.split(' '));

for (const [key, surface] of Object.entries(baseline)) {
  const subpath = '@matthiaslettl/m-charts' + key.slice(1);
  const api = await import(subpath);
  const file = program.getSourceFile(entry(key))!;
  const exports = new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(file)!).map((s) => [s.name, s]));
  const inherited = key.startsWith('./m-') && key.endsWith('-webgpu') ? baseline[key.slice(0, -7)] : undefined;
  for (const contract of inherited ? [inherited, surface] : [surface]) {
    const values = names(contract.values);
    assert.deepEqual(values.filter((name) => !(name in api)), [], subpath + ' runtime exports');
    assert.deepEqual([...values, ...names(contract.types)].filter((name) => !exports.has(name)), [], subpath + ' declarations');
    for (const [path, lines] of Object.entries(contract)) {
      if (path === 'types' || path === 'values') continue;
      const [name, event] = path.split('.');
      let type = checker.getDeclaredTypeOfSymbol(exports.get(name)!);
      if (event) type = checker.getNonNullableType(checker.getTypeOfSymbol(type.getProperty(event)!));
      assert.deepEqual(names(lines).filter((member) => !type.getProperty(member)), [], subpath + ' ' + path);
    }
  }
}
