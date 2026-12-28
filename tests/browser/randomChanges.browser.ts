/**
 * Changes a chart at random, some steps during the frames of others, and compares it with a new chart that gets the last state at once.
 * Whatever a chart keeps from before must not show, neither in its picture nor in its events nor as an error.
 */
import {
  createDefaultHistogramBindings, createDefaultLineBindings, createDefaultMapBindings, createDefaultParallelAxes, createDefaultParallelBindings, createDefaultScatterBindings, createDefaultTableBindings, createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot, createLineClientDataView, createLinePlot, createLineStreamingPlot, createMapClientDataView, createMapPlot,
  createMapStreamingPlot, createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createParallelStreamingPlot, createScatterClientDataView, createScatterPlot, createScatterStreamingPlot,
  createTableClientDataView, createTablePlot, createTableStreamingPlot, type ResolvedPlotRenderer,
} from '@matthiaslettl/m-charts/plots';
import { rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import type { ClientDataPredicate, ClientDataTransformation, ClientStyleRule } from '@matthiaslettl/m-charts/client-data-view';

type AnyFunction = (...input: never[]) => unknown;
interface Plot {
  readonly commands: { clearSelection(): void; fitRows(): void }; dispose(): void; on(name: string, listener: (event: unknown) => void): { dispose(): void }; readonly streaming: { readonly done: Promise<unknown>; readonly view: View };
  update(options: object): void; use(binding: object): void;
}
interface State { filters: readonly { id: string; predicate: ClientDataPredicate }[]; styles: readonly ClientStyleRule[]; transformations: readonly ClientDataTransformation[] }
interface View { evaluate(): { readonly activeMask: Uint32Array }; getState(): State; replaceState(state: State): void; setRowMask(mask: Uint32Array | null): void; updateFields(fields: object): void }
type Create<T> = (options: object) => T;
type Mount = (host: HTMLElement, options: object) => Promise<Plot>;

const factories = Object.fromEntries(Object.entries<readonly AnyFunction[]>({
  histogram: [createHistogramClientDataView, createHistogramPlot, createHistogramStreamingPlot],
  line: [createLineClientDataView, createLinePlot, createLineStreamingPlot],
  map: [createMapClientDataView, createMapPlot, createMapStreamingPlot],
  parallel: [createParallelClientDataView, createParallelPlot, createParallelStreamingPlot],
  scatter: [createScatterClientDataView, createScatterPlot, createScatterStreamingPlot],
  table: [createTableClientDataView, createTablePlot, createTableStreamingPlot],
}).map(([chart, functions]) => [chart, functions as unknown as readonly [Create<View>, Mount, Mount]])) as Record<Chart, readonly [Create<View>, Mount, Mount]>;
const bindings: Record<Chart, (options: object) => object> = {
  histogram: createDefaultHistogramBindings, line: createDefaultLineBindings, map: createDefaultMapBindings, parallel: createDefaultParallelBindings, scatter: createDefaultScatterBindings, table: createDefaultTableBindings,
};
export type Chart = 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table';
/** Columns without a view, rows that arrive in batches, or all rows in a view. */
export type Source = 'columns' | 'stream' | 'view';
type Gesture = readonly [kind: 'click' | 'drag' | 'move' | 'shift+drag' | 'wheel', x: number, y: number, dx?: number, dy?: number];

const { capture, moveMouse } = window as unknown as {
  capture(): Promise<string>; moveMouse(...gesture: Gesture): Promise<void>;
};
const host = document.querySelector<HTMLElement>('#host')!;
const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

let state = 0;
let ids = 0;
const random = () => {
  state = state + 0x6d2b79f5 | 0;
  let mixed = Math.imul(state ^ state >>> 15, 1 | state);
  mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
  return ((mixed ^ mixed >>> 14) >>> 0) / 2 ** 32;
};
const whole = (limit: number) => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[whole(items.length)]!;
const isLucky = (share: number) => random() < share;

type Data = ReturnType<typeof createData>;
function createData(rows: number, chart: Chart) {
  const [bend, gaps] = [random() * 9, pick([0, 0, 0.02])];
  // Parallel plots round to 32 bits, which can put the largest value beyond the end of its axis.
  const Numbers = pick([Float32Array, chart === 'parallel' ? Float32Array : Float64Array]) as Float32ArrayConstructor;
  const x = Numbers.from({ length: rows }, (_, row) => (chart === 'line' ? row / rows : random()) * 100);
  return {
    amount: Numbers.from(x, () => isLucky(gaps) ? NaN : random() * 100), color: Uint32Array.from(x, () => whole(2 ** 24) * 256 + 255), kind: Uint8Array.from(x, () => whole(6)), name: Array.from(x, () => `n${whole(3)}`),
    otherX: Float32Array.from(x, (value) => value * 0.6 + random() * 40), otherY: Float32Array.from(x, () => isLucky(gaps) ? NaN : 100 * random() ** 2), series: Uint8Array.from(x, (_, row) => Math.floor(row / rows * 7)),
    shape: Uint8Array.from(x, () => whole(5)), size: Float32Array.from(x, () => 2 + random() * 6), x, y: Float32Array.from(x, (value) => 50 + 30 * Math.sin(value / 9 + bend) + random() * 15),
  };
}

const cut = <T extends readonly string[] | ArrayBufferView>(values: T, start: number, end: number) => (values as unknown as Float32Array).slice(start, end) as unknown as T;
const cutData = (data: Data, start: number, end: number) => Object.fromEntries(Object.entries(data).map(([key, values]) => [key, cut(values, start, end)])) as unknown as Data;

const NUMBERS = ['amount', 'otherX', 'otherY', 'x'] as const;
const field = (name: string) => ({ field: name, op: 'field' }) as const;
function createPredicate(depth = 0): ClientDataPredicate {
  const name = pick(NUMBERS);
  const min = whole(60);
  return pick<() => ClientDataPredicate>([
    () => ({ field: name, max: min + 10 + whole(60), min, op: 'between' }),
    () => ({ field: 'name', op: pick(['in', 'notIn']), values: pick([['n0'], ['n1', 'n2'], ['n0', 'n2']]) }),
    () => ({ field: 'kind', max: 2 + whole(4), min: whole(3), op: 'between' }),
    ...depth > 1 ? [] : [
      () => ({ comparison: pick(['gt', 'lt']), left: { left: field(name), op: pick(['add', 'subtract', 'multiply']), right: field(pick(NUMBERS)) }, op: 'compare', right: { op: 'literal', value: 10 + whole(80) } }) as ClientDataPredicate,
      () => ({ args: [createPredicate(depth + 1), createPredicate(depth + 1)], op: pick(['and', 'or']) }) as ClientDataPredicate,
    ],
  ])();
}

const CONSTANTS = {
  color: () => pick(['#3b82f6', '#e11d48', '#f59e0b', '#16a34a', '#7c3aed', '#111827']), opacity: () => pick([0.3, 0.7, 1]), rotation: () => pick([0, 45, 90]), shape: () => whole(5), size: () => 2 + whole(7),
};
type Channel = keyof typeof CONSTANTS;
function createStyle(): ClientStyleRule {
  const create = (channel: Channel) => {
    const constant = CONSTANTS[channel];
    return pick([
      () => ({ op: 'constant', value: constant() }),
      () => ({ field: 'kind', op: 'categorical', values: Object.fromEntries([0, 1, 2, 3].map((kind) => [kind, constant()])), ...isLucky(0.5) && { fallback: { op: 'constant', value: constant() } } }),
      ...channel === 'shape' ? [] : [() => ({ domain: [whole(40), 60 + whole(60)], field: pick([...NUMBERS, 'double']), op: 'continuous', range: [constant(), constant()] })],
      ...channel === 'color' ? [() => ({ field: pick(['name', 'kind']), op: 'hashedColor' })] : [],
    ])();
  };
  const channels = (Object.keys(CONSTANTS) as Channel[]).filter(() => isLucky(0.4));
  return { channels: Object.fromEntries((channels.length === 0 ? ['color' as const] : channels).map((channel) => [channel, create(channel)])), id: `s${ids++}`, ...isLucky(0.4) && { when: createPredicate(1) } } as ClientStyleRule;
}

const createState = (): State => ({
  filters: Array.from({ length: whole(3) }, () => ({ id: `f${ids++}`, predicate: createPredicate() })),
  styles: Array.from({ length: whole(3) }, createStyle),
  transformations: [{ factor: 2, id: 'double', input: 'amount', offset: 3, op: 'affine', output: 'double' }, pick<ClientDataTransformation>([
    { factor: pick([0.5, -0.4]), id: 'place', input: pick(['amount', 'y']), offset: 40, op: 'affine', output: 'place' },
    { direction: 'backward', id: 'place', input: 'amount', op: 'difference', orderBy: pick(['x', 'otherX']), output: 'place' },
    { expression: { branches: [{ value: field('amount'), when: createPredicate(1) }], fallback: field('otherY'), op: 'case' }, id: 'place', op: 'calculate', output: 'place' },
  ])],
});

function toMask(rows: number, isVisible: (row: number) => boolean): Uint32Array {
  const mask = new Uint32Array(Math.ceil(rows / 32));
  for (let row = 0; row < rows; row += 1) if (isVisible(row)) mask[row >>> 5]! |= 1 << (row & 31);
  return mask;
}

function createMask(rows: number): Uint32Array | null {
  if (isLucky(0.4)) return null;
  const mask = Uint32Array.from({ length: Math.ceil(rows / 32) }, () => random() * 2 ** 32);
  if (rows % 32 > 0) mask[mask.length - 1]! &= 2 ** (rows % 32) - 1;
  return mask;
}

/** What an application can set at any time. */
function createLook(chart: Chart): object {
  const range = () => pick([{ max: 100, min: 0 }, { max: 110, min: -10 }, { max: 70, min: 30 }, { max: 52, min: 47 }]);
  if (chart === 'map') return { viewport: { center: { x: 30 + whole(40), y: 20 + whole(40) }, zoom: pick([1.2, 2, 4]) } };
  if (chart === 'histogram') return {
    binSizes: ['x', 'y'].map((key) => ({ binSize: pick([1, 2.5, 5]), parameterKey: key, subplotId: key })),
    viewport: { subplotById: Object.fromEntries(['x', 'y'].map((key) => [key, { x: range(), y: { max: pick([10, 60]), min: 0 } }])) },
  };
  if (chart === 'parallel') return { axisViewports: isLucky(0.5) ? {} : { x: range() }, brushIntervals: isLucky(0.6) ? {} : { x: { max: 40 + whole(60), min: whole(30) } } };
  if (chart === 'table') return { sort: [{ columnId: pick(['x', 'y', 'amount']), direction: pick(['ascending', 'descending']) }] };
  return { viewport: { x: range(), yByPlot: { a: range() } }, ...chart === 'scatter' && { visualizationMode: pick(['points', 'points', 'bubble', 'heatmap']) } };
}

const xySpec = { plots: [{ id: 'a', label: 'A', lines: [{ yKey: 'y' }], yKey: 'y' }], xLabel: 'X' };
const SPECS: Partial<Record<Chart, object>> = {
  histogram: { mode: 'histogram', parameters: ['x', 'y'].map((key) => ({ key, label: key })), subplots: ['x', 'y'].map((key) => ({ id: key, label: key, parameterKey: key })) },
  line: xySpec, map: { layers: [{ id: 'l', label: 'L', type: 'line', yKey: 'y' }, { id: 'a', label: 'A', type: 'point', yKey: 'y' }] }, scatter: xySpec, table: { columns: ['x', 'y', 'amount'].map((key) => ({ key, width: 100 })) },
};

let allIds: string[] = [];
function createIds(length: number): string[] {
  if (allIds.length < length) allIds = Array.from({ length }, (_, row) => String(row));
  return allIds.slice(0, length);
}

function createColumns(chart: Chart, { amount, color, series, shape, size, x, y }: Data, hasOwnStyles: boolean): object {
  const own = { ids: createIds(x.length), ...hasOwnStyles && { color, colorFormat: 'rgba32' } };
  if (chart === 'parallel') return { axisOrder: ['x', 'y'], ids: own.ids, valuesByAxis: { x, y }, ...hasOwnStyles && { color: new Uint8Array(color.buffer), colorFormat: 'rgba8' } };
  if (chart === 'table') return { ...own, values: { amount, x, y } };
  if (chart === 'histogram') return { ...own, valuesByParameter: { x, y } };
  return { ...own, ...hasOwnStyles && { shape, size, width: size }, ...chart !== 'scatter' && { series }, x, y: { y } };
}

function createSource(chart: Chart, data: Data, hasOwnStyles: boolean): object {
  const columns = createColumns(chart, data, hasOwnStyles);
  return chart === 'parallel' ? { buffers: createParallelPlotBuffers(columns as never) } : { columns };
}

const FIELDS = ['amount', 'kind', 'name', 'otherX', 'otherY'] as const;
const createFields = (data: Data, names: readonly (typeof FIELDS)[number][] = FIELDS) =>
  Object.fromEntries(names.map((name) => [name, { kind: name === 'kind' || name === 'name' ? 'categorical' : 'numeric', values: data[name] }]));

function getExtent(values: ArrayLike<number> = [-50, 100]) {
  let [min, max] = [Infinity, -Infinity];
  for (let row = 0; row < values.length; row += 1) if (!Number.isNaN(values[row])) [min, max] = [Math.min(min, values[row]!), Math.max(max, values[row]!)];
  return { max, min, span: max - min };
}

const COLUMN_CHANGES = ['all', 'grow', 'grow', 'grow', 'one', 'one', 'own styles', 'refill', 'refill'];
const VIEW_CHANGES = ['both', 'filters', 'filters', 'styles', 'styles', 'transformations'];
const CHANGES: Record<Source, readonly string[]> = { columns: COLUMN_CHANGES, stream: VIEW_CHANGES, view: [...VIEW_CHANGES, 'fields', 'mapping', 'mask', 'refill'] };
const LOOK_CHANGES = ['click', 'drag', 'look', 'look', 'mouse', 'select', 'shift+drag', 'size', 'wheel'];
const MAPPINGS: readonly { x?: 'otherX'; y?: 'otherY' | 'place' }[] = [{}, { x: 'otherX' }, { y: 'otherY' }, { y: 'place' }, { x: 'otherX', y: 'place' }];

/** Gestures belong to the parent of a chart, so every chart gets its own. */
function createCell(): HTMLElement {
  const [cell, frame] = [document.createElement('div'), document.createElement('div')];
  Object.assign(cell.style, { height: '100%', width: '800px' });
  Object.assign(frame.style, { background: '#ffffff', height: '400px', isolation: 'isolate', left: '0', position: 'absolute', top: '0', width: '800px' });
  frame.append(cell);
  host.append(frame);
  return cell;
}

class RandomChart {
  cell = createCell();
  data: Data;
  readonly errors: string[] = [];
  hasOwnStyles = isLucky(0.5);
  look: object;
  mapping = {} as (typeof MAPPINGS)[number];
  mask: Uint32Array | null = null;
  plot!: Plot;
  /** Of all rows that columns can grow to. */
  reserve: Data;
  selected = new Uint32Array();
  spec: object | undefined;
  state = createState();
  view: View | null = null;
  private viewSource: object | undefined;

  constructor(private readonly chart: Chart, private readonly renderer: ResolvedPlotRenderer, private readonly rows: number, private readonly source: Source) {
    this.look = createLook(chart);
    this.spec = SPECS[chart];
    this.reserve = createData(rows, chart);
    this.data = source === 'columns' ? cutData(this.reserve, 0, 1 + whole(rows)) : this.reserve;
    if (chart !== 'table' && source !== 'columns') this.mapping = pick(MAPPINGS);
    if (source === 'view') this.mask = createMask(rows);
  }

  async mount(): Promise<void> {
    if (this.source !== 'stream') return this.mountComplete();
    this.plot = await factories[this.chart][2](this.cell, {
      ...this.getOptions(), clientView: { ...this.getMapping(), onListenerError: (error: unknown) => this.errors.push(String(error)), state: this.state },
      dataSource: { batches: this.readBatches(), ...this.chart === 'parallel' ? { domainsByAxis: this.getDomains() } : this.getSpec() }, viewportPolicy: 'preserve',
    });
    this.view = this.plot.streaming.view;
    this.attachGestures();
  }

  /** A chart that gets everything at once. */
  async mountComplete(): Promise<void> {
    const [createView, createPlot] = factories[this.chart];
    if (this.source !== 'columns') {
      this.view = createView({ ...this.getSource(), fields: createFields(this.data), state: structuredClone(this.state) });
      this.view.setRowMask(this.mask);
    }
    this.plot = await createPlot(this.cell, { ...this.getOptions(), ...this.getSource(), ...this.getSpec(), ...this.view && { clientView: { view: this.view, ...this.getMapping() } } });
    this.attachGestures();
  }

  async change(): Promise<string> {
    const kind = pick([...CHANGES[this.source], ...LOOK_CHANGES]);
    const { plot, view } = this;
    const next = createState();
    if (kind === 'transformations') this.replaceState({ transformations: next.transformations });
    else if (kind === 'filters') this.replaceState({ filters: next.filters });
    else if (kind === 'styles') this.replaceState({ styles: next.styles });
    else if (kind === 'both') {
      this.replaceState({ filters: next.filters, styles: next.styles });
      this.changeLook();
    } else if (kind === 'mask') view!.setRowMask(this.mask = createMask(this.rows));
    else if (kind === 'mapping') {
      if (this.chart !== 'table') this.mapping = pick(MAPPINGS);
      plot.dispose();
      this.plot = await factories[this.chart][1](this.cell, { ...this.getOptions(), ...this.getSource(), ...this.getSpec(), clientView: { view, ...this.getMapping() } });
      this.attachGestures();
    } else if (kind === 'fields' || this.source === 'view' && kind === 'refill') this.changeFields(kind === 'refill');
    else if (COLUMN_CHANGES.includes(kind)) this.changeColumns(kind);
    else if (kind === 'look') this.changeLook();
    else if (kind === 'select') {
      const count = this.source === 'stream' ? 0 : Math.min(this.data.x.length, pick([0, 1, 50, this.rows >> 2]));
      plot.update({ selectedSourceIndices: this.selected = Uint32Array.from({ length: count }, (_, index) => index * 3 % this.data.x.length).sort() });
    } else if (kind === 'size') this.cell.style.width = pick(['800px', '640px', '500px']);
    else if (kind === 'mouse') await moveMouse('move', 100 + whole(300), 60 + whole(250));
    else {
      if (kind === 'wheel') await moveMouse('wheel', 200 + whole(200), 100 + whole(200), 0, pick([-120, 240, -400]));
      else await moveMouse(kind as 'drag', 150 + whole(200), 100 + whole(150), whole(200) - 100, whole(100) - 50);
      if (isLucky(0.5)) await wait(pick([10, 100, 300]));
      this.takeBack(plot);
    }
    return kind;
  }

  /** Hides rows by filters and by the mask of a link. For lines, no hidden row is between two others, as it would interrupt them. */
  hideRows(): void {
    const { chart, data } = this;
    const { rows } = this;
    if (chart === 'line' || chart === 'map') {
      const [first, end] = [random() * 0.9, 0.1 + random() * 0.9].sort((left, right) => left - right) as [number, number];
      this.data = { ...data, amount: Float32Array.from(data.x, (_, row) => row / rows * 100) };
      if (chart === 'line') this.mapping = { y: this.mapping.y };
      this.state = { ...this.state, filters: isLucky(0.6) ? [{ id: 'part', predicate: { field: 'amount', max: end * 100, min: first * 100, op: 'between' } }] : [] };
      this.mask = isLucky(0.6) ? toMask(rows, (row) => row >= first * rows && row < end * rows) : null;
    }
    // Differences leave out what a filter hides, but not what a link hides.
    while (this.mask !== null && this.state.transformations.some(({ op }) => op === 'difference')) this.state = { ...createState(), filters: this.state.filters };
    // Many points of a map lie on each other in a mixed order of all rows. Paths leave room between them when each row is close to the last one.
    if (chart === 'map' && rows > 100_000) {
      const step = 60 / Math.sqrt(rows / 7);
      const walk = () => {
        let place = 50;
        return Float32Array.from(data.x, () => place = Math.min(95, Math.max(5, place + (random() - 0.5) * step)));
      };
      this.data = { ...this.data, x: walk(), y: walk() };
      this.mapping = {};
      this.spec = { layers: [{ id: 'l', label: 'L', type: 'line', width: 1 + whole(3), yKey: 'y' }] };
    }
    // Bars and axes begin at the smallest value of all rows otherwise.
    if (chart === 'histogram') {
      this.mapping = {};
      this.spec = { ...this.spec, parameters: ['x', 'y'].map((key) => ({ domain: { max: 100, min: 0 }, key, label: key })) };
    }
    if (chart === 'parallel') this.look = { ...this.look, axisViewports: { x: { max: 100, min: 0 }, y: { max: 90, min: 10 } } };
    this.selected = isLucky(0.5) ? new Uint32Array() : Uint32Array.from({ length: Math.ceil(rows / 9) }, (_, index) => index * 9);
  }

  /** From now on, the chart gets only the rows that it shows. */
  keepVisibleRows(): number {
    const visible = rowMaskToIndices(this.view!.evaluate().activeMask);
    const places = new Map(Array.from(visible, (row, place) => [row, place]));
    this.data = Object.fromEntries(Object.entries(this.data).map(([name, values]) => [name, Array.isArray(values)
      ? Array.from(visible, (row) => values[row] as string) : (values.constructor as Float32ArrayConstructor).from(visible, (row) => values[row] as number)])) as unknown as Data;
    this.selected = Uint32Array.from([...this.selected].flatMap((row) => places.get(row) ?? []));
    [this.mask, this.state, this.viewSource] = [null, { ...this.state, filters: [] }, undefined];
    return visible.length;
  }

  /** What a chart tells about each of some gestures, one after the other. */
  async listen(plot: Plot, gestures: readonly Gesture[], mode: string): Promise<string[]> {
    let events: Record<string, unknown> = {};
    let lastAt: number;
    const listeners = ['brushcommit', 'hoverchange', 'hovervisualchange', 'selectionchange'].map((name) => plot.on(name, (event) => {
      lastAt = performance.now();
      if (event !== null) events[name] = describe(event);
    }));
    plot.update({ mode });
    await wait(150);
    const answers: string[] = [];
    for (const gesture of gestures) {
      events = {};
      await moveMouse(...gesture);
      lastAt = performance.now();
      while (performance.now() - lastAt < 90) await wait(20);
      answers.push(`${gesture.join(' ')}: ${JSON.stringify(events)}`);
      if (gesture[0] === 'move') continue;
      this.takeBack(plot);
      await wait(60);
    }
    await moveMouse('move', 799, 590);
    for (const listener of listeners) listener.dispose();
    return answers;
  }

  /** Sets again what a chart ends or adapts by design when its values change, and what gestures moved. */
  repeatLook(): void {
    if (this.chart === 'table') this.plot.commands.fitRows();
    if (this.chart === 'histogram') this.plot.update({ selectedSourceIndices: this.selected });
    if (this.chart === 'parallel' || this.source === 'stream') this.plot.update(structuredClone(this.look));
  }

  /** Undoes what a gesture has moved or selected. */
  private takeBack(plot: Plot): void {
    // The same rows again do not end a selection whose rows nobody has asked for.
    if (this.chart === 'histogram') plot.commands.clearSelection();
    plot.update({ ...structuredClone(this.look), ...this.chart !== 'parallel' && { selectedSourceIndices: this.selected } });
  }

  private attachGestures(): void {
    this.plot.use(bindings[this.chart]({ gestures: { drag: 'zoom', move: 'inspect', 'shift+drag': 'select', wheel: 'zoom' } }));
    if (this.chart === 'parallel') this.plot.use(createDefaultParallelAxes());
  }

  private changeLook(): void {
    this.look = createLook(this.chart);
    this.plot.update(structuredClone(this.look));
  }

  private replaceState(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    this.view!.replaceState({ ...this.view!.getState(), ...change });
  }

  /** New arrays, or other values in the same ones. */
  private changeFields(isRefilled: boolean): void {
    const next = createData(this.rows, this.chart);
    const names = FIELDS.filter((name) => (this.chart !== 'table' || name !== 'amount') && isLucky(0.5));
    this.data = { ...this.data };
    for (const name of names) this.replaceColumn(this.data, next, name, isRefilled);
    this.view!.updateFields(createFields(this.data, names));
  }

  private changeColumns(kind: string): void {
    const next = kind === 'grow' || kind === 'own styles' ? this.reserve : createData(this.rows, this.chart);
    let count = this.data.x.length;
    if (kind === 'all') {
      this.reserve = next;
      this.plot.update({ selectedSourceIndices: this.selected = new Uint32Array() });
      count = 1 + whole(this.rows);
    } else if (kind === 'grow') count = Math.min(this.rows, count + pick([1, 30, this.rows >> 3, this.rows]));
    else if (kind === 'own styles') this.hasOwnStyles = !this.hasOwnStyles;
    else if (kind === 'one') {
      const name = pick(['amount', 'color', 'size', 'x', 'y'] as const);
      this.reserve = { ...this.reserve, [name]: next[name] };
      this.data = { ...this.data, [name]: cut(next[name], 0, count) };
    } else for (const name of (['color', 'shape', 'size', 'x', 'y'] as const).filter(() => isLucky(0.6))) {
      this.reserve = { ...this.reserve, [name]: next[name] };
      this.replaceColumn(this.data, { ...next, [name]: cut(next[name], 0, count) }, name, true);
    }
    if (count !== this.data.x.length || kind === 'all') this.data = cutData(this.reserve, 0, count);
    this.plot.update({ ...this.getSource(), ...this.chart === 'parallel' && structuredClone(this.look) });
  }

  private replaceColumn(data: Data, next: Data, name: keyof Data, isRefilled: boolean): void {
    const [values, others] = [data[name], next[name]];
    if (!isRefilled || values.constructor !== others.constructor) Object.assign(data, { [name]: others });
    else for (let row = 0; row < values.length; row += 1) (values as unknown[])[row] = others[row];
  }

  private getSource(): object {
    // A view keeps the columns that it got.
    if (this.source !== 'view') return createSource(this.chart, this.data, this.hasOwnStyles);
    return this.viewSource ??= createSource(this.chart, this.data, this.hasOwnStyles);
  }

  private getOptions(): object {
    const { chart, look, renderer, selected } = this;
    return { ...(chart === 'line' || chart === 'scatter') && { axisMode: 'xy' }, ...look, mode: 'pan', renderer: chart === 'table' ? 'canvas2d' : renderer, selectedSourceIndices: selected };
  }

  private getSpec(): object {
    return this.chart === 'parallel' ? {} : { spec: this.spec };
  }

  private getMapping(): object {
    const { chart, mapping } = this;
    if (chart === 'histogram') return { fieldByParameter: mapping };
    if (chart === 'parallel') return { fieldByAxis: mapping };
    return { ...mapping.x && { xField: mapping.x }, ...mapping.y && { yFieldByKey: { y: mapping.y } } };
  }

  private getDomains(): object {
    const { data, mapping: { x = 'x', y = 'y' } } = this;
    return { x: getExtent(data[x]), y: getExtent(y === 'place' ? undefined : data[y]) };
  }

  private async *readBatches() {
    const ends = new Set(Array.from({ length: pick([0, 1, 4, 15]) }, () => 1 + whole(this.rows)));
    let start = 0;
    for (const end of [...ends.add(this.rows)].sort((left, right) => left - right)) {
      const part = cutData(this.data, start, end);
      const names = FIELDS.filter((name) => this.chart !== 'table' || name !== 'amount');
      yield { columns: { ...createColumns(this.chart, part, this.hasOwnStyles), ids: Array.from(part.x, (_, row) => String(start + row)) }, fields: createFields(part, names) };
      start = end;
      await wait(pick([0, 0, 5, 40, 200]));
    }
  }
}

async function readScreen(): Promise<Uint32Array> {
  const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${await capture()}`)).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return new Uint32Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
}

/** Share of the pixels that differ by more than the rounding of points that are drawn in several steps. */
function compare(left: Uint32Array, right: Uint32Array): number {
  const isOther = (one: number, other: number) => [0, 8, 16].some((shift) => Math.abs((one >>> shift & 255) - (other >>> shift & 255)) > 8);
  return left.reduce((count, value, index) => count + Number(value !== right[index] && isOther(value, right[index]!)), 0) / left.length;
}

/** The screen once it has not changed for `ms`. */
async function readRest(ms: number): Promise<Uint32Array> {
  let last = await readScreen();
  for (let restsSince = performance.now(); performance.now() - restsSince < ms;) {
    await wait(80);
    const next = await readScreen();
    if (next.some((value, index) => value !== last[index])) restsSince = performance.now();
    last = next;
  }
  return last;
}

/** Share of the screen that differs. A computer that draws slowly gets more time as long as something does. */
async function findShare(expected: Uint32Array): Promise<number> {
  for (const endsAt = performance.now() + MAX_WAIT_MS; ; await wait(80)) {
    const share = compare(await readScreen(), expected);
    if (share < TOLERANCE || performance.now() > endsAt) return share;
  }
}

/** An event without its times and running numbers, which are never the same. */
function describe(value: unknown): unknown {
  if (ArrayBuffer.isView(value)) return `${value.byteLength} bytes ${(value as Uint32Array).slice().sort().reduce((hash, row) => Math.imul(hash ^ row, 0x01000193), 1)}`;
  if (Array.isArray(value)) return value.map(describe);
  if (typeof value === 'number') return Number(value.toPrecision(5));
  if (typeof value !== 'object' || value === null) return value;
  const fields = Object.entries(value).filter(([name]) => !/Ms$|metrics|revision|sequence/i.test(name));
  return Object.fromEntries(fields.sort(([left], [right]) => left < right ? -1 : 1).map(([name, field]) => [name, describe(field)]));
}

const TOLERANCE = 1e-3;
const MAX_WAIT_MS = 5_000;

interface Round {
  chart: Chart;
  /** How often to ask both charts about the same place at the end. */
  gestureCount: number;
  renderer: ResolvedPlotRenderer;
  rows: number;
  seed: number;
  source: Source;
}

/** `share` is the part of the picture that differs from the one of a new chart. */
export async function compareAfterChanges({ chart, gestureCount, renderer, rows, seed, source }: Round) {
  [state, ids] = [seed, 0];
  Object.assign(host.style, { height: '400px', position: 'relative', width: '800px' });
  const changed = new RandomChart(chart, renderer, rows, source);
  await changed.mount();
  const steps: string[] = [];
  for (let count = 2 + whole(7); count > 0; count -= 1) {
    if (isLucky(0.7)) await wait(pick([0, 5, 20, 60, 150, 400]));
    steps.push(await changed.change());
  }
  if (source === 'stream') await changed.plot.streaming.done;
  // Out of the chart.
  await moveMouse('move', 799, 590);
  changed.cell.style.width = '800px';
  await wait(50);
  changed.repeatLook();
  await wait(200);
  const picture = await readRest(200);
  const { cell, plot } = changed;
  // On top of the other one.
  changed.cell = createCell();
  await changed.mountComplete();
  if (chart === 'parallel') changed.repeatLook();
  await wait(100);
  let share = await findShare(picture);
  const expected = await readRest(200);
  if (share >= TOLERANCE) {
    changed.cell.parentElement!.style.visibility = 'hidden';
    share = await findShare(expected);
  }
  const gestures = Array.from({ length: gestureCount }, (_, index): Gesture => {
    const [x, y, dx, dy] = [60 + whole(700), 20 + whole(360), whole(300) - 150, whole(200) - 100];
    // A table scrolls on with every frame while a drag rests at its edge.
    return [index % 5 === 4 ? 'shift+drag' : 'move', x, y, dx, chart === 'table' ? Math.min(360, Math.max(80, y + dy)) - y : dy];
  });
  const mode = pick(['select', 'select', 'lasso', 'zoom']);
  changed.cell.parentElement!.style.visibility = 'hidden';
  const answers = await changed.listen(plot, gestures, mode);
  changed.cell.parentElement!.style.visibility = 'visible';
  cell.parentElement!.style.visibility = 'hidden';
  const expectedAnswers = await changed.listen(changed.plot, gestures, mode);
  for (const { dispose } of [plot, changed.plot]) dispose();
  host.replaceChildren();
  return { answers, colorCount: new Set(expected).size, errors: changed.errors, expectedAnswers, share, steps: steps.join(', ') };
}

/** The share of the picture of a chart with hidden rows that differs from the one of a chart that never had them. */
export async function compareWithVisibleRows({ chart, renderer, rows, seed }: Pick<Round, 'chart' | 'renderer' | 'rows' | 'seed'>) {
  [state, ids] = [seed, 0];
  Object.assign(host.style, { height: '400px', position: 'relative', width: '800px' });
  const tested = new RandomChart(chart, renderer, rows, 'view');
  tested.hideRows();
  await tested.mountComplete();
  const picture = await readRest(200);
  const { plot } = tested;
  const visibleCount = tested.keepVisibleRows();
  tested.cell = createCell();
  if (visibleCount > 0) await tested.mountComplete();
  await wait(100);
  let share = visibleCount === 0 ? 0 : await findShare(picture);
  const expected = await readRest(200);
  if (share >= TOLERANCE) {
    tested.cell.parentElement!.style.visibility = 'hidden';
    share = await findShare(expected);
  }
  for (const { dispose } of new Set([plot, tested.plot])) dispose();
  host.replaceChildren();
  return { colorCount: new Set(expected).size, errors: tested.errors, look: JSON.stringify(tested.look), share, state: JSON.stringify(tested.state), visibleCount };
}
