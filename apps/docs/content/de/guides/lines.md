---
title: Linien und Flächen
description: Zeichne Zeitreihen mit Millionen Zeilen, mehrere Linien pro Diagramm, Lücken, Strichmuster und gefüllte Flächen.
source: d03d6516d55f
---

`createLinePlot` zeichnet Linien über einer gemeinsamen X-Achse. Spalten, Gesten, Befehle und
Ereignisse sind dieselben wie beim [Streudiagramm](/guides/scatter/). Du kannst also zwischen beiden
wechseln oder beide zeigen.

::example{name="lines"}

## Mehrere Linien

Jeder Eintrag in `spec.plots` ist ein Teildiagramm, und alle teilen sich die X-Achse. Linien entstehen
auf eine von zwei Arten aus deinen Daten.

**Eine Spalte pro Linie.** Nenne die Spalten in `lines`, wie im Beispiel oben. Ein Teildiagramm mit
einer einzigen Linie kann stattdessen `yKey` angeben.

**Eine Zeile pro Wert**, so wie Datenbanken oft antworten. Setz `columns.series` auf eine Zahl pro
Zeile. Jede Zahl wird eine Linie, und `spec.series` benennt sie:

::code{name="series"}

Die Reihenfolge der Zeilen ist egal. Zeilen, die nach X sortiert sind, auch innerhalb jeder Reihe,
starten schneller.

