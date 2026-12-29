---
title: Parallele Koordinaten
description: Vergleiche viele Spalten auf einmal. Jede Zeile ist eine Linie über alle Achsen, und Bereiche auf den Achsen grenzen sie ein.
source: 73ca7e80d903
---

`createParallelPlot` zeichnet eine senkrechte Achse pro Spalte und eine Linie pro Zeile. So siehst du,
welche Werte über viele Spalten hinweg zusammengehören. Die Idee geht auf
[Alfred Inselberg](https://doi.org/10.1007/BF01898350) (1985) zurück.

::example{name="parallel" height="460"}

Zieh mit der rechten Taste auf einer Achse, um nur einen Teil davon zu behalten. Mehrere Bereiche
einer Achse ergänzen sich, mehrere Achsen grenzen sich gegenseitig ein.

## Daten

Dieses Diagramm nimmt `buffers`. Leg sie einmal aus deinen Spalten an:

::code{name="data"}

Eine Achse ist `numeric`, `categorical`, `boolean` oder `datetime-ns`. `axisOrder` bestimmt, welche
Achsen in welcher Reihenfolge erscheinen. Eine Zeile, der ein Wert fehlt, läuft durch eine eigene Spur
unter den Achsen. Für neue Daten legst du neue `buffers` an und übergibst sie mit
`plot.update({ buffers })`. Mit einer [Datenansicht](/guides/filter-and-style/) lässt sich so nur die Reihenfolge
der Achsen ändern: `plot.update({ buffers: { ...buffers, axisOrder } })` verschiebt sie und behält Filter, Farben
und Bereiche. Für neue Daten legst du dann Datenansicht und Diagramm neu an.

## Achsen und Bereiche

Für Bereiche braucht es Achsen, die sich greifen lassen. Die Standardachsen zeichnen sie, und der
Treffertest findet sie:

::code{name="axes"}

Die Namen der Achsen stehen unter dem Diagramm. Lass dort etwa 2 rem Platz, oder blende sie mit
`title: false` aus. Für eigene Achsen übergibst du einen eigenen `brushHitTest`.

## Auswahl

::code{name="selection"}

Bereiche stehen in den Werten der Achse. `filters` beschreibt dieselbe Wahl als Bedingungen für einen
Server. Während du selbst ein Ziehen steuerst, ruf `previewBrushIntervals` auf und übernimm es am
Ende.

Anders als bei den übrigen Diagrammen meldet `plot.update({ brushIntervals })` Ereignisse, so als
hätte jemand einen Bereich gezogen.

## Eine Achse zoomen

Ziehen entlang einer Achse zoomt nur diese Achse, und die Zeilen außerhalb laufen in Spuren darüber
und darunter weiter. Die kleinen Knöpfe dort holen ein Ende zurück. Aus deinem Code:

::code{name="zoom"}

Ein Zoom ändert nicht, welche Zeilen ausgewählt sind.

## Viele Linien

Bis zu zwei Millionen Teilstücke, das sind etwa 500.000 Zeilen mit fünf Achsen, zeichnet das Diagramm
jede Linie. Darüber würden einzelne Linien nur noch die Fläche füllen. Dann zählt es für je zwei
benachbarte Achsen, wie viele Zeilen von welchem Pixel zu welchem anderen führen, und zeichnet diese
Anzahlen. Jede Zeile steckt im Bild, und Linien mit einem großen Anteil der Zeilen bleiben scharf.

Während jemand eine Achse zieht oder zoomt, zeichnet das Diagramm aus denselben Anzahlen. Darum bleibt
es auch mit 100 Millionen Zeilen flüssig. Nach einem Filter oder einer neuen Farbe kann das erste Bild aus einer
Stichprobe stammen. Das genaue folgt einen Moment später. Ändert ein Schieberegler einen Filter oder eine
Farbe, folgt ihm das Bild aus solchen Stichproben und ist genau, sobald er ruht.
[Alle Prozessorkerne](/guides/speed/#alle-prozessorkerne-nutzen) und
[kleine Typen](/guides/speed/#die-daten-vorbereiten) helfen diesem Diagramm am meisten.

Zeilen je Achsenpaar zu zählen und diese Anzahlen zu zeichnen, so zeigen auch
[Stumpfegger und andere](https://doi.org/10.1016/j.cag.2022.10.008) (2022) Milliarden Zeilen. Sie bauen
auf den Diagrammen mit gezählten Klassen von Matej Novotny und Helwig Hauser (2006) auf.

Diese Optionen ändern das. Sie lassen sich nur beim Anlegen setzen:

| Option | Standard | Bedeutung |
| --- | --- | --- |
| `renderMode` | `'auto'` | `'direct'` zeichnet immer jede Linie, `'density'` nur die Anzahlen. |
| `directSegmentLimit` | 2.000.000 | Wo `auto` wechselt. |
| `binResolution` | Eine pro Pixelzeile | Stufen pro Achse beim Zählen. |
| `representativeRecordLimit` | 120.000 | Linien, die für alle Zeilen stehen, falls WebGL2 auf diesem Gerät nicht zählen kann. |

Auswahl und Hover umfassen immer alle Zeilen. Hältst du die Umschalttaste und bewegst die Maus, leuchtet
jede Linie nahe am Zeiger auf, auch solche, die in der Dichte verborgen sind.

## Deckkraft der Linien

Die Tasten `+`, `-` und `0` fragen nach einer anderen Deckkraft, und deine App entscheidet:

::code{name="opacity"}
