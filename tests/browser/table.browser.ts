import {
  createDefaultScatterBindings, createDefaultTableBindings, createPlotLink, createScatterClientDataView, createScatterPlot, createTableClientDataView,
  createTablePlot, createTableStreamingPlot, type TableColumns, type TableGestureMap, type TableGesturePreset, type TablePlotInstance,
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
let others: { dispose(): void }[] = [];

function listen() {
  log = [];
  plot.on('viewportchange', ({ phase, reason }) => log.push(`${reason} ${phase}`));
  plot.on('selectionchange', ({ selectedCount, tool }) => log.push(`select ${selectedCount} ${tool}`));
  plot.on('sortchange', ({ sort, source }) => log.push(`sort ${sort.map(({ columnId, direction }) => `${columnId} ${direction}`).join(', ')} ${source}`));
  plot.on('columnlayoutchange', ({ columnId, phase, reason }) => log.push(`${reason} ${columnId} ${phase}`));
  plot.on('viewportundorequest', ({ source }) => log.push(`undo ${source}`));
  plot.on('gesture', ({ gesture, phase, plotId }) => log.push(`${gesture} ${phase} ${plotId}`));
  plot.on('copy', ({ copied, rowCount }) => log.push(`copy ${rowCount} ${copied}`));
}

type OpenOptions = Partial<TablePlotOptions> & { count?: number; extras?: boolean; gestures?: TableGestureMap; pageScroll?: boolean; preset?: TableGesturePreset };

export async function open({ count = 200, extras = false, gestures, pageScroll, preset, ...options }: OpenOptions = {}) {
  const columns = createColumns(count);
  plot = await createTablePlot(host, {
    columns: extras ? { ...columns, color: Uint32Array.from({ length: count }, (_, row) => (row % 2 === 0 ? 0xff0000ff : 0)) } : columns, spec,
    ...(extras && { checkboxes: true, spec: createExtraSpec() }), ...options,
  });
  plot.use(createDefaultTableBindings({ gestures, pageScroll, preset }));
  listen();
  await settle();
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

export async function openLinked(filters: boolean) {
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
  await open({ clientView: { view: createTableClientDataView({ columns }) }, columns });
  const link = createPlotLink({ rowCount: count });
  link.connect('scatter', scatter);
  link.connect('table', plot, { filters });
  others = [{ dispose: () => link.dispose() }, scatter];
  return {
    count: () => link.getCount(),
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
export async function openStream(viewportPolicy: 'expand' | 'preserve', sort?: TablePlotOptions['sort']) {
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
  plot = await createTableStreamingPlot(host, { dataSource: { batches, spec }, viewportPolicy, ...(sort && { sort }) });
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
