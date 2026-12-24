---
title: Histogramme und Balken
description: Jede Option, jeder Befehl und jedes Ereignis eines Histogramms.
source: 26bc12846145
---

Wie du sie nutzt, beschreibt [Histogramme und Balken](/guides/histograms/).

## Optionen

::api{name="HistogramPlotOptions"}

## Spec

::api{name="HistogramPlotSpec"}

Ein Parameter in `parameters`:

::api{name="HistogramParameterSpec"}

Ein Teildiagramm in `subplots`:

::api{name="HistogramSubplotSpec"}

## Spalten

::api{name="HistogramColumns"}

## Balkenbreite

Ein Eintrag in `binSizes`:

::api{name="HistogramBinSizeState"}

## Sichtbarer Bereich

::api{name="HistogramViewport"}

## Befehle

::api{name="HistogramPlotCommands"}

## Ereignisse

::api{name="HistogramEngineEvents"}

Der Inhalt von `selectionchange`:

::api{name="HistogramSelectionEvent"}

Der Inhalt von `hoverchange`:

::api{name="HistogramHoverEvent"}

## Theme

::api{name="HistogramRendererTheme"}

## Gesten

Optionen von `createDefaultHistogramBindings`:

::api{name="DefaultHistogramBindingsOptions"}

## Achsen

Optionen von `createDefaultHistogramAxes`:

::api{name="DefaultHistogramAxesOptions"}

| Klassenname | Element |
| --- | --- |
| `histogram-fast-overlay` | Das `<svg>` mit allem |
| `histogram-fast-overlay-plot-frame` | Rahmen eines Teildiagramms |
| `histogram-fast-overlay-grid-line` | Gitterlinien |
| `histogram-fast-overlay-x-label`, `histogram-fast-overlay-y-label` | Werte an den Strichen |
| `histogram-fast-overlay-axis-title` | Titel der Anzahlen |

## Helfer

| Funktion | Ergebnis |
| --- | --- |
| `normalizeHistogramBarSeries(series)` | Eine `aggregation` aus [Balken, die du gezählt hast](/guides/histograms/#balken-die-du-selbst-gezählt-hast) |
| `createDefaultHistogramViewport(aggregation)` | Ein sichtbarer Bereich für diese Balken |
| `createHistogramClientDataView(options)` | Eine [Datenansicht](/reference/client-data-view/) |
