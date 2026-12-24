---
title: Save and share views
description: Keep zoom, selection and filters in the URL or a database, and offer undo.
---

A chart keeps no history and writes no URL. It reports every change, and your app decides
what to store. This gives you undo across several charts, links to share and views in a
database, all with the same few events.

## Zoom in the URL

```ts url
plot.on('viewportchange', ({ viewport, phase, reason }) => {
  if (phase !== 'commit' || reason === 'stream') return;
  const url = new URL(location.href);
  url.searchParams.set('view', JSON.stringify(viewport));
  history.replaceState(null, '', url);
});
const saved = new URL(location.href).searchParams.get('view');
if (saved) plot.commands.setViewport(JSON.parse(saved));
```

`phase` is `'commit'` once per gesture, so the URL does not change during a drag. Check what
you read from a URL, since anyone can write it.

| Chart | Event | Set it again |
| --- | --- | --- |
| Scatter, lines, histogram, table | `viewportchange` | `commands.setViewport(viewport)` |
| Map | `viewportchange` | `commands.setViewport(viewport)` |
| Parallel coordinates | `axisviewportchange` | `commands.setAxisViewports(ranges)` |

After `zoomToRows()` or the drag action `isolate`, a table shows only some rows and keeps them in
`viewport.rows`, with one bit per row. That is too long for a URL, and JSON loses the type of the array. Convert it when you store such a
view elsewhere:

```ts table-view
const { rows, ...view } = table.commands.getStateSnapshot().viewport;
save({ ...view, rows: rows && { count: rows.count, mask: Array.from(rows.mask) } });

const restore = (saved: TableViewport) => table.commands.setViewport({
  ...saved, rows: saved.rows && { count: saved.rows.count, mask: new Uint32Array(saved.rows.mask) },
});
```

## Undo

The middle mouse button, `Q` and a double tap ask for the previous view:

```ts undo
const past = [plot.commands.getStateSnapshot().viewport];
plot.on('viewportchange', ({ viewport, phase }) => {
  if (phase === 'commit' && viewport !== past.at(-1)) past.push(viewport);
});
plot.on('viewportundorequest', () => {
  if (past.length < 2) return;
  past.pop();
  plot.update({ viewport: past.at(-1)! }); // `update` emits no event
});
```

All charts work this way, except parallel coordinates. They keep the earlier ranges of their
axes themselves, see `commands.undoAxisViewport`.

## Selection

Store the ids, not the row numbers. Row numbers change when the data does:

```ts selection
plot.on('selectionchange', ({ sourceIndices }) => {
  save(Array.from(sourceIndices, (row) => columns.ids[row]));
});
```

To restore it, look up the rows and pass them. `selectedSourceIndices` is a normal option:

```ts restore
const found = savedIds.map((id) => columns.ids.indexOf(id)).filter((row) => row >= 0);
const rows = Uint32Array.from(found).sort();
plot.update({ selectedSourceIndices: rows });
```

For large selections, build a `Map` from id to row once. If you want to store how rows were
selected instead of which, use `filters` from the event. They contain the ranges and shapes
on the axes, and suit a query on a server.

## Filters and styles

A client data view exports all of its rules as JSON:

```ts filters
save(view.exportState());
```

See [Save and restore](/guides/filter-and-style/#save-and-restore).

A linked group of charts is restored with one selection per chart:

```ts linked
const rows = link.getSelection('scatter'); // null without a selection
save(rows && Array.from(rows));

// `keepEmpty` also restores a selection that no row matches.
const restore = (saved: number[] | null) => link.setSelection('scatter', saved, { keepEmpty: true });
```

## As an image

The charts have no export function, because an image usually needs a title and a legend from
your app. This gives you the data layer as a picture:

```ts image
plot.commands.render();
await new Promise(requestAnimationFrame); // some charts draw on the next frame
const picture = document.createElement('canvas');
const canvas = plot.commands.getCanvas();
picture.width = canvas.width;
picture.height = canvas.height;
picture.getContext('2d')!.drawImage(canvas, 0, 0);
```

With WebGL2 this needs `preserveDrawingBuffer: true`, set when you create the chart. Otherwise the
browser may [clear the image](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext#preservedrawingbuffer)
before you copy it. Axes are an SVG in `plot.overlayElement`, which you can draw on top.
