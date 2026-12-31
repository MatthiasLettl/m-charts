<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Tables

`createTablePlot` shows rows and columns with the values of the other charts. It has
their data format, gestures, commands and events, and stays fluid with hundreds of
millions of rows. Zoom out until all rows fit, and the text turns into bars and colors.

This example enables [cell selection](#select-and-copy). Drag across a few distances
and fares, then copy with `Ctrl+C` or `⌘C`. Use the checkboxes to select whole rides.

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import { createDefaultTableBindings, createTablePlot, TABLE_CELL_GESTURES } from '@matthiaslettl/m-charts';

// A million taxi rides. Click a header to sort, and turn the wheel with Ctrl to zoom out.
const count = 1_000_000;
const zones = ['Airport', 'Harbor', 'Midtown', 'Old Town', 'University'];
const zone = new Uint8Array(count);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
const profit = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  zone[row] = Math.floor(Math.random() * zones.length);
  distance[row] = -6 * Math.log(1 - Math.random()) + (zone[row] === 0 ? 12 : 0);
  fare[row] = 3 + distance[row]! * 2.2 + Math.random() * 5;
  profit[row] = fare[row]! * (Math.random() - 0.3);
}

const plot = await createTablePlot(document.querySelector<HTMLElement>('#chart')!, {
  checkboxes: true,
  columns: {
    // The names of the codes.
    axisByColumn: {
      zone: {
        kind: 'categorical', columnKey: 'zone', parameterName: 'zone', title: 'Zone', domain: { min: 0, max: zones.length - 1 },
        categories: zones.map((label, encoded) => ({ encoded, label, value: label })),
      },
    },
    values: { zone, distance, fare, profit },
  },
  spec: {
    columns: [
      { key: 'zone', label: 'Zone', pinned: true, width: 130 },
      { key: 'distance', label: 'Distance', unit: 'km', width: 120 },
      { key: 'fare', label: 'Fare', unit: '$', bar: true, width: 160 },
      {
        key: 'profit', label: 'Profit', unit: '$', bar: true, width: 160,
        cellStyle: (value) => (Number(value) < 0 ? { color: '#e11d48' } : undefined),
      },
    ],
  },
});
plot.use(createDefaultTableBindings({ preset: 'tables', gestures: TABLE_CELL_GESTURES }));
```

The table draws its rows on a canvas. It needs neither WebGPU nor WebGL2, and has no
`renderer` option. The header consists of normal elements, so your buttons and
filters fit in. The host needs a height. Without `spec` the table shows every column.

## Data

| Column | Meaning |
| --- | --- |
| `values` | One array per column: numbers, big integers, texts, booleans, or `null` for missing values. |
| `ids` | Optional ID of each row. |
| `axisByColumn` | What encoded numbers mean, such as timestamps and category codes. The same descriptions as in the columns of a scatter plot. |
| `color` with `colorFormat`, `opacity` | Optional looks of single rows, as in the other charts. |
| `rowCount` | The length of the first column by default. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` | As in the [scatter plot](SCATTER.md#data). |

The table reads your arrays and never copies or changes them. Row 5 is the same
row in every chart with these arrays. `createTableColumns(columns)` turns the
columns of a scatter plot, a line plot or a map into those of a table.

**Times** are nanoseconds since 1970, for example in a `BigInt64Array` with
`kind: 'datetime-ns'`. The table shows them in UTC, or as `format` says:

```ts
const pickup: TableColumnSpec = {
  key: 'pickup', kind: 'datetime-ns',
  format: (ns) => typeof ns === 'bigint' ? new Date(Number(ns / 1_000_000n)).toLocaleString() : '',
};
```

Encoded times and category codes with an entry in `axisByColumn` need no `kind`.
`format` and `cellStyle` then get the decoded value.

Prefer typed arrays, and category codes instead of repeated texts. Both need less
memory and sort faster. For new data pass a new `columns` object to
`plot.update({ columns })`. When you remove rows, the later ones move up, so pass
the new `selectedSourceIndices` and `selectedCellRanges` along with them.

## Columns

| Setting | Default | Effect |
| --- | --- | --- |
| `key` | | The column in `values`. |
| `id` | `key` | Its name in commands and events. |
| `label`, `unit` | the title in `axisByColumn`, or `key` | Text of the header. |
| `format` | by the kind of value | `(value, row) => string` |
| `kind` | detected | `'numeric'`, `'datetime-ns'`, `'boolean'` or `'categorical'`, which also covers free text. |
| `align` | numbers on the right | `'left'`, `'center'` or `'right'` |
| `width`, `minWidth`, `maxWidth` | fits the content, `48`, none | In CSS pixels. |
| `pinned` | `false` | Comes first and stays in place while the others scroll. |
| `bar` | `false` | A bar behind the number. `domain` sets where it begins and ends. |
| `sortable` | `true` | `false` ignores clicks on the header. |
| `font`, `cellStyle`, `render` | none | See below. |

Pinned columns scroll with the others when they would take more than 60% of the
width, as on a phone.

`locale` sets the format of numbers and the order of texts, `en` by default.

## Fonts and colors

The table takes the font and the text color of the page, and a monospace font for
numbers and times. Set others for the table, for numbers, or for one column. The
header follows your CSS.

```ts
plot.update({
  font: { family: 'Inter, sans-serif', size: 14 },
  numberFont: { family: 'Inter, sans-serif', size: 14 },
  theme: { barColor: '#0e749033', selectionColor: '#b45309' },
});
```

Load web fonts in your page as usual. The table draws again when they arrive.

**Rows.** `columns.color` marks rows, for example those that need attention.
`rowColor` says how: `'mark'`, the default, is a stripe at the start of the row,
`'background'` a light tint and `'text'` colors the text. A transparent color
leaves a row as it is, and an `opacity` below 1 fades it.

**Cells.** `cellStyle` colors single cells:

```ts
const profit: TableColumnSpec = {
  key: 'profit', cellStyle: (value) => Number(value) < 0 ? { color: '#b91c1c' } : undefined,
};
```

It runs for the visible cells of every frame, so keep it cheap. Do not use color
alone to say something.

## Elements of your own

`render` fills an element of the page in every visible row: an icon with a
tooltip, a button, a link or a small chart. Such a column needs an `id`, but no values.

```ts
const info: TableColumnSpec = {
  id: 'info', label: '', width: 44,
  render(element, { sourceIndex }) {
    const button = document.createElement('button');
    button.textContent = 'i';
    button.setAttribute('aria-label', `Details of row ${sourceIndex}`);
    button.onclick = () => openDetails(sourceIndex);
    element.replaceChildren(button);
  },
};
```

A few elements serve all rows. While you scroll, `render` runs again with the next
row, so replace what an earlier row left. A returned function runs before that.
Clicks on buttons and links stay with them, and everything else in the element
belongs to the gestures of the table. The overview hides the elements.

`getHeaderSlot` returns an element in the header of a column for filters or
menus. It moves with the column:

```ts
plot.commands.getHeaderSlot('fare')?.append(filterButton);
```

`plot.overlayElement` lies above the rows. The event `viewportrender` reports after
every frame where rows and columns are, for elements that follow them.

## Sort

A click on a header sorts ascending, then descending, then not at all. `Shift` or
`Ctrl` + click adds a column.

```ts
await plot.commands.setSort([{ columnId: 'zone', direction: 'ascending' }, { columnId: 'fare', direction: 'descending' }]);
plot.on('sortchange', ({ sort }) => save(sort));
```

Missing values always come last, and rows with the same value keep their order.
The first rows of the new order show at once, also with 100 million rows, since the
table only looks for the rows in view, and for others once you scroll to them. All rows are
sorted first if a column is no typed array or has more than 4,096 categories, or if the page
does not allow WebAssembly. That runs in small steps. Until the new order is ready, the table
shows the old one, and `isOrdering` in `getStateSnapshot()` is `true`. The option `sort` sets the first order. To
reset the view in that time, use `commands.fitRows()`. A `viewport` in `update`
that repeats the last reported view counts as passed back and changes nothing.

To let a server sort, set `sortable: false` for the columns, handle a click on the
header yourself with `headerGestures: { click: 'event' }`, and pass the new
`columns`.

## Move, resize, pin and store columns

Dragging a header moves the column, dragging its edge changes the width, and a
double click there fits the content. `columnlayoutchange` reports the result, and
the application stores it where it wants:

```ts
const stored = localStorage.getItem('columns');
const plot = await createTablePlot(host, { columns, spec, columnLayout: stored === null ? undefined : JSON.parse(stored) });
plot.on('columnlayoutchange', ({ layout, phase }) => {
  if (phase === 'commit') localStorage.setItem('columns', JSON.stringify(layout));
});
```

The commands `moveColumn`, `setColumnWidth`, `setColumnPinned`, `setColumnHidden`,
`setColumnLayout` and `fitColumn` do the same from your own controls.

## Zoom and the overview

A drag over rows fills the height with them, like a zoom into a chart. The other
rows stay above and below, and you can scroll to them. Rows never get higher than
normal, so a drag over a few rows of normal height only scrolls there. A new
sort goes back to the first row and keeps the height. The action
`isolate` hides the others instead, until the zoom is undone:
`gestures: { drag: 'isolate' }`. `zoomToRows()` does the same for any rows. To keep
only some rows for longer, use a [filter](#filters-and-linked-plots).

`Ctrl` + wheel makes the rows flatter or higher. Below 14 pixels a row has
no room for text. Numbers then become bars and texts become colors. When several
rows share a line, it shows the range of their numbers and how often each text
occurs. `showOverview()` goes there directly, and `fitRows()` returns.

A sorted table in the overview shows how the other columns go along with the
sorted one.

As for the other charts, the application keeps the earlier views:

```ts
const earlier: TableViewport[] = [];
let current = plot.commands.getStateSnapshot().viewport;
plot.on('viewportchange', ({ phase, reason, viewport }) => {
  if (phase !== 'commit') return;
  if (reason === 'rectangle-zoom' || reason === 'zoom') earlier.push(current);
  current = viewport;
});
plot.on('viewportundorequest', () => {
  const view = earlier.pop();
  if (view !== undefined) plot.commands.setViewport(view);
});
```

A viewport has `top`, the position of the first visible row, `left` in pixels,
`rowHeight`, and `rows`, the only rows that show, or `null` for all. A `rowHeight` of 0 shows all
rows at once, no matter how many there are later. Store it instead of the current
height when a view should come back as the overview.

## Gestures

There are two sets of gestures. Both have the same actions, and you can change
each gesture. [Gestures](GESTURES.md#gestures) explains how.

```ts
plot.use(createDefaultTableBindings()); // like the other charts
plot.use(createDefaultTableBindings({ preset: 'tables' })); // like usual tables
plot.use(createDefaultTableBindings({ gestures: { 'double-click': 'event' } })); // your own mix
```

| Action | `charts`, the default | `tables` |
| --- | --- | --- |
| Zoom into rows | Drag | `Shift` + drag |
| Select rows | Right drag | Drag, right drag |
| Add rows | `Ctrl` + right drag | `Ctrl` + drag, `Ctrl` + right drag |
| Select one row, a range, or add one | Click, `Shift` + click, `Ctrl` + click | the same |
| Scroll | Wheel, middle drag, scrollbars | the same |
| Scroll sideways | `Shift` + wheel, or a trackpad | the same |
| Flatter or higher rows | `Ctrl` + wheel | the same |
| Highlight a row | `Shift` + move | Move |
| Undo a zoom | Middle click, `Q` | the same |
| Clear the selection | `Esc` | the same |
| Move the focus | Arrows, `Page Up`, `Page Down`, `Home`, `End` | the same |
| Select with the keyboard | `Space`, `Shift` + arrows, `Ctrl` + `A` | the same |
| Copy | `Ctrl` + `C` | the same |
| One finger | Scroll, tap to highlight | Scroll, tap to select |
| Hold, then drag | Select | Select |
| Two fingers | Flatter or higher rows | the same |

With the focus in the header, `Enter` sorts, `Alt` + arrows change the width, and
`Alt` + `Shift` + arrows move the column. On a Mac, `Cmd` works like `Ctrl`.

`headerGestures` and `checkboxGestures` change the gestures there.

## Hover, menus and jumps

`hoverchange` reports the row, and the cell with its text, value and place on the
screen. It is `null` when nothing is below the pointer.

Row numbers are the same in every chart, so a hover in the table can mark the row
elsewhere, and the other way round:

```ts
plot.on('hoverchange', (hover) => {
  // The other chart reports what a command marks as well. Ignore that answer.
  if (hover?.source !== 'programmatic') scatter.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
scatter.on('hoverchange', (hover) => {
  if (hover?.source !== 'programmatic') plot.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
```

For a menu of your own, assign a gesture to `'event'` and ask what is there:

```ts
plot.use(createDefaultTableBindings({ gestures: { 'right-click': 'event' } }));
plot.on('gesture', ({ gesture, point }) => {
  if (gesture !== 'right-click' || point === undefined) return;
  const cell = plot.commands.getCellAtPoint(point);
  if (cell !== null) openMenu(cell.rect, cell.columnId, cell.sourceIndex);
});
```

`scrollToRow({ sourceIndex })` brings a row into view and marks it for a moment,
for example the point that somebody clicked in a chart. It returns `false` if a
filter or a zoom hides the row.

## Select and copy

`selectionchange`, `selectRows`, `selectAll`, `clearSelection` and the option
`selectedSourceIndices` use the row numbers of the other charts. Marks beside the
scrollbar show where the selected rows are.

`checkboxes: true` adds a box before each row, and one in the header for all
visible rows. The boxes show the same selection as the rows. A click adds a row, and a drag
over them adds several. The table reports what is selected. Actions such as delete
or export belong to your application.

You can bind the same row range as a `Shift` + click to any key. For example,
check a row, click another cell to focus it, then press `Shift` + `Space`.
The table selects both rows and every row between them in the current order.

```ts
plot.use(createDefaultTableBindings({
  gestures: {
    click: 'focus',
    'shift+key:space': { action: 'select', range: true },
  },
}));
```

The checkbox, `Space` and the start of a row drag set the same row anchor.
Focusing a cell keeps it. If the anchor is missing or hidden, selection starts
at the focused row. Add `kind: 'append'` to keep previously selected rows.
Neither preset binds a key to this action by default.

### Cells

To select individual values, add `TABLE_CELL_GESTURES` to either preset. You can
override any entry or assign just `drag: 'select-cells'` and `click: 'focus'`.

```ts
plot.use(createDefaultTableBindings({ preset: 'tables', gestures: TABLE_CELL_GESTURES }));
```

| Action | With cell gestures |
| --- | --- |
| Focus a cell and keep both selections | Click or tap |
| Mark a block | Left drag, or hold and drag on touch |
| Add a cell or another block | `Ctrl` or `⌘` + click or drag |
| Extend or shrink the active block | `Shift` + arrow, click, Page Up, Page Down, Home or End |
| Select rows | Right drag or checkboxes |
| Cancel a drag, then clear cells, then rows | `Esc`, one step per press |

Moving the focus on its own keeps all blocks and sets a new starting cell.
The next `Shift` range replaces the selection. To add that range instead,
hold `Ctrl` or `⌘` as you `Shift` + click.

Use the same rows as in `selectRows` and add column IDs. Positions include both
ends. A block keeps the same source rows and column IDs through sorts, moves and
filters. `setFocusedCell` reveals a cell, returns `false` for one missing or hidden,
and accepts `null` to clear the focus.

```ts
const { commands } = plot;
commands.selectCells({ from: 0, to: 4, columnIds: ['distance', 'fare'] });
commands.selectCells({ sourceIndices: [12, 27], columnIds: ['profit'], kind: 'append' });
commands.setFocusedCell({ columnId: 'distance', sourceIndex: 12 });
const text = commands.getSelectionText({ target: 'cells', headers: true });
```

`cellselectionchange` and `onCellSelectionChange` report all blocks in `ranges`.
Read them from `getStateSnapshot().selectedCellRanges`, restore them silently
with `plot.update({ selectedCellRanges: ranges })`, or clear them with
`clearCellSelection()`. Cell gestures leave row selections, linked plots and
`selectionchange` alone, even during a drag. `clearSelection()` clears rows only.

### Copy

`getSelectionText()` returns tab-separated text. `copySelection()` and `Ctrl+C`
or `⌘C` write it to the clipboard. With both rows and cells selected, the last
selection made in the table wins. A focus change or an update from a linked plot
keeps that choice. Both commands take `target: 'cells'` or `target: 'rows'` to
choose explicitly. With the default `'auto'` and no selection, `copySelection()`
copies the focused cell as plain text, preserving tabs and line breaks.
`getSelectionText()` returns an empty string in that case.

The text uses the current table order and formatting. Only selected rows and
value columns that are still shown participate, including those outside the
viewport. Across blocks, missing intersections stay empty and overlaps appear
once. For example, selecting just the distance of one ride and the fare of
another gives two rows with one empty field each. `headers: true` adds labels
and units. `maxRows` defaults to 100,000. The `copy` event reports the row count,
truncation and success. If all selected values are hidden, the clipboard stays as it was.

## Filters and linked plots

`createTableClientDataView({ columns })` filters, transforms and styles the rows,
as described in [Filters, calculated fields and styles](CLIENT_DATA_VIEW.md#filters-calculated-fields-and-styles):

```ts
const view = createTableClientDataView({ columns });
const plot = await createTablePlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'expensive', predicate: { field: 'fare', op: 'gte', value: 30 } });
```

A style colors whole rows, and `rowColor` says how:

```ts
view.addStyle({
  id: 'zone',
  channels: {
    color: { op: 'categorical', field: 'zone', values: { Airport: '#00b894', City: '#257de0' } },
  },
});
plot.update({ rowColor: 'background' });
```

With a view, `createPlotLink` connects the table to the charts of the same rows. A
drag over a histogram then filters the table. `link.connect('table', plot, { filters: false })`
lets the selection in the table only mark rows, without hiding them in the
charts. See [Linked plots](LINKED_PLOTS.md#linked-plots).

A quick filter in the header is a histogram or an input of your own in a header
slot, which edits the view. The [demo](https://m-charts.matthiaslettl.com/m-table) shows it.

## Live data

```ts
import { createDefaultTableBindings, createTableStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createTableStreamingPlot(host, {
  dataSource: { batches: receive(), spec }, // each batch is { columns }
  viewportPolicy: 'expand', // keeps the newest rows in view
});
plot.use(createDefaultTableBindings());
await plot.streaming.done;
```

Following pauses when somebody scrolls or zooms, not for a selection, and
`plot.streaming.setViewportFollowing(true)` continues and goes back to rows of normal height, see [streaming viewport](STREAMING.md#follow-new-rows).
New rows join a sorted table in their place, so there is no newest end to follow.
Batches leave hidden rows out, since a stream does not take an `activeMask`. All of
them encode a column in the same way, with the same scale and origin from the first
batch on. Only new categories can join.

## Accessibility

Screen readers get a real table with the visible rows, the position of each row,
the sort and the selection. The table takes the keyboard focus, and everything
except the free placement of a drag also works with keys. Set `label` to the name
of the table, and `selectAllLabel` to a translation. The keys
follow the [pattern for grids](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) of the W3C.
The table respects
[reduced motion](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
and has larger targets for fingers.

## How it stays fast

- The table only touches the rows in view, so the number of rows does not matter
  while you scroll.
- After a sort, the table looks at a sample of the rows to estimate which values are in view, and
  finds their rows in one pass. The idea comes from
  [Floyd and Rivest](https://doi.org/10.1145/360680.360691) (1975). A list of all
  rows in their order only follows for the overview, or when you look at many places. A radix sort makes it in the
  background. Above about 500 million rows, it would not fit into the memory of a browser, so the table goes on
  looking for the rows in view. While the sorted overview uses a sample, it can miss
  individual cell marks. Copying still includes those cells.
- A row selection is one bit per row. It only becomes a list when you read `sourceIndices`. The marks next to the
  scrollbar come from counts, also in a sorted table.
- A cell block stores its rows once for all its columns. A short drag needs only a short list of row numbers.
- The overview reads prepared summaries of 128 rows each, for every column. They
  are made in the background once you zoom out, in at most 5 ms per frame.

The [benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#tables)
have measurements up to 100 million rows.

The overview follows the idea of the [Table Lens](https://doi.org/10.1145/191666.191776)
by Ramana Rao and Stuart K. Card (1994). [HighTable](https://rednegra.net/blog/20260212-virtual-scroll/)
describes how a scrollbar can cover more rows than a browser can lay out. The code
of m-charts is its own.

## Not included

The table does not edit cells, group rows or load them from a server.

## Tables

How to use them is described in [Tables](#tables).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `TableColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `signal` | `AbortSignal` | Cancels creation. |
| `clientView` | `TableClientViewBinding` | Creation-only pipeline over resident source rows. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `checkboxes` | `boolean` | Boxes before the first column that select rows, with one in the header for all rows of the table. Default false. |
| `columnLayout` | `TableColumnState[]` | Order, widths and pinning from an earlier `columnlayoutchange` event. |
| `defaultStyles` | `boolean` | False leaves the looks of the header and the scrollbars to the class names. They start with `table-plot-`. Creation-only. |
| `font` | `TableFont` | Font of the cells. Defaults to the font of the page, 13 pixels. |
| `headerHeight` | `number` | In CSS pixels. 0 hides the header. Default 36. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `label` | `string` | For screen readers. |
| `locale` | `string` | For numbers and the order of texts, for example `de`. Default `en`. |
| `numberFont` | `TableFont` | Font of numbers and times. Defaults to the monospace font of the system. |
| `onCellSelectionChange` | `(selection: TableCellSelectionEvent) => void` | Called with every `cellselectionchange`. |
| `onColumnLayoutChange` | `(event: TableColumnLayoutChangeEvent) => void` | Called with every `columnlayoutchange`. |
| `onHoverChange` | `(hover: TableHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMetrics` | `(metrics: TableMetricsEvent) => void` | Called with every `metrics`. |
| `onSelectionChange` | `(selection: TableSelectionEvent) => void` | Called with every `selectionchange`. |
| `onSortChange` | `(event: TableSortChangeEvent) => void` | Called with every `sortchange`. |
| `onViewportChange` | `(viewport: TableViewport, reason: TableViewportChangeReason, phase: TableViewportChangePhase) => void` | Called with every `viewportchange`. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `rowColor` | `'background' \| 'mark' \| 'text'` | Where the colors in `columns.color` appear. Default `mark`, a stripe at the start of the row. |
| `rowHeight` | `number` | Height of a row with text in CSS pixels. Default 28. |
| `scrollbars` | `boolean` | Default true. Creation-only. |
| `selectAllLabel` | `string` | For screen readers, on the box in the header. Default `Select all rows`. |
| `selectedCellRanges` | `TableCellRange[]` | Selected cell blocks, independent of `selectedSourceIndices`. Set silently with `update`. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `sort` | `TableSort[]` | The first column counts most. |
| `spec` | `TablePlotSpec` | Every column in `columns.values` by default. |
| `theme` | `TableTheme` | Colors of the text, lines and highlighted rows. |
| `viewport` | `Partial<TableViewport>` | First visible row and horizontal position. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` | `TableColumnSpec[]` | The columns to show, from left to right. |

A column in `columns`:

| Name | Type | Meaning |
| --- | --- | --- |
| `align` | `'left' \| 'right' \| 'center'` | Numbers are on the right by default, everything else on the left. |
| `bar` | `boolean` | Draws a bar for the number behind its text. Default false. |
| `cellStyle` | `(value: ClientDataValue, row: number) => TableCellStyle \| undefined` | Colors for single cells, for example red for numbers below zero. Runs for the visible rows of every frame, so keep it cheap. |
| `domain` | `{ max: number; min: number }` | Where the bars of a number begin and end. Defaults to the values of the column. |
| `font` | `TableFont` | On top of the font of the table. |
| `format` | `(value: ClientDataValue, row: number) => string` | Text of a value. `row` is the position in `columns`. |
| `id` | `string` | Defaults to `key`. |
| `key` | `string` | Column in `columns.values`, or a field of the client view. A column with an `id` and `render` works without one. |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | Detected by default. Tells for example timestamps from other numbers. |
| `label` | `string` | Defaults to the title in `axisByColumn` or to `key`. |
| `maxWidth` | `number` | Largest width the user can drag to, in CSS pixels. |
| `minWidth` | `number` | Default 48. |
| `pinned` | `boolean` | Pinned columns come first and stay in place. |
| `render` | `(element: HTMLElement, cell: TableElementCell) => (() => void) \| void` | Fills an element of the page for each visible row, for example with an icon, a button or a link, instead of drawing the text. A few elements serve all rows, so an element keeps what an earlier row put into it. A returned function runs before the next row and when the element goes away. The overview hides the elements. |
| `sortable` | `boolean` | False ignores clicks on the header. Default true. |
| `unit` | `string` | Next to the label, for example `km/h`. |
| `width` | `number` | In CSS pixels. Fits the content by default. |

### Columns

The data:

| Name | Type | Meaning |
| --- | --- | --- |
| `values` (required) | `Readonly<Record<string, TableColumnValues>>` | The values of each column, one per row. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `axisByColumn` | `Readonly<Record<string, XyEncodedAxis>>` | What encoded numbers mean, for example timestamps and category codes. |
| `color` | `XyColorArray` | Shown as a mark at the start of each row, or as `rowColor` says. Transparent colors leave a row as it is. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `ids` | `string[]` | One stable id per row. The row number is used without it. |
| `opacity` | `Float32Array` | From 0 to 1. Rows below 1 fade. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `rowCount` | `number` | Defaults to the length of the first column. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `left` | `number` | How far the columns that are not pinned are scrolled, in CSS pixels. |
| `rowHeight` | `number` | In CSS pixels. Below 1 several rows share a line. |
| `rows` | `TableRowSet \| null` | The only rows that show, or null for all rows. |
| `top` | `number` | Position of the first row that is visible, with fractions. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `clearCellSelection` | `() => TableCellSelectionEvent \| null` | Clears only the cell blocks. Returns null when there were none. |
| `clearHover` | `() => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearSelection` | `() => TableSelectionEvent \| null` | Clears the row selection and emits `selectionchange`. |
| `copySelection` | `(options?: TableTextOptions) => Promise<boolean>` | Copies the selected cells or rows as tab-separated text. In `auto`, copies the focused cell when neither is selected. |
| `emitBrushEvent` | `(event: TableBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `fitColumn` | `(columnId?: string) => void` | Sets the width of a column to its content. All columns without an id. |
| `fitRows` | `() => void` | All rows at their normal height, from the first one. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getCellAtPoint` | `(point: GesturePoint) => TableCell \| null` | What is below a point of the plot, for example of a `gesture` event. |
| `getColumnAtPoint` | `(point: GesturePoint) => string \| null` | The column of a header or of cells at a point. |
| `getHeaderSlot` | `(columnId: string) => HTMLElement \| null` | An element in the header of a column for buttons, filters or a small chart. It moves with the column. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => TableLayoutSnapshot` | Current sizes and positions of header, columns and rows, in CSS pixels. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getRenderSnapshot` | `() => XyRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getRowPosition` | `(sourceIndex: number) => number` | Where a row is at the moment, or -1. |
| `getSelectionText` | `(options?: TableTextOptions) => string` | Selected cells or rows as tab-separated text in table order. Empty without a selection. |
| `getSourceIndex` | `(position: number) => number \| null` | The row at a position, or null. |
| `getStateSnapshot` | `() => TableStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(point: GesturePoint) => TableHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `moveColumn` | `(request: { columnId: string; index: number; phase?: TableColumnLayoutChangeEvent['phase'] }) => void` | `index` counts all columns, also hidden ones. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `scrollBy` | `(request: { phase?: TableViewportChangePhase; rows?: number; xCssPx?: number; yCssPx?: number }) => boolean` | Scrolls by rows or by CSS pixels. |
| `scrollToRow` | `(request: TableScrollToRowRequest) => boolean` | Returns false for a row that a filter or a zoom hides. |
| `selectAll` | `() => TableSelectionEvent \| null` | Selects every visible row. |
| `selectCells` | `(request: TableCellRequest) => TableCellSelectionEvent \| null` | Selects a block of cells, replacing earlier blocks unless `kind` is `append`. Keeps selected rows. |
| `selectRows` | `(request: TableRowRequest & { kind?: TableSelectionKind }) => TableSelectionEvent \| null` | Selects rows by position or range. |
| `setColumnHidden` | `(columnId: string, hidden: boolean) => void` | Hides or shows a column. |
| `setColumnLayout` | `(layout: TableColumnState[]) => void` | Sets order, width, pinning and visibility of the columns, for example from a stored view. |
| `setColumnPinned` | `(columnId: string, pinned: boolean) => void` | Keeps a column at the left edge, or releases it. |
| `setColumnWidth` | `(request: { columnId: string; phase?: TableColumnLayoutChangeEvent['phase']; width: number }) => void` | Sets the width of a column in CSS pixels. |
| `setFocusedCell` | `(cell: TableCellAddress \| null) => boolean` | Moves the keyboard focus in the table and reveals the cell, or clears it with null. Returns false for a missing or hidden cell. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setSort` | `(sort: TableSort[], source?: TableSortChangeEvent['source']) => Promise<boolean>` | Resolves with true once the table shows the new order, or with false when another one replaced it. |
| `setViewport` | `(viewport: Partial<TableViewport>, reason?: TableViewportChangeReason, phase?: TableViewportChangePhase) => void` | Scrolls to a row or horizontal position and emits `viewportchange`. |
| `showOverview` | `() => void` | Rows so flat that all of them fit, with bars instead of text. |
| `toggleRow` | `(sourceIndex: number) => TableSelectionEvent \| null` | Adds a row to the selection, or takes it out. |
| `toggleSort` | `(request: { append?: boolean; columnId: string; first?: TableSortDirection; source?: TableSortChangeEvent['source'] }) => Promise<boolean>` | Ascending, descending, then without order. `append` keeps the other columns. |
| `zoomRows` | `(request: { phase?: TableViewportChangePhase; scale: number; startViewport?: TableViewport; yCssPx?: number }) => TableViewport` | Changes the row height. The row at `yCssPx` stays where it is. |
| `zoomToRows` | `(request: TableRowRequest) => TableViewport \| null` | Shows only these rows, as high as they fit. |

#### Cell selection and focus

`selectCells` takes the same row request as `selectRows`, plus column IDs and an optional selection kind.

```ts
type TableRowRequest = { from: number; to: number } | { rows: TableRowSet } | { sourceIndices: Uint32Array | number[] }
```

```ts
type TableCellRequest = TableRowRequest & { columnIds: string[]; kind?: TableSelectionKind }
```

`setFocusedCell` accepts this address or `null`.

| Name | Type | Meaning |
| --- | --- | --- |
| `columnId` | `string` | Column ID, by default the key of the column. |
| `sourceIndex` | `number` | Source row, independent of its position in the table. |

`selectedCellRanges` holds a list of these blocks.

| Name | Type | Meaning |
| --- | --- | --- |
| `columnIds` | `string[]` | Selected columns by ID, including any that have since been hidden. |
| `sourceIndices` | `Uint32Array` | Read on demand for large ranges. |

#### Copy

`getSelectionText` and `copySelection` share these options.

| Name | Type | Meaning |
| --- | --- | --- |
| `headers` | `boolean` | Include column labels and units. Default false. |
| `maxRows` | `number` | Default 100,000. |
| `target` | `'auto' \| 'rows' \| 'cells'` | `auto` (default) takes the last selection made in the table when both exist. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `brushcancel` | `TableBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `TableBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `TableBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `TableBrushEvent & { phase: 'start' }` | A drag started. |
| `cellselectionchange` | `TableCellSelectionEvent` | The selected cells changed. Row selection and links are independent. |
| `columnlayoutchange` | `TableColumnLayoutChangeEvent` | A column was moved, resized, pinned or hidden. |
| `copy` | `TableCopyEvent` | The user copied rows or cells. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. `plotId` is the id of the column. |
| `hoverchange` | `TableHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `layoutchange` | `TableLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `metrics` | `TableMetricsEvent` | Timings of the last draw, for diagnostics. |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `rowschange` | `TableRowsChangeEvent` | The visible rows changed, by sorting, a filter or a link. |
| `selectionchange` | `TableSelectionEvent` | The selected rows changed. |
| `sortchange` | `TableSortChangeEvent` | The sorting changed. |
| `viewportchange` | `TableViewportChangeEvent` | The table was scrolled, by the user or by a command. |
| `viewportrender` | `TableViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `durationMs` | `number` | Time the lookup took. |
| `kind` | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `plotId` | `string` | Always `table`. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `selectedCount` | `number` | Number of selected rows. |
| `sourceIndices` | `Uint32Array` | Source rows of the selection. |
| `tool` | `'programmatic' \| 'rows' \| 'row'` | `rows` for rows that follow each other in the table, `row` for a single one. |
| `viewport` | `TableViewport` | The visible range at that moment. |

`cellselectionchange` reports cell blocks independently of rows.

| Name | Type | Meaning |
| --- | --- | --- |
| `kind` | `'replace' \| 'append'` | How the last block was combined with the others. |
| `ranges` | `TableCellRange[]` | All selected blocks. Empty after clearing the cell selection. |

`copy` reports the result of a clipboard request.

| Name | Type | Meaning |
| --- | --- | --- |
| `copied` | `boolean` | False when the browser did not allow it or there were no visible values to copy. |
| `rowCount` | `number` | Rows in the text, 0 when all of them are hidden. |
| `truncated` | `boolean` | The selection has more rows than one copy takes. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `cell` | `TableCell \| null` | Null next to the columns and for a row that a command hovers. |
| `point` | `TableRowRef` | The hovered row with its id and position. |
| `source` | `'programmatic' \| 'pointer'` | Whether the pointer, the keyboard or your code caused it. |

The payload of `sortchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `sort` | `TableSort[]` | The columns to sort by, in order. Empty means the original order. |
| `source` | `'command' \| 'keyboard' \| 'pointer'` | Whether the pointer, the keyboard or your code caused it. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `string` | Transparent by default. |
| `barColor` | `string` | Color of data bars. |
| `categoryColors` | `string[]` | For the most frequent values of a column in the overview. |
| `hoverColor` | `string` | Color of the hovered item. |
| `lineColor` | `string` | Color of the lines between rows and columns. |
| `mutedTextColor` | `string` | Color of the header text and of empty values. |
| `negativeBarColor` | `string` | Bars below zero. |
| `selectionColor` | `string` | For selected rows, ticked boxes and drags that select. |
| `textColor` | `string` | Color of the text. |

### Gestures

Options of `createDefaultTableBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `checkboxGestures` | `TableGestureMap` | The same as `gestures` for the boxes before the first column, on top of what the rows do. |
| `columnResize` | `boolean` | Drag the edge of a header to change the width, double-click it to fit the content. Default true. |
| `gestures` | `TableGestureMap` | What each mouse, keyboard and touch gesture on the rows does, on top of the preset. `'event'` only emits the `gesture` event, `false` turns a gesture off. Bind `{ action: 'select', range: true }` to a key to select through the focused row. |
| `headerGestures` | `TableHeaderGestureMap` | The same for the header. |
| `pageScroll` | `boolean` | Vertical swipes over the table scroll the page. Default false. |
| `preset` | `'charts' \| 'tables'` | Default `charts`. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

In `gestures`, bind `{ action: 'select', range: true }` to a key to select
from the row anchor through the focused row. See [table gestures](GESTURES.md#tables).
