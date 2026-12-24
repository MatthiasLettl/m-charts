---
title: Farben und dunkler Modus
description: Bestimme die Farben eines Diagramms, folge dem hellen oder dunklen Modus der Seite, und ändere beides ohne ein neues Diagramm.
source: abb9638067d4
---

Achsen und Tabellen übernehmen die Textfarbe deiner Seite von allein. Das Canvas kennt dein CSS nicht.
Seine Farben kommen deshalb aus `theme`. Das hier folgt dem
[Modus des Systems](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-color-scheme):

::code{name="dark"}

Übergib für jeden Modus ein Theme. Ein neues Theme ersetzt das alte ganz, und `undefined` ändert nichts.
Optionale Felder, die du weglässt, behalten ihren Standard.

:::caution[Zwei Wertebereiche]
Die Farben der Daten in Streudiagrammen, Liniendiagrammen und Karten gehen von 0 bis 255. Alle anderen
gehen von 0 bis 1: Hintergründe, Auswahl, die Balken von Histogrammen und die Linien paralleler
Koordinaten. Die Tabellen der Referenz sagen, was gilt.
:::

Ein Hintergrund mit 0 als letztem Wert lässt deine Seite durchscheinen.

## Welche Farben jedes Diagramm hat

| Diagramm | Theme | Fertig für dunkle Seiten |
| --- | --- | --- |
| Streudiagramm | [Theme](/reference/scatter/#theme) | |
| Linien | [Theme](/reference/lines/#theme) | `DEFAULT_LINE_COLORS_DARK` |
| Karte | [Theme](/reference/maps/#theme) | `DEFAULT_MAP_COLORS_DARK` |
| Histogramm | [Theme](/reference/histograms/#theme) | |
| Parallele Koordinaten | [Theme](/reference/parallel-coordinates/#theme) | |
| Tabelle | [Theme](/reference/tables/#theme) | Folgt der Seite |

## Farben, die für alle funktionieren

- Die acht Standardfarben für Linien sind so gewählt, dass auch Menschen mit Farbsehschwäche benachbarte
  unterscheiden können. Bei mehr Linien heb lieber einige hervor, statt jeder eine Farbe zu geben.
- Lass Farbe nicht das einzige Zeichen sein. Das verlangen auch die
  [Richtlinien für Barrierefreiheit](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html).
  Streudiagramme haben fünf Formen, Linien haben Strichmuster.
- Die Paletten `mono`, `viridis` und `magma` der Heatmap lassen sich auch in Graustufen gut lesen.
  [Wie viridis und magma entstanden](https://bids.github.io/colormap/), erklärt, warum.

## Farben einzelner Zeilen

Nutz die Spalten für das Aussehen oder [Regeln](/guides/filter-and-style/#aussehen-nach-regeln). Beide
gehen dem Theme vor.
