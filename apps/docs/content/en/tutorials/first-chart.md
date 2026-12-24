---
title: Your first chart
description: Install the library and draw a million points that you can zoom, select and inspect.
---

At the end of this page you have a scatter plot with a million points in your own
project. It takes about ten minutes.

::example{name="first-chart"}

Try it: drag to zoom into an area, hold `Shift` and move the mouse to inspect a
point, drag with the right button to select. On a phone, use two fingers to zoom
and tap to inspect.

## 1. Install

You need a project with a bundler, for example a new [Vite](https://vite.dev)
project. A framework is not necessary.

```sh install
npm install @matthiaslettl/m-charts
```

## 2. Make room for the chart

A chart fills its host element, so the host needs a height.

```html host
<div id="chart" style="height: 420px"></div>
```

## 3. Prepare the data

A chart takes columns, not a list of objects. Each column is a typed array with
one number per row. That is why a million rows fit into a few megabytes, and why
the graphics card can read them directly.

```ts columns
const rides = [
  { id: 'a', distance: 1.2, fare: 7.5 },
  { id: 'b', distance: 8.4, fare: 24 },
];
const columns = {
  ids: rides.map((ride) => ride.id),
  x: Float32Array.from(rides, (ride) => ride.distance),
  y: { fare: Float32Array.from(rides, (ride) => ride.fare) },
};
```

The keys in `y` are your own names. The spec says which of them to draw, and how
to label the axes:

```ts spec
const spec = {
  xLabel: 'Distance in km',
  plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }],
};
```

## 4. Draw

Creating a chart is asynchronous, because the browser first has to hand out the
graphics card. Use the code below the chart at the top of this page. Three parts
of it matter:

- `calculateScatterDomain` finds the smallest and largest values, and
  `createDefaultScatterViewport` makes a visible range from them.
- `createDefaultScatterBindings` adds the mouse, touch and keyboard gestures.
  Without them the chart only draws.
- `createDefaultScatterAxes` draws the axes. Leave it out if you draw your own.

## 5. React to a selection

Everything that happens in the chart is an event. This one tells you which rows
someone selected:

```ts selection
plot.on('selectionchange', ({ selectedCount, sourceIndices }) => {
  console.log(`${selectedCount} rides, the first one is row ${sourceIndices[0]}`);
});
```

`sourceIndices` are the row numbers in your columns. You decide what to do with
them: show details, start an export or ask your server.

## 6. Clean up

Call `plot.dispose()` before you remove the element. This frees the memory on the
graphics card.

## Next

- [Link several charts](/tutorials/linked-charts/), so that a selection in one
  filters the others.
- [Style single points](/guides/scatter/#color-size-and-shape) by value.
- Use the library in [React, Vue or Svelte](/guides/frameworks/).
