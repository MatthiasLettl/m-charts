---
title: Parallele Koordinaten
description: Jede Option, jeder Befehl und jedes Ereignis paralleler Koordinaten.
source: 9cda85a7135a
---

Wie du sie nutzt, beschreibt [Parallele Koordinaten](/guides/parallel-coordinates/).

## Optionen

::api{name="ParallelPlotOptions"}

## Spalten

Was `createParallelPlotBuffers` nimmt:

::api{name="ParallelFastColumns"}

Eine Achse in `axes`:

::api{name="ParallelFastAxisSpec"}

## Befehle

::api{name="ParallelPlotCommands"}

## Ereignisse

::api{name="ParallelFastEngineEvents"}

## Theme

::api{name="ParallelFastTheme"}

## Gesten

Optionen von `createDefaultParallelBindings`:

::api{name="DefaultParallelBindingsOptions"}

## Achsen

Optionen von `createDefaultParallelAxes`:

::api{name="DefaultParallelAxesOptions"}

| Klassenname | Element |
| --- | --- |
| `parallel-fast-axis-overlay` | Das Element mit allem |
| `parallel-fast-axis-guide` | Eine Achse, mit ihrem Schlüssel in `data-axis` |
| `parallel-fast-axis-line`, `parallel-fast-axis-tick`, `parallel-fast-axis-tick-label` | Linie, Striche und Werte |
| `parallel-fast-axis-value-min`, `parallel-fast-axis-value-max` | Werte an den Enden |
| `parallel-fast-axis-label` | Name der Achse |
| `parallel-fast-axis-special-rail` | Spuren für fehlende Werte und Werte außerhalb des Zooms |
| `parallel-fast-axis-range-reset` | Knöpfe, die ein Ende der Achse zurückholen |
| `parallel-fast-axis-brush`, `parallel-fast-axis-brush-band` | Ein ausgewählter Teil der Achse |
| `parallel-fast-axis-brush-handle-min`, `parallel-fast-axis-brush-handle-max` | Seine Enden |

`createParallelDomBrushHitTest()` findet Achsen und Bereiche an diesen Namen. Für eigene Achsen nimmst du
dieselben Namen, oder du übergibst einen eigenen `brushHitTest`.
