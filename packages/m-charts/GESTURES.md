# Gestures: mouse, keyboard and touch

The default bindings turn gestures into commands. With the `gestures` option an
application decides for each gesture whether it runs a default action, only
reports an event, or does nothing. The pattern is the same in all plots. What
this page says about scatter plots also holds for lines. Maps and tables have
actions of their own, see [Maps](#maps) and [Tables](#tables).

- [Assign gestures](#assign-gestures)
- [React in your application](#react-in-your-application)
- [Names and modifier keys](#names-and-modifier-keys)
- [Actions](#actions)
- [Defaults](#defaults)
- [Maps](#maps)
- [Tables](#tables)
- [Touch](#touch)
- [Buttons over a plot](#buttons-over-a-plot)
- [Scroll the page over a plot](#scroll-the-page-over-a-plot)

## Assign gestures

```ts
import { createDefaultScatterBindings, type ScatterPlotInstance } from '@matthiaslettl/m-charts';

export function setUp(plot: ScatterPlotInstance) {
  plot.use(createDefaultScatterBindings({
    gestures: {
      // Pan with the left button and one finger, zoom with the plain wheel.
      drag: 'pan',
      'touch-drag': 'pan',
      wheel: { action: 'zoom', axisMode: 'xy' },
      // Your application handles these.
      click: 'event',
      'key:f': 'event',
      // Off.
      'key:q': false,
    },
  }));
}
```

Gestures you leave out keep their default. Without `gestures` the mouse and the
keyboard work as in earlier versions.

## React in your application

A gesture mapped to `'event'` emits `gesture` and changes nothing in the plot.

```ts
import type { ScatterPlotInstance } from '@matthiaslettl/m-charts';

export function openOnClick(plot: ScatterPlotInstance, open: (row: number) => void) {
  return plot.on('gesture', ({ gesture, point }) => {
    if (gesture !== 'click' || point === undefined) return;
    const hit = plot.commands.hoverAtPoint({
      pointerCssX: point.xCssPx, pointerCssY: point.yCssPx, source: 'shift-hover',
    });
    if (hit !== null) open(hit.point.sourceIndex);
  });
}
```

| Field | Meaning |
| --- | --- |
| `gesture` | Name without modifiers, for example `'touch-tap'`. |
| `modifiers` | Held `Alt`, `Ctrl`, `Meta` and `Shift` keys. |
| `phase` | Drags report `start`, `preview`, `commit` or `cancel`. Pinches do the same without `cancel`: they keep what the fingers did. All others report `commit`. |
| `plotId` | Subplot, or nearest axis in parallel coordinates. A drag keeps the one where it began. |
| `point`, `startPoint` | Position in CSS pixels in the plot host, between the fingers for a pinch. |
| `scale` | Distance between two fingers, relative to the start. |
| `delta` | Wheel movement. |
| `originalEvent` | The browser event. Call `preventDefault()` for wheel and keys if the page must not react. |

Bindings of your own can emit the same event with `plot.commands.emitGesture`.

## Names and modifier keys

| Kind | Names |
| --- | --- |
| Drag | `drag` (left button), `middle-drag`, `right-drag`, `touch-drag`, `touch-hold-drag` |
| Press | `click`, `double-click`, `middle-click`, `right-click`, `touch-tap`, `touch-double-tap` |
| Two fingers | `touch-pinch` |
| Pointer | `move`, `wheel` |
| Keyboard | `key:` and the value of `KeyboardEvent.key` in lower case, `key:space` for the space bar |

Put `alt+`, `ctrl+`, `meta+` or `shift+` in front: `'ctrl+wheel'`,
`'alt+shift+drag'`. The entry with the most held keys wins, so `'drag'` also
covers `Alt` as long as nothing is set for `'alt+drag'`. To change a default with
modifiers, name it with them: `'shift+move'`, not `move`.

Keys that you assign only run with exactly the `Alt`, `Ctrl` and `Meta` keys that
they name, so `'key:f'` leaves `Ctrl+F` to the browser. They need the keyboard
focus in the plot, or in the `keyboardTarget` of parallel coordinates. Make the
plot focusable for that, for example with `host.tabIndex = 0`, and call
`host.focus()` when it should take the keys. Only `lasso` also works from the
rest of the page. None of them react while the user types into a form field.

A click is a press that moves at most 3 pixels. When both a click and the drag
of that button do something, the drag is cancelled as soon as the press turns
out to be a click. A double click reports its two clicks as well. A double tap
reports the first tap.

`rectangleBrushGestures`, `axisBrushGestures`, `referenceLineGestures` and the
navigator come before `gestures`. A brush for the plain left button also belongs
to `touch-drag`, unless you set `touch-drag`.

## Actions

Pass the name. Actions with settings also take an object:
`{ action: 'zoom', axisMode: 'x' }`.

| Gesture | Scatter, lines and histogram | Parallel coordinates |
| --- | --- | --- |
| Drag | `zoom`, `pan`, `select`, `measure`, `brush` | `zoom`, `pan`, `select`, `brush` |
| Press | `inspect`, `undo`, `clear`, and `marker` in scatter plots and lines | `inspect`, `undo`, `clear` |
| `wheel` | `adjust`, `zoom`, `pan` | `adjust`, `zoom`, `pan` |
| `touch-pinch` | `zoom`, `pan` | `zoom`, `pan` |
| `move` | `inspect` | `inspect` |
| Key | `undo`, `clear`, `lasso` while held | `undo`, `clear`, `increase`, `decrease`, `reset` |

- `zoom` with a drag takes `axisMode: 'auto' | 'x' | 'y' | 'xy'`. `auto`, the
  default, follows the direction of the drag. `zoom` and `pan` elsewhere take
  `'x' | 'y' | 'xy'`. In parallel coordinates both change the nearest axis.
- `zoom` with a pinch also pans. `pan` keeps the scale.
- `select` takes `kind: 'replace' | 'append'` and, in scatter plots and
  histograms, `shape: 'auto' | 'rectangle' | 'lasso'`. `auto` uses a lasso with
  `mode: 'lasso'` or while the `lasso` key is held.
- `brush` only reports the range with the brush events, like
  `defaultAction: 'none'`.
- `adjust` requests another point size, line width, bin size or line opacity.
- `undo` emits `viewportundorequest` in scatter plots and histograms, where your
  application keeps the history. Parallel coordinates undo the last axis range.
- `inspect` with a click or tap keeps the details until the next mouse, wheel or
  touch gesture that is neither off nor only reported. In
  histograms and scatter plots listen to `hoverchange`, in parallel coordinates
  to `inspectionchange`.

## Defaults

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

## Maps

`createDefaultMapBindings` starts with the defaults of a scatter plot. A map has
one scale for both directions, so `zoom` takes no `axisMode`, and some gestures
do something else:

| Gesture | `preset: 'charts'`, the default | `preset: 'maps'` |
| --- | --- | --- |
| `drag` | `zoom` | `pan` |
| `shift+drag` | off | `zoom` |
| `ctrl+drag` | `rotate` | `rotate` |
| `middle-drag` | `pan` | `rotate` |
| `wheel` | `adjust` | `zoom` |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` | `adjust` |
| `move`, `shift+move` | off, `inspect` | `inspect` |
| `double-click`, `shift+double-click` | `marker` | `zoom`, `marker` |
| `touch-drag`, `touch-double-tap` | `zoom`, `undo` | `pan`, `zoom` |
| `key:n` | `north` | `north` |

- `rotate` with a drag turns the map sideways and tilts it up and down. As a pinch
  it turns with the fingers, and tilts when both move up or down.
- `zoom` with a press doubles the scale there.
- `north` turns the map back and lays it flat.
- `gestures` changes single entries of either preset. `MAP_GESTURES` lists them.

```ts
import { createDefaultMapBindings, type MapPlotInstance } from '@matthiaslettl/m-charts';

export function setUpMap(plot: MapPlotInstance) {
  plot.use(createDefaultMapBindings({ gestures: { 'double-click': 'event' }, preset: 'maps' }));
}
```

## Tables

`createDefaultTableBindings` has two sets of gestures as well: `charts` like the
other charts, and `tables` like usual tables. [TABLE.md](TABLE.md#gestures) lists them.

| Gesture | Actions in the rows |
| --- | --- |
| Drag | `zoom`, `select`, `scroll`, `brush` |
| Press | `select`, `inspect`, `undo`, `clear` |
| `wheel` | `scroll`, `zoom` |
| `touch-pinch` | `zoom` |
| `move` | `inspect` |
| Key | `move`, `toggle`, `select-all`, `copy`, `undo`, `clear`, and `sort`, `resize`, `reorder` with the focus in the header |

- `zoom` with a drag shows only these rows. With a wheel or a pinch it changes the
  height of the rows.
- `select` with a press takes `kind: 'replace' | 'append' | 'toggle'` and
  `range: true`, which selects from the last clicked row up to this one.
- `scroll` with a wheel takes `axis: 'x' | 'y'`.
- `move` takes `to`, such as `'down'` or `'last-row'`, and `extend: true` to select
  on the way.
- `headerGestures` changes the header, where a press can `sort` and a drag can
  `reorder` or `scroll`. `checkboxGestures` changes the boxes before the rows.
- In the event `gesture`, `plotId` is the id of the column.
  `plot.commands.getCellAtPoint(point)` returns the cell.
- `TABLE_GESTURES`, `TABLE_HEADER_GESTURES` and `TABLE_CHECKBOX_GESTURES` list the
  defaults.

```ts
import { createDefaultTableBindings, type TablePlotInstance } from '@matthiaslettl/m-charts';

export function setUpTable(plot: TablePlotInstance, openMenu: (row: number, columnId: string) => void) {
  plot.use(createDefaultTableBindings({ gestures: { 'right-click': 'event' }, preset: 'tables' }));
  plot.on('gesture', ({ gesture, point }) => {
    const cell = gesture === 'right-click' && point !== undefined ? plot.commands.getCellAtPoint(point) : null;
    if (cell !== null) openMenu(cell.sourceIndex, cell.columnId);
  });
}
```

## Touch

One finger zooms into an area, two fingers zoom and pan, a tap shows the
details, and holding for 0.4 seconds before the drag selects. Fingers use the
same commands and events as the mouse, so an application needs no second path. A
second finger turns a started drag into a pinch without a result. Pans and
the navigator stay where they are.

Handles have larger targets for fingers and move with any drag: the navigator,
draggable reference lines, and brushes of parallel coordinates with their ends.
A double tap on such a brush removes it. A new brush can also start next to an
axis.

In a table one finger scrolls, since people expect that from a list.

A pen works like a mouse.

## Buttons over a plot

The bindings listen on the parent of the plot host, so tooltips and overlays next
to the host do not get in the way. For buttons over the plot, such as a legend,
pass `inputElement: host`. The bindings then leave clicks on them alone.

## Scroll the page over a plot

By default a plot takes every swipe. In a page that scrolls, set
`pageScroll: true`: vertical swipes then scroll the page, and one finger drags
sideways or after a hold. In parallel coordinates, where drags are vertical, one
finger drags only after a hold, which selects. Zoom there with two fingers.

Elements of your own over the plot with `touch-action: none` still stop the
page. Use `touch-action: var(--m-charts-touch-action, none)` for them: the
bindings set the variable.

A gesture that is off or has no action leaves the touch to the page. With
`'touch-drag': false` one finger always scrolls.
