import { selectRowMask } from '@matthiaslettl/m-charts/client-data-view';
import {
  createDefaultScatterBindings, createDefaultTableBindings, createPlotLink, createScatterClientDataView, createScatterPlot, createTableClientDataView,
  createTablePlot, createTableStreamingPlot, TABLE_CELL_GESTURES, type TableColumns, type TableGestureMap, type TableGesturePreset, type TablePlotInstance,
  type TablePlotOptions, type TablePlotSpec, type TableStreamingPlotInstance,
} from '@matthiaslettl/m-charts/plots';

const host = document.querySelector<HTMLElement>('#host')!;
const settle = (ms = 60) => new Promise<void>((done) => setTimeout(done, ms));

const ZONES = ['city', 'suburbs', 'airport'];
export const createColumns = (count = 200, from = 0): TableColumns => {
  const rows = Array.from({ length: count }, (_, index) => from + index);
  return {
    values: {
      id: Uint32Array.from(rows), name: rows.map((row) => `Name ${row}`), value: Float32Array.from(rows, (row) => (row * 37) % 101),
      zone: rows.map((row) => ZONES[row % 3]!),
    },
  };
};
export const spec: TablePlotSpec = {
  columns: [
    { key: 'id', pinned: true, width: 80 }, { key: 'name', width: 200 }, { bar: true, key: 'value', width: 120 }, { key: 'zone', width: 140 },
  ],
};

let plot: TablePlotInstance;
let log: string[] = [];
/** Rows of every order since the table opened. */
let rowCounts: number[] = [];
let others: { dispose(): void }[] = [];

function listen() {
  log = [];
  rowCounts = [];
  plot.on('rowschange', ({ rowCount }) => rowCounts.push(rowCount));
  plot.on('viewportchange', ({ phase, reason }) => log.push(`${reason} ${phase}`));
  plot.on('selectionchange', ({ selectedCount, tool }) => log.push(`select ${selectedCount} ${tool}`));
  plot.on('cellselectionchange', ({ kind, ranges }) => log.push(`cells ${ranges.length} ${kind}`));
  plot.on('sortchange', ({ sort, source }) => log.push(`sort ${sort.map(({ columnId, direction }) => `${columnId} ${direction}`).join(', ')} ${source}`));
  plot.on('columnlayoutchange', ({ columnId, phase, reason }) => log.push(`${reason} ${columnId} ${phase}`));
  plot.on('viewportundorequest', ({ source }) => log.push(`undo ${source}`));
  plot.on('gesture', ({ gesture, phase, plotId }) => log.push(`${gesture} ${phase} ${plotId}`));
  plot.on('copy', ({ copied, rowCount, truncated }) => log.push(`copy ${rowCount} ${copied}${truncated ? ' truncated' : ''}`));
}

type OpenOptions = Partial<TablePlotOptions> & { cells?: boolean; count?: number; extras?: boolean; gestures?: TableGestureMap; pageScroll?: boolean; preset?: TableGesturePreset };

export async function open({ cells, count = 200, extras = false, gestures, pageScroll, preset, ...options }: OpenOptions = {}) {
  const columns = createColumns(count);
  plot = await createTablePlot(host, {
    columns: extras ? { ...columns, color: Uint32Array.from({ length: count }, (_, row) => (row % 2 === 0 ? 0xff0000ff : 0)) } : columns, spec,
    ...(extras && { checkboxes: true, spec: createExtraSpec() }), ...options,
  });
  plot.use(createDefaultTableBindings({ gestures: cells ? { ...TABLE_CELL_GESTURES, ...gestures } : gestures, pageScroll, preset }));
  listen();
  await settle();
}

export function readCells() {
  const { focusedCell, selectedCellRanges } = plot.commands.getStateSnapshot();
  return {
    focus: focusedCell && [focusedCell.sourceIndex, focusedCell.columnId],
    ranges: selectedCellRanges.map(({ columnIds, sourceIndices }) => [columnIds, [...sourceIndices]]),
    text: plot.commands.getSelectionText(),
  };
}

/** Repeated updates from an app must not steal the active selection or trigger another notification. */
export async function checkCellUpdates() {
  const columns = { sourceIndex: Uint32Array.of(72, 10, 50, 900), values: { x: ['a\tb', 'a"b', 'c\nd', 'd'], y: [3, 5, 1, 2] } };
  const calls: number[] = [];
  await open({
    columns, onCellSelectionChange({ ranges }) {
      calls.push(ranges.length);
      plot.update({ selectedCellRanges: ranges });
    },
    selectedCellRanges: [{ columnIds: ['first'], sourceIndices: Uint32Array.of(72, 50) }],
    spec: { columns: [{ id: 'first', key: 'x' }, { key: 'y', unit: 'm' }] },
  });
  const { commands } = plot;
  const initial = readCells();
  const before = commands.getStateSnapshot();
  commands.selectRows({ sourceIndices: [900] });
  commands.selectCells({ columnIds: ['y'], kind: 'append', rows: { count: 2, mask: Uint32Array.of(0b0110) } });
  plot.update({ selectedSourceIndices: Uint32Array.of(10) });
  const cells = commands.getSelectionText({ headers: true });
  const rows = commands.getSelectionText({ target: 'rows' });
  plot.update({ selectedCellRanges: before.selectedCellRanges });
  const restored = readCells();
  plot.update({ columns: { sourceIndex: Uint32Array.of(50, 72), values: { x: ['A', 'B'], y: [4, 6] } } });
  return { calls, cells, initial, remapped: readCells(), restored, rows };
}

/** Selects rows whose source indices are their numbers and `offset`, also ones that come and go. Returns the selections without it. */
export async function walkNumbers(offset: number) {
  const pick = (count: number): TableColumns => ({ ...createColumns(count), sourceIndex: Uint32Array.from({ length: count }, (_, row) => row + offset) });
  const [few, many] = [pick(90), pick(300)];
  const own = (...rows: number[]) => Uint32Array.from(rows, (row) => row + offset);
  const other = new Uint32Array(4).fill(0x0f0f_0f0f);
  await open({ columns: pick(100) });
  const events: unknown[] = [];
  plot.on('selectionchange', ({ kind, sampleIds, selectedCount, sourceIndices, tool }) => {
    events.push({ kind, sampleIds, selectedCount, sourceIndices: [...sourceIndices].map((index) => index - offset), tool });
  });
  const steps: (() => unknown)[] = [
    () => plot.commands.selectRows({ from: 3, to: 10 }), () => plot.commands.selectRows({ from: 95, kind: 'append', to: 99 }),
    () => plot.update({ columns: few }), () => plot.commands.selectRows({ from: 20, kind: 'append', to: 22 }),
    () => plot.update({ columns: many }), () => plot.commands.toggleRow(4 + offset), () => plot.commands.selectRows({ kind: 'append', sourceIndices: own(250, 7) }),
    () => plot.update({ selectedSourceIndices: own(5, 260, 400) }), () => plot.commands.selectRows({ from: 0, kind: 'append', to: 1 }), () => plot.commands.toggleRow(260 + offset),
    () => plot.update({ columns: few }), () => plot.commands.toggleRow(5 + offset), () => plot.update({ columns: many }), () => plot.commands.selectRows({ from: 0, to: 0 }),
    () => plot.update({ columns: { ...many, activeMask: Uint32Array.from({ length: 10 }, () => 0x5555_5555) } }), () => plot.commands.selectRows({ from: 2, kind: 'append', to: 9 }),
    ...(offset === 0 ? [() => plot.update(selectRowMask(other, 128))] : [() => plot.update({ selectedSourceIndices: own(...Array.from({ length: 128 }, (_, row) => row).filter((row) => row % 8 < 4)) })]),
    () => plot.commands.selectRows({ from: 100, kind: 'append', to: 101 }), () => plot.commands.clearSelection(),
  ];
  const results: unknown[] = [];
  for (const step of steps) {
    step();
    const { selected } = await read();
    results.push({ events: events.splice(0), marks: readMarks(), selected: selected.map((index) => index - offset), text: await plot.commands.getSelectionText() });
  }
  return results;
}

