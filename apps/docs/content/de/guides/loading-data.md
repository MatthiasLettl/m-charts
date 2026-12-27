---
title: Daten laden
description: Mach aus JSON, CSV, Parquet oder einem Datenbankergebnis die Spalten, die ein Diagramm liest.
source: dc8078fdda06
---

Die Diagramme laden selbst nichts. Sie lesen typisierte Arrays, eines pro Spalte, und jedes Format kann
dazu werden. Diese Seite zeigt die üblichen Wege.

## Aus einer Liste von Objekten

Das geht gut bis etwa eine Million Zeilen. Füll die Arrays in einer Schleife:

::code{name="objects"}

## Aus Parquet, Arrow oder DuckDB

Diese Formate speichern schon Spalten, es bleibt also wenig zu tun. So wird eine Abfrage in
[DuckDB-Wasm](https://duckdb.org/docs/stable/clients/wasm/overview) zum Diagramm:

::code{name="duckdb"}

Wandle die Typen in der Abfrage um. Ein `FLOAT` kommt als `Float32Array` an, ein `BIGINT` oder
`DECIMAL` dagegen in einem Typ, den Diagramme nicht zeichnen können. Bei fehlenden Werten lässt das
[Arrow-Format](https://arrow.apache.org/docs/format/Columnar.html) offen, welche Zahl im Array steht.
Ersetze sie ebenfalls in der Abfrage, zum Beispiel mit `coalesce(fare, 'nan')::FLOAT`.

## Aus CSV

Nimm einen Parser, den du magst, bei großen Dateien in einem [Web Worker](#große-dateien). Füll die
Arrays dann wie oben. Der [Explorer der Demo](https://m-charts.matthiaslettl.com/explorer) öffnet
Dateien in CSV und Parquet, mit `/explorer?file=https://…` auch von deinem Server, wenn er
[andere Websites zulässt](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). Die ersten
Zeilen erscheinen, während der Rest noch lädt. Der Quellcode zeigt, wie sich
[Zeiten, Kategorien und Dezimalkommas erkennen](https://github.com/MatthiasLettl/m-charts/blob/main/apps/demo/src/data/readings.ts)
lassen und wie
[mehrere Worker eine große Datei lesen](https://github.com/MatthiasLettl/m-charts/blob/main/apps/demo/src/data/loadTable.ts).

## Welches Array für welchen Wert

| Wert | Array |
| --- | --- |
| Messwerte | `Float32Array`. Es hat etwa sieben Stellen, mehr als ein Bildschirm zeigt. |
| Zeiten in Millisekunden, Koordinaten | `Float64Array`. `Float32Array` würde Zeiten auf Minuten runden. |
| Zeiten in Nanosekunden | `BigInt64Array`, siehe [Kategorien und Zeiten](/guides/axes-and-overlays/#kategorien-und-zeiten). |
| Kategorien, bis zu 256 | `Uint8Array` mit Codes, und die Namen getrennt davon. |
| Ja oder nein | `Uint8Array` mit 0 und 1. |
| Fehlend | `NaN` in den Arrays mit Kommazahlen. |

Wie du Kategorien und Zeiten auf einer Achse benennst, steht unter
[Kategorien und Zeiten](/guides/axes-and-overlays/#kategorien-und-zeiten).

## Große Dateien

- **Lies sie in einem [Worker](https://developer.mozilla.org/en-US/docs/Web/API/Worker)** und schick
  die Arrays als
  [übertragbare Objekte](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects).
  Dabei wird nichts kopiert:
  `postMessage(columns, [columns.x.buffer, columns.y.fare.buffer])`. Spalten in
  [gemeinsamem Speicher](/guides/speed/#alle-prozessorkerne-nutzen) musst du nicht übertragen, und mehrere
  Worker können sie gleichzeitig füllen.
- **Schick Spalten, kein JSON.** Zehn Millionen Zeilen mit zwei `Float32`-Spalten sind binär 80 MB, als
  JSON ein Vielfaches davon.
- **Zeig die ersten Zeilen früh.** Mit [Live-Daten](/guides/streaming/) erscheint das Diagramm mit dem
  ersten Paket.
- **Halte die IDs kurz.** Texte brauchen mehr Speicher als alle Zahlen einer Zeile. Reicht eine
  Zeilennummer, erzeuge die IDs erst, wenn du sie brauchst, siehe [Tempo](/guides/speed/#speicher).

## Von einem Server alle Zeilen

Am schnellsten ist eine binäre Datei pro Spalte, denn dann muss der Browser nichts umwandeln. Schreib jeden
Teil gleich an seinen Platz, wenn er ankommt. So gibt es keine zweite Kopie der Spalte, und alle
Prozessorkerne können den Speicher nutzen:

::code{name="column"}

Sollen die ersten Zeilen erscheinen, bevor die letzten da sind, schick die Zeilen in Paketen und nimm
[Live-Daten](/guides/streaming/). CSV- und Parquet-Dateien von einem Server gehen wie lokale, denn auch der
Inhalt einer Antwort ist ein Datenstrom.

## Von einem Server nur das Nötige

Ein Diagramm nimmt viele Millionen Zeilen, und eine Datenbank hat vielleicht noch mehr. Lade dann die
Zusammenfassung oder den Bereich, den jemand ansieht. `viewportchange` mit `phase: 'commit'` nennt dir
den sichtbaren Bereich, und `filters` in `selectionchange` beschreibt eine Auswahl als Bedingungen für
deine Abfrage:

::code{name="server"}
