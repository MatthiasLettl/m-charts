---
title: Warum es schnell ist
description: Was zwischen deinen Spalten und dem Bild passiert, und welche Arbeit sich die Bibliothek spart.
source: 233208ddef8d
---

100 Millionen Zeilen im Browser zu zeichnen gelingt nicht mit einem einzelnen Trick. Das meiste Tempo
kommt aus Arbeit, die gar nicht erst anfällt.

## Spalten statt Objekte

Eine Million JavaScript-Objekte mit drei Feldern brauchen mehr als 50 MB und liegen im ganzen
Speicher verstreut. Drei Spalten als `Float32Array`, eine Art
[typisiertes Array](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Typed_arrays),
brauchen 12 MB und liegen jeweils an einem Stück. Die Grafikkarte nimmt sie, wie sie sind. Zwischen
deinen Daten und dem ersten Bild wird also nichts umgewandelt.

Darum fragt dich die Bibliothek nach Spalten, auch wenn Objekte bequemer wären.

## Die Daten bleiben auf der Grafikkarte

Deine Spalten werden einmal hochgeladen. Beim Zoomen und Verschieben ändern sich nur ein paar Zahlen,
die der Grafikkarte sagen, welchen Teil sie zeigen soll. Eine Auswahl schickt eine Markierung pro
Zeile, ein Filter ein Bit.

Die Balken eines Histogramms, die Felder einer Heatmap und die Gruppen der Blasen zählt die Grafikkarte
oder der Prozessor, je nachdem, wer die Zeilen zur Hand hat. Der Prozessor tut das in kleinen Schritten
zwischen zwei Bildern oder in anderen Threads, damit keine Geste darauf wartet.

## Viele Zeilen pro Befehl

