---
title: Histogramme und Balken
description: Zähle Millionen Werte in Balken, wähle Balken aus, um ihre Zeilen zu bekommen, oder zeig Balken, die du selbst gezählt hast.
source: ef6b82f9da0c
---

`createHistogramPlot` zählt deine Zeilen in Balken. Es zählt neu, sobald jemand zoomt oder die
Balkenbreite ändert. So passen die Balken immer zum sichtbaren Bereich.

::example{name="histogram"}

## Daten

Ein Histogramm hat eigene Namen für die Teile eines Diagramms. Ein **Parameter** ist eine Spalte, die
gezählt werden kann, und ein **Teildiagramm** zeigt einen davon:

| Teil | Bedeutung |
| --- | --- |
| `columns.ids` | Eine feste ID pro Zeile. |
| `columns.valuesByParameter` | Ein Array pro Schlüssel eines Parameters. |
| `spec.parameters` | Schlüssel, Art, Name, Einheit und bei Kategorien deren Namen. |
| `spec.subplots` | Was gezeigt wird, von oben nach unten. |
| `binSizes` | Die Balkenbreiten. Ohne sie wählt das Diagramm selbst. |

Ein Parameter ist `numeric`, `categorical`, `boolean` oder `datetime-ns`. Kategorien kommen als
Zahlen, und `categories` benennt sie, wie im Beispiel oben. Kennst du den Wertebereich einer Spalte,
übergib ihn als `domain`. Dann warten die ersten Balken nicht auf einen Durchlauf.

Für neue Daten übergibst du ein neues `columns`-Objekt:

::code{name="update"}

## Balkenbreite

Das Mausrad fragt standardmäßig nach einer anderen Breite, und deine App entscheidet:

::code{name="width"}

Der Zoom bleibt, nur die Achse mit den Anzahlen passt sich an. Für eine gemeinsame Breite in allen
Teildiagrammen eines Parameters übergibst du `subplotId: ''`. Eine Breite für ein bestimmtes
Teildiagramm geht ihr vor.

## Auswahl

Zieh mit der rechten Taste, um Balken auszuwählen. Ziehst du in gerader Linie
entlang der Achse, nimmst du alle Balken, die du kreuzt. Das Ereignis enthält die Balken und,
sobald sie gesucht sind, die Zeilen darin:

::code{name="selection"}

Die Suche ändert nichts auf dem Bildschirm und meldet die Zeilen in einem zweiten `selectionchange`.
Ausgewählt sind Zeilen, nicht Balken: Nach einem Zoom markiert das Diagramm dieselben Zeilen in den
neuen Balken. Zeilen, die später im selben Balken ankommen, sind nicht ausgewählt.

`plot.commands.selectBins(...)` wählt aus deinem eigenen Code aus.

## Farben in den Balken

`columns.color` teilt jeden Balken nach der Farbe seiner Zeilen auf. Für Farben nach einer Regel nimmst
du eine [Datenansicht](/guides/filter-and-style/):

::code{name="colors"}

## Balken, die du selbst gezählt hast

Hat deine Datenbank schon gezählt, übergib die Balken. Das Diagramm zählt dann nicht mehr:

::code{name="bars"}

Solche Balken kennen keine Zeilen. Eine Auswahl enthält die Balken und einen Filter für deinen
Server, und im Browser lässt sich nicht filtern.

## Hover

::code{name="hover"}

Nach neuen Daten oder einem Filter hebt das Diagramm den Hover ohne Ereignis auf, denn derselbe Balken
meint vielleicht andere Zeilen. Lies `plot.commands.getStateSnapshot().hover`, wenn du einen Tooltip
offen hältst.

## Was dich bei vielen Zeilen erwartet

- Es zählen immer alle Zeilen. Ab etwa 4 Millionen Zeilen zeigt das erste Bild Balken, die aus einer
  Stichprobe geschätzt sind, und einen Moment später stehen dort die genauen. Wer die Zahlen liest, etwa mit
  `commands.getRenderSnapshot()`, bekommt sofort die genauen.
- Die Zahlen hinter einem Balken, wie `sourceIndices` oder die Anzahl pro Farbe, entstehen erst, wenn du sie
  liest. `sourceIndices` einer Auswahl mit Millionen Zeilen schreibt eine Liste dieser Länge.
- Am schnellsten zählt das Diagramm typisierte Arrays, in gemeinsamem Speicher auf
  [allen Prozessorkernen](/guides/speed/#alle-prozessorkerne-nutzen). Mit WebGPU zählt auch die
  Grafikkarte. Einzelheiten stehen unter [Wer zählt](/explanation/renderers/#wer-zählt).
