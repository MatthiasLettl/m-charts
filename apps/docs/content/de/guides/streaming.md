---
title: Live-Daten
description: Zeig ein Diagramm nach den ersten Zeilen, füge weitere hinzu, während sie eintreffen, und folge den neuesten.
source: f399e221c22c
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
- **`idAt`** ersetzt die Liste der IDs: `idAt: (row) => String(row)`. Übergib dann `ids: []`.

| Diagramm | Besonderheit |
| --- | --- |
| Streudiagramm, Linien | `domain` setzt den ganzen Bereich im Voraus, wenn du ihn kennst. |
| Karte | Hat kein `domain`. Die Ansicht folgt den Zeilen. |
| Histogramm | Nimmt Zeilen, keine Balken. |
| Parallele Koordinaten | Braucht von Anfang an `domainsByAxis` mit dem Bereich jeder Achse. |
| Tabelle | Zeigt beim Folgen die neuesten Zeilen. |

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

`done` wird auch abgelehnt, wenn deine Quelle einen Fehler wirft. Die bisherigen Zeilen bleiben
sichtbar.

## Aus JSON

Bei einer langen JSON-Antwort der Form `{ "records": [ … ] }` liest die Bibliothek die Zeilen, während
sie ankommen. Dafür braucht sie ein Schema, das die Spalten benennt:

::code{name="json"}

Kategorien bekommen ihren Platz auf der Achse in der Reihenfolge, in der sie zuerst auftauchen, außer das
Schema nennt sie.

## Was nicht geht, solange Zeilen ankommen

Ein Live-Diagramm nimmt keine [Datenansicht](/guides/filter-and-style/) und keine Verknüpfung mit anderen
Diagrammen. Ist alles geladen, liefert `plot.streaming.getColumns()` alle Zeilen. Leg damit ein normales
Diagramm an, wenn du Filter brauchst.
