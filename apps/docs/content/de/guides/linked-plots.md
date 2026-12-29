---
title: Verknüpfte Diagramme
description: Lass eine Auswahl in einem Diagramm alle anderen filtern, mit Vorschau beim Ziehen und einer gemeinsam genutzten Grafikkarte.
source: bed581542a4c
---

`createPlotLink` verbindet Streudiagramme, Linien, Karten, Histogramme, parallele Koordinaten und
Tabellen, die dieselben Zeilen zeigen. Eine Auswahl in einem filtert die anderen.

::example{name="linked" height="520"}

Zieh mit der rechten Taste über die Balken oder die Punkte. „Show all“ hebt die Auswahl auf.

## Diagramme verknüpfen

Zeile `i` muss in jedem Diagramm derselbe Datensatz sein. Gib jedem Diagramm eine eigene
[Datenansicht](/guides/filter-and-style/). Die Verknüpfung filtert über sie, neben den Filtern, die du
selbst setzt:

::code{name="link"}

`connect` liefert ein Objekt mit `dispose()`, das die Verbindung löst. Entfernst du ein Diagramm, löst
sie sich ebenfalls. Beides nimmt auch seine Auswahl weg.

Ohne `rowCount` übernimmt die Verknüpfung die Zahl der Zeilen von ihren Diagrammen und wächst mit
[Live-Diagrammen](/guides/streaming/#live-diagramme-verknüpfen).

`connect` wirft einen Fehler bei Diagrammen ohne Datenansicht, mit einer anderen Zahl von Zeilen, mit
einer Spalte `sourceIndex`, die Zeilen umsortiert, und bei Balken, die schon gezählt sind. Auch wenn die Prüfung `validateWith` einer Datenansicht die Zeilen ablehnt, wirft es einen Fehler
und ändert nichts. Ohne `rowCount` darf die Zahl der Zeilen abweichen, solange ein verknüpftes Live-Diagramm noch lädt.

## Wie sich eine Auswahl kombiniert

Jedes verknüpfte Diagramm und jede andere Quelle hat höchstens eine Auswahl. `resolve` entscheidet,
welche Zeilen ein Diagramm zeigt:

| `resolve` | Ein Diagramm zeigt |
| --- | --- |
| `crossfilter` (Standard) | Die Zeilen, die zur Auswahl aller *anderen* Diagramme passen. Sich selbst filtert es nicht. So kannst du seine Auswahl noch erweitern. |
| `intersect` | Die Zeilen, die zu jeder Auswahl passen. |
| `union` | Die Zeilen, die zu mindestens einer Auswahl passen. |
| `single` | Die Zeilen der letzten Auswahl. Eine neue hebt die vorige auf. |

Eine Auswahl kann Zeilen auch nur markieren. `connect(id, plot, { filters: false })` zeigt einem
Diagramm die gefilterten Zeilen und hält seine eigene Auswahl aus der Verknüpfung heraus. Das passt zu
einer Tabelle, in der jemand Zeilen zum Weiterarbeiten auswählt:

::code{name="how"}

Die Teildiagramme eines Histogramms teilen sich seine Auswahl. Nimm ein Histogramm pro Spalte, wenn sie
sich gegenseitig filtern sollen.

`getCount()` und `getRowMask()` ohne ID kombinieren jede Auswahl. Mit einer ID antworten sie für dieses
Diagramm. `getSelection(id)` liefert die Zeilen einer Auswahl. Willst du nur wissen, ob es eine gibt, spart
`hasSelection(id)` diese Liste.

## Aus deiner App auswählen

Eine Auswahl braucht weder Diagramm noch Maus. Jede ID geht, und wie Zeilen kombiniert werden, ist ein
Argument, keine Zusatztaste:

::code{name="select"}

Wähle Zeilen eines verknüpften Diagramms über die Verknüpfung aus, oder mit seinen Befehlen wie
`selectBins` oder `setSelectedSourceIndices`. Sie ersetzen einen Bereich in parallelen Koordinaten. Die
Option `selectedSourceIndices` markiert Zeilen nur und filtert die anderen Diagramme nicht. `connect`
übernimmt, was Gesten und Befehle vorher ausgewählt haben, außer die Verknüpfung hat schon eine Auswahl
mit dieser ID.

Ein Bereich in parallelen Koordinaten oder Balken eines Histogramms ohne eine einzige Zeile lassen die
anderen Diagramme leer, bis du sie aufhebst, denn der Bereich ist ja noch zu sehen. Eine leere Auswahl in
Streudiagramm, Linien, Karte oder Tabelle entfernt die Auswahl. Ebenso `setSelection` ohne Zeilen, wie
bei einer Liste, in der nichts ausgewählt ist. Übergib `keepEmpty: true`, wo keine Zeilen keine Treffer
bedeuten, etwa bei einer Suche oder einem Filter.

Zeilen sind Zeilennummern oder `{ mask }` mit einem Bit pro Zeile. Pack eine Maske immer so ein: Allein
würden ihre Zahlen als Zeilennummern gelten. `createRowMask` und `rowMaskToIndices` wandeln zwischen
beiden um.

Bei Millionen ausgewählten Zeilen ist eine Maske viel schneller als eine Liste.
`getSelectedRowMask(event, rowCount)` liest sie aus `selectionchange`, und
`plot.update(selectRowMask(mask, rowCount))` markiert ihre Zeilen in einem Diagramm ohne Verknüpfung.

## Vorschau beim Ziehen

Verknüpfte Diagramme folgen einer Geste, während sie läuft. Histogramme zählen Bereiche auf einer
Spalte, also auf einer parallelen Achse oder in einem Histogramm, aus vorbereiteten Tabellen. Jeder
Schritt kostet so bei jeder Größe deutlich weniger als eine Millisekunde. Auch Diagramme, die einzelne
Zeilen zeichnen, folgen bei jeder Größe. Bei vielen Zeilen können sie der Geste ein paar Bilder hinterher
sein, und Diagramme außerhalb des Bildschirms folgen später. Sollen sie sich erst am Ende einer Geste
ändern, setz `previewRowLimit` auf die Zahl der Zeilen, ab der das gelten soll. Die Grenze gilt auch für
Histogramme mit mehr als 64 Farben, oder mit so vielen Balken, dass eine Tabelle mehr als 8 Millionen Felder
bräuchte.

Eine Geste bereitet die Tabellen mit ihrem Beginn vor, bei parallelen Koordinaten mit der ersten
Bewegung. Soll es früher geschehen, ruf `link.prepare(id)` auf, zum Beispiel wenn ein Diagramm ins Bild
scrollt. Ein Hover ist nicht nötig. `link.preview(id, rows)` zeigt eine Vorschau aus deiner eigenen
Eingabe. Sie endet mit einer Auswahl für dieselbe ID, mit `link.clear()` oder `link.cancelPreview()`. Es
läuft immer nur eine Vorschau, eine weitere nimmt ihren Platz ein.

Eine abgebrochene Geste ändert nichts: `pointercancel`, `brushcancel` und `link.cancelPreview()`
verwerfen die Vorschau, und eine übernommene Auswahl bleibt, wie sie ist. Parallele Koordinaten haben
`commands.cancelBrushPreview()` für eigene Gesten.

## Auswählen, ohne die Seite anzuhalten

`selectLassoAsync` und `selectRectangleAsync` finden in Streudiagrammen, Linien und Karten dieselben
Zeilen wie `selectLasso` und `selectRectangle`. Streudiagramme mit WebGPU suchen ab 100.000 Zeilen auf
der Grafikkarte. WebGL2, Linien und Karten suchen auf dem Prozessor, in Schritten von 8 ms.

::code{name="select-2"}

Eine abgebrochene oder überholte Suche liefert `null` und lässt die Auswahl in Ruhe. Heatmaps wählen
ganze Felder aus und antworten weiterhin sofort. Das Speichern der ausgewählten Zeilen und das
Aktualisieren verknüpfter Diagramme bleiben im Hauptthread.

## Eine Grafikkarte gemeinsam nutzen

Standardmäßig hat jedes Diagramm mit WebGPU sein eigenes Gerät und seine eigene Kopie der Daten.
Übergib allen dasselbe `createSharedGpu()`, damit sie ein einziges nutzen:

::code{name="share"}

Streudiagramme, die für `x` oder `y` dieselben typisierten Arrays nutzen, teilen sich dann auch die
hochgeladenen Spalten. Ändere den Inhalt dieser Arrays nicht direkt, sondern übergib ein neues.
`sharedGpu` steht ab dem Anlegen fest, und WebGL2 ignoriert es. Das Gerät schließt mit seinem letzten
Diagramm und öffnet sich für das nächste wieder. Geht das Gerät verloren, betrifft das alle seine
Diagramme.

## Was die Verknüpfung tut und was in deiner App bleibt

| m-charts | Deine App |
| --- | --- |
| Zeichnen, zoomen, untersuchen und auswählen | Daten laden und entscheiden, welche Diagramme es gibt |
| Auswahlen kombinieren und die verknüpften Diagramme filtern | Suchfeld, Export und Rückgängig |
| Standardgesten, ersetzbar über `plot.use(...)` | Welche Eingabe was bedeutet und wann ausgewählt wird |
| Ereignisse und Befehle mit klaren Parametern | Adresse, Rechte und Speicher |

Gemessene Zeiten stehen in den
[Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md). Die
[Live-Demo](https://m-charts.matthiaslettl.com/explorer) verknüpft diese Diagramme für eine Million
Zeilen, und für bis zu 100 Millionen, wenn dein Rechner das hergibt. Der Knopf „Durchspielen“ bewegt einen Filter mit jedem Bild.

Die Arten, eine Auswahl zu kombinieren (crossfilter, intersect, union und single), und die im Voraus
vorbereiteten Zählungen für die sofortige Vorschau folgen Ideen aus
[Mosaic](https://idl.uw.edu/mosaic/) vom UW Interactive Data Lab. Solche Zählungen beschreiben auch
Dominik Moritz, Bill Howe und Jeffrey Heer in [Falcon](https://doi.org/10.1145/3290605.3300924) (2019).
Bewegt sich eine Auswahl, zählen die Diagramme nur die Zeilen, die dazukommen oder wegfallen. Diese Idee
stammt von [Crossfilter](https://github.com/crossfilter/crossfilter). Der Code von m-charts ist eigenständig.