/** Counts how often elements were filled and emptied, to see that scrolling only touches new rows. */
export const renders = { cleaned: 0, filled: 0 };
const createExtraSpec = (): TablePlotSpec => {
  Object.assign(renders, { cleaned: 0, filled: 0 });
  return {
    columns: [
      ...spec.columns.slice(0, 1),
      {
        id: 'info', width: 60, render(element, { sourceIndex }) {
          renders.filled += 1;
          const button = document.createElement('button');
          button.textContent = `i${sourceIndex}`;
          button.addEventListener('click', () => log.push(`info ${sourceIndex}`));
          element.replaceChildren(button);
          return () => { renders.cleaned += 1; };
        },
      },
      { ...spec.columns[1]!, cellStyle: (_, row) => (row === 1 ? { backgroundColor: '#00ff00', color: '#ffffff' } : undefined) },
      ...spec.columns.slice(2),
    ],
  };
};

export const update = async (options: Parameters<TablePlotInstance['update']>[0]) => {
  plot.update(options);
  await settle();
};
export const replaceAll = (count: number) => update({ columns: createColumns(count), selectedSourceIndices: new Uint32Array() });
export const updateColumns = (count: number) => update({ columns: createColumns(count) });

type Commands = TablePlotInstance['commands'];
export async function run<K extends keyof Commands>(name: K, ...args: unknown[]) {
  const result = await (plot.commands[name] as (...values: unknown[]) => unknown)(...args);
  await settle();
  return result !== null && typeof result === 'object' && 'nodeType' in result ? null : result as Awaited<ReturnType<Commands[K]>>;
}

export async function takeLog() {
  await settle();
  return log.splice(0);
}

export async function read() {
  await settle();
  const { columnLayout, focusedCell, hoverSourceIndex, rowCount, selectedSourceIndices, sort, viewport } = plot.commands.getStateSnapshot();
  return {
    columns: columnLayout.map(({ hidden, id }) => (hidden ? `(${id})` : id)), focus: focusedCell && [focusedCell.position, focusedCell.columnId], hover: hoverSourceIndex,
    rowCount, rowHeight: viewport.rowHeight, selected: [...selectedSourceIndices], sort: sort.map(({ columnId, direction }) => `${columnId} ${direction}`),
    top: Math.round(viewport.top * 100) / 100, widths: Object.fromEntries(columnLayout.map(({ id, width }) => [id, width])), zoomed: viewport.rows?.count ?? null,
  };
}
/** The source index of the first rows. */
export const firstRows = async (count = 4) => {
  await settle();
  return Array.from({ length: count }, (_, position) => plot.commands.getSourceIndex(position));
};

export const takeRowCounts = () => rowCounts.splice(0);

/** First and last marked pixel beside the scrollbar, or null without a mark. */
export function readMarks(): readonly [number, number] | null {
  const marks = host.querySelector<HTMLCanvasElement>('.table-plot-scrollbar-y canvas')!;
  const { data } = marks.getContext('2d')!.getImageData(0, 0, 1, marks.height);
  const marked = Array.from({ length: marks.height }, (_, y) => y).filter((y) => data[y * 4 + 3]! > 0);
  return marked.length === 0 ? null : [marked[0]!, marked.at(-1)!];
}

/** Pixels of the scrollbar for each line of its marks. They are blurred unless it is 1. */
export async function readMarkHeight(): Promise<number> {
  await settle();
  const marks = host.querySelector<HTMLCanvasElement>('.table-plot-scrollbar-y canvas')!;
  return marks.getBoundingClientRect().height / marks.height;
}

/** Lines of the canvas whose color changes with `change`, as a share of the height. */
export async function findChangedLines(change: () => unknown): Promise<readonly number[]> {
  const { canvas } = plot;
  const readLines = () => canvas.getContext('2d')!.getImageData(canvas.width - 40, 0, 1, canvas.height).data;
  await settle();
  const before = readLines();
  change();
  await settle();
  const after = readLines();
  return Array.from({ length: canvas.height }, (_, y) => y).filter((y) => [0, 1, 2, 3].some((at) => before[y * 4 + at] !== after[y * 4 + at])).map((y) => y / canvas.height);
}
export const findJump = (sourceIndex: number) => findChangedLines(() => plot.commands.scrollToRow({ sourceIndex }));

/** Columns that are no typed arrays need a sort of all rows before the first ones can show. */
const createUnsearchable = (count: number, modulus: number) => Array.from({ length: count }, (_, row) => (row * 37) % modulus);

/** Sorts of many numbers show the right rows at once, before and after the whole order is known. */
/** Without memory for a list of all rows, the search has to do. */
export async function sortMany(hasMemory = true) {
  const count = 1_500_000;
  const value = Float32Array.from({ length: count }, (_, row) => (row * 7919) % 1_000_003 / 7);
  const kind = Uint8Array.from({ length: count }, (_, row) => row % 3);
  const plain = Array.from({ length: count }, (_, row) => row).sort((left, right) => kind[right]! - kind[left]! || value[left]! - value[right]! || left - right);
  const view = createTableClientDataView({ columns: { values: { kind, value } } });
  plot = await createTablePlot(host, { clientView: { view }, columns: { values: { kind, value } } });
  const { commands } = plot;
  const places = [0, 1, 777_777, count - 1];
  const readRows = () => places.map((position) => commands.getSourceIndex(position)!);
  let changes = 0;
  plot.on('rowschange', () => { changes += 1; });
  let refusals = 0;
  const { Uint32Array: List } = globalThis;
  if (!hasMemory) {
    globalThis.Uint32Array = new Proxy(List, {
      construct(target, args: readonly unknown[]) {
        if (typeof args[0] !== 'number' || args[0] < count) return Reflect.construct(target, args);
        refusals += 1;
        throw new RangeError('Array buffer allocation failed');
      },
    });
  }
  void commands.setSort([{ columnId: 'kind', direction: 'descending' }, { columnId: 'value', direction: 'ascending' }]);
  const isReady = !commands.getStateSnapshot().isOrdering;
  const isRight = () => readRows().every((row, index) => row === plain[places[index]!]);
  const results = { isReady, isRight: isRight(), rowPosition: commands.getRowPosition(plain[1234]!) };
  const selected = commands.selectRows({ from: 10, to: 700_000 })!;
  const isSelectionRight = selected.selectedCount === 699_991 && [...selected.sourceIndices.subarray(0, 1000)].every((row) => hasPlace(row, 10, 700_000));
  function hasPlace(row: number, from: number, to: number) {
    const position = plain.indexOf(row);
    return position >= from && position <= to;
  }
  commands.showOverview();
  // The overview reads all rows in the background.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  commands.fitRows();
  await settle();
  const later = { isRight: isRight(), text: commands.getSelectionText({ maxRows: 2 }).split('\n').length };
  view.addFilter({ id: 'low', predicate: { field: 'value', max: 1000, min: 0, op: 'between' } });
  const low = plain.filter((row) => value[row]! <= 1000);
  const filtered = { count: commands.getLayout().rowCount === low.length, isRight: [0, 5000, low.length - 1].every((at) => commands.getSourceIndex(at) === low[at]) };
  await settle();
  globalThis.Uint32Array = List;
  return { ...results, changes, filtered, isSelectionRight, later, refusals };
}

