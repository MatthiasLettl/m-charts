---
title: Datenansicht
description: Felder, Filter, berechnete Felder und Regeln für das Aussehen in einer Datenansicht, und die Methoden, um sie zu ändern.
source: 6a76206f148f
---

Wie du sie nutzt, beschreibt [Filter, berechnete Felder und Aussehen](/guides/filter-and-style/).

## Anlegen

Die Funktionen `createScatterClientDataView`, `createLineClientDataView`, `createMapClientDataView`,
`createHistogramClientDataView`, `createParallelClientDataView` und `createTableClientDataView` nehmen
`columns`, bei parallelen Koordinaten `buffers`, und die Optionen unten außer `dataset`.
`createClientDataView` nimmt einen Datensatz, den du selbst zusammenstellst.

::api{name="CreateClientDataViewOptions"}

Ein Feld in `fields`:

::api{name="ClientDataField"}

## Methoden

::api{name="ClientDataViewInstance"}

## Filter

::api{name="ClientDataFilter"}

::type{name="ClientDataPredicate"}

- `and` ohne Bedingungen ist wahr, `or` ohne Bedingungen ist falsch.
- `between` schließt beide Enden ein, außer `inclusive` ist `false`.
- Kategorien werden genau verglichen: `1` ist nicht `'1'`.
- Zeiten sind Nanosekunden seit 1970, als Text oder sichere Ganzzahl.
- `in` ohne Werte trifft auf nichts zu. `notIn` ohne Werte trifft auf alles zu, was nicht fehlt.

## Berechnete Felder

::type{name="ClientDataTransformation"}

::type{name="ClientDataExpression"}

Ein Ergebnis, das es nicht gibt, etwa beim Teilen durch null, fehlt. `concat` behandelt fehlende Teile als
leer.

## Aussehen

::api{name="ClientStyleRule"}

::type{name="ClientStyleExpression"}

| Diagramm | Was es zeichnen kann |
| --- | --- |
| Streudiagramm | `color`, `opacity`, `size`, `shape`, `rotation` |
| Linien | `color`, `opacity`, `size` als Breite der Linie |
| Karte | `color`, `opacity`, `size`, `shape`, `rotation` |
| Histogramm, parallele Koordinaten, Tabelle | `color`, `opacity` |

## Welches Feld ein Diagramm zeichnet

`clientView` nimmt die Datenansicht und auf Wunsch andere Namen für das, was das Diagramm zeichnet. Sie
lassen sich später nicht ändern.

| Diagramm | Namen |
| --- | --- |
| Streudiagramm, Linien, Karte | `xField`, `yFieldByKey` |
| Histogramm | `fieldByParameter` |
| Parallele Koordinaten | `fieldByAxis` |
| Tabelle | `fieldByKey` |
