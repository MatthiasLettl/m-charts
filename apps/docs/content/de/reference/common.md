---
title: Alle Diagramme
description: Was jedes Diagramm gemeinsam hat: anlegen, aktualisieren, die Instanz, Diagnose und gemeinsamer Grafikspeicher.
source: 61a3e70ca9bd
---

Jedes Diagramm hat eine Funktion, die es anlegt. Alle sind asynchron und nehmen ein Element mit einer Höhe
und die Optionen des Diagramms.

| Diagramm | Anlegen | Mit Live-Daten |
| --- | --- | --- |
| [Streudiagramm](/reference/scatter/) | `createScatterPlot` | `createScatterStreamingPlot` |
| [Linien](/reference/lines/) | `createLinePlot` | `createLineStreamingPlot` |
| [Karte](/reference/maps/) | `createMapPlot` | `createMapStreamingPlot` |
| [Histogramm](/reference/histograms/) | `createHistogramPlot` | `createHistogramStreamingPlot` |
| [Parallele Koordinaten](/reference/parallel-coordinates/) | `createParallelPlot` | `createParallelStreamingPlot` |
| [Tabelle](/reference/tables/) | `createTablePlot` | `createTableStreamingPlot` |

## Optionen jedes Diagramms

::api{name="ScatterPlotOptions" only="renderer,signal,sharedGpu,clientView,theme"}

Tabellen nehmen davon nur `signal`, `clientView` und `theme`. Histogramme haben außerdem
`aggregationBackend`. Es legt fest, was die Balken zählt. Streudiagramme und parallele Koordinaten nehmen
es weiterhin an, am Bild ändert es aber nichts.

## Die Instanz

| Teil | Bedeutung |
| --- | --- |
| `update(options)` | Ändert Optionen. Eine Auswahl oder ein Bereich, den du übergibst, wird nicht als Ereignis gemeldet, außer bei [parallelen Koordinaten](/explanation/rows-and-selections/#dein-zustand-gewinnt). |
| `commands` | Aktionen, aufgelistet auf der Seite jedes Diagramms. |
| `on(event, listener)` | Hört auf ein Ereignis. Liefert eine Funktion, die das Zuhören beendet. |
| `use(binding)` | Verbindet Gesten, Achsen oder etwas Eigenes. Liefert ein Objekt mit `dispose()`. |
| `hostElement`, `overlayElement` | Das Element des Diagramms, und das über dem Canvas für dein HTML. Parallele Koordinaten haben nur `hostElement`. |
| `dispose()` | Entfernt das Diagramm, seine Listener und seinen Grafikspeicher. |

Auch das gehört zu jeder Instanz, außer bei Tabellen:

::api{name="RendererInfo"}

`getDiagnostics()` liefert `renderer`, `aggregationBackend` (`'rust-wasm'`, `'typescript'`, oder
`'external'` bei gezählten Balken), `fallbackReason`, `gpu` mit dem Namen der Grafikkarte und `software`.
Das ist `true`, wenn der Prozessor zeichnet.

Tabellen zeichnen ohne Grafikkarte. Ihr `renderer` ist `'canvas2d'`, und `getDiagnostics()` liefert nichts
anderes.

## Eine eigene Erweiterung

Eine Erweiterung ist ein Objekt mit `attach`. Es bekommt die Instanz und liefert, was aufzuräumen ist:

::code{name="binding"}

## Gemeinsamer Grafikspeicher

`createSharedGpu()` liefert ein Objekt für die Option `sharedGpu` mehrerer Diagramme, siehe
[Eine Grafikkarte gemeinsam nutzen](/guides/linked-plots/#eine-grafikkarte-gemeinsam-nutzen).

::api{name="SharedGpu"}
