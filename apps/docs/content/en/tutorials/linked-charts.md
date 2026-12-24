---
title: A linked dashboard
description: Put a scatter plot, a histogram and a table next to each other, and let a selection in one filter the others.
---

In this tutorial you build a small dashboard for 200,000 taxi rides. Selecting the night
hours in the histogram shows only the rides of the night in the scatter plot and the table.
It takes about 15 minutes, and you should have done
[Your first chart](/tutorials/first-chart/).

::example{name="linked" height="620"}

Try it: drag with the right button over some bars of the histogram. On a phone, hold a
finger on the chart for a moment, then drag. `Esc` or the button ends the selection.

The code above is complete. These are its steps:

## 1. Three elements

```html page
<p id="count"></p>
<div style="display: grid; grid-template-columns: 1fr 1fr">
  <div id="scatter" style="height: 300px"></div>
  <div id="histogram" style="height: 300px"></div>
</div>
<div id="table" style="height: 240px"></div>
```

## 2. The same rows in every chart

Row 5 has to be the same ride everywhere. Create the arrays once, and give each chart
those that it shows. The arrays are shared, so this needs no extra memory.

Each chart has its own form for the columns: scatter plots have `x` and `y`, histograms have
`valuesByParameter`. `createTableColumns` makes the columns of a table from those of a
scatter plot.

## 3. A view for every chart

A link filters through a [client data view](/guides/filter-and-style/). Create one per
chart and pass it as `clientView`:

```ts view
const view = createHistogramClientDataView({ columns: bars });
const histogram = await createHistogramPlot(host, { clientView: { view }, columns: bars, spec });
```

## 4. Link them

```ts link
const link = createPlotLink({ rowCount: count });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.connect('table', table);
```

That is all. A chart shows the rows that match the selections of the others. It does not
filter itself, so you can still see what lies next to your selection.

## 5. Show the count

```ts count
link.on('change', () => {
  element.textContent = `${link.getCount().toLocaleString()} of ${count.toLocaleString()} rides`;
});
```

## 6. Add your own filter

Not every filter comes from a chart. This one could belong to a checkbox:

```ts own
const longRides = Array.from(distance.keys()).filter((row) => distance[row]! > 20);
link.setSelection('long', longRides, { keepEmpty: true });
link.setSelection('long', null); // removes it
```

## Next

- [Linked plots](/guides/linked-plots/) explains the other ways to combine selections.
- [Save and share views](/guides/save-views/) puts the state of the dashboard in the URL.
- The [explorer](https://m-charts.matthiaslettl.com/explorer) is a larger dashboard made with the
  same functions. You can open your own file in it.