/** Marks of a selection among many sorted rows, and how many lists of all rows they need. */
export async function markMany() {
  const count = 1_500_000;
  const value = Float32Array.from({ length: count }, (_, row) => (row % 50 === 0 ? NaN : (row * 7919) % 1_000_003));
  const kind = Uint8Array.from({ length: count }, (_, row) => row % 3);
  plot = await createTablePlot(host, {
    checkboxes: true, columns: { values: { kind, value } },
    sort: [{ columnId: 'kind', direction: 'descending' }, { columnId: 'value', direction: 'ascending' }],
  });
  const { commands } = plot;
  const box = host.querySelector<HTMLInputElement>('.table-plot-select-all input')!;
  let lists = 0;
  const { Uint32Array: List } = globalThis;
  globalThis.Uint32Array = new Proxy(List, {
    construct(target, args: readonly unknown[]) {
      const [size] = args;
      if (args.length === 1 && (size instanceof ArrayBuffer ? size.byteLength / 4 : Number(size)) >= count) lists += 1;
      return Reflect.construct(target, args);
    },
  });
  // Longer than the page waits before it makes a list.
  const look = async () => {
    await settle(600);
    return { box: box.indeterminate ? 'some' : box.checked ? 'all' : 'none', lists, marks: readMarks() };
  };
  commands.selectRows({ from: count / 2, to: count * 0.75 });
  const half = await look();
  plot.update({ selectedSourceIndices: Uint32Array.from({ length: count / 3 }, (_, row) => row * 3 + 2) });
  const kinds = await look();
  host.style.height = '300px';
  const resized = await look();
  host.style.height = '';
  await look();
  plot.update({ selectedSourceIndices: Uint32Array.of(2) });
  const single = await look();
  commands.clearSelection();
  const none = await look();
  commands.selectRows({ from: count / 2, to: count * 0.75 });
  commands.showOverview();
  await look();
  const overview = await look();
  globalThis.Uint32Array = List;
  return { half, kinds, none, overview: { ...overview, lists: overview.lists > 0 }, resized, single };
}

/** Rows on the screen before the first sort of many rows is ready, and what a zoom reports while another one runs. */
export async function openManyFiltered() {
  const count = 4_000_000;
  const columns = { values: { value: createUnsearchable(count, 101) } };
  const activeMask = new Uint32Array(Math.ceil(count / 32)).fill(0x5555_5555);
  plot = await createTablePlot(host, { columns: { ...columns, activeMask }, sort: [{ columnId: 'value', direction: 'ascending' }] });
  const first = { isOrdering: plot.commands.getStateSnapshot().isOrdering, rowCount: plot.commands.getLayout().rowCount };
  while (plot.commands.getStateSnapshot().isOrdering) await settle();
  plot.commands.setViewport({ top: 500 });
  const zooms: { readonly rows: number; readonly top: number }[] = [];
  plot.on('viewportchange', ({ reason, viewport }) => {
    if (reason === 'rectangle-zoom') zooms.push({ rows: plot.commands.getLayout().rowCount, top: viewport.top });
  });
  const target = plot.commands.zoomToRows({ from: 0, to: 199_999 })!;
  // The sort overtakes the zoom, whose rows still have to be reported.
  void plot.commands.setSort([{ columnId: 'value', direction: 'descending' }]);
  while (plot.commands.getStateSnapshot().isOrdering) await settle();
  const { rowHeight, top } = plot.commands.getStateSnapshot().viewport;
  return { first, isAsPromised: target.top === top && Math.abs(target.rowHeight - rowHeight) < 1e-9, top, zooms };
}

/** What a page stores, over two visits with a change in each. */
export async function storeUnpinned() {
  let stored: TablePlotOptions['columnLayout'];
  const visit = async (change: () => void) => {
    await open({ columnLayout: stored });
    plot.on('columnlayoutchange', ({ layout }) => { stored = layout; });
    change();
    const { pinnedWidthCssPx } = plot.commands.getLayout();
    await close();
    return pinnedWidthCssPx;
  };
  return [
    await visit(() => plot.commands.setColumnPinned('id', false)), await visit(() => plot.commands.setColumnWidth({ columnId: 'zone', width: 90 })),
    await visit(() => undefined),
  ];
}

/** An application can fill the same arrays again, or change which row has which number. */
export async function refillRows() {
  const values = { value: Float32Array.of(3, 2, 1) };
  plot = await createTablePlot(host, { columns: { values }, sort: [{ columnId: 'value', direction: 'ascending' }] });
  const before = await firstRows(3);
  values.value.set([1, 2, 3]);
  await update({ columns: { values } });
  const after = await firstRows(3);
  await update({ columns: { sourceIndex: Uint32Array.of(40, 41, 42), values } });
  plot.commands.setHoverSourceIndex(40);
  await update({ columns: { sourceIndex: Uint32Array.of(42, 41, 40), values } });
  const hover = plot.commands.getStateSnapshot().hoverSourceIndex;
  const sourceIndex = Uint32Array.of(10, 11, 12);
  await update({ columns: { sourceIndex, values }, selectedSourceIndices: Uint32Array.of(10), sort: [] });
  sourceIndex.reverse();
  await update({ columns: { sourceIndex, values } });
  const copied = plot.commands.getSelectionText();
  const position = plot.commands.getRowPosition(10);
  await close();
  // Another table with the same array must not use what the first one knew about it.
  sourceIndex.reverse();
  plot = await createTablePlot(host, { columns: { sourceIndex, values } });
  const recreated = [plot.commands.getRowPosition(10)];
  await close();
  sourceIndex.reverse();
  const columns = { sourceIndex, values };
  plot = await createTablePlot(host, { clientView: { view: createTableClientDataView({ columns }) }, columns });
  recreated.push(plot.commands.getRowPosition(10));
  return { after, before, copied, hover, position, recreated };
}

/** Takes one row out of a selection of three while a filter hides the last one. */
export async function toggleHidden() {
  const columns = createColumns();
  const view = createTableClientDataView({ columns });
  await open({ checkboxes: true, clientView: { view }, columns });
  await run('selectRows', { sourceIndices: [0, 1, 2] });
  view.addFilter({ id: 'few', predicate: { field: 'id', op: 'lt', value: 2 } });
  await run('toggleRow', 0);
  const boxes: number[][] = [];
  for (let click = 0; click < 2; click += 1) {
    host.querySelector<HTMLInputElement>('.table-plot-select-all input')!.click();
    boxes.push((await read()).selected);
  }
  view.removeFilter('few');
  const own = (await read()).selected;
  await close();
  const link = await openLinked(true);
  link.select([1, 2]);
  await run('toggleRow', 1);
  return { boxes, linked: (await read()).selected, own };
}

/** A stored layout goes back to what it was, also for a column that is hidden or pinned by now. */
export async function restoreLayout() {
  await open();
  const { columnLayout } = plot.commands.getStateSnapshot();
  plot.commands.setColumnHidden('value', true);
  plot.commands.setColumnPinned('zone', true);
  await update({ columnLayout });
  return plot.commands.getLayout().columns.map(({ columnId, isPinned }) => (isPinned ? `${columnId}!` : columnId));
}

/** Rows that arrive while many others are sorted, before the stream ends. */
export async function streamDuringSort() {
  let end = () => {};
  const isEnded = new Promise<void>((done) => { end = done; });
  const batches = {
    async *[Symbol.asyncIterator]() {
      yield { columns: { values: { value: Float32Array.from({ length: 2_000_000 }, (_, row) => 2_000_000 - row) } } };
      yield { columns: { values: { value: Float32Array.of(0) } } };
      await isEnded;
    },
  };
  const streamed = await createTableStreamingPlot(host, { dataSource: { batches }, sort: [{ columnId: 'value', direction: 'ascending' }] });
  plot = streamed;
  while (streamed.streaming.getProgress().loadedCount < 2_000_001 || plot.commands.getStateSnapshot().isOrdering) await settle();
  const rows = await firstRows(2);
  end();
  await streamed.streaming.done;
  return rows;
}

