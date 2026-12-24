---
title: Colors and dark mode
description: Set the colors of a chart, follow the light or dark mode of the page, and change both without a new chart.
---

Axes and tables take the text color of your page on their own. The canvas does not know
your CSS, so the colors in it come from `theme`. This follows the
[mode of the system](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-color-scheme):

```ts dark
const light = {
  backgroundColor: [1, 1, 1, 1], subplotBackgroundColor: [1, 1, 1, 1],
  defaultPointColor: [37, 99, 235, 255], selectedOverlayColor: [0.88, 0.35, 0.04, 0.9],
} as const;
const dark = {
  backgroundColor: [0.07, 0.07, 0.08, 1], subplotBackgroundColor: [0.09, 0.09, 0.1, 1],
  defaultPointColor: [125, 185, 255, 255], selectedOverlayColor: [1, 0.75, 0.36, 0.9],
} as const;
const isDark = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => plot.update({ theme: isDark.matches ? dark : light });
isDark.addEventListener('change', applyTheme);
applyTheme();
```

Pass one theme for each mode. A new theme replaces the old one completely, and
`undefined` changes nothing. Optional fields that you leave out keep their defaults.

:::caution[Two ranges]
The colors of the data in scatter plots, line charts and maps go from 0 to 255. All others go from
0 to 1: backgrounds, selections, the bars of histograms and the lines of parallel coordinates. The
tables of the reference say which one applies.
:::

A background with the last value 0 lets your page show through.

## Which colors each chart has

| Chart | Theme | Ready-made for dark pages |
| --- | --- | --- |
| Scatter | [Theme](/reference/scatter/#theme) | |
| Lines | [Theme](/reference/lines/#theme) | `DEFAULT_LINE_COLORS_DARK` |
| Map | [Theme](/reference/maps/#theme) | `DEFAULT_MAP_COLORS_DARK` |
| Histogram | [Theme](/reference/histograms/#theme) | |
| Parallel coordinates | [Theme](/reference/parallel-coordinates/#theme) | |
| Table | [Theme](/reference/tables/#theme) | Follows the page |

## Colors that work for everyone

- The eight default line colors are chosen so that people who are color-blind can tell
  neighbors apart. With more lines, highlight a few instead of giving each a color.
- Do not let color be the only sign, as the
  [accessibility guidelines](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
  ask as well. Scatter plots have five shapes, lines have dashes.
- The palettes `mono`, `viridis` and `magma` of the heatmap also read well in grayscale.
  [How viridis and magma were made](https://bids.github.io/colormap/) explains why.

## Colors of single rows

Use the style columns of the chart or [rules](/guides/filter-and-style/#style-by-rule). Both
win over the theme.
