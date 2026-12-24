---
title: Gestures
description: Assign every mouse, keyboard and touch gesture to an action, to your own code, or to nothing.
---

The default bindings turn gestures into commands. The option `gestures` decides for
each gesture whether it runs an action, only reports an event, or does nothing.

::example{name="gestures"}

Gestures you leave out keep their default. The
[reference](/reference/gestures/) lists all names, actions and defaults. Maps and
tables also have a [preset](#presets-for-maps-and-tables) with the gestures people
know from other maps and tables.

## React in your app

A gesture set to `'event'` emits `gesture` and changes nothing in the chart. This
opens a row on click:

```ts click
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

```ts presets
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

```ts scroll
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