Filter, Farben, Formeln und Zählungen gehen durch ganze Spalten. Ein kleines WebAssembly-Modul macht das in
Blöcken von 32.768 Zeilen, mit
[Befehlen](https://github.com/WebAssembly/spec/blob/main/proposals/simd/SIMD.md), die bis zu 16 Werte auf
einmal bearbeiten. Es geht eine Regel Schritt für Schritt durch, jeden Schritt für den ganzen Block. So hat es
[MonetDB/X100](https://ir.cwi.nl/pub/16497) (Boncz und andere, 2005) für Datenbanken eingeführt. Zu jedem Block
einer Spalte merkt sich das Diagramm außerdem den kleinsten und den größten Wert. Ein Filter überspringt dann
die Blöcke, in denen alle Zeilen passen oder keine.

Liegen deine Spalten in gemeinsamem Speicher, bearbeiten
[alle Prozessorkerne](/guides/speed/#alle-prozessorkerne-nutzen) gleichzeitig Blöcke.

Eine Änderung kostet nur das, was von ihr abhängt. Während du einen von mehreren Filtern ziehst, sind die
Zeilen der anderen schon bekannt. Texte werden einmal verglichen, egal wie viele Zeilen sie haben. Und Farben
aus einer Regel stehen nicht für jede Zeile in einem Array: In Streudiagrammen und Karten rechnet die
Grafikkarte sie für die Punkte aus, die sie zeichnet.

## Nicht mehr Zeichen als Pixel

Ein Fenster ist etwa 2.000 Pixel breit. Mehr Details kann eine Linie aus 10 Millionen Werten nicht
zeigen. Für jede Pixelspalte sucht die Bibliothek den ersten, den kleinsten, den größten und den
letzten Wert und zeichnet nur diese. Keine Spitze geht verloren, und das Bild ist praktisch dasselbe
wie mit allen Werten. Das zeigen die Autoren dieses Verfahrens in
[M4](https://doi.org/10.14778/2732951.2732953) (Jugel und andere, 2014). Vorbereitete Tabellen mit den
kleinsten und größten Werten machen das Suchen in jeder Zoomstufe schnell.

## Nichts, was andere verdecken

Zehn Millionen Punkte in einem Fenster mit zwei Millionen Pixeln liegen zum größten Teil übereinander.
Du siehst die letzten, und die übrigen kosten Zeit, ohne das Bild zu verändern. Ein Streudiagramm
zeichnet seine Zeilen deshalb in Portionen, die obersten zuerst, und merkt sich, welche Pixel voll sind.
Die Grafikkarte sieht dort zuerst nach und lässt jeden Punkt weg, der nur volle Pixel treffen würde. Das
Bild ist dasselbe, als wäre jeder Punkt nacheinander gezeichnet worden. Eine Karte macht es mit Punkten und Wegen
genauso, auf dem Prozessor und bevor sie zur Grafikkarte kommen.

Das Verfahren stammt aus
[Hierarchical Occlusion Maps](https://doi.org/10.1145/258734.258781) (Zhang und andere, 1997): erst das
Oberste zeichnen, in immer gröberen Zusammenfassungen festhalten, wie viel es verdeckt, und diese fragen,
bevor der Rest gezeichnet wird. Ein früheres Verfahren,
[Hierarchical Z-Buffer Visibility](https://doi.org/10.1145/166117.166147) (Greene, Kass und Miller, 1993),
fragt solche Zusammenfassungen der Tiefe. Diagramme mit Tausenden Linien arbeiten genauso, mit
[Masken pro Pixel](https://doi.org/10.1145/237170.237207) (Greene, 1996).

## Was du bei vielen Zeilen siehst

| Diagramm | Bei sehr vielen Zeilen |
| --- | --- |
| Streudiagramm | Jeder sichtbare Punkt, außer denen, die andere verdecken |
| Blasen, Heatmap und Dichte | Jede Zeile wird gezählt |
| Linien | Der erste, kleinste, größte und letzte Wert pro Pixelspalte, außer wo andere Linien sie verdecken. Ungeordnete Zeilen zeigen eine Stichprobe, bis das Diagramm sie sortiert hat |
| Karte | Jeder sichtbare Punkt, jeder Weg und jede Richtung, außer Punkten und Wegen, die andere verdecken |
| Histogramm | Jede Zeile wird gezählt |
| Parallele Koordinaten | Jede Zeile zählt für jedes Paar von Achsen. Linien mit einem großen Anteil der Zeilen erscheinen als Linien |
| Tabelle | Nur die sichtbaren Zeilen, oder in der Übersicht Balken über viele Zeilen |

Das betrifft nur das Bild. Auswahl, Filter, Zählungen und Exporte arbeiten immer mit jeder Zeile.

## Bewegung geht vor

Während du ziehst, hat ein Diagramm etwa 8 bis 16 Millisekunden pro Bild, denn Bildschirme zeigen 60
bis 120 Bilder in der Sekunde. Dauert das vollständige Bild länger, verschiebt die Bibliothek das
letzte, das etwas größer als das Fenster gezeichnet wurde, und bereitet daneben in kleinen Schritten
das nächste vor. Das nimmt seinen Platz ein, sobald es fertig ist, meist viele Male pro Sekunde.

Dabei geht es um mehr als die Optik. In [einer Studie](https://doi.org/10.1109/TVCG.2014.2346452) von
Zhicheng Liu und Jeffrey Heer (2014) reichte eine halbe Sekunde zusätzliche Verzögerung, damit
Menschen weniger von den Daten ansahen und weniger darin bemerkten.

Aus demselben Grund hält eine langsame Antwort nie die nächste auf: Ist der Zeiger schon weiter, wird
die alte Suche verworfen.

## Wenig obendrauf

Die Bibliothek hat kein Framework, keine Layout-Engine und keine Animationen. Sie legt ein paar
Elemente an, und ein Diagramm mit Gesten und Achsen macht deine Seite komprimiert um 140 bis 270 KB
größer. Etwa 55 KB davon sind das WebAssembly, das sich alle Diagramme teilen. Den Rest zeichnet deine App mit ihren eigenen Mitteln.

Wo die Grenzen liegen, zeigen die
[Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), auch in den
Fällen, die schlecht ausgehen.
