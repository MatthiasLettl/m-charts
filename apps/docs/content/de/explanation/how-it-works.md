---
title: Warum es schnell ist
description: Was zwischen deinen Spalten und dem Bild passiert, und welche Arbeit sich die Bibliothek spart.
source: edba1f85160e
---

10 Millionen Zeilen im Browser zu zeichnen gelingt nicht mit einem einzelnen Trick. Das meiste Tempo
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

Die Balken eines Histogramms und die Felder einer Heatmap zählt der Prozessor, mit Code, der nach
[WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly) übersetzt wurde. Nur das
Ergebnis, ein paar tausend Rechtecke, geht an die Grafikkarte.

## Nicht mehr Zeichen als Pixel

Ein Fenster ist etwa 2.000 Pixel breit. Mehr Details kann eine Linie aus 10 Millionen Werten nicht
zeigen. Für jede Pixelspalte sucht die Bibliothek den ersten, den kleinsten, den größten und den
letzten Wert und zeichnet nur diese. Keine Spitze geht verloren, und das Bild ist praktisch dasselbe
wie mit allen Werten. Das zeigen die Autoren dieses Verfahrens in
[M4](https://doi.org/10.14778/2732951.2732953) (Jugel und andere, 2014). Vorbereitete Tabellen mit den
kleinsten und größten Werten machen das Suchen in jeder Zoomstufe schnell.

Dieselbe Idee steckt auch an anderen Stellen:

| Diagramm | Bei sehr vielen Zeilen |
| --- | --- |
| Linien | Der erste, kleinste, größte und letzte Wert pro Pixelspalte |
| Streudiagramm, WebGL2 | Jeder sichtbare Punkt, sobald die Ansicht stillsteht |
| Streudiagramm, WebGPU | Eine feste Stichprobe von bis zu einer Million sichtbaren Punkten, mit den Extremwerten und jeder Kategorie |
| Karte | Eine gleichmäßige Stichprobe des sichtbaren Gebiets. Wege behalten die Zeilen, die ihre Form bestimmen |
| Histogramm | Jede Zeile wird gezählt |
| Parallele Koordinaten | Jede Zeile zählt für die Dichte, darüber liegen 120.000 echte Linien |
| Tabelle | Nur die sichtbaren Zeilen, oder in der Übersicht Balken über viele Zeilen |

Das betrifft nur das Bild. Auswahl, Filter, Zählungen und Exporte arbeiten immer mit jeder Zeile.
Weniger zu zeichnen ist der einzige Weg, schnell zu sein, und es zu verschweigen wäre unehrlich. Darum
gibt es diese Seite.

## Bewegung geht vor

Während du ziehst, hat ein Diagramm etwa 8 bis 16 Millisekunden pro Bild, denn Bildschirme zeigen 60
bis 120 Bilder in der Sekunde. Dauert das vollständige Bild länger, verschiebt die Bibliothek das
letzte, das etwas größer als das Fenster gezeichnet wurde, und zeichnet das genaue, sobald du
anhältst.

Dabei geht es um mehr als die Optik. In [einer Studie](https://doi.org/10.1109/TVCG.2014.2346452) von
Zhicheng Liu und Jeffrey Heer (2014) reichte eine halbe Sekunde zusätzliche Verzögerung, damit
Menschen weniger von den Daten ansahen und weniger darin bemerkten.

Aus demselben Grund hält eine langsame Antwort nie die nächste auf: Ist der Zeiger schon weiter, wird
die alte Suche verworfen.

## Wenig obendrauf

Die Bibliothek hat kein Framework, keine Layout-Engine und keine Animationen. Sie legt ein paar
Elemente an, und ein Diagramm mit Gesten und Achsen macht deine Seite komprimiert um 40 bis 170 KB
größer. Den Rest zeichnet deine App mit ihren eigenen Mitteln.

Wo die Grenzen liegen, zeigen die
[Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), auch in den
Fällen, die schlecht ausgehen.
