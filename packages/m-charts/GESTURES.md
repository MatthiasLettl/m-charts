<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# Gestures

The default bindings turn gestures into commands. The option `gestures` decides for
each gesture whether it runs an action, only reports an event, or does nothing.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays/#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 100_000;
const x = new Float32Array(count);
const y = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  const angle = row / 900;
  x[row] = Math.cos(angle) * angle + Math.random() * 8;
  y[row] = Math.sin(angle) * angle + Math.random() * 8;
}
const columns = { ids: Array.from({ length: count }, (_, row) => `${row}`), x, y: { y } };
const spec = { xLabel: 'X', plots: [{ id: 'y', label: 'Y', yKey: 'y' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterAxes());
plot.use(createDefaultScatterBindings({
  gestures: {
    // Like a map: drag to move, turn the wheel to zoom.
    drag: 'pan',
    'touch-drag': 'pan',
    wheel: { action: 'zoom', axisMode: 'xy' },
    'shift+drag': 'zoom',
    'double-click': 'event',
  },
}));
plot.on('gesture', ({ gesture }) => {
  if (gesture === 'double-click') plot.commands.setViewport(createDefaultScatterViewport(dataDomain));
});
```

Gestures you leave out keep their default. The
[reference](#gestures-1) lists all names, actions and defaults. Maps and
tables also have a [preset](#presets-for-maps-and-tables) with the gestures people
know from other maps and tables.

## React in your app

A gesture set to `'event'` emits `gesture` and changes nothing in the chart. This
opens a row on click:

```ts
plot.use(createDefaultScatterBindings({ gestures: { click: 'event' } }));
plot.on('gesture', ({ gesture, point }) => {
  if (gesture !== 'click' || point === undefined) return;
  const hit = plot.commands.hoverAtPoint({
    pointerCssX: point.xCssPx, pointerCssY: point.yCssPx, source: 'shift-hover',
  });
  if (hit) openRow(hit.point.sourceIndex);
});
```

Bindings of your own can emit the same event with `plot.commands.emitGesture`.

## Modifier keys

Put `alt+`, `ctrl+`, `meta+` or `shift+` in front of a name: `'ctrl+wheel'`,
`'alt+shift+drag'`. The entry with the most held keys wins, so `'drag'` also covers
`Alt` as long as nothing is set for `'alt+drag'`. To change a default with
modifiers, name it with them: `'shift+move'`, not `move`.

Keys look like `'key:f'`, `'key:escape'` or `'key:space'`. They only run with
exactly the `Alt`, `Ctrl` and `Meta` keys that they name, so `'key:f'` leaves
`Ctrl+F` to the browser. They need the keyboard focus in the chart. Set
`host.tabIndex = 0` for that, and call `host.focus()` when the chart should take the
keys. No key reacts while someone types into a form field.

## Presets for maps and tables

By default maps and tables work like the other charts, so that one habit fits all.
`preset` switches to the usual gestures of their kind:

```ts
map.use(createDefaultMapBindings({ preset: 'maps' })); // drag moves, the wheel zooms
table.use(createDefaultTableBindings({ preset: 'tables' })); // a click selects one row
```

`gestures` changes single entries of either preset.

## Touch

One finger zooms into an area, two fingers zoom and pan, a tap shows details, and
holding for 0.4 seconds before the drag selects. In a table, one finger scrolls.
Fingers use the same commands and events as the mouse, so you need no second path.
Handles have larger targets for fingers. A pen works like a mouse.

## Scroll the page past a chart

By default a chart takes every swipe. In a page that scrolls, set `pageScroll`:

```ts
plot.use(createDefaultScatterBindings({ pageScroll: true }));
```

Vertical swipes then scroll the page, and one finger drags sideways or after a hold.
In parallel coordinates, where drags are vertical, one finger drags only after a
hold. Zoom there with two fingers.

A gesture that is off leaves the touch to the page. With `'touch-drag': false` one
finger always scrolls. Elements of your own over the chart with
[`touch-action: none`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/touch-action)
still stop the page. Use
`touch-action: var(--m-charts-touch-action, none)` for them.

## Buttons over a chart

The bindings listen on the parent of the host, so that tooltips next to it do not
get in the way. For buttons over the chart, such as a legend, pass
`inputElement: host`. The bindings then leave clicks on them alone. Maps,
parallel coordinates and tables listen on the host from the start.

## Gestures

How to use them is described in [Gestures](#gestures). What this page says
about scatter plots also holds for lines.

### Names

| Kind | Names |
| --- | --- |
| Drag | `drag` (left button), `middle-drag`, `right-drag`, `touch-drag`, `touch-hold-drag` |
| Press | `click`, `double-click`, `middle-click`, `right-click`, `touch-tap`, `touch-double-tap` |
| Two fingers | `touch-pinch` |
| Pointer | `move`, `wheel` |
| Keyboard | `key:` and the value of [`KeyboardEvent.key`](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/key) in lower case, `key:space` for the space bar |

A click is a press that moves at most 3 pixels. When both a click and the drag of
that button do something, the drag is cancelled as soon as the press turns out to be
a click. A double click reports its two clicks as well. A double tap reports the
first tap.

`rectangleBrushGestures`, `axisBrushGestures`, `referenceLineGestures` and the
navigator come before `gestures`. A brush for the plain left button also belongs to
`touch-drag`, unless you set `touch-drag`.

### Actions

Pass the name. Actions with settings also take an object, such as
`{ action: 'zoom', axisMode: 'x' }`. `'event'` only reports the gesture, and `false`
turns it off.

| Gesture | Scatter, lines and histogram | Parallel coordinates |
| --- | --- | --- |
| Drag | `zoom`, `pan`, `select`, `measure`, `brush` | `zoom`, `pan`, `select`, `brush` |
| Press | `inspect`, `undo`, `clear`, and `marker` in scatter plots and lines | `inspect`, `undo`, `clear` |
| `wheel` | `adjust`, `zoom`, `pan` | `adjust`, `zoom`, `pan` |
| `touch-pinch` | `zoom`, `pan` | `zoom`, `pan` |
| `move` | `inspect` | `inspect` |
| Key | `undo`, `clear`, `lasso` while held | `undo`, `clear`, `increase`, `decrease`, `reset` |

- `zoom` with a drag takes `axisMode: 'auto' | 'x' | 'y' | 'xy'`. `auto`, the default,
  follows the direction of the drag. `zoom` and `pan` elsewhere take `'x' | 'y' | 'xy'`.
  In parallel coordinates both change the nearest axis.
- `zoom` with a pinch also pans. `pan` keeps the scale.
- `select` takes `kind: 'replace' | 'append'` and, in scatter plots and histograms,
  `shape: 'auto' | 'rectangle' | 'lasso'`. `auto` uses a lasso with `mode: 'lasso'` or
  while the `lasso` key is held.
- `brush` only reports the range with the brush events.
- `adjust` requests another point size, line width, bin size or line opacity.
- `undo` emits `viewportundorequest` in scatter plots, lines and histograms, where your
  app keeps the history. Parallel coordinates undo the last axis range.
- `inspect` with a click or tap keeps the details until the next gesture that does
  something. Listen to `hoverchange`, in parallel coordinates to `inspectionchange`.

### Defaults

| Gesture | Scatter, lines and histogram | Parallel coordinates |
| --- | --- | --- |
| `drag` | `zoom` | `zoom` |
| `shift+drag` | off | as `drag` |
| `alt+shift+drag` | `zoom` of both axes | as `drag` |
| `right-drag` | `select` | `select` |
| `ctrl+right-drag` | `select`, `kind: 'append'` | `select`, `kind: 'append'` |
| `shift+right-drag` | `measure` | as `right-drag` |
| `middle-drag`, `middle-click` | `pan`, `undo` (off with `Shift`) | `pan`, `undo` |
| `double-click` | `marker` in scatter plots and lines | off |
| `shift+move` | `inspect` | `inspect` |
| `wheel` | `adjust` | off |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` of both axes, y, x | off |
| `key:q` | `undo` | off |
| `key:escape` | `clear` | `clear` |
| `key:space` | `lasso` | off |
| `key:.` `key:+` / `key:,` `key:-` / `key:0` | off | `increase` / `decrease` / `reset` |
| `touch-drag` | `zoom` | `zoom` |
| `touch-pinch` | `zoom` | `zoom` |
| `touch-tap` | `inspect` | `inspect` |
| `touch-hold-drag` | `select` | `select` |
| `touch-double-tap` | `undo` | `undo` |

`click`, `right-click` and everything else are off.

### Maps

A map has one scale for both directions, so `zoom` takes no `axisMode`. It starts with
the defaults of a scatter plot, except for these:

| Gesture | `preset: 'charts'`, the default | `preset: 'maps'` |
| --- | --- | --- |
| `drag` | `zoom` | `pan` |
| `shift+drag` | off | `zoom` |
| `alt+shift+drag` | `zoom` | off |
| `ctrl+drag` | `rotate` | `rotate` |
| `middle-drag` | `pan` | `rotate` |
| `wheel` | `adjust` | `zoom` |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` | `adjust` |
| `move`, `shift+move` | off, `inspect` | `inspect` |
| `double-click`, `shift+double-click` | `marker` | `zoom`, `marker` |
| `touch-drag`, `touch-double-tap` | `zoom`, `undo` | `pan`, `zoom` |
| `key:n` | `north` | `north` |

- `rotate` with a drag turns the map sideways and tilts it up and down. As a pinch it
  turns with the fingers, and tilts when both move up or down.
- `zoom` with a press doubles the scale there.
- `north` turns the map back and lays it flat.

`MAP_GESTURES` holds both presets.

### Tables

| Gesture | Actions in the rows |
| --- | --- |
| Drag | `zoom`, `isolate`, `select`, `select-cells`, `scroll`, `brush` |
| Press | `select`, `select-cells`, `focus`, `inspect`, `undo`, `clear` |
| `wheel` | `scroll`, `zoom` |
| `touch-pinch` | `zoom` |
| `move` | `inspect` |
| Key | `move`, `select`, `toggle`, `select-all`, `copy`, `undo`, `clear`, and `sort`, `resize`, `reorder` with the focus in the header |

- `zoom` with a drag fills the height with these rows, and the others stay above and below.
  With a wheel or a pinch it changes the height of the rows.
- `isolate` shows only these rows until the zoom is undone.
- `select` takes the pressed row or, for a key, the focused row. `kind` can be
  `'replace'` (default), `'append'` or `'toggle'` for a single row. With `range: true`,
  both gestures select from the same row anchor through the target row. A range
  replaces the selection unless you set `kind: 'append'`. A key requires focus in the body.
- `focus` moves the focus and keeps the selections. `select-cells` marks a cell or
  a block. It takes `kind: 'replace' | 'append'`. A press with `range: true` adjusts the active block.
  After moving only the focus it starts a new range there and applies `kind`.
- `scroll` with a wheel takes `axis: 'x' | 'y'`.
- `move` takes `to`, such as `'down'` or `'last-row'`, and `extend: true` to select on the
  way. The default is `target: 'rows'`. With `target: 'cells'` you adjust the active block.
  If you moved the focus on its own, the new block starts there and replaces the selection.
- `headerGestures` changes the header, where a press can `sort` and a drag can `reorder` or
  `scroll`. `checkboxGestures` changes the boxes before the rows.
- In the event `gesture`, `plotId` is the id of the column. `getCellAtPoint(point)` returns
  the cell.

The [table guide](TABLE.md#gestures) lists the defaults of both presets.
`TABLE_GESTURES`, `TABLE_HEADER_GESTURES` and `TABLE_CHECKBOX_GESTURES` hold them.
Pass `gestures: TABLE_CELL_GESTURES` to add [cell selection](TABLE.md#select-and-copy) to either preset.

### The event

A gesture set to `'event'` emits `gesture` with this payload. Drags report `start`,
`preview`, then `commit` or `cancel`. A pinch has no `cancel`: it keeps what the fingers
did. All others report `commit`.

| Name | Type | Meaning |
| --- | --- | --- |
| `gesture` (required) | `string` | Name without modifiers, for example `'touch-tap'` or `'key:f'`. |
| `modifiers` (required) | `InputModifiers` | Modifier keys held during the gesture. |
| `originalEvent` (required) | `Event` | For example to call `preventDefault()`. |
| `phase` (required) | `'preview' \| 'commit' \| 'cancel' \| 'start'` | Start, movement, end or cancellation of a drag. |
| `plotId` (required) | `string \| null` | The subplot or axis where the gesture began. Null outside of them and for keys. |
| `delta` | `{ mode: number; x: number; y: number }` | Wheel movement, as in `WheelEvent`. |
| `point` | `GesturePoint` | Position in the plot, between the fingers for a pinch. Missing for keys. |
| `scale` | `number` | Distance between two fingers, relative to the start of the pinch. |
| `startPoint` | `GesturePoint` | Where a drag or pinch began. |
