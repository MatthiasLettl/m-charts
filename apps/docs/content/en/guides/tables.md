---
title: Tables
description: Scroll, sort, select and zoom hundreds of millions of rows, with the gestures and links of the charts.
---

`createTablePlot` shows rows and columns with the values of the other charts. It has
their data format, gestures, commands and events, and stays fluid with hundreds of
millions of rows. Zoom out until all rows fit, and the text turns into bars and colors.

This example enables [cell selection](#select-and-copy). Drag across a few distances
and fares, then copy with `Ctrl+C` or `⌘C`. Use the checkboxes to select whole rides.

::example{name="table"}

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
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` | As in the [scatter plot](/guides/scatter/#data). |

The table reads your arrays and never copies or changes them. Row 5 is the same
row in every chart with these arrays. `createTableColumns(columns)` turns the
columns of a scatter plot, a line plot or a map into those of a table.

**Times** are nanoseconds since 1970, for example in a `BigInt64Array` with
`kind: 'datetime-ns'`. The table shows them in UTC, or as `format` says:

```ts data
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

```ts fonts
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

```ts fonts-2
const profit: TableColumnSpec = {
  key: 'profit', cellStyle: (value) => Number(value) < 0 ? { color: '#b91c1c' } : undefined,
};
```

It runs for the visible cells of every frame, so keep it cheap. Do not use color
alone to say something.

## Elements of your own

`render` fills an element of the page in every visible row: an icon with a
tooltip, a button, a link or a small chart. Such a column needs an `id`, but no values.

```ts elements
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

```ts elements-2
plot.commands.getHeaderSlot('fare')?.append(filterButton);
```

`plot.overlayElement` lies above the rows. The event `viewportrender` reports after
every frame where rows and columns are, for elements that follow them.

## Sort

A click on a header sorts ascending, then descending, then not at all. `Shift` or
`Ctrl` + click adds a column.

```ts sort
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

```ts move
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

```ts zoom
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
each gesture. [Gestures](/guides/gestures/) explains how.

```ts gestures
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

```ts hover
plot.on('hoverchange', (hover) => {
  // The other chart reports what a command marks as well. Ignore that answer.
  if (hover?.source !== 'programmatic') scatter.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
scatter.on('hoverchange', (hover) => {
  if (hover?.source !== 'programmatic') plot.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
```

For a menu of your own, assign a gesture to `'event'` and ask what is there:

```ts hover-2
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

```ts row-range-key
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

```ts cell-gestures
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

```ts cell-blocks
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
as described in [Filters, calculated fields and styles](/guides/filter-and-style/):

```ts filters
const view = createTableClientDataView({ columns });
const plot = await createTablePlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'expensive', predicate: { field: 'fare', op: 'gte', value: 30 } });
```

A style colors whole rows, and `rowColor` says how:

```ts style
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
charts. See [Linked plots](/guides/linked-plots/).

A quick filter in the header is a histogram or an input of your own in a header
slot, which edits the view. The [demo](https://m-charts.matthiaslettl.com/m-table) shows it.

## Live data

```ts live
import { createDefaultTableBindings, createTableStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createTableStreamingPlot(host, {
  dataSource: { batches: receive(), spec }, // each batch is { columns }
  viewportPolicy: 'expand', // keeps the newest rows in view
});
plot.use(createDefaultTableBindings());
await plot.streaming.done;
```

Following pauses when somebody scrolls or zooms, not for a selection, and
`plot.streaming.setViewportFollowing(true)` continues and goes back to rows of normal height, see [streaming viewport](/guides/streaming/#follow-new-rows).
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
