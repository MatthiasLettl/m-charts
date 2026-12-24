---
title: Tempo
description: Was ein Diagramm schnell oder langsam macht, wie viele Zeilen realistisch sind, und wie du die Ursache findest, wenn es ruckelt.
source: 8b4fb124cd04
---

Mit den Standards fühlt sich eine Million Zeilen auf jedem Rechner der letzten Jahre sofort an, und 10 bis
25 Millionen gehen auf einem guten. Diese Seite ist für die Fälle, in denen das nicht reicht.

## Wie viele Zeilen

| | Realistisch |
| --- | --- |
| Handys | 1 Million |
| Bürolaptops ohne Grafikkarte | 1 bis 3 Millionen |
| Aktuelle Laptops und Desktop-Rechner | 10 bis 25 Millionen |

Zwei Zahlen entscheiden. **Speicher:** Jede Zeile braucht 4 Byte pro `Float32`-Spalte in deiner Seite und
etwa noch einmal so viel auf der Grafikkarte. **Pixel:** Ein großes Fenster auf einem hochauflösenden
Bildschirm kostet mehr als zusätzliche Zeilen. Gemessene Zahlen stehen in den
[Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md).

## Wird die Grafikkarte überhaupt genutzt?

Das ist der häufigste Grund für langsame Diagramme auf sonst guten Rechnern: Entfernte Desktops, virtuelle
Maschinen und manche Firmenlaptops zeichnen mit dem Prozessor.

::code{name="software"}

In Chrome und Edge zeigt `chrome://gpu` dasselbe. Oft ist die Einstellung „Grafikbeschleunigung verwenden,
falls verfügbar“ aus.

## Einmal anlegen, dann aktualisieren

- Behalte das Diagramm und ruf `plot.update(…)` auf. Ein neues Diagramm lädt alles noch einmal hoch.
- Übergib nur dann ein neues `columns`-Objekt, wenn sich Werte geändert haben. Für Aussehen und Filter
  nimmst du eine [Datenansicht](/guides/filter-and-style/).
- Kommt ein Diagramm bald wieder, blende es mit CSS aus, statt es zu entfernen.

## Die Daten vorbereiten

- **Sortiere nach X.** Streudiagramme und Linien starten dann schneller.
- **Nimm `Float32Array`**, wo sieben Stellen reichen.
- **Übergib, was du weißt.** `dataDomain` bei Streudiagrammen und Linien und `domain` bei Histogrammen
  sparen je einen Durchlauf über alle Zeilen.
- **Bereite sie in einem Worker vor,** damit die Seite beim Laden bedienbar bleibt. Mehr dazu unter
  [Große Dateien](/guides/loading-data/#große-dateien).

## Speicher

Am meisten braucht Text. Eine Million IDs sind etwa 50 MB, eine Million Zahlen 4 MB. Bei vielen Millionen
Zeilen lässt du die IDs erst beim Lesen entstehen:

::code{name="ids"}

Tabellen brauchen gar keine `ids`. Für mehrere Diagramme mit WebGPU und denselben Zeilen teilst du den
Grafikspeicher über [ein Gerät](/guides/linked-plots/#eine-grafikkarte-gemeinsam-nutzen).

`plot.dispose()` gibt den Speicher der Grafikkarte sofort frei. Ohne das behält ihn ein Browser vielleicht
lange.

## Wenn dein eigener Code bremst

Ruckelt das Bild und ist `software` gleich `false`, liegt der Grund oft in der App:

- **Arbeit in `viewportchange` oder `hoverchange`.** Sie melden sich viele Male pro Sekunde. Überspring
  `phase: 'preview'`, oder warte auf das nächste Bild.
- **Zustand in einem Framework.** Wer bei jedem Hover Zustand setzt, zeichnet die ganze Seite neu.
  Schreib den Tooltip direkt in sein Element.
- **Eine große Auswahl.** `sourceIndices` kann Millionen Zeilen enthalten. Leg Objekte nur für die Zeilen
  an, die du zeigst.

Die Leistungsansicht des Browsers unterscheidet beides. In Chrome sind lange gelbe Blöcke
[JavaScript](https://developer.chrome.com/docs/devtools/performance/reference).

## Einstellungen, die auf langsamen Rechnern helfen

- `visualizationMode: 'heatmap'` oder `overviewMode: 'density'` in Streudiagrammen.
- Weniger Zeilen für Handys. Die Zahl der Prozessorkerne in
  [`navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency)
  und die Breite des Bildschirms sind brauchbare Anhaltspunkte.

Auch `renderer: 'webgl2'` ist einen Versuch wert. Was schneller ist, hängt von Browser und Treiber ab,
siehe [WebGPU und WebGL2](/explanation/renderers/).