/** Later batches with wider numbers, and one that means something else by the same codes. */
export async function streamOtherEncoding() {
  const createBatch = (first: number, value: string) => ({
    columns: {
      axisByColumn: {
        zone: {
          categories: [{ encoded: 0, label: value, value }], columnKey: 'zone', domain: { max: 1, min: 0 }, kind: 'categorical' as const, parameterName: 'zone', title: 'Zone',
        },
      },
      values: { row: Uint32Array.of(first), zone: Uint8Array.of(0) },
    },
  });
  const batches = {
    async *[Symbol.asyncIterator]() {
      yield createBatch(1, 'city');
      yield createBatch(1_000_000_000, 'city');
      yield createBatch(2, 'airport');
    },
  };
  const streamed = await createTableStreamingPlot(host, { dataSource: { batches } });
  plot = streamed;
  const readWidth = () => plot.commands.getStateSnapshot().columnLayout[0]!.width!;
  const before = readWidth();
  const error = await streamed.streaming.done.then(() => null, (reason: Error) => reason.message);
  return { error, isWider: readWidth() > before, rows: plot.commands.getLayout().rowCount };
}

/** The first rows after a later batch has other labels for some codes, or the first one for a code that is there already. */
export async function streamLabels(before: readonly string[], after: readonly string[]) {
  const createBatch = (count: number, labels: readonly string[]) => ({
    columns: {
      axisByColumn: {
        zone: {
          categories: labels.map((label, encoded) => ({ encoded, label, value: `z${encoded}` })), columnKey: 'zone', domain: { max: 1, min: 0 }, kind: 'categorical' as const,
          parameterName: 'zone', title: 'Zone',
        },
      },
      values: { zone: Uint8Array.from({ length: count }, (_, row) => row % 2) },
    },
  });
  const batches = {
    async *[Symbol.asyncIterator]() {
      yield createBatch(900, before);
      await settle(300);
      yield createBatch(2, after);
    },
  };
  const streamed = await createTableStreamingPlot(host, { dataSource: { batches }, sort: [{ columnId: 'zone', direction: 'ascending' }] });
  plot = streamed;
  await streamed.streaming.done;
  return firstRows(3);
}

/** What a copy has while the rows still show in their last order. */
export async function copyWhileSorting() {
  const count = 250_000;
  const values = { text: Array.from({ length: count }, (_, row) => `t${row % 5}`), value: Uint32Array.from({ length: count }, (_, row) => count - row) };
  plot = await createTablePlot(host, { columns: { values }, sort: [{ columnId: 'value', direction: 'ascending' }] });
  plot.commands.selectRows({ from: 0, to: 2 });
  plot.commands.setSort([{ columnId: 'text', direction: 'ascending' }]);
  const { isOrdering } = plot.commands.getStateSnapshot();
  return { isOrdering, text: plot.commands.getSelectionText() };
}

/** Marks of sorted times on a device without memory for a list of all rows, and whether fewer rows need such a list. */
export async function markTimes() {
  const count = 1_500_000;
  const time = BigInt64Array.from({ length: count }, (_, row) => BigInt((row * 7919) % 1_000_003));
  plot = await createTablePlot(host, { checkboxes: true, columns: { values: { time } }, sort: [{ columnId: 'time', direction: 'ascending' }] });
  const { commands } = plot;
  const box = host.querySelector<HTMLInputElement>('.table-plot-select-all input')!;
  const { Uint32Array: List } = globalThis;
  let lists = 0;
  globalThis.Uint32Array = new Proxy(List, {
    construct(target, args: readonly unknown[]) {
      if (args.length === 1 && args[0] === count) {
        lists += 1;
        throw new RangeError('Array buffer allocation failed');
      }
      return Reflect.construct(target, args);
    },
  });
  try {
    commands.selectRows({ from: 0, to: 3 });
    await settle(30);
    const early = box.indeterminate;
    await settle(1200);
    const few = readMarks();
    commands.selectRows({ from: count / 2, to: count * 0.75 });
    await settle(1200);
    const half = { box: box.indeterminate, marks: readMarks() };
    const listsBefore = lists;
    plot.update({ columns: { values: { time: BigInt64Array.of(3n, 1n, 2n) } } });
    return { early, few, half, rows: await firstRows(3), shrinkLists: lists - listsBefore, triedList: listsBefore > 0 };
  } finally {
    globalThis.Uint32Array = List;
  }
}

