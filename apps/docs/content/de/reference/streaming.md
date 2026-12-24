---
title: Live-Daten
description: Quellen, Optionen und die Steuerung von Diagrammen, die wachsen.
source: 6185458f7d95
---

Wie du sie nutzt, beschreibt [Live-Daten](/guides/streaming/).

## Optionen

Die Funktionen mit `Streaming` im Namen nehmen die Optionen des normalen Diagramms. Es fehlt, was die Quelle
mitbringt: `columns`, `spec`, `dataDomain`, `buffers` bei parallelen Koordinaten, `aggregation` bei Histogrammen,
und `clientView`. Dazu kommen:

::api{name="LineStreamingPlotOptions" only="dataSource,viewportPolicy,pauseViewportFollowingOnInteraction,onStreamProgress,signal"}

## Die Quelle

Streudiagramme und Linien:

::api{name="LineStreamSource"}

Die anderen unterscheiden sich darin, was sie im Voraus wissen:

| Diagramm | Felder |
| --- | --- |
| Karte | Wie oben. `domain` ist ein Gebiet mit `x` und `y`, jeweils mit `min` und `max`. |
| Histogramm | `batches`, `spec`, `expectedCount`, `initialCapacity` |
| Parallele Koordinaten | `batches`, `domainsByAxis`, `expectedCount`, `initialCapacity`, `missingValueCountByAxis` |
| Tabelle | `batches`, `spec`, `expectedCount`, `initialCapacity` |

## Die Steuerung

`plot.streaming` steuert das Laden und den sichtbaren Bereich:

::api{name="LineStreamingController"}

Bei parallelen Koordinaten ersetzt `getBuffers()` die Methode `getColumns()`.

| Ereignis von `plot.streaming` | Inhalt |
| --- | --- |
| `boundschange` | `bounds`, der ganze Bereich der bisherigen Daten |
| `followingchange` | `following`, und `reason`: `'interaction'` oder `'command'` |

Automatische Änderungen des sichtbaren Bereichs melden das normale `viewportchange` mit
`reason: 'stream'`, bei parallelen Koordinaten `axisviewportchange`.

`viewportPolicy` ist anfangs `'preserve'` bei Tabellen, bei Karten mit `basemap` und wenn du einen
`viewport` übergibst, bei parallelen Koordinaten `axisViewports`. Sonst ist es `'expand'`.

## Helfer

| Funktion | Ergebnis |
| --- | --- |
| `createScatterJsonRecordBatchSource(stream, { schema })` | Pakete von Zeilen aus `{ "records": [ … ] }` |
| `createScatterStreamSourceFromRecordBatches(batches)` | Eine Quelle für `createScatterStreamingPlot` |
