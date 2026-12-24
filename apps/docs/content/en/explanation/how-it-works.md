---
title: Why it is fast
description: What happens between your columns and the picture, and which work the library avoids.
---

Drawing 10 million rows in a browser is not a question of one trick. Most of the speed
comes from work that never happens.

## Columns instead of objects

A million JavaScript objects with three fields need more than 50 MB and are spread over the
whole memory. Three `Float32Array` columns, a kind of
[typed array](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Typed_arrays), need 12 MB
and lie in one piece. The graphics card takes them as they are, so nothing is converted between
your data and the first image.

That is why the library asks you for columns, even though objects would be more convenient.

## The data stays on the graphics card

Your columns are uploaded once. Zooming and panning only change a few numbers that tell the
graphics card which part to show. A selection sends one mark per row, and a filter one bit.

The bars of a histogram and the cells of a heatmap are counted on the processor, with code that
was compiled to [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly). Only the
result, a few thousand rectangles, goes to the graphics card.

## No more marks than pixels

A window has about 2,000 pixels across. A line of 10 million values cannot show more detail
than that. For each pixel column, the library looks up the first, lowest, highest and last
value and draws only those. No peak gets lost, and the picture is practically the same as with
all values, as the authors of this method show in
[M4](https://doi.org/10.14778/2732951.2732953) (Jugel et al., 2014). Prepared tables with the lowest and highest values make the lookup quick at any zoom.

The same idea applies elsewhere:

| Chart | With very many rows |
| --- | --- |
| Lines | The first, lowest, highest and last value per pixel column |
| Scatter, WebGL2 | Every visible point when the view stands still |
| Scatter, WebGPU | A fixed selection of up to a million visible points, with the extremes and every category |
| Map | An even sample of the area in view. Paths keep the rows that shape them |
| Histogram | Every row is counted |
| Parallel coordinates | Every row is counted as density, with 120,000 real lines on top |
| Table | Only the rows in view, or bars over many rows in the overview |

This only concerns the picture. Selections, filters, counts and exports always work with every
row. Drawing less is the only way to be fast, and hiding it would be dishonest. That is why
this page exists.

## Moving comes first

While you drag, a chart has about 8 to 16 milliseconds per image, since screens show 60 to 120
of them per second. If the full picture takes
longer, the library moves the last one, which was drawn a little larger than the window, and
draws the exact one as soon as you stop.

This is about more than looks. In [a study](https://doi.org/10.1109/TVCG.2014.2346452) by Zhicheng
Liu and Jeffrey Heer (2014), half a second of extra delay was enough for people to look at less of
the data and to notice less in it.

For the same reason, a slow answer never blocks the next one: when the pointer has moved on,
its old search is dropped.

## Little on top

The library has no framework, no layout engine and no animations. It creates a few elements,
and one chart with gestures and axes adds between 40 and 170 KB, compressed, to your page. Your app draws
the rest with its own means.

Where the limits are is shown in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), including
the cases that go badly.
