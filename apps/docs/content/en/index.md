---
title: m-charts documentation
description: m-charts draws scatter plots, lines, maps, histograms, parallel coordinates and tables with millions of rows in the browser. Here you learn how to use it.
---

```sh install
npm install @matthiaslettl/m-charts
```

::download{}

::example{name="scatter" code="false"}

## Start

- **[Your first chart](/tutorials/first-chart/)** takes you from an empty project to a million
  points in ten minutes.
- **[A linked dashboard](/tutorials/linked-charts/)** connects three charts, so that a selection
  in one filters the others.
- **[Live data](/tutorials/live-data/)** draws values while they arrive.

## Charts

| Chart | Good for |
| --- | --- |
| [Scatter plots](/guides/scatter/) | Two measurements per row, clusters and outliers |
| [Lines](/guides/lines/) | Values over time, one or thousands of series |
| [Maps](/guides/maps/) | Places, tracks and flights |
| [Histograms and bars](/guides/histograms/) | How values are distributed |
| [Parallel coordinates](/guides/parallel-coordinates/) | Many columns at once |
| [Tables](/guides/tables/) | The rows themselves |

## Find your way

- **Recipes** answer single questions: [load data](/guides/loading-data/),
  [filter](/guides/filter-and-style/), [change gestures](/guides/gestures/),
  [draw a tooltip](/guides/axes-and-overlays/).
- **Background** explains [why it is fast](/explanation/how-it-works/) and
  [what stays in your app](/explanation/versions/).
- **Reference** lists every option, command and event.

## For your coding agent

The [prompt on the start page](https://m-charts.matthiaslettl.com/docs/#agent-prompt) is for an agent that
works in your project. The npm package contains the whole documentation as `llms.md`, always in the
version that you have installed. An agent without access to your project, such as a chat, does not
see it. Download the [documentation as a file](https://m-charts.matthiaslettl.com/docs/llms-full.txt) and
attach it there.

Every page is also available as plain Markdown. Use the button below its title, or replace the
`/` at the end of its address with `.md`. For this start page, add `index.md`. [`llms.txt`](https://m-charts.matthiaslettl.com/docs/llms.txt) lists
all of them.
