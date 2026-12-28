---
title: Streudiagramme
description: Zeichne Millionen Punkte, gestalte jeden einzeln, und wechsle zu Blasen, einer Heatmap oder einem Dichtebild.
source: fda3ce38795c
---

`createScatterPlot` zeichnet einen Punkt pro Zeile, in einem oder mehreren Teildiagrammen mit
gemeinsamer X-Achse.

::example{name="scatter"}

## Daten

Ein Streudiagramm braucht `columns` mit den Werten und eine `spec`, die sagt, was gezeichnet wird:

| Spalte | Bedeutung |
| --- | --- |
| `ids` | Eine feste ID pro Zeile. |
| `x` | `Float32Array` oder `Float64Array`. Nimm `Float64Array` für Zeiten in Millisekunden. |
| `y` | Ein Array pro Schlüssel. Ein Teildiagramm zeichnet den Schlüssel in seinem `yKey`. |
| `color`, `opacity`, `size`, `shape`, `rotation` | Optional das Aussehen einzelner Zeilen. |

Die Reihenfolge der Zeilen ist egal. Zeilen, die schon nach X sortiert sind, starten schneller. Eine
Zeile mit `NaN` in `x` oder `y` wird nicht gezeichnet.

Das Diagramm liest deine Arrays und ändert sie nie. Für neue Daten übergibst du ein neues
`columns`-Objekt, auch wenn dieselben Arrays darin stecken:

::code{name="update"}

Namen, Kategorien und Zeiten auf einer Achse beschreibt
[Kategorien und Zeiten](/guides/axes-and-overlays/#kategorien-und-zeiten).

## Mehrere Teildiagramme

Jeder Eintrag in `spec.plots` ist ein Teildiagramm. Sie stehen untereinander und teilen sich
die X-Achse. Ein Zoom in X ändert also alle. `focusedPlotId` zeigt ein einzelnes:

::code{name="focus"}

## Farbe, Größe und Form

Du kannst Punkte auf drei Arten gestalten, von einfach bis flexibel:

1. **Alle Punkte:** `theme.defaultPointColor`, `pointSizeScale` und `opacityScale`.
2. **Einzelne Zeilen:** die Spalten für das Aussehen, wie im Beispiel oben. `color` nimmt mit
   `colorFormat: 'rgba8'` vier Byte pro Zeile, oder mit `'rgba32'` ein gepacktes `Uint32` pro Zeile.
   `size` steht in CSS-Pixeln, `opacity` geht von 0 bis 1, `rotation` ist im Bogenmaß.
3. **Regeln:** Eine [Datenansicht](/guides/filter-and-style/) berechnet das Aussehen aus deinen
   Feldern, etwa „rot, wo der Preis über 50 liegt“. Eine geänderte Regel lässt die Quelldaten in Ruhe.

## Blasen, Heatmap und Dichte

Ein Diagramm zeigt jeden Punkt im sichtbaren Bereich, auch bei Hunderten Millionen. Punkte, die andere ganz
verdecken, lässt es beim Zeichnen weg. Am Bild ändert das nichts
([so funktioniert es](/explanation/how-it-works/#nichts-was-andere-verdecken)).

Bei vielen Punkten pro Pixel sagen einzelne trotzdem wenig, weil du nur die obersten siehst.
`visualizationMode` zählt sie stattdessen:

::code{name="modes"}

- `heatmap` färbt Felder nach der Zahl der Punkte darin.
- `bubble` zeichnet einen Kreis pro Gruppe von Punkten, je mehr Punkte, desto größer.
- `overviewMode: 'density'` bleibt bei Punkten, zeigt aber ein Dichtebild, solange mehr als etwa eine
  Million davon sichtbar ist. Die Farben der Punkte bleiben erhalten, und Punkte ohne Nachbarn bleiben
  so groß wie vorher. Nach dem Hineinzoomen siehst du wieder einzelne Punkte.

Beim Zoomen wird neu gezählt. `plot.commands.getAggregation()` liefert das Ergebnis.

## Zoomen und verschieben

Der sichtbare Bereich ist der `viewport`: ein X-Bereich und ein Y-Bereich pro Teildiagramm. Setz ihn
mit einem Befehl, und höre auf `viewportchange`, um ihn zu speichern:

::code{name="viewport"}

`phase` ist `'preview'`, während jemand zieht, und am Ende `'commit'`. In deinen eigenen Animationen
übergibst du bis zum letzten Schritt `'preview'`. Das Diagramm zeichnet dann schnellere
Zwischenbilder.

Die Geste für „zurück“ meldet `viewportundorequest`. Den Verlauf führt deine App, denn er umfasst
vielleicht mehr als dieses Diagramm.

## Hover und Auswahl

::code{name="events"}

Bei Blasen und Heatmaps beschreibt `hover.aggregate` die Gruppe unter dem Zeiger. Aus deinem eigenen
Code wählst du mit `plot.commands.selectRectangle`, `selectLasso` oder der Option
`selectedSourceIndices` aus. `selectRectangleAsync` und `selectLassoAsync` tun dasselbe, ohne die
Seite anzuhalten, siehe [Zeilen und Auswahl](/explanation/rows-and-selections/).

Mit `mode: 'lasso'` zeichnet die rechte Taste eine freie Form statt eines Rechtecks. Die gehaltene
Leertaste bewirkt das für ein einzelnes Mal.

## Punktgröße mit dem Mausrad

Das Mausrad fragt standardmäßig nach einer anderen Punktgröße, und deine App entscheidet:

::code{name="wheel"}

Soll das Mausrad stattdessen zoomen, [ändere die Geste](/guides/gestures/).

## Was dich bei vielen Punkten erwartet

- Jeder Punkt im sichtbaren Bereich ist zu sehen, mit WebGPU und WebGL2 und bei jeder Zahl von Zeilen.
- Spätere Zeilen liegen über früheren. Es gibt eine Ausnahme: Sind mehr als eine Million
  Zeilen nach X sortiert und haben eigene Farben, behält nur eine gleichmäßige Stichprobe diese Reihenfolge und
  liegt oben. Die übrigen liegen darunter in einer festen gemischten Reihenfolge. Sonst würden die Punkte rechts
  die links davon verdecken.
- Solange viele neue Zeilen auf dem Weg zur Grafikkarte sind, siehst du eine gleichmäßige Stichprobe. Das genaue Bild
  folgt einen Moment später.
- Ändert ein Regler die Größe, die Deckkraft oder einen Filter schneller, als das Diagramm zeichnen kann, siehst du einige
  der Bilder dazwischen. Das letzte ist immer genau.
- Auswahl und Zählungen umfassen immer alle Zeilen.
- Während sich die Ansicht bewegt, verschiebt ein Diagramm mit vielen Punkten das letzte Bild, bis das
  nächste fertig ist. Das gilt für Gesten und für deine eigenen Animationen.

[Warum es schnell ist](/explanation/how-it-works/) erklärt die Gründe, und
[Tempo](/guides/speed/), was du auf langsamen Rechnern tun kannst.