/** Whether the overview of a stream ends up as that of the same rows at once. */
export async function streamOverview(sort: TablePlotOptions['sort'] = []) {
  const count = 300_000;
  const values = {
    value: Float32Array.from({ length: count }, (_, row) => (row % 50 === 7 ? Number.NaN : Math.sin(row / 9_000) * (row % 40) + row / 60_000)),
    zone: Array.from({ length: count }, (_, row) => ZONES[row < 200_000 ? (row >> 14) % 2 : row % 3]!),
  };
  const cut = (from: number, to: number): TableColumns => ({ values: { value: values.value.subarray(from, to), zone: values.zone.slice(from, to) } });
  const batches = {
    async *[Symbol.asyncIterator]() {
      for (const [from, to] of [[0, 150_000], [150_000, 150_010], [150_010, 200_000], [200_000, 299_000], [299_000, count]] as const) {
        yield { columns: cut(from, to) };
        await settle(150);
      }
    },
  };
  const selectedSourceIndices = Uint32Array.from({ length: 5_000 }, (_, index) => 20_000 + index);
  const look = async () => {
    await settle(400);
    const { canvas } = plot;
    return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const streamed = await createTableStreamingPlot(host, { dataSource: { batches }, selectedSourceIndices, sort });
  plot = streamed;
  plot.commands.showOverview();
  await streamed.streaming.done;
  const own = await look();
  await close();
  plot = await createTablePlot(host, { columns: cut(0, count), selectedSourceIndices, sort });
  plot.commands.showOverview();
  const expected = await look();
  return { colors: new Set(new Uint32Array(expected.buffer)).size, different: own.filter((value, index) => value !== expected[index]).length };
}

/** Batches that would change what the numbers before them mean. */
export async function streamLateEncoding() {
  const axis = { columnKey: 'value', domain: { max: 1, min: 0 }, kind: 'numeric' as const, parameterName: 'value', title: 'Value' };
  const yes = { ...axis, categories: [{ encoded: 3, label: 'Yes', value: 'yes' }] };
  const errors: string[] = [];
  for (const [first, second] of [
    [undefined, { ...axis, encodedScale: 100 }], [undefined, { ...axis, indexDisplay: { sourceValues: Float32Array.of(1) } }], [undefined, axis],
    [{ ...yes, kind: 'categorical' as const }, { ...yes, kind: 'boolean' as const }],
  ] as const) {
    const batches = {
      async *[Symbol.asyncIterator]() {
        yield { columns: { ...(first && { axisByColumn: { value: first } }), values: { value: Float32Array.of(3) } } };
        yield { columns: { axisByColumn: { value: second }, values: { value: Float32Array.of(4) } } };
      },
    };
    const streamed = await createTableStreamingPlot(host, { dataSource: { batches } });
    plot = streamed;
    errors.push(await streamed.streaming.done.then(() => 'none', (reason: Error) => reason.message));
    await close();
  }
  return errors;
}

/** Marks for a row that only comes with a later batch, and the overview of a sorted stream. */
export async function streamLateMarks() {
  await openStream('expand', [{ columnId: 'id', direction: 'ascending' }], { hoverSourceIndex: 45, selectedSourceIndices: Uint32Array.of(45) });
  const { top } = plot.commands.getStateSnapshot().viewport;
  await feed(20);
  const marks = { copied: plot.commands.getSelectionText().split('\t')[0], hover: plot.commands.getStateSnapshot().hoverSourceIndex };
  // Taking out a row keeps the ones that are still to come, and a cleared hover stays away.
  await update({ hoverSourceIndex: 70, selectedSourceIndices: Uint32Array.of(3, 45, 70) });
  plot.commands.clearHover();
  plot.commands.toggleRow(3);
  plot.commands.showOverview();
  await feed(200);
  const { rowCount, viewport } = plot.commands.getStateSnapshot();
  const { bodyHeightCssPx } = plot.commands.getLayout();
  const later = { hover: plot.commands.getStateSnapshot().hoverSourceIndex, selected: plot.commands.getSelectionText().split('\n').map((line) => line.split('\t')[0]) };
  return { later, marks, rowCount, showsAll: Math.round(bodyHeightCssPx / viewport.rowHeight) === rowCount, top };
}

/** Automatic widths after new values and another font, and what stays after an error. */
export async function refit() {
  plot = await createTablePlot(host, { columns: { values: { name: [], value: new Float32Array() } } });
  const readWidths = () => plot.commands.getStateSnapshot().columnLayout.map(({ width }) => width!);
  const isFitted = () => {
    const before = readWidths();
    plot.commands.fitColumn();
    return before.every((width, index) => width === readWidths()[index]);
  };
  const values = { name: ['a long name of somebody', 'b'], value: Float32Array.of(1_234_567, 2) };
  const empty = readWidths();
  await update({ columns: { values } });
  const filled = readWidths();
  await update({ font: { size: 18 }, numberFont: { size: 18 } });
  const large = readWidths();
  const fits = isFitted();
  await close();
  // Another language, a longer format and a least width.
  const zones = { values: { value: Float32Array.of(1, 2) } };
  plot = await createTablePlot(host, { columns: zones, spec: { columns: [{ key: 'value', label: 'A' }] } });
  const short = readWidths()[0]!;
  const longSpec: TablePlotSpec = { columns: [{ format: (value) => `${String(value)} kilometers per hour`, key: 'value', label: 'Average speed' }] };
  await update({ spec: longSpec });
  const isLonger = readWidths()[0]! > short && isFitted();
  await close();
  plot = await createTablePlot(host, { columns: zones, spec: { columns: [{ key: 'value', minWidth: 450 }] } });
  const least = readWidths()[0];
  let error = '';
  try {
    plot.update({ columns: { values: { name: ['a'], value: Float32Array.of(1) } }, sort: [{ columnId: 'other', direction: 'ascending' }] });
  } catch (reason) {
    error = (reason as Error).message;
  }
  return { error, fits, isLonger, least, grows: [0, 1].every((at) => empty[at]! < filled[at]! && filled[at]! < large[at]!), text: plot.commands.getLayout().rowCount };
}

/** Rows with ids that an application deletes while they are selected. */
export async function deleteSelected() {
  const createRows = (count: number): TableColumns => ({ ids: Array.from({ length: count }, (_, row) => `r${row}`), values: { id: Uint32Array.from({ length: count }, (_, row) => row) } });
  plot = await createTablePlot(host, { checkboxes: true, columns: createRows(10) });
  plot.commands.selectRows({ sourceIndices: [2, 8, 9] });
  await update({ columns: createRows(8) });
  const event = plot.commands.toggleRow(1)!;
  const removed = { ids: event.sampleIds, selected: [...event.sourceIndices] };
  // Rows of another page are not here, but stay selected.
  await update({ columns: { ...createRows(3), sourceIndex: Uint32Array.of(10, 11, 12), ids: ['a', 'b', 'c'] }, selectedSourceIndices: Uint32Array.of(5, 20) });
  const paged = plot.commands.toggleRow(11)!;
  const readSelected = () => [...plot.commands.getStateSnapshot().selectedSourceIndices];
  plot.commands.toggleRow(11);
  const untoggled = readSelected();
  const box = host.querySelector<HTMLInputElement>('.table-plot-select-all input')!;
  box.click();
  const all = readSelected();
  box.click();
  return { all, none: readSelected(), paged: { ids: paged.sampleIds, selected: [...paged.sourceIndices] }, removed, untoggled };
}

/** Widths that follow a formula of a client view, a column that comes back, and a default spec that stays the same one. */
export async function refitView() {
  const columns: TableColumns = { values: { value: Float32Array.of(1.5, 2) } };
  const view = createTableClientDataView({ columns });
  plot = await createTablePlot(host, { clientView: { view }, columns });
  const button = document.createElement('button');
  button.style.width = '80px';
  plot.commands.getHeaderSlot('value')!.append(button);
  const readWidth = (at = 0) => plot.commands.getStateSnapshot().columnLayout[at]!.width!;
  const reasons: string[] = [];
  plot.on('rowschange', ({ reason }) => reasons.push(reason));
  const before = readWidth();
  view.addFilter({ id: 'low', predicate: { field: 'value', op: 'lt', value: 2 } });
  await settle();
  const isStable = readWidth() === before;
  view.addTransformation({ factor: 1e9, id: 'larger', input: 'value', offset: 0, op: 'affine', output: 'value' });
  await settle();
  const grows = readWidth() > before;
  await close();
  const values = { a: [1], b: [2] };
  plot = await createTablePlot(host, { columns: { values }, spec: { columns: [{ key: 'a' }, { key: 'b' }] } });
  await update({ spec: { columns: [{ key: 'a' }] } });
  await update({ spec: { columns: [{ key: 'a' }, { key: 'b', width: 200 }] } });
  return { grows, isStable, returned: readWidth(1), reasons };
}

/** Formulas behind a filter against a table with the values that they have, and nothing for the hidden rows. True for equal pictures. */
export async function showCalculated(rowCount: number): Promise<readonly boolean[]> {
  // Hidden rows have larger numbers, other decimals and other texts.
  const isOdd = (row: number, part: number) => row % part === 0;
  const amount = Float64Array.from({ length: rowCount }, (_, row) => (isOdd(row, 5) ? 1e7 + row / 8 : isOdd(row, 3) ? -300 : (row * 7919) % 100));
  const part = Uint8Array.from({ length: rowCount }, (_, row) => (isOdd(row, 5) ? 2 : isOdd(row, 3) ? 1 : 0));
  const literal = (value: string | null) => ({ op: 'literal', value }) as const;
  const labels = [['small', 40], ['medium', 70], [null, 90]] as const;
  const getLabel = (value: number) => (value > 1e6 ? 'hidden' : labels.find(([, end]) => value < end)?.[0] ?? (value < 90 ? null : 'large'));
  const source: TableColumns = { values: { amount, label: amount, part } };
  const look = {
    rowHeight: 28, spec: { columns: [{ bar: true, key: 'amount', width: 200 }, { key: 'label', width: 150 }, { id: 'plain', key: 'amount' }] } satisfies TablePlotSpec,
  };
  const pictures = async () => {
    const read = async () => {
      await settle(300);
      return plot.canvas.toDataURL();
    };
    plot.commands.setViewport({ rowHeight: 28, top: 0 });
    const rows = await read();
    plot.commands.showOverview();
    return [rows, await read()];
  };
  const showExpected = async (last: number) => {
    const activeMask = new Uint32Array(Math.ceil(rowCount / 32));
    for (let row = 0; row < rowCount; row += 1) if (part[row]! <= last) activeMask[row >>> 5]! |= 1 << (row & 31);
    const shown = Array.from(amount, (value, row) => (part[row]! <= last ? value * 0.5 : Number.NaN));
    plot = await createTablePlot(host, { ...look, columns: { activeMask, values: { amount: Float64Array.from(shown), label: shown.map((value) => (Number.isNaN(value) ? null : getLabel(value * 2))), part } } });
    const expected = await pictures();
    await close();
    return expected;
  };
  const wanted = [await showExpected(0), await showExpected(1), await showExpected(2)];
  const filter = (last: number) => ({ id: 'part', predicate: { field: 'part', op: 'lte', value: last } }) as const;
  const state = (last: number): NonNullable<Parameters<typeof createTableClientDataView>[0]['state']> => ({
    filters: [filter(last)],
    transformations: [
      {
        expression: {
          branches: [{ value: literal('hidden'), when: { field: 'amount', op: 'gt', value: 1e6 } }, ...labels.map(([value, end]) => ({ value: literal(value), when: { field: 'amount', op: 'lt', value: end } as const }))],
          fallback: literal('large'), op: 'case',
        }, id: 'label', op: 'calculate', output: 'label',
      },
      { factor: 0.5, id: 'half', input: 'amount', offset: 0, op: 'affine', output: 'half' },
    ],
  });
  const view = createTableClientDataView({ columns: source, state: state(0) });
  plot = await createTablePlot(host, { ...look, clientView: { fieldByKey: { amount: 'half' }, view }, columns: source });
  const equal: boolean[] = [];
  for (const last of [0, 1, 2, 0]) {
    view.updateFilter('part', filter(last));
    const shown = await pictures();
    equal.push(...shown.map((picture, index) => picture === wanted[last]![index]));
  }
  await close();
  async function* batches() {
    const ends = [0, 0.4, 0.401, 0.9, 1].map((share) => Math.floor(rowCount * share));
    for (const [index, start] of ends.slice(0, -1).entries()) {
      const cut = <Values extends Float64Array | Uint8Array>(values: Values) => values.slice(start, ends[index + 1]) as Values;
      yield { columns: { values: { amount: cut(amount), label: cut(amount), part: cut(part) } } };
      await settle(150);
    }
  }
  for (const last of [0, 1]) {
    const streamed = await createTableStreamingPlot(host, { ...look, clientView: { fieldByKey: { amount: 'half' }, state: state(last) }, dataSource: { batches: batches() } });
    plot = streamed;
    await streamed.streaming.done;
    const shown = await pictures();
    equal.push(...shown.map((picture, index) => picture === wanted[last]![index]));
    if (last === 0) await close();
  }
  return equal;
}

/** What the overview keeps: its last row, texts for screen readers, and all rows when a scrollbar appears or the page hides it. */
export async function keepOverview(height: number) {
  host.style.height = `${height}px`;
  const count = 100_001;
  const id = Uint32Array.from({ length: count }, (_, row) => row);
  const value = new Float32Array(count).fill(1);
  value[count - 1] = 1000;
  plot = await createTablePlot(host, {
    columns: { values: { id, value } },
    spec: { columns: [{ key: 'id', render: (element, { text }) => { element.textContent = text; }, width: 400 }, { bar: true, key: 'value', width: 385 }] },
  });
  await settle(300);
  plot.commands.showOverview();
  await settle(600);
  const marked = await findChangedLines(() => plot.commands.selectRows({ sourceIndices: [count - 1] }));
  const hasTexts = host.querySelector('.table-plot-mirror [role=gridcell]')?.textContent !== '' && host.querySelector('.table-plot-mirror [aria-owns]') === null;
  const showsAll = () => {
    const { bodyHeightCssPx, viewport } = plot.commands.getLayout();
    return Math.abs(bodyHeightCssPx / viewport.rowHeight - count) < 1;
  };
  const heights: number[] = [];
  plot.on('viewportchange', ({ viewport }) => heights.push(viewport.rowHeight));
  // The application hears of each new height, once.
  const reports = async (changes: Parameters<typeof update>[0]) => {
    heights.length = 0;
    await update(changes);
    return showsAll() && heights.length === 1 && heights[0] === plot.commands.getLayout().viewport.rowHeight;
  };
  const isReported = [
    await reports({ spec: { columns: [{ key: 'id', width: 400 }, { bar: true, key: 'value', width: 450 }] } }),
    await reports({ spec: { columns: [{ key: 'id', width: 400 }, { bar: true, key: 'value', width: 385 }] } }),
    await reports({ checkboxes: true }),
  ];
  const withScrollbar = showsAll();
  host.style.display = 'none';
  await settle();
  host.style.display = '';
  await settle();
  const afterHiding = showsAll();
  // Three rows fit at their normal height, but only as long as there are no more.
  const activeMask = new Uint32Array(Math.ceil(count / 32));
  activeMask[0] = 0b111;
  await update({ columns: { activeMask, values: { id, value } } });
  const few = plot.commands.getLayout().viewport.rowHeight;
  await update({ columns: { values: { id, value } } });
  const afterFilter = showsAll();
  await update({ columns: { activeMask, values: { id, value } } });
  plot.commands.setViewport({ rowHeight: 28 });
  await update({ columns: { values: { id, value } } });
  const afterReset = plot.commands.getLayout().viewport.rowHeight;
  await close();
  // A table can start behind a tab.
  host.style.display = 'none';
  plot = await createTablePlot(host, { columns: { values: { id, value } }, viewport: { rowHeight: 4, top: 5000 } });
  await settle();
  host.style.display = '';
  await settle();
  const { rowHeight, top } = plot.commands.getLayout().viewport;
  // More room also shows lower rows, and the application hears of it.
  plot.commands.setViewport({ top: count });
  let known = plot.commands.getLayout().viewport;
  plot.on('viewportchange', ({ viewport }) => { known = viewport; });
  host.style.height = `${height + 100}px`;
  await settle();
  const knowsSize = known === plot.commands.getLayout().viewport && known.top < count - (height + 50) / 4 + 9;
  return { afterFilter, afterHiding, afterReset, few, hasTexts, isLastMarked: marked.length > 0, isReported, knowsSize, started: { rowHeight, top }, withScrollbar };
}

/** Whether a line of the overview shows the average of all its rows, here half of them with the largest value. */
export async function averageLines() {
  plot = await createTablePlot(host, { columns: { values: { value: new Float32Array(1) } }, spec: { columns: [{ bar: true, key: 'value', width: 400 }] } });
  const count = plot.canvas.height * 16;
  await update({ columns: { values: { value: Float32Array.from({ length: count }, (_, row) => (row + 1) % 2) } } });
  plot.commands.showOverview();
  await settle(300);
  const read = (share: number) => {
    const { data } = plot.canvas.getContext('2d')!.getImageData(Math.round(400 * share), 0, 1, plot.canvas.height);
    return new Set(new Uint32Array(data.buffer));
  };
  const [solid, light] = [read(0.25), read(0.75)];
  return { colors: [solid.size, light.size], isHalf: [...solid][0] !== [...light][0] };
}

/** The last view that the table reports after new data that comes with a place, also when the application passes every view back. */
export async function updateWithPlace(isControlled: boolean) {
  const results: unknown[] = [];
  const check = async (prepare: () => void, count: number, viewport: { rowHeight?: number; rows?: null; top: number }) => {
    await open({ count: 1000 });
    prepare();
    let known = plot.commands.getLayout().viewport;
    plot.on('viewportchange', (event) => {
      known = event.viewport;
      if (isControlled) plot.update({ viewport: event.viewport });
    });
    await update({ columns: createColumns(count), viewport });
    const { top } = plot.commands.getLayout().viewport;
    results.push({ isKnown: known.top === top || log.every((entry) => !entry.includes('commit')), top });
    await close();
  };
  await check(() => { plot.commands.setViewport({ top: 900 }); log = []; }, 100, { top: 0 });
  await check(() => { plot.commands.zoomToRows({ from: 0, to: 4 }); log = []; }, 2000, { rowHeight: 28, rows: null, top: 50 });
  return results;
}

/** A place for rows that are still sorted in the background, after a filter and after a zoom, and when somebody scrolls first. */
export async function updateManyWithPlace() {
  const createMany = (count: number): TableColumns => ({ values: { value: createUnsearchable(count, 10_007) } });
  const sort = [{ columnId: 'value', direction: 'ascending' }] as const;
  const ready = async () => { while (plot.commands.getStateSnapshot().isOrdering) await settle(); };
  const tops: number[] = [];
  for (const prepare of [() => {}, () => plot.commands.zoomToRows({ from: 0, to: 3 })]) {
    plot = await createTablePlot(host, { columns: createMany(1000), sort });
    prepare();
    // The application knows the place that it passed, so any report would be a wrong one.
    plot.on('viewportchange', ({ viewport }) => tops.push(-viewport.top));
    plot.update({ columns: createMany(400_000), viewport: { rows: null, top: 5000 } });
    await ready();
    tops.push(plot.commands.getLayout().viewport.top);
    await close();
  }
  plot = await createTablePlot(host, { columns: createMany(1000), sort });
  plot.update({ columns: createMany(400_000), viewport: { top: 5000 } });
  plot.commands.setViewport({ top: 7 }, 'scroll');
  await ready();
  return [...tops, plot.commands.getLayout().viewport.top];
}

/** What follows an update while its rows are still sorted, step by step. */
export async function changeWhileSorting() {
  const createMany = (count: number): TableColumns => ({ values: { value: createUnsearchable(count, 10_007) } });
  const sort = [{ columnId: 'value', direction: 'ascending' }] as const;
  const ready = async () => { while (plot.commands.getStateSnapshot().isOrdering) await settle(); };
  const readView = () => {
    const { left, rowHeight, top } = plot.commands.getLayout().viewport;
    return [left, rowHeight, top];
  };
  plot = await createTablePlot(host, { columns: createMany(1000), sort, spec: { columns: [{ key: 'value', width: 900 }] } });
  plot.update({ columns: createMany(400_000), viewport: { top: 5000 } });
  plot.update({ rowHeight: 40 });
  plot.update({ viewport: { left: 30 } });
  // Such a commit follows the wheel, and nobody moved.
  plot.commands.setViewport({}, 'scroll');
  await ready();
  const merged = readView();
  // Rows that are flatter than the few before could be.
  await update({ columns: createMany(5), rowHeight: 28 });
  plot.update({ columns: createMany(400_000), viewport: { rowHeight: 2, top: 9000 } });
  await ready();
  const flat = readView();
  await close();

  // A sort starts at the first row, also when the application passes back everything it has.
  const count = 3_000_000;
  plot = await createTablePlot(host, { columns: createMany(count) });
  plot.commands.setViewport({ top: 5000 });
  const reports: string[] = [];
  plot.on('viewportchange', ({ reason, viewport }) => reports.push(`${reason} ${viewport.top}`));
  const stop = plot.on('sortchange', () => plot.update({ selectedSourceIndices: Uint32Array.of(1), viewport: plot.commands.getLayout().viewport }));
  void plot.commands.setSort(sort);
  plot.update({ viewport: plot.commands.getLayout().viewport });
  await ready();
  stop();
  const echoed = [readView()[2], ...reports];
  // A place that is asked for later counts.
  plot.commands.setViewport({ top: 5000 });
  plot.update({ columns: createMany(count) });
  void plot.commands.setSort([{ columnId: 'value', direction: 'descending' }]);
  plot.update({ viewport: { top: 60 } });
  await ready();
  const later = readView()[2];

  // A zoom whose rows are not ready ends with a reset, but not with an application that passes back what it knows.
  const isZoomed = () => plot.commands.getLayout().viewport.rows !== null;
  const zooms: unknown[] = [];
  for (const viewport of [{ rowHeight: 28, rows: null, top: 5000 }, { rowHeight: 28, top: 70 }, null]) {
    plot.update({ viewport: { left: 0, rowHeight: 28, rows: null, top: 60 } });
    await ready();
    const known = plot.commands.getLayout().viewport;
    void plot.commands.setSort([{ columnId: 'value', direction: plot.commands.getStateSnapshot().sort[0]?.direction === 'ascending' ? 'descending' : 'ascending' }]);
    plot.commands.zoomToRows({ from: 0, to: 20_000 });
    plot.update({ selectedSourceIndices: Uint32Array.of(2), viewport: viewport ?? known });
    await ready();
    zooms.push([isZoomed(), readView()[1]! < 1, readView()[2]]);
  }

  // Updates that do not mention the rows of a waiting zoom. The application hears of the zoom, and passing back what it knows does not end it.
  const reported: unknown[] = [];
  for (const partial of [{ left: 0 }, { top: 70 }]) {
    plot.commands.fitRows();
    await ready();
    let known = plot.commands.getLayout().viewport;
    const stopReports = plot.on('viewportchange', ({ viewport }) => { known = viewport; });
    void plot.commands.setSort([{ columnId: 'value', direction: plot.commands.getStateSnapshot().sort[0]?.direction === 'ascending' ? 'descending' : 'ascending' }]);
    plot.commands.zoomToRows({ from: 0, to: 20_000 });
    plot.update({ viewport: partial });
    if ('left' in partial) plot.update({ hoverSourceIndex: 1, viewport: known });
    await ready();
    reported.push([isZoomed(), known.rows !== null]);
    stopReports();
  }
  await close();

  // The overview goes on when an update changes the room for it but asks for no height.
  plot = await createTablePlot(host, { columns: createMany(400_000), sort });
  await ready();
  plot.commands.showOverview();
  plot.update({ columns: createMany(800_000), headerHeight: 80, viewport: { left: 0 } });
  await ready();
  const { bodyHeightCssPx, viewport: { rowHeight: overviewHeight } } = plot.commands.getLayout();
  const overviewRows = Math.round(bodyHeightCssPx / overviewHeight);
  await close();

  // Steps in any order, a scroll to the side, and a view that is passed back.
  const steps: Record<string, () => void> = {
    echo: () => plot.update({ viewport: plot.commands.getLayout().viewport }),
    height: () => plot.update({ viewport: { rowHeight: 2 } }),
    sideways: () => plot.commands.scrollBy({ xCssPx: 30 }),
  };
  const tops: Record<string, number> = {};
  for (const [name, run] of Object.entries(steps)) {
    plot = await createTablePlot(host, { columns: createMany(1000), sort, spec: { columns: [{ key: 'value', width: 900 }] } });
    plot.update({ columns: createMany(400_000), viewport: { top: name === 'height' ? 900 : 5000 } });
    run();
    await ready();
    tops[name] = readView()[2]!;
    if (name !== 'sideways') await close();
  }
  return { echoed, flat, later, merged, overviewRows, reported, tops, zooms };
}

/** The overview stays one when an application passes back its view together with a change that takes room. */
export async function echoOverview() {
  plot = await createTablePlot(host, { columns: createColumns(500), spec: { columns: [{ key: 'id', width: 780 }] } });
  plot.commands.showOverview();
  const showsAll = () => {
    const { bodyHeightCssPx, viewport } = plot.commands.getLayout();
    return Math.abs(bodyHeightCssPx / viewport.rowHeight - 500) < 0.01;
  };
  let known = plot.commands.getLayout().viewport;
  plot.on('viewportchange', ({ viewport }) => { known = viewport; });
  const isKnown = () => JSON.stringify(known) === JSON.stringify(plot.commands.getLayout().viewport);
  await update({ spec: { columns: [{ key: 'id', width: 900 }] }, viewport: known });
  const withView = [showsAll(), isKnown()];
  await update({ headerHeight: 80, viewport: { left: 5 } });
  return { withPlace: [showsAll(), isKnown()], withView };
}

/** What following survives: a selection, an application that passes the view back, more room and a start behind a tab. */
export async function followOn() {
  await openStream('expand');
  const isAtEnd = () => {
    const { bodyHeightCssPx, rowCount, viewport } = plot.commands.getLayout();
    return Math.abs(viewport.top + bodyHeightCssPx / viewport.rowHeight - rowCount) < 0.01;
  };
  const check = async () => [(await feed(20)).following, isAtEnd()];
  plot.commands.emitBrushEvent({ defaultAction: 'select', phase: 'start' } as never);
  const afterSelection = await check();
  await update({ viewport: plot.commands.getStateSnapshot().viewport });
  const afterEcho = await check();
  // An application that passes back everything it has must not go around in circles.
  let echoes = 0;
  const stop = plot.on('viewportchange', ({ viewport }) => {
    echoes += 1;
    if (echoes < 20) plot.update({ columnLayout: plot.commands.getStateSnapshot().columnLayout, headerHeight: 36, viewport });
  });
  const afterFullEcho = [...await check(), echoes < 5];
  stop();
  await update({ checkboxes: true, rowHeight: 40 });
  const afterOptions = isAtEnd();
  await update({ checkboxes: false, rowHeight: 28 });
  host.style.height = '460px';
  await settle();
  const afterResize = await check();
  // Without a new batch.
  host.style.height = '200px';
  await settle();
  const withLessRoom = isAtEnd();
  await feed(null);
  await close();
  host.style.display = 'none';
  await openStream('expand');
  host.style.display = '';
  await settle();
  return { afterEcho, afterFullEcho, afterOptions, afterResize, afterSelection, afterTab: await check(), withLessRoom };
}

/** Two clicks on the box of the header right after a change, before the counts for it are ready. */
export async function clickHeaderBoxFast() {
  await open({ checkboxes: true });
  const box = host.querySelector<HTMLInputElement>('.table-plot-select-all input')!;
  box.click();
  await settle();
  plot.commands.toggleRow(0);
  box.click();
  const all = plot.commands.getStateSnapshot().selectedSourceIndices.length;
  box.click();
  return [all, plot.commands.getStateSnapshot().selectedSourceIndices.length];
}

/** Two times that are the same once they are encoded, each in a batch of its own. */
export async function streamExactTimes() {
  const origin = 1_700_000_000_000_000_000n;
  const createBatch = (time: bigint) => ({
    columns: {
      axisByColumn: {
        time: {
          columnKey: 'time', datetimeOriginNs: String(origin), datetimeOriginNsBigInt: origin, domain: { max: 1, min: 0 }, epochNsValues: [String(time)],
          kind: 'datetime-ns' as const, parameterName: 'time', title: 'Time',
        },
      },
      values: { time: Float32Array.of(0) },
    },
  });
  const batches = { async *[Symbol.asyncIterator]() { yield* [createBatch(origin + 2n), createBatch(origin + 1n)]; } };
  const streamed = await createTableStreamingPlot(host, { dataSource: { batches }, sort: [{ columnId: 'time', direction: 'ascending' }] });
  plot = streamed;
  await streamed.streaming.done;
  return firstRows(2);
}

/** A button in the slot of every column, for the keyboard. */
export function addHeaderButtons() {
  for (const { key } of spec.columns) {
    const button = document.createElement('button');
    button.textContent = `filter ${key}`;
    plot.commands.getHeaderSlot(key!)!.append(button);
  }
}

/** Sorts by the names of categories, which can change while the codes stay. */
export async function sortRenamedCategories() {
  const values = { zone: Uint8Array.of(0, 1, 2) };
  const createRenamed = (labels: readonly string[]): TableColumns => ({
    axisByColumn: {
      zone: {
        categories: labels.map((label, encoded) => ({ encoded, label, value: label })), columnKey: 'zone', domain: { max: 2, min: 0 }, kind: 'categorical',
        parameterName: 'zone', title: 'Zone',
      },
    },
    values,
  });
  plot = await createTablePlot(host, { columns: createRenamed(['a', 'b', 'c']), sort: [{ columnId: 'zone', direction: 'ascending' }] });
  const before = await firstRows(3);
  await update({ columns: createRenamed(['c', 'b', 'a']) });
  return [before, await firstRows(3)];
}

/** The color at a place of the host, read from the canvas. */
export function pixel(x: number, y: number): readonly number[] {
  const { canvas } = plot;
  const [place, frame] = [canvas.getBoundingClientRect(), host.getBoundingClientRect()];
  const ratio = canvas.width / place.width;
  return [...canvas.getContext('2d')!.getImageData(Math.round((x - place.left + frame.left) * ratio), Math.round((y - place.top + frame.top) * ratio), 1, 1).data];
}

export async function close() {
  for (const other of others.splice(0)) other.dispose();
  plot.dispose();
  host.replaceChildren();
}

/** What bindings and the engine leave behind on the host. */
export const leftovers = () => ({ attributes: host.getAttributeNames().sort(), children: host.childElementCount, style: host.getAttribute('style') });

// Links

export async function openLinked(filters: boolean, cells = false) {
  const count = 200;
  const columns = createColumns(count);
  const second = document.createElement('div');
  second.style.cssText = 'position:absolute;left:0;top:400px;width:800px;height:200px';
  host.append(second);
  const scatterColumns = {
    ids: Array.from({ length: count }, (_, row) => `r${row}`), x: Float32Array.from({ length: count }, (_, row) => row), xKey: 'x',
    y: { value: columns.values.value as Float32Array },
  };
  const scatter = await createScatterPlot(second, {
    axisMode: 'xy', clientView: { view: createScatterClientDataView({ columns: scatterColumns }) }, columns: scatterColumns, mode: 'select', renderer: 'webgl2',
    spec: { plots: [{ id: 'value', label: 'value', yKey: 'value' }], xLabel: 'x' },
    viewport: { x: { max: count, min: 0 }, yByPlot: { value: { max: 101, min: -1 } } },
  });
  scatter.use(createDefaultScatterBindings());
  await open({ cells, clientView: { view: createTableClientDataView({ columns }) }, columns });
  const link = createPlotLink({ rowCount: count });
  link.connect('scatter', scatter);
  link.connect('table', plot, { filters });
  if (cells) {
    plot.on('brushpreview', () => log.push('brushpreview'));
    plot.on('brushcommit', () => log.push('brushcommit'));
    plot.on('cellselectionchange', () => log.push(`linked ${link.getCount()}`));
  }
  others = [{ dispose: () => link.dispose() }, scatter];
  return {
    count: () => link.getCount(),
    select: (rows: readonly number[]) => link.setSelection('table', rows),
    selectScatter: async (from: number, to: number) => {
      scatter.commands.selectRectangle({ bounds: { x: { max: to, min: from }, y: { max: 200, min: -1 }, yKey: 'value' }, plotId: 'value' } as never);
      await settle(150);
    },
  };
}
export async function checkLink(filters: boolean) {
  const link = await openLinked(filters);
  await run('selectRows', { from: 0, to: 9 });
  await settle(150);
  const afterTable = { count: link.count(), rows: plot.commands.getStateSnapshot().rowCount };
  await link.selectScatter(100, 149);
  const { rowCount, selectedSourceIndices } = plot.commands.getStateSnapshot();
  return { afterScatter: { count: link.count(), rows: rowCount, selected: selectedSourceIndices.length }, afterTable };
}

// Streams

let push: ((count: number | null) => void) | null = null;
export async function openStream(viewportPolicy: 'expand' | 'preserve', sort?: TablePlotOptions['sort'], options: Partial<TablePlotOptions> = {}) {
  const queue: (number | null)[] = [40];
  let wake = () => {};
  push = (count) => {
    queue.push(count);
    wake();
  };
  let from = 0;
  const batches = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length === 0) await new Promise<void>((done) => { wake = done; });
        const count = queue.shift()!;
        if (count === null) return;
        yield { columns: createColumns(count, from) };
        from += count;
      }
    },
  };
  plot = await createTableStreamingPlot(host, { dataSource: { batches, spec }, viewportPolicy, ...(sort && { sort }), ...options } as Parameters<typeof createTableStreamingPlot>[1]);
  plot.use(createDefaultTableBindings());
  listen();
  await settle();
}
export async function feed(count: number | null) {
  push!(count);
  await settle(120);
  if (count === null) await stream().done;
  return { following: stream().getViewportFollowing(), loaded: stream().getProgress().loadedCount };
}
const stream = () => (plot as TableStreamingPlotInstance).streaming;
export const resume = async () => {
  stream().setViewportFollowing(true);
  await settle();
};
