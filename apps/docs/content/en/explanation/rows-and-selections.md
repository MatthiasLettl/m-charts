---
title: Rows and selections
description: How rows keep their identity through filters and new data, and what a selection event tells you.
---

## The row number

Everything in the library refers to rows by their number, the position in your columns. Events
call it `sourceIndex`, and lists of them `sourceIndices`. It stays the same when people zoom,
sort or filter. So you can look up anything in your own data:

```ts lookup
plot.on('selectionchange', ({ sourceIndices }) => {
  const ids = Array.from(sourceIndices, (row) => columns.ids[row]);
  const total = sourceIndices.reduce((sum, row) => sum + columns.y.fare![row]!, 0);
  console.log(ids, total);
});
```

If your columns set `sourceIndex`, because they hold only some rows or in another order, the
number comes from there. Then look it up in the complete data instead of these columns.

When the data changes, the numbers may mean other rows. Then translate them through your ids,
or clear the selection.

`sourceIndices` is a `Uint32Array`, since a selection can have millions of rows. Create objects
only for the ones you show.

## Selection, filter and mark

Three things look alike and are not the same:

| | What happens | Who does it |
| --- | --- | --- |
| **Selection** | Rows are highlighted. The others stay. | A gesture or a command |
| **Filter** | The other rows disappear. | A [client data view](/guides/filter-and-style/) or a [link](/guides/linked-plots/) |
| **Mark** | Single points keep their label. | Double click, or `togglePointMarker` |

A selection never filters on its own. Your app decides what it means: a filter, a list of
details, an export or a request to your server.

## Selections cover all rows

A rectangle or lasso selects every row in it, including those that lie below others or are
not drawn at the current zoom. The number in `selectedCount` is therefore exact. Histograms
call it `selectedSourceCount`.

Three details matter with many rows:

- **Histograms** report `sourceIndicesStatus: 'pending'` for large selections and collect the
  rows [when you ask](/guides/histograms/#selection).
- **`selectRectangleAsync` and `selectLassoAsync`** search without blocking the page. With
  `asyncSelection: true`, the default gestures use them.
- **Parallel coordinates** may answer a moment later. Listen to `selectionchange` rather than
  reading the state right after a command.

## Conditions instead of rows

Next to the rows, `filters` describes the same selection as ranges and shapes on the axes. This
is what you send to a server that has more rows than the browser:

```ts conditions
plot.on('selectionchange', ({ filters }) => {
  save(filters); // for example: x from 3 to 5 and fare from 10 to 20
});
```

If your columns carry the names of their source, in `source` fields of the columns and axes,
the conditions contain them as well. Tables have no `filters`, since their selection is a list of rows.

## Rows from several tables

If one chart shows rows from several tables, give it `tableBySourceIndex`, or
`recordIdentityBySourceIndex` with a table and a key per row. In scatter plots, lines and maps,
`point.record` of `hoverchange` then holds both. For a selection, look up its `sourceIndices` in
the same lists.

## Your state wins

The option `selectedSourceIndices` sets a selection from outside. `update` changes the chart in
silence, while a command reports an event. This way, state that you pass back does not go in
circles:

```ts silent
plot.update({ selectedSourceIndices: new Uint32Array([3, 5]) }); // no event
plot.commands.clearSelection(); // emits `selectionchange`
```

Parallel coordinates are the exception. There, `update` with `selectedSourceIndices`,
`brushIntervals`, `axisViewports` or new `buffers` emits the events with `source: 'command'`. If
your app owns the selection and passes it with `update`, ignore the event that answers it.
