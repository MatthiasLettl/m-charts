---
title: Verknüpfte Diagramme
description: Jede Option und jede Methode einer Verknüpfung zwischen Diagrammen.
source: 8ffbd7153bd6
---

Wie du sie nutzt, beschreibt [Verknüpfte Diagramme](/guides/linked-plots/).

## Anlegen

`createPlotLink(options)`:

::api{name="CreatePlotLinkOptions"}

## Methoden

::api{name="PlotLink"}

Optionen von `connect`:

::api{name="PlotLinkConnectOptions"}

Optionen von `setSelection`:

::api{name="PlotLinkSelectionOptions"}

## Das Ereignis `change`

::api{name="PlotLinkChangeEvent"}

## Masken

| Funktion | Ergebnis |
| --- | --- |
| `createRowMask(rows, rowCount)` | Ein Bit pro Zeile |
| `countRowMask(mask)` | Wie viele Zeilen markiert sind |
| `rowMaskToIndices(mask)` | Ihre Zeilennummern |
| `selectRowMask(mask, rowCount)` | Die Zeilen als Option für `plot.update` in jedem Diagramm |
| `getSelectedRowMask(event, rowCount)` | Die Zeilen aus einem Ereignis `selectionchange` in jedem Diagramm |
