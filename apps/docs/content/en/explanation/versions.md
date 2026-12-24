---
title: What stays and what is yours
description: What the library does, what your app does, and what you can rely on in new versions.
---

## Chart, not dashboard

m-charts does the part that is hard to do fast: drawing, counting, zooming, selecting and
filtering. Everything that carries your design or knows your data stays in your app:

| m-charts | Your app |
| --- | --- |
| Draw, zoom, pan, hover, select | Load data and decide which charts to show |
| Count bars, bubbles and density | Titles, legends, tooltips and menus |
| Filter, calculate and color in the browser | The user interface for that |
| Combine the selections of several charts | Undo, URL, storage, export |
| Default gestures and axes that you can replace | What a gesture means |

It is a good fit if you have many rows, want your own design, or react to what people do in
a chart. For a few hundred values and a finished look, a library such as [Chart.js](https://www.chartjs.org)
or [ECharts](https://echarts.apache.org) takes less work. For pie charts, diagrams with boxes and 3D surfaces, you need another library
anyway.

## Four ways to talk to a chart

- **`plot.update(options)`** sets state from your app, without an event for it.
  [Parallel coordinates](/explanation/rows-and-selections/#your-state-wins) are the exception.
- **`plot.commands`** does what a gesture would do, and emits the events of it.
- **`plot.on(event, listener)`** tells what happened. It returns a function that stops listening.
- **`plot.use(binding)`** adds gestures or axes. It returns an object with `dispose()`.

`plot.dispose()` removes everything at once.

## What you can rely on

Versions follow [semantic versioning](https://semver.org). Within 1.x:

- Options, commands, events and exported names are added, never removed or renamed.
- What was optional does not become required.
- Old names, such as those with `Fast`, keep working.

These things may change in a minor version, and the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md) names them:

- Details of the picture, such as smoothing or which points are drawn when there are too many.
- Default values, if a new one is better for most people.
- Interfaces that you implement yourself, and mocks in tests, may miss new fields.
- The structure of the elements in a chart. Class names in this documentation stay.

## TypeScript

The types need TypeScript 5.7 or later and `moduleResolution` set to `bundler`, `node16` or
`nodenext`. Every version is tested with TypeScript 5.9, 6 and 7. The package is ESM only, and
its only dependency holds type declarations.

## Help

Questions, bugs and wishes are welcome as an
[issue](https://github.com/MatthiasLettl/m-charts/issues). Please report security problems
[in private](https://github.com/MatthiasLettl/m-charts/blob/main/SECURITY.md).
