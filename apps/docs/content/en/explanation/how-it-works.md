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

The bars of a histogram, the cells of a heatmap and the groups of bubbles are counted on the
processor, in slices between two images, so that no gesture waits for them. Only the result, a few
thousand marks, goes to the graphics card. Histograms count once and then put the rows in order in
the background. After that, another view or a selection needs a few lookups instead of a pass over
the rows.

## No more marks than pixels

A window has about 2,000 pixels across. A line of 10 million values cannot show more detail
than that. For each pixel column, the library looks up the first, lowest, highest and last
value and draws only those. No peak gets lost, and the picture is practically the same as with
all values, as the authors of this method show in
[M4](https://doi.org/10.14778/2732951.2732953) (Jugel et al., 2014). Prepared tables with the lowest and highest values make the lookup quick at any zoom.

## Nothing that others cover

Ten million points in a window of two million pixels mostly lie on top of each other. You see the
last ones, and the others cost time without changing the picture. So a scatter plot draws its rows
in portions, starting with those on top, and notes which pixels are full. The graphics card asks
these notes first and leaves out every point that would only touch full pixels. The picture is the
same as if every point had been drawn, one after the other.

The method comes from
[Hierarchical Occlusion Maps](https://doi.org/10.1145/258734.258781) (Zhang and others, 1997): draw what
lies on top, keep how much it covers in coarser and coarser summaries, and ask these before drawing the
rest. An earlier method, [Hierarchical Z-Buffer Visibility](https://doi.org/10.1145/166117.166147) (Greene,
Kass and Miller, 1993), asks such summaries of the depth. Charts with thousands of lines work the same way, with
[masks per pixel](https://doi.org/10.1145/237170.237207) (Greene, 1996).

## What you see with many rows

| Chart | With very many rows |
| --- | --- |
| Scatter | Every visible point, except those that others cover |
| Bubbles, heatmap and density | Every row is counted |
| Lines | The first, lowest, highest and last value per pixel column, except where other lines cover them |
| Map | Every visible point, except those that others cover. An even sample of more than 4 million visible rows of paths, or 500,000 directions |
| Histogram | Every row is counted |
| Parallel coordinates | Every row counts for each pair of axes. Lines with a large share of the rows are drawn as lines |
| Table | Only the rows in view, or bars over many rows in the overview |

This only concerns the picture. Selections, filters, counts and exports always work with every
row.

## Moving comes first

While you drag, a chart has about 8 to 16 milliseconds per image, since screens show 60 to 120
of them per second. If the full picture takes
longer, the library moves the last one, which was drawn a little larger than the window, and
prepares the next one in slices beside it. That one takes its place as soon as it is complete,
usually many times per second.

This is about more than looks. In [a study](https://doi.org/10.1109/TVCG.2014.2346452) by Zhicheng
Liu and Jeffrey Heer (2014), half a second of extra delay was enough for people to look at less of
the data and to notice less in it.

For the same reason, a slow answer never blocks the next one: when the pointer has moved on,
its old search is dropped.

## Little on top

The library has no framework, no layout engine and no animations. It creates a few elements,
and one chart with gestures and axes adds between 40 and 130 KB, compressed, to your page. Your app draws
the rest with its own means.

Where the limits are is shown in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), including
the cases that go badly.
