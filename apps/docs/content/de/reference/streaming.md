---
title: Live-Daten
description: Quellen, Optionen und die Steuerung von Diagrammen, die wachsen.
source: 8142715f0e2d
---

Wie du sie nutzt, beschreibt [Live-Daten](/guides/streaming/).

## Optionen

Die Funktionen mit `Streaming` im Namen nehmen die Optionen des normalen Diagramms. Es fehlt, was die Quelle
mitbringt: `columns`, `spec`, `dataDomain`, `buffers` bei parallelen Koordinaten und `aggregation` bei
Histogrammen. Dazu kommen:

::api{name="LineStreamingPlotOptions" only="dataSource,viewportPolicy,pauseViewportFollowingOnInteraction,onStreamProgress,signal"}

`clientView` hat hier keine `view`, denn die legt das Diagramm aus seinen Zeilen an:

| Diagramm | Felder von `clientView` |
| --- | --- |
| Streudiagramm, Linien, Karte | `state`, `xField`, `yFieldByKey`, `onListenerError` |
| Histogramm | `state`, `fieldByParameter`, `onListenerError` |
| Parallele Koordinaten | `state`, `fieldByAxis`, `onListenerError` |
| Tabelle | `state`, `fieldByKey`, `onListenerError` |

## Die Quelle

Streudiagramme und Linien:

::api{name="LineStreamSource"}

Die anderen unterscheiden sich darin, was sie im Voraus wissen:

| Diagramm | Felder |
| --- | --- |
| Karte | Wie oben. `domain` ist ein Gebiet mit `x` und `y`, jeweils mit `min` und `max`. |
| Histogramm | `batches`, `spec`, `expectedCount`, `idAt`, `initialCapacity` |
| Parallele Koordinaten | `batches`, `domainsByAxis`, `expectedCount`, `idAt`, `initialCapacity`, `missingValueCountByAxis` |
| Tabelle | `batches`, `spec`, `expectedCount`, `initialCapacity` |

## Die Steuerung

`plot.streaming` steuert das Laden und den sichtbaren Bereich:

::api{name="LineStreamingController"}

Bei parallelen Koordinaten ersetzt `getBuffers()` die Methode `getColumns()`.

| Ereignis von `plot.streaming` | Inhalt |
| --- | --- |
| `boundschange` | `bounds`, der ganze Bereich der bisherigen Daten mit etwas Platz an den Rändern |
| `followingchange` | `following`, und `reason`: `'interaction'` oder `'command'` |

Automatische Änderungen des sichtbaren Bereichs melden das normale `viewportchange` mit
`reason: 'stream'`, bei parallelen Koordinaten `axisviewportchange`.

`viewportPolicy` ist anfangs `'preserve'` bei Tabellen, bei Karten mit `basemap` und wenn du einen
`viewport` übergibst, bei parallelen Koordinaten `axisViewports`. Sonst ist es `'expand'`.

## Helfer

| Funktion | Ergebnis |
| --- | --- |
| `readColumnBatches(body, { columns, rowsPerBlock, signal })` | Pakete von Spalten aus einer [binären Antwort](/guides/streaming/#von-deinem-server) |
| `createScatterJsonRecordBatchSource(stream, { schema })` | Pakete von Zeilen aus `{ "records": [ … ] }` |
| `createScatterStreamSourceFromRecordBatches(batches)` | Eine Quelle für `createScatterStreamingPlot` |
