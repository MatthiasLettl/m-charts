---
title: Filter, berechnete Felder und Aussehen
description: Filtere Zeilen, berechne neue Felder und gestalte nach Regeln, alles im Browser und ohne die Quelldaten anzufassen.
source: bc4d18450baf
---

Eine **Datenansicht**, im Code *client data view*, sitzt zwischen deinen Spalten und einem Diagramm. Sie
lässt die Quelle, wie sie ist, und beschreibt darüber, welche Zeilen zu sehen sind, welche Felder
berechnet werden und wie Zeilen aussehen. Eine Änderung braucht keinen Server und lädt die Daten nicht
noch einmal auf die Grafikkarte.

::example{name="filter" height="460"}

Nimm sie, wenn jemand dieselben Daten eine Weile erkundet. Bereitet dein Server vor, was zu sehen ist,
brauchst du sie nicht.

## Anlegen und verbinden

Jedes Diagramm hat eine eigene Funktion für seine Datenansicht. Übergib sie, wenn du das Diagramm
anlegst:

::code{name="create"}

| Diagramm | Funktion | Felder, die es schon gibt |
| --- | --- | --- |
| Streudiagramm | `createScatterClientDataView` | `xKey`, oder `x` ohne einen, und die Schlüssel von `y` |
| Linien | `createLineClientDataView` | Wie beim Streudiagramm, und `series` |
| Karte | `createMapClientDataView` | Wie beim Streudiagramm, und `series` |
| Histogramm | `createHistogramClientDataView` | Die Schlüssel von `valuesByParameter` |
| Parallele Koordinaten | `createParallelClientDataView` | Die Achsen |
| Tabelle | `createTableClientDataView` | Die Spalten |

Eine Datenansicht gehört zu einem festen Satz Zeilen. Für neue Zeilen legst du eine neue Datenansicht
und ein neues Diagramm an. Ein
[Live-Diagramm](/guides/streaming/#live-zeilen-filtern-umrechnen-und-gestalten) legt für seine
wachsenden Zeilen selbst eine an, und Balken, die du selbst gezählt hast, nehmen keine.

## Filtern

Jeder Filter hat eine ID, damit du ihn später ändern oder entfernen kannst. Mehrere Filter müssen alle
zutreffen:

::code{name="filters"}

| Bedingungen | |
| --- | --- |
| Vergleichen | `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between` |
| Listen | `in`, `notIn` |
| Text | `contains`, `startsWith`, `endsWith` |
| Fehlende Werte | `isNull`, `isValid` |
| Formen | `pointInPolygon` |
| Kombinieren | `and`, `or`, `not` |
| Zwei Felder | `compare` mit zwei Ausdrücken |

Fehlende Werte erfüllen keine Bedingung außer `isNull`. `not` kehrt das ganze Ergebnis um. `not` um ein
`eq` enthält also fehlende Werte. Ergänze `isValid`, wenn du sie nicht willst.

`{ ...filter, enabled: false }` behält einen Filter in der Liste, ohne ihn zu benutzen.

## Neue Felder berechnen

::code{name="calculate"}

- **`calculate`** nimmt einen Ausdruck aus `add`, `subtract`, `multiply`, `divide`, `modulo`, `power`,
  `min`, `max`, `abs`, `negate`, `log`, `log10`, `sqrt`, `exp`, `round`, `floor`, `ceil`, `lower`,
  `upper`, `trim`, `concat`, `coalesce` und `case`.
- **`affine`** berechnet `factor * input + offset`.
- **`difference`** zieht die Zeile davor oder danach ab, auf Wunsch pro Gruppe und in der Reihenfolge
  eines anderen Feldes:

::code{name="difference"}

Ein berechnetes Feld funktioniert wie jedes andere. Um es zu zeichnen, ordne es beim Anlegen des
Diagramms zu: `clientView: { view, yFieldByKey: { fare: 'perKm' } }`. Mit `output: 'fare'` nimmt es im
Diagramm den Platz des Originals ein, und dein Array bleibt, wie es ist.

## Aussehen nach Regeln

Eine Regel setzt `color`, `opacity`, `size`, `shape` oder `rotation`. Treffen mehrere Regeln zu, gewinnt
die letzte, und zwar für jede dieser Angaben einzeln:

::code{name="styles"}

`categorical` ordnet jeder Kategorie einen Wert zu, und `field` liest das Aussehen aus einem Feld.
Linien nutzen `size` als Breite. Histogramme, parallele Koordinaten und Tabellen nutzen `color` und
`opacity`.

Was keine Regel setzt, kommt aus deinen Spalten für das Aussehen. Soll stattdessen das Theme gelten,
setz `sourceStyleMode: 'ignore'`.

## Die Reihenfolge

1. Filter auf die Quelle, das ist der Standard.
2. Berechnete Felder, in ihrer Reihenfolge. Eine Differenz sieht nur die Zeilen, die übrig sind.
3. Filter mit `stage: 'transformed'`. Sie können berechnete Felder nutzen.
4. Regeln für das Aussehen, in ihrer Reihenfolge.

## Eine Auswahl behalten oder entfernen

Eine Auswahl filtert nicht von allein. So bleiben nur die ausgewählten Zeilen:

::code{name="keep"}

Das braucht ein Feld mit der Zeilennummer: `row: { kind: 'numeric', values: rowNumbers }`. Kennst du die
Zeilen als Nummern und musst sie nicht speichern, ist `view.setRowMask(mask)` schneller:

::code{name="mask"}

Soll die Auswahl in einem Diagramm andere filtern, [verknüpfe sie](/guides/linked-plots/).

## Speichern und wiederherstellen

::code{name="save"}

Gespeichert werden die Regeln, nicht die Daten. Übergib beim Anlegen `datasetKey` und
`datasetVersion`, dann lehnt die Datenansicht Regeln für andere Daten ab.

## Ohne die Seite anzuhalten

Die meisten Änderungen dauern wenige Millisekunden, auch bei Millionen Zeilen. Du brauchst das also selten. Dauern
viele Regeln für viele Zeilen länger, bleibt die Seite mit einem Worker bedienbar:

::code{name="worker"}

`batchAsync` berechnet mehrere Änderungen auf einmal. `isApplied` ist `false`, wenn eine neuere Änderung
diese überholt hat. Der Worker hält eine Kopie der Spalten, und die braucht Speicher. Manche Bundler
wollen stattdessen den Pfad einer Worker-Datei: Leg eine an, in der
`import '@matthiaslettl/m-charts/client-data-view/worker'` steht.
