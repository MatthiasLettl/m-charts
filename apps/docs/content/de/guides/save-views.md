---
title: Ansichten speichern und teilen
description: Behalte Zoom, Auswahl und Filter in der Adresse oder einer Datenbank, und biete Rückgängig an.
source: e49df3c1fafe
---

Ein Diagramm führt keinen Verlauf und schreibt keine Adresse. Es meldet jede Änderung, und deine App
entscheidet, was sie speichert. So bekommst du Rückgängig über mehrere Diagramme, Links zum Teilen und
Ansichten in einer Datenbank, alles mit denselben wenigen Ereignissen.

## Zoom in der Adresse

::code{name="url"}

`phase` ist einmal pro Geste `'commit'`. Die Adresse ändert sich also nicht während des Ziehens. Prüf, was
du aus einer Adresse liest, denn jeder kann sie schreiben.

| Diagramm | Ereignis | Wieder setzen |
| --- | --- | --- |
| Streudiagramm, Linien, Histogramm, Tabelle | `viewportchange` | `commands.setViewport(viewport)` |
| Karte | `viewportchange` | `commands.setViewport(viewport)` |
| Parallele Koordinaten | `axisviewportchange` | `commands.setAxisViewports(ranges)` |

Nach `zoomToRows()` oder der Zieh-Aktion `isolate` zeigt eine Tabelle nur einen Teil ihrer Zeilen und merkt
sie sich in `viewport.rows`, mit einem Bit pro Zeile. Das ist zu lang für eine Adresse, und JSON verliert den Typ des Arrays. Wandle es um, wenn du so
eine Ansicht woanders speicherst:

::code{name="table-view"}

## Rückgängig

Die mittlere Maustaste, `Q` und doppeltes Tippen fragen nach der vorigen Ansicht:

::code{name="undo"}

So funktionieren alle Diagramme außer parallelen Koordinaten. Sie behalten die früheren Bereiche ihrer
Achsen selbst, siehe `commands.undoAxisViewport`.

## Auswahl

Speichere die IDs, nicht die Zeilennummern. Zeilennummern ändern sich mit den Daten:

::code{name="selection"}

Zum Wiederherstellen suchst du die Zeilen und übergibst sie. `selectedSourceIndices` ist eine normale
Option:

::code{name="restore"}

Bei einer großen Auswahl baust du einmal eine `Map` von ID zu Zeile. Willst du speichern, wie Zeilen
ausgewählt wurden statt welche, nimm `filters` aus dem Ereignis. Darin stehen die Bereiche und Formen auf
den Achsen, passend für eine Abfrage auf einem Server.

## Filter und Aussehen

Eine Datenansicht gibt alle ihre Regeln als JSON aus:

::code{name="filters"}

Mehr dazu unter
[Speichern und wiederherstellen](/guides/filter-and-style/#speichern-und-wiederherstellen).

Eine verknüpfte Gruppe von Diagrammen stellst du mit einer Auswahl pro Diagramm wieder her:

::code{name="linked"}

`keepEmpty` stellt auch eine Auswahl wieder her, zu der keine Zeile passt.

## Als Bild

Die Diagramme haben keine Exportfunktion, denn ein Bild braucht meist einen Titel und eine Legende aus
deiner App. So bekommst du die Ebene mit den Daten als Bild:

::code{name="image"}

Mit WebGL2 braucht das `preserveDrawingBuffer: true`, gesetzt beim Anlegen des Diagramms. Sonst kann der
Browser das
[Bild löschen](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext#preservedrawingbuffer),
bevor du es kopierst. Achsen sind ein SVG in `plot.overlayElement`, das du darüber zeichnen kannst.
