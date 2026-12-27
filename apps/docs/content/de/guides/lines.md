---
title: Linien und Flächen
description: Zeichne Zeitreihen mit Millionen Zeilen, mehrere Linien pro Diagramm, Lücken, Strichmuster und gefüllte Flächen.
source: f919fad8dee0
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
