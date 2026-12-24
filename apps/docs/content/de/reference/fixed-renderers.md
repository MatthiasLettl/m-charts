---
title: Feste Renderer
description: Importe, die immer WebGL2 oder immer WebGPU nutzen, ohne auf die Wahl zu warten.
source: a9cebfa421c6
---

Die Funktionen auf den anderen Seiten wählen zwischen WebGPU und WebGL2 und sind asynchron. Die Funktionen
hier gehören zu einem Renderer und liefern das Diagramm sofort. Du brauchst sie nur in besonderen Fällen: für
Code aus der Zeit vor Version 0.2, oder um an Einzelheiten eines Renderers zu kommen. Sonst übergib
[`renderer`](/explanation/renderers/#selbst-wählen).

::code{name="fixed"}

| Namensraum | Entspricht dem Importpfad |
| --- | --- |
| `MScatter`, `MScatterWebgpu` | `/m-scatter`, `/m-scatter-webgpu` |
| `MLine`, `MLineWebgpu` | `/m-line`, `/m-line-webgpu` |
| `MMap`, `MMapWebgpu` | `/m-map`, `/m-map-webgpu` |
| `MHistogram`, `MHistogramWebgpu` | `/m-histogram`, `/m-histogram-webgpu` |
| `MParallel`, `MParallelWebgpu` | `/m-parallel`, `/m-parallel-webgpu` |
| `MTable` | `/m-table` |
| `PlotEngine`, `PlotEngineWebgpu` | `/plot-engine`, `/plot-engine-webgpu` |

Die Pfade stehen hinter `@matthiaslettl/m-charts`, also `@matthiaslettl/m-charts/m-scatter`. Optionen,
Befehle, Ereignisse und Gesten sind die der normalen Diagramme.

## Was anders ist

- **Nichts weicht aus.** Höre auf `renderstatechange` und `contextlost`, oder warte bei WebGPU auf `ready`.
- **WebGL2 zählt mit JavaScript**, außer du setzt `aggregationBackend: 'auto'`.
- **Histogramme mit WebGL2** wenden eine Balkenbreite auf alle Teildiagramme eines Parameters an, außer du
  setzt `aggregationBackend`.
- **WebGPU** kann mehr: `interactive` ist mit dem ersten Bild erfüllt, `ready` mit dem vollständigen,
  `getWebgpuDiagnostics()` zeigt Zeiten und Speicher, und `waitForGpuIdle()` wartet auf alle bisherige
  Arbeit.
- **Parallele Koordinaten mit WebGL2** zeichnen jede Linie schneller, wenn du die `buffers` mit
  `includeWebglSegmentBuffers: true` anlegst.
