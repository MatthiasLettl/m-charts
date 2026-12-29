// Makes complete files from the code blocks of the pages, so that TypeScript
// can check them. Blocks are short and leave out what the text explains: the
// chart, the columns, the imports. This adds them again.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { docsDir, readSnippets, type Page } from './pages.ts';

const LIBRARY = "import('@matthiaslettl/m-charts')";
const chart = (name: string, columns: string, spec: string) => ({
  columns: `${LIBRARY}.${columns}`, options: `${LIBRARY}.${name}Options`, plot: `${LIBRARY}.${name}Instance`,
  spec: `${LIBRARY}.${spec}`,
});
const SCATTER = chart('ScatterPlot', 'ScatterPointColumns', 'ScatterPlotSpec');
const PAGES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'guides/histograms': chart('HistogramPlot', 'HistogramColumns', 'HistogramPlotSpec'),
  'guides/lines': chart('LinePlot', 'LineColumns', 'LinePlotSpec'),
  'guides/maps': chart('MapPlot', 'MapColumns', 'MapPlotSpec'),
  'guides/parallel-coordinates': chart('ParallelPlot', 'ParallelColumns', 'ParallelPlotSpec'),
  'guides/streaming': { ...SCATTER, plot: `${LIBRARY}.ScatterStreamingPlotInstance` },
  'tutorials/linked-charts': chart('HistogramPlot', 'HistogramColumns', 'HistogramPlotSpec'),
  'tutorials/live-data': { ...SCATTER, plot: `${LIBRARY}.LineStreamingPlotInstance` },
  'guides/tables': chart('TablePlot', 'TableColumns', 'TablePlotSpec'),
};
const NAMES: Readonly<Record<string, string>> = {
  bars: `${LIBRARY}.HistogramColumns`,
  buffers: `${LIBRARY}.ParallelBuffers`,
  count: 'number',
  dataSource: `${LIBRARY}.ScatterStreamSource`,
  distance: 'Float32Array',
  drivers: 'string[]',
  element: 'HTMLElement',
  foundRows: 'Uint32Array',
  filterButton: 'HTMLElement',
  histogram: `${LIBRARY}.HistogramPlotInstance`,
  host: 'HTMLElement',
  keepButton: 'HTMLElement',
  legend: 'HTMLElement',
  line: `${LIBRARY}.LinePlotInstance`,
  link: `${LIBRARY}.PlotLink`,
  loading: 'AbortController',
  loadRange: `(min: number, max: number) => Promise<${LIBRARY}.ScatterPointColumns>`,
  load: '(bounds: unknown) => void',
  map: `${LIBRARY}.MapPlotInstance`,
  myMap: 'any',
  newDurations: 'Float32Array',
  newPressure: 'Float32Array',
  openDetails: '(row: number) => void',
  openMenu: '(rect: unknown, column: string, row: number) => void',
  openRow: '(row: number) => void',
  receive: '() => AsyncIterable<any>',
  rowCount: 'number',
  save: '(value: unknown) => void',
  saveRange: '(range: unknown) => void',
  savedIds: 'string[]',
  scatter: `${LIBRARY}.ScatterPlotInstance`,
  sharedRides: 'Uint8Array',
  table: `${LIBRARY}.TablePlotInstance`,
  times: 'BigInt64Array',
  tooltip: 'HTMLElement',
  useEffect: '(effect: () => void, dependencies: unknown[]) => void',
  view: `${LIBRARY}.ClientDataViewInstance`,
};

export const LIBRARY_ENTRY = resolve(docsDir, '../../packages/m-charts/src/index.ts');

/** The names that a page can import, types included. */
export function readExportedNames(program: ts.Program): Set<string> {
  const checker = program.getTypeChecker();
  return new Set(checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(LIBRARY_ENTRY)!)!)
    .map((symbol) => symbol.name));
}

export interface CodeFile { readonly code: string; readonly name: string }

export function createCodeFiles(pages: readonly Page[], exported: ReadonlySet<string>): CodeFile[] {
  return pages.flatMap((page) => readSnippets(page)
    .filter(({ language }) => language === 'ts' || language === 'tsx')
    .map(({ code, language, name }, index) => ({
      code: complete(code, { ...NAMES, ...SCATTER, ...PAGES[page.slug] }, exported),
      name: `${page.slug.replaceAll('/', '-')}--${name ?? index}.${language}`,
    })));
}

/** The running examples, which are complete already. */
export function readExampleFiles(): CodeFile[] {
  const folder = join(docsDir, 'src/examples');
  return readdirSync(folder, { encoding: 'utf8', recursive: true }).filter((file) => file.endsWith('.ts'))
    .map((file) => ({ code: readFileSync(join(folder, file), 'utf8'), name: `examples/${file}` }));
}

function complete(code: string, names: Readonly<Record<string, string>>, exported: ReadonlySet<string>): string {
  // Property names and text do not count as uses.
  const text = code.replace(/\/\/.*$/gmu, '').replace(/'[^'\n]*'/gu, "''").replace(/\.\.\./gu, ' ').replace(/\.\w+/gu, '');
  const isDeclared = (name: string) => new RegExp(
    String.raw`(?:const|let|function\*?|class|interface|type) ${name}\b|import (?:type )?\{[^}]*\b${name}\b|(?:const|let) \{[^}=]*\b${name}\b[^}=]*\} =`, 'u',
  ).test(text);
  const used = [...new Set(text.match(/[A-Za-z_]\w*/gu) ?? [])].filter((name) => !isDeclared(name));
  const imports = used.filter((name) => exported.has(name) && !(name in names));
  return [
    ...(imports.length ? [`import { ${imports.join(', ')} } from '@matthiaslettl/m-charts';`] : []),
    ...used.filter((name) => name in names).map((name) => `declare const ${name}: ${names[name]};`),
    code, 'export {};', '',
  ].join('\n');
}