**Live-Signale.** Kommen laufend Zeilen dazu oder zeigst du ein
[wanderndes Zeitfenster](/guides/streaming/#ein-wanderndes-zeitfenster-zeigen), nimm `createLineStreamingPlot` und
verschieb die Ansicht. Ersetzt du mit `update` alle Zeilen, werden jedes Mal alle neu hochgeladen.

## Mehrere Y-Achsen

Die blaue Linie zeigt links die Leistung in kW, die gestrichelte rechts die
Windgeschwindigkeit in m/s. Um 14 Uhr steht das Windrad still, obwohl der Wind
weiterweht. Zieh mit der rechten Maustaste einen Rahmen um den Einbruch.
Auf dem Touchscreen hältst du den Finger kurz gedrückt und ziehst dann. Unter
dem Diagramm siehst du, wie viele Messwerte du je Achse ausgewählt hast.

::example{name="line-axes"}

Ohne `yAxes` bleibt es bei der gewohnten Skala. Jede benannte Achse hat einen
eigenen Wertebereich, eigene Teilstriche und einen Titel. Gib ihr eine im
Teildiagramm eindeutige `id`. Standardmäßig steht die erste Achse links und
die weiteren rechts. Du kannst für beliebig viele Achsen `side` auf `'left'`
oder `'right'` setzen. Auf jeder Seite steht die erste Achse der Liste direkt
am Diagramm. Mit `plot.update({ spec })` kannst du eine Achse verschieben.

Die erste Achse ist die Hauptachse und bestimmt die horizontalen Gitterlinien.
Mit `primaryYAxisId` behältst du die Hauptachse bei, wenn du die Reihenfolge
änderst. Für eine Linie gilt zuerst ihre `yAxisId`, dann die aus `spec.series`,
sofern das Teildiagramm diese Achse hat, sonst die Hauptachse. Für eigene
Beschriftungen erhält `formatTick` die `yAxisId`.

Beim Verschieben und Zoomen in Y-Richtung ändern sich alle Skalen des
Teildiagramms im gleichen Verhältnis. Der Bereich der Hauptachse bleibt in
`viewport.yByPlot`. Die weiteren Bereiche findest du in `viewport.yByAxis`,
erst nach Teildiagramm und dann nach Achse. Ältere Ansichten funktionieren
weiter. Fehlende Bereiche behalten ihre aktuellen Werte oder starten mit dem
Datenbereich. Mit `createDefaultLineViewport(calculateLineDomain(columns, spec))`
passt du alle Achsen automatisch an ihre Daten an. So änderst du im Beispiel
nur die Windskala.

::code{name="wind-range"}

**Auswahl und Hover.** Ein Rahmen oder Lasso erfasst die eingeschlossenen
Punkte aller Achsen. In `selectionchange.sourceIndices` steht jede Quellzeile
einmal. In `sourceIndicesByYAxis` kann dieselbe Zeile unter mehreren Achsen-IDs
stehen. Das Diagramm hebt die ganze Zeile hervor. Erweiterst du die Auswahl in
einem anderen Teildiagramm, landen Treffer auf Achsen mit derselben ID in der
gleichen Liste. Jeder Filter enthält die IDs von Teildiagramm und Achse sowie die
Form in den Einheiten dieser Achse. Ziehst du ein Lasso über den Rand des
Teildiagramms, bleibt der ursprüngliche Umriss in `points` erhalten. `ranges`
begrenzt die Suche auf den sichtbaren Teil. Wende beides an, wenn du den
Filter erneut ausführst. Beim Ziehen findest du die umgerechneten Formen
in `range.yAxes` der Brush-Ereignisse. Auch die Hover-Werte und `getLines()`
enthalten die `yAxisId`.

Die Auswahlbefehle verwenden die Koordinaten der Hauptachse. Mit `yAxisId`
wählst du nur auf einer Achse in deren Einheiten aus, hier Windgeschwindigkeiten
von 13 bis 16 m/s.

::code{name="wind-selection"}

### Titel der Y-Achsen gestalten

Den Titel legst du mit `label` am jeweiligen Eintrag in `yAxes` fest. Standardmäßig
liest du die Titel links von unten nach oben und rechts von oben nach unten.

Mit `data-side` wählst du im CSS deiner App die Titel rechts aus und drehst sie
so, dass du beide Seiten von unten nach oben liest. Mit `data-y-axis-id` hebst
du den Titel der Achse `wind` hervor, auch wenn du sie nach links verschiebst.

::code{name="y-axis-titles"}

Sollen die Regeln nur für ein Diagramm gelten, gib `createDefaultLineAxes` die
Option `className: 'wind-chart'`. Beginne dann beide Selektoren mit
`.wind-chart .line-plot-overlay-y-title`.

## Farben, Breiten und Strichmuster

| Einstellung | Pro Linie (`lines`, `series`) | Pro Zeile (`columns`) | Für alle |
| --- | --- | --- | --- |
| Farbe | `color: [r, g, b, a]` von 0 bis 255 | `color` | `theme.lineColors` |
| Deckkraft | `opacity` | `opacity` | `opacityScale` |
| Breite in CSS-Pixeln | `width`, standardmäßig 1,5 | `width` | `lineWidthScale` |
| Strichmuster | `dash`: `'solid'`, `'dashed'`, `'dotted'`, `'dash-dot'` | | |

Eine Zeile bestimmt das Aussehen der Linie von ihr bis zur nächsten Zeile und geht der Linie vor.
Linien ohne Farbe nehmen die nächste aus `theme.lineColors`. Auf dunklem Hintergrund übergibst du
`DEFAULT_LINE_COLORS_DARK`.

Eine Linie, die alle paar Pixel auf und ab springt, wird durchgezogen gezeichnet. Ihr Strichmuster
kommt beim Hineinzoomen zurück.

Für Farben nach einer Regel nimmst du eine [Datenansicht](/guides/filter-and-style/). So wird die Linie
rot, wo die Last hoch ist:

::code{name="style"}

## Flächen

::code{name="area"}

Das füllt den Raum zwischen jeder Linie und der Grundlinie. Die ist ein Wert, `'bottom'` oder
`'top'`. Damit sie im Bild bleibt, gib sie beim Berechnen des Bereichs mit:
`calculateLineDomain(columns, spec, { areaBaseline: 0 })`. Flächen überlappen sich. Sie werden nicht
gestapelt.

## Lücken

Eine Zeile mit `NaN` unterbricht ihre Linie, ebenso eine Zeile, die ein Filter ausblendet. Die Lücke
zeigt, dass etwas fehlt, statt Werte anzudeuten, die niemand gemessen hat. Eine einzelne Zeile
zwischen zwei Lücken wird zu einem Punkt. `connectGaps: true` zieht die Linie hindurch.

Eine Pause ganz ohne Zeilen ist keine Lücke, denn das Diagramm weiß nicht, wie oft du misst. Füge eine
Zeile mit `NaN` ein, um sie zu zeigen.

## Hover zeigt jede Linie

`hoverchange` meldet in `line` die Linie unter dem Zeiger, und in `values` den Wert jeder Linie an
dieser Stelle. Genau das braucht ein Tooltip für eine Zeitreihe:

::code{name="hover"}

Das Diagramm markiert die Werte und zeichnet eine senkrechte Hilfslinie. `theme.hoverGuideColor`
ändert ihre Farbe. Solange eine große Tabelle, die nicht nach X sortiert ist, noch geordnet wird, wartet der
Zeiger mit seiner Antwort darauf. Befehle wie `hoverAtPoint` antworten sofort.

## Legende

Die Legende zeichnet deine App. `getLines` liefert Namen und Aussehen jeder Linie:

::code{name="legend"}

Um eine Linie auszublenden, übergib eine `spec` ohne sie. Gib den anderen eine `color`, damit sie ihre
behalten.

## Linienbreite mit dem Mausrad

Das Mausrad fragt standardmäßig nach einer anderen Linienbreite, und deine App entscheidet:

::code{name="width"}

## Warum Spitzen sichtbar bleiben

Eine Linie kann nur so fein sein wie der Bildschirm. Wo sich viele Zeilen eine Pixelspalte teilen,
zeichnet das Diagramm die erste, die kleinste, die größte und die letzte davon. Das sind Zeilen aus
deinen Daten, keine Durchschnitte. Jede Spitze bleibt also sichtbar, und Hover findet sie. Die Idee
stammt aus
[M4: A Visualization-Oriented Time Series Data Aggregation](https://doi.org/10.14778/2732951.2732953)
von Jugel, Jerzak, Hackenbroich und Markl (2014). Die Umsetzung ist unsere eigene.

Bei vielen Linien zeichnet das Diagramm die vordersten zuerst und lässt weg, was sie verdecken. Braucht
ein Bild mehr als etwa 750.000 Punkte, teilen sich bei den Linien weiter hinten benachbarte Pixel
vier Punkte. Die Spitzen bleiben. Während sich die Ansicht bewegt, verschiebt die Grafikkarte ein Bild,
das etwas größer als das Fenster ist, und das Diagramm bereitet daneben das nächste vor.
