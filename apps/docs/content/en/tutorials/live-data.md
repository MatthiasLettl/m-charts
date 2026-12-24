---
title: Live data
description: Draw measurements while they arrive, follow the newest ones, and pause when someone looks closer.
---

In this tutorial you draw a line that grows by a thousand values per second. It takes
about ten minutes, and you should have done [Your first chart](/tutorials/first-chart/).

::example{name="live" height="480"}

Try it: zoom into the line while it grows. The view stays where you are, and the button
returns to the newest values.

The code above is complete. These are its steps:

## 1. A source

The chart takes an *async iterable*. That is a function that hands out one batch after the
other with `yield`. Here a timer makes up the numbers. In your app it is a WebSocket, a
`fetch` response or a file, see [Send batches](/guides/streaming/#send-batches).

A batch has the same form as the columns of a normal chart:

```ts batch
const batch = {
  columns: { ids: ['0', '1'], x: new Float64Array([0, 0.001]), y: { load: new Float32Array([50, 51]) } },
};
```

Collect values for a moment instead of sending each on its own. Five batches per second
look smooth and leave time for everything else.

## 2. The chart

`createLineStreamingPlot` waits for the first batch and then shows the chart. The rest
arrives in the background. `expectedCount` tells how much memory to reserve. A guess is
enough.

## 3. Follow and pause

`viewportPolicy: 'expand'` lets the view grow with the data. As soon as someone zooms, it
stops, because nothing is more annoying than a chart that moves away while you read it. The
event `followingchange` tells you, and the button turns it on again.

## 4. The end

```ts end
plot.streaming.done.then(() => console.log('All values are here'));
```

Call `plot.dispose()` when the chart leaves the page. This also stops your source, as soon as it
delivers its next batch. A source that can wait for a long time, such as a WebSocket, needs a
signal to stop right away, see [Send batches](/guides/streaming/#send-batches).

## Next

- [Live data in detail](/guides/streaming/), with JSON, errors and all options.
- [Lines](/guides/lines/) with several series, areas and gaps.
