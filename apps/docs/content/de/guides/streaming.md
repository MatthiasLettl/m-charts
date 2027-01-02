---
title: Live-Daten
description: Zeig ein Diagramm nach den ersten Zeilen, füge weitere hinzu, während sie eintreffen, und folge den neuesten.
source: c11c8e7f6d16
---

Jedes Diagramm hat eine zweite Funktion für Daten, die nach und nach ankommen, etwa
`createScatterStreamingPlot` und `createLineStreamingPlot`. Sie zeigt das erste Paket und lädt danach nur
noch hoch, was neu ist. Sie behält alle Zeilen, ohne Höchstzahl, und kann die neuesten in einem
[wandernden Zeitfenster](#ein-wanderndes-zeitfenster-zeigen) zeigen.

::example{name="live" height="480"}

## Pakete senden

Ein Paket ist ein Satz Spalten wie bei einem normalen Diagramm. Jedes
[async iterable](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Iteration_protocols)
kann sie liefern:

::code{name="send"}

- **Pakete jeder Größe.** Kleine fasst das Diagramm vor dem Zeichnen zusammen. Ein Paket kostet, was es
  mitbringt, egal wie viele Zeilen schon da sind. In drei Fällen geht das Diagramm noch einmal durch alle: bei einer
  Heatmap, deren Bereich wächst, bei mehr als einer Million verschiedener Blasen und bei einer sortierten Tabelle
  mit Filter.
- **Bleib bei den Typen.** Jedes Paket braucht dieselben Spalten mit denselben Arten von Arrays.
- **`expectedCount`** ist optional und spart Kopien im Speicher. Streudiagramme, Linien, Karten und
  Tabellen dürfen mehr bekommen. Histogramme und parallele Koordinaten prüfen die Zahl am Ende.
- **`idAt`** bildet die IDs aus der Zeilennummer: `idAt: (row) => String(row)`. Das spart Speicher. Jedes
  Paket braucht trotzdem eine Liste mit einem Eintrag pro Zeile, der leer sein darf:
  `ids: new Array(count).fill('')`. Tabellen brauchen keine IDs.
- **Gib deiner Quelle ein Signal mit.** Eine Funktion, die auf die nächste Nachricht wartet, lässt sich
  nicht von außen beenden. Ohne das Signal bliebe die Verbindung oben nach `dispose()` offen.

| Diagramm | Besonderheit |
| --- | --- |
| Streudiagramm, Linien | `domain` setzt den ganzen Bereich im Voraus, wenn du ihn kennst. |
| Karte | Mit einer Karte darunter bleibt die Ansicht stehen, außer du setzt `viewportPolicy: 'expand'`. `domain` enthält das Gebiet als `{ x, y }`, jeweils mit `min` und `max`. |
| Histogramm | Nimmt Zeilen, keine Balken. |
| Parallele Koordinaten | Braucht von Anfang an `domainsByAxis` mit dem Bereich jeder Achse, bei 8 Kategorien von -0.5 bis 7.5. Ein späterer Block kann in `axes` weitere Kategorien benennen, hinter den bisherigen. Zeiten zählen in Millisekunden ab der ersten. `getBuffers()` liefert die Zeilen, und `axisviewportchange` meldet den sichtbaren Bereich. |
| Tabelle | Bleibt bei den ersten Zeilen. Mit `viewportPolicy: 'expand'` zeigt sie die neuesten. |

## Neuen Zeilen folgen

Die Ansicht wächst mit den Daten, bis jemand zoomt oder verschiebt. Dann bleibt sie stehen, und die
Zeilen kommen weiter an. Ein Knopf setzt es fort:

::code{name="follow"}

`fitViewport()` zeigt einmal alles, ohne zu folgen. `getBounds()` liefert den Bereich aller Zeilen, und
`boundschange` meldet, wenn er wächst. Streudiagramme, Linien und Histogramme lassen an den Rändern etwas Platz.

Übergibst du am Anfang einen `viewport`, bleibt die Ansicht dort. Mit `viewportPolicy: 'expand'` folgt
sie trotzdem, mit `'preserve'` erst nach `setViewportFollowing(true)`. Mit
`pauseViewportFollowingOnInteraction: false` halten Gesten das Folgen nicht mehr an.

Speicherst du den sichtbaren Bereich, überspring die automatischen Änderungen. `viewportchange`
kennzeichnet sie mit `reason: 'stream'`.

### Ein wanderndes Zeitfenster zeigen

Für die letzte Minute eines Signals fügst du laufend Zeilen hinzu und verschiebst die Ansicht. Beginne mit
`viewportPolicy: 'preserve'`, damit nur dein Code sie bewegt:

::code{name="window"}

Nimm das Ende des Fensters aus der letzten Zeile und nicht aus `bounds`. Der Platz an den Rändern von `bounds` ist ein
Anteil des ganzen Bereichs und wäre nach einer Weile länger als dein Fenster. Der Code ist für Zeilen in der Reihenfolge
ihrer Zeit, alle mit einer Zeit in Millisekunden, ohne eine [Datenansicht](/guides/filter-and-style/), die X berechnet. Sonst merk dir die späteste Zeit selbst.
Lass `domain` weg, denn damit kommt kein `boundschange`.

So lädt das Diagramm nur die neuen Zeilen hoch. `plot.update({ columns })` mit den Zeilen jedes Fensters lädt jedes
Mal alle hoch. Kommen solche Updates schneller, als das Diagramm zeichnen kann, stellt es das begonnene Bild fertig
und macht mit den neuesten Zeilen weiter. Die dazwischen erscheinen nie.
Mit WebGL2 gilt das bei einem Streudiagramm nur für Arrays in einfachen Objekten. Mit Gettern, Klassen oder einer
[Datenansicht](/guides/filter-and-style/), die Zeilen per Regel gestaltet,
kann es stehen bleiben, bis die Updates eine Pause machen.

Ältere Zeilen bleiben im Speicher, auch auf der Grafikkarte, bis du das Diagramm entfernst. Läuft eine Seite tagelang,
erstell das Diagramm ab und zu neu mit den Zeilen, die du noch brauchst.

## Beenden und anhalten

::code{name="end"}

`plot.streaming.abort()` beendet das Laden ebenfalls, kann aber eine wartende Quelle nicht wecken.

`done` wird auch abgelehnt, wenn deine Quelle einen Fehler wirft. Die bisherigen Zeilen bleiben
sichtbar.

## Von deinem Server

Am schnellsten geht es binär: die Zahlen der Spalten, ohne JSON. `readColumnBatches` liest sie, während sie
ankommen:

::code{name="server"}

Der Server schickt Blöcke von `rowsPerBlock` Zeilen und in jedem Block eine Spalte nach der anderen, hier also
65.536 mal 8 Bytes und dann 65.536 mal 4 Bytes. Das niedrigste Byte einer Zahl kommt zuerst, so wie es bei
üblichen Computern im Speicher liegt. Nur der letzte Block darf kürzer sein. Der nächste Teil wird gelesen, wenn
das Diagramm so weit ist.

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
Regeln jederzeit, und nur das geht durch alle Zeilen. Ein neues Paket kostet nur, was es mitbringt. Bei
Differenzen zwischen Zeilen gilt das mit `direction: 'backward'`, solange die Zeilen in der Reihenfolge von `orderBy`
ankommen und `partitionBy` höchstens 2.097.152 Gruppen ergibt. Mit `'forward'` oder wenn `orderBy` eine Spalte mit
Kategorien ist, geht jedes Paket durch alle Zeilen.

- **Namen.** `xField` und `yFieldByKey` nennen die Felder für X und Y, zum Beispiel ein berechnetes. Bei
  Histogrammen ist es `fieldByParameter`, bei parallelen Koordinaten `fieldByAxis` und bei Tabellen `fieldByKey`.
- **Verborgene Zeilen zählen zum Bereich**, dem das Diagramm folgt. Ein berechnetes X oder Y lässt Zeilen weg, die ein
  Filter ohne `stage: 'transformed'` ausblendet, denn sie bekommen keinen Wert. Eine andere Formel oder ein anderer
  Filter ändert den Bereich sofort.
- **Neue Zeilen melden kein `change`** der Datenansicht. `updateFields` geht hier nicht, denn die Werte bringt die
  Quelle.

## Live-Diagramme verknüpfen

Leg eine [Verknüpfung](/guides/linked-plots/) ohne `rowCount` an. Dann folgt sie den Quellen ihrer Diagramme. Jedes davon
braucht eine `clientView`, die leer sein darf:

::code{name="link"}

Zeile `i` muss in jeder Quelle derselbe Datensatz sein. Neue Zeilen warten auf die langsamste Quelle, damit alle
Diagramme dieselben zeigen. Während jemand eine Auswahl zieht, kommen sie höchstens einmal pro Sekunde. Ein Bereich
auf einer parallelen Achse und ausgewählte Balken eines Histogramms wählen auch unter den neuen Zeilen aus. Jede
andere Auswahl behält die Zeilen, die sie hatte.

Ist alles geladen, liefert `plot.streaming.getColumns()` alle Zeilen, bei parallelen Koordinaten `getBuffers()`.
Auf einer Seite, die [alle Prozessorkerne nutzt](/guides/speed/#alle-prozessorkerne-nutzen), liegen Spalten ab 32 MB
in gemeinsamem Speicher, den ein `Blob` nicht annimmt. Kopiere sie für einen Download mit `slice()`.
