---
title: Achsen, Tooltips und Linien
description: Nutze die Standardachsen, formatiere ihre Werte, zeig Zeiten und Kategorien, und zeichne Tooltips und Linien darüber.
source: fc80cbd1e992
---

Die Bibliothek zeichnet die Daten und bietet Achsen an, die du ersetzen kannst. Tooltips, Legenden und
der Rahmen beim Ziehen gehören deiner App, denn sie tragen dein Design. Diese Seite zeigt, wie wenig das
braucht.

::example{name="overlays" height="460"}

## Standardachsen

::code{name="axes"}

`createDefaultLineAxes`, `createDefaultHistogramAxes` und `createDefaultParallelAxes` funktionieren
genauso. Die Referenz nennt die Optionen für [Streudiagramme und Linien](/reference/scatter/#achsen),
[Histogramme](/reference/histograms/#achsen) und
[parallele Koordinaten](/reference/parallel-coordinates/#achsen). Eine Karte und eine Tabelle brauchen keine
Achsen.

Die Achsen nehmen die Textfarbe der Seite. Um Teile zu ändern, nutz in deinem CSS die Klassennamen, etwa
`scatter-fast-overlay-grid-line` oder `line-plot-overlay-x-label`. Die Referenz listet sie auf. Jede deiner
Regeln geht den Standards vor. Das Beispiel zum Liniendiagramm zeigt, wie du
[die Titel auf einer Seite drehst und eine einzelne Y-Achse gestaltest](/guides/lines/#titel-der-y-achsen-gestalten).

Für eigene Achsen lässt du die vorgegebenen weg. `plot.commands.getLayout()` liefert, wo jedes
Teildiagramm liegt. Zeichne neu bei `layoutchange` und wenn sich der sichtbare Bereich ändert:

| Diagramm | Ereignis |
| --- | --- |
| Streudiagramm, Linien | `viewportrender`, einmal für jedes Bild |
| Histogramm | `viewportchange` |
| Parallele Koordinaten | `axisviewportpreview` während einer Geste und `axisviewportchange` an ihrem Ende |

## Kategorien und Zeiten

Ein Diagramm rechnet mit Zahlen. Für eine Kategorie oder eine Zeit auf einer Achse beschreibst du mit
`axisByColumn`, was die Zahlen bedeuten. Kommen deine Daten als Objekte, erledigt eine Funktion alles:

::code{name="schema"}

Zeiten sind ganze Nanosekunden seit 1970, als Text oder als sichere Ganzzahl. Nimm Millisekunden mal eine
Million: `` `${BigInt(Date.now()) * 1_000_000n}` ``. Die Achse zeigt sie in UTC.

Für Spalten, die du selbst gebaut hast, gibt es drei Wege:

- **Zeiten:** Leg Millisekunden in ein `Float64Array` und formatiere sie mit `formatTick`, wie im Beispiel
  oben. So bekommst du auch jede Zeitzone.
- **Zeiten auf die Nanosekunde:** Ein `Float64Array` unterscheidet Zeiten seit 1970 nur in Schritten von
  rund 250 Nanosekunden. Gib stattdessen ein `BigInt64Array` an eine
  [Datenansicht](/guides/filter-and-style/) und benenne es mit `xKey`:

::code{name="nanoseconds"}

  Die Achse zeigt sie in UTC mit allen Stellen. Das Diagramm selbst zählt Millisekunden seit der ersten
  Zeile. Das ist bis 49 Tage auf die Nanosekunde genau, bei einem Jahr auf 2 Nanosekunden. Die Zeit des
  Punkts unter dem Zeiger ist `times[hover.point.sourceIndex]`. Für Linien nimmst du
  `createLineClientDataView`.
- **Kategorien:** Leg Codes in die Spalte und übergib ihre Namen in `axisByColumn`:

::code{name="categories"}

Histogramme und parallele Koordinaten haben dafür eigene Felder, `parameters` und `axes`. Ein Histogramm
zählt Zeiten in Millisekunden ab `datetimeOriginNs` des Parameters, ohne diese Angabe ab 1970. Parallele
Koordinaten nehmen Nanosekunden als `bigint` oder Text.

## Tooltip

`hoverchange` sagt, welche Zeile unter dem Zeiger liegt, und `null`, wenn es keine ist. Leg dein Element in
`plot.overlayElement`, das genau über dem Diagramm liegt:

::code{name="tooltip"}

Standardmäßig hält man `Umschalt`, um Punkte zu untersuchen, weil ein Tooltip im Weg sein kann. Mit
`gestures: { move: 'inspect' }` erscheint er immer. Nahe am rechten Rand gehört er links neben den
Zeiger, wie im Beispiel oben.

## Der Rahmen beim Ziehen

Ein Diagramm meldet, was es gern gezeichnet hätte: Rahmen, Lassos, Hilfslinien und Linien. Das Ereignis
`overlaychange` liefert alle davon mit ihren Pixeln. Diese Funktion zeichnet sie für Streudiagramme,
Linien und Histogramme, und du kannst sie kopieren:

::source{name="drawOverlays"}

Das `<style>` des Beispiels oben gibt jeder Klasse eine Farbe.

Bei Karten übernimmt das `createDefaultMapOverlays`. Parallele Koordinaten und Tabellen zeichnen ihre
eigenen.

## Senkrechte Linien an einem X-Wert

Streudiagramme und Linien können senkrechte Linien zeigen, zum Beispiel für einen Grenzwert oder einen
Zeitpunkt. Wenn du es erlaubst, lassen sie sich verschieben:

::code{name="lines"}

Zum Verschieben braucht es `referenceLineGestures: { drag: { button: 0 } }` in den Standardgesten. Mit
`create` fragt ein Doppelklick über `referencelinecreaterequest` nach einer neuen Linie, und deine App
fügt sie hinzu. Beim Verschieben einer Linie werden keine Daten neu gezeichnet. Deshalb bleibt es bei
jeder Größe flüssig, zum Beispiel als Abspielposition eines Videos.

## Legende

Eine Legende ist eine Liste in deiner Seite. Bei Linien liefert `plot.commands.getLines()` Namen und
Farben, siehe [Linien](/guides/lines/#legende).
