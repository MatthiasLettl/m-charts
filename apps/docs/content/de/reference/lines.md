---
title: Linien und Flächen
description: Jede Option, jeder Befehl und jedes Ereignis eines Liniendiagramms.
source: 5b35fa2a6456
---

Wie du sie nutzt, beschreibt [Linien und Flächen](/guides/lines/).

## Optionen

::api{name="LinePlotOptions"}

## Spec

::api{name="LinePlotSpec"}

Ein Teildiagramm in `plots`:

::api{name="LineSubplotSpec"}

Eine optionale Skala in `yAxes` hat die folgenden Felder.

::api{name="LineYAxisSpec"}

Eine Linie in `lines`:

::api{name="LineSpec"}

Jeder Eintrag in `spec.series` beschreibt eine Datenreihe.

::api{name="LineSeriesSpec"}

## Sichtbarer Bereich

::api{name="LineViewport"}

## Spalten

::api{name="LineColumns"}

## Befehle

::api{name="LinePlotCommands"}

## Ereignisse

::api{name="LineEngineEvents"}

Der Inhalt von `hoverchange`:

::api{name="LineHoverEvent"}

Jeder Eintrag in `values` enthält die ursprünglichen Koordinaten und die Position im Diagramm.

::api{name="LineHoverValue"}

Der Inhalt von `selectionchange` ist der eines [Streudiagramms](/reference/scatter/#ereignisse).
Bei [benannten Y-Achsen](/guides/lines/#mehrere-y-achsen) gruppiert
`sourceIndicesByYAxis` die Treffer nach Achse. Jeder Filter enthält die zugehörige `yAxisId`.

## Theme

::api{name="LineTheme"}

## Gesten und Achsen

`createDefaultLineBindings` und `createDefaultLineAxes` nehmen die Optionen eines Streudiagramms, siehe dort
[Gesten](/reference/scatter/#gesten) und [Achsen](/reference/scatter/#achsen). Die Klassennamen beginnen
mit `line-plot-overlay` statt `scatter-fast-overlay`.

Bei jeder benannten Y-Achse tragen der Titel (`.line-plot-overlay-y-title`), die
Achsenlinie und die Gruppe der Teilstriche die Attribute `data-side` (`left` oder
`right`) und `data-y-axis-id` (die `id` in `yAxes`). Damit kannst du
[Titel nach Seite oder Achse gestalten](/guides/lines/#titel-der-y-achsen-gestalten).
Die Werte an der Windachse erreichst du mit `[data-y-axis-id="wind"] .line-plot-overlay-y-label`.

## Helfer

| Funktion | Ergebnis |
| --- | --- |
| `calculateLineDomain(columns, spec)` | Kleinste und größte Werte, für `dataDomain` |
| `createDefaultLineViewport(domain)` | Ein sichtbarer Bereich mit etwas Rand |
| `createLineClientDataView(options)` | Eine [Datenansicht](/reference/client-data-view/) |
| `DEFAULT_LINE_COLORS`, `DEFAULT_LINE_COLORS_DARK` | Farben für helle und dunkle Seiten |
