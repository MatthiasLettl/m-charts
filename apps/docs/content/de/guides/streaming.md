---
title: Live-Daten
description: Zeig ein Diagramm nach den ersten Zeilen, füge weitere hinzu, während sie eintreffen, und folge den neuesten.
source: 9b33235d041a
---

Jedes Diagramm hat eine zweite Funktion für Daten, die nach und nach ankommen, etwa
`createScatterStreamingPlot` und `createLineStreamingPlot`. Sie zeigt das erste Paket und lädt danach nur
noch hoch, was neu ist.

::example{name="live" height="480"}

## Pakete senden

Ein Paket ist ein Satz Spalten wie bei einem normalen Diagramm. Jedes
[async iterable](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Iteration_protocols)
kann sie liefern:

::code{name="send"}

- **Sammle Werte.** Ein Paket alle 100 bis 500 Millisekunden ist besser als eines pro Zeile.
- **Bleib bei den Typen.** Jedes Paket braucht dieselben Spalten mit denselben Arten von Arrays.
- **`expectedCount`** ist optional und spart Kopien im Speicher. Streudiagramme, Linien, Karten und
  Tabellen dürfen mehr bekommen. Histogramme und parallele Koordinaten prüfen die Zahl am Ende.
- **`idAt`** bildet die IDs von Streudiagrammen, Linien und Karten aus der Zeilennummer:
  `idAt: (row) => String(row)`. Das spart Speicher. Jedes Paket braucht trotzdem eine Liste mit einem
  Eintrag pro Zeile, der leer sein darf: `ids: new Array(count).fill('')`.
- **Gib deiner Quelle ein Signal mit.** Eine Funktion, die auf die nächste Nachricht wartet, lässt sich
  nicht von außen beenden. Ohne das Signal bliebe die Verbindung oben nach `dispose()` offen.

| Diagramm | Besonderheit |
| --- | --- |
| Streudiagramm, Linien | `domain` setzt den ganzen Bereich im Voraus, wenn du ihn kennst. |
| Karte | Mit einer Karte darunter bleibt die Ansicht stehen, außer du setzt `viewportPolicy: 'expand'`. `domain` enthält das Gebiet als `{ x, y }`, jeweils mit `min` und `max`. |
| Histogramm | Nimmt Zeilen, keine Balken. |
| Parallele Koordinaten | Braucht von Anfang an `domainsByAxis` mit dem Bereich jeder Achse. `getBuffers()` liefert die Zeilen, und `axisviewportchange` meldet den sichtbaren Bereich. |
| Tabelle | Bleibt bei den ersten Zeilen. Mit `viewportPolicy: 'expand'` zeigt sie die neuesten. |

## Neuen Zeilen folgen

Die Ansicht wächst mit den Daten, bis jemand zoomt oder verschiebt. Dann bleibt sie stehen, und die
Zeilen kommen weiter an. Ein Knopf setzt es fort:

::code{name="follow"}

`fitViewport()` zeigt einmal alles, ohne zu folgen. `getBounds()` liefert den Bereich aller Zeilen, und
`boundschange` meldet, wenn er wächst.

Übergibst du am Anfang einen `viewport`, bleibt die Ansicht dort. Mit `viewportPolicy: 'expand'` folgt
sie trotzdem, mit `'preserve'` nie. Mit `pauseViewportFollowingOnInteraction: false` halten Gesten das
Folgen nicht mehr an.

Speicherst du den sichtbaren Bereich, überspring die automatischen Änderungen. `viewportchange`
kennzeichnet sie mit `reason: 'stream'`.

## Beenden und anhalten

::code{name="end"}

`plot.streaming.abort()` beendet das Laden ebenfalls, kann aber eine wartende Quelle nicht wecken.

`done` wird auch abgelehnt, wenn deine Quelle einen Fehler wirft. Die bisherigen Zeilen bleiben
sichtbar.

## Aus JSON

Bei einer langen JSON-Antwort der Form `{ "records": [ … ] }` liest die Bibliothek die Zeilen, während
sie ankommen. Dafür braucht sie ein Schema, das die Spalten benennt:

::code{name="json"}

Kategorien bekommen ihren Platz auf der Achse in der Reihenfolge, in der sie zuerst auftauchen, außer das
Schema nennt sie.

## Live-Zeilen filtern, umrechnen und gestalten

Mit `clientView` legt ein Live-Diagramm eine eigene [Datenansicht](/guides/filter-and-style/) an. Neue
Zeilen durchlaufen dieselben Filter, Formeln und Stile wie die davor:

::code{name="view"}

Spalten, die das Diagramm nicht zeichnet, kommen als `fields` mit den Paketen, jedes Mal dieselben:
`{ columns, fields: { speed: { kind: 'numeric', values: speeds } } }`. `plot.streaming.view` ändert die
Regeln jederzeit, und nur das geht durch alle Zeilen. Ein neues Paket kostet nur, was es mitbringt, außer
bei Differenzen zwischen Zeilen, die der Reihenfolge aller Zeilen folgen.

## Diagramme danach verknüpfen

Ein Live-Diagramm lässt sich nicht mit anderen [verknüpfen](/guides/linked-plots/). Ist alles geladen,
liefert `plot.streaming.getColumns()` alle Zeilen, bei parallelen Koordinaten `getBuffers()`. Leg damit
normale Diagramme an.
