---
title: Tempo
description: Was ein Diagramm schnell oder langsam macht, wie viele Zeilen realistisch sind, und wie du die Ursache findest, wenn es ruckelt.
source: 630238f0297a
---

Mit den Standards sind 5 Millionen Zeilen selbst auf einem Bürolaptop von 2016 flüssig, und 25 Millionen
auf jedem guten Rechner. Diese Seite ist für die Fälle, in denen das nicht reicht.

## Wie viele Zeilen

| | Realistisch |
| --- | --- |
| Handys | 1 Million |
| Bürolaptops ohne eigene Grafikkarte | 5 Millionen |
| Aktuelle Laptops und Desktop-Rechner | 25 Millionen, mit genug Arbeitsspeicher bis 100 Millionen |
| Starke Rechner mit WebGPU | [Bis zu einer Milliarde](#hunderte-millionen-zeilen) |

Zwei Zahlen entscheiden. **Speicher:** Jede Zeile braucht 4 Byte pro `Float32`-Spalte in deiner Seite und
etwa noch einmal so viel auf der Grafikkarte. Kleinere Typen brauchen weniger, und Farben und Größen aus
[Regeln](/guides/filter-and-style/) in der Seite fast nichts. **Pixel:** Ein großes Fenster auf einem hochauflösenden
Bildschirm kostet mehr als zusätzliche Zeilen. Gemessene Zahlen stehen in den
[Messungen](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), und der
[Gerätetest](https://m-charts.matthiaslettl.com/lab) der Demo findet die Grenze deines eigenen Rechners.

## Wird die Grafikkarte überhaupt genutzt?

Das ist der häufigste Grund für langsame Diagramme auf sonst guten Rechnern: Entfernte Desktops, virtuelle
Maschinen und manche Firmenlaptops zeichnen mit dem Prozessor.

::code{name="software"}

Auch dort funktionieren die Diagramme, bis etwa eine Million Zeilen. Während sich die Ansicht bewegt,
verschieben Linien und Karten ihr letztes Bild, und das genaue folgt einen Moment später.

In Chrome und Edge zeigt `chrome://gpu` dasselbe. Oft ist die Einstellung „Grafikbeschleunigung verwenden,
falls verfügbar“ aus.

## Einmal anlegen, dann aktualisieren

- Behalte das Diagramm und ruf `plot.update(…)` auf. Ein neues Diagramm lädt alles noch einmal hoch.
- Übergib nur dann ein neues `columns`-Objekt, wenn sich Werte geändert haben. Für Aussehen und Filter
  nimmst du eine [Datenansicht](/guides/filter-and-style/).
- Bei Live-Daten [fügst du die neuen Zeilen hinzu](/guides/streaming/), statt alle zu ersetzen, auch für ein
  [wanderndes Zeitfenster](/guides/streaming/#ein-wanderndes-zeitfenster-zeigen).
- Kommt ein Diagramm bald wieder, blende es mit CSS aus, statt es zu entfernen.

## Die Daten vorbereiten

- **Sortiere nach X.** Linien starten dann schneller, und Streudiagramme finden den Punkt unter dem Zeiger
  sofort.
- **Nimm den kleinsten Typ, der reicht:** `Float32Array`, wo sieben Stellen genügen, und `Uint8Array`,
  `Uint16Array` oder `Int16Array` für kleine ganze Zahlen. Sie brauchen weniger Speicher, mit WebGPU auch
  auf der Grafikkarte, und Filter und Zählungen lesen sie schneller. Ein Browser gibt einem Array höchstens
  2 bis 4 GB. Für eine Milliarde Zeilen brauchst du deshalb Spalten mit einem oder zwei Bytes.
- **Übergib, was du weißt.** `dataDomain` bei Streudiagrammen und Linien und `domain` für die Balken einer
  Tabelle sparen einen Durchlauf über alle Zeilen. Mit `domain` warten die ersten Balken eines Histogramms
  nicht darauf.
- **Bereite sie in einem Worker vor,** damit die Seite beim Laden bedienbar bleibt. Mehr dazu unter
  [Große Dateien](/guides/loading-data/#große-dateien).

## Alle Prozessorkerne nutzen

Filter, Auswahl, Farben und Sortieren gehen durch alle Zeilen. Ab einer Million Zeilen verteilen die
Diagramme diese Arbeit auf alle Prozessorkerne, wenn die Spalten in einem Speicher liegen, den jeder Kern
lesen kann:

::code{name="cores"}

Auf einem Apple M4 Pro braucht ein Filter über eine Spalte mit 25 Millionen Zeilen dann 1 Millisekunde
statt 6. Ohne gemeinsamen Speicher funktioniert alles genauso, auf einem Kern.

Browser erlauben das nur auf Seiten, die
[von anderen Quellen getrennt](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated)
sind. Dein Server schickt dafür zwei Kopfzeilen:

::code{name="headers"}

Sie halten auch Bilder, Frames und Skripte anderer Seiten fern, die dem nicht zustimmen. Probier deine Seite
danach also aus. Fehlt dann etwas, das du brauchst, nehmen Browser wie Chrome und Edge stattdessen eine andere Kopfzeile, auf
Computern ab [Version 137](https://chromestatus.com/feature/5141940204208128) und auf Android ab 146. Sie
[isoliert nur die Seite selbst](https://github.com/WICG/document-isolation-policy#document-isolation-policy-in-a-nutshell). Fenster und
Frames anderer Seiten funktionieren weiter, und deren Bilder laden ohne Cookies. Andere Browser übergehen sie und nutzen einen Kern:

::code{name="isolation"}

Setzt deine Seite eine Content Security Policy, braucht diese `blob:` in
[`worker-src`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/worker-src).

## Hunderte Millionen Zeilen

Eine Milliarde Zeilen schafft jedes Diagramm außer der Karte, die bei etwa 200 Millionen endet. Auf einem Apple
M4 Pro ist ein Streudiagramm mit einer Milliarde Punkten, gefärbt nach einem Wert, in Chrome nach etwa 0,6 Sekunden
da. Einen neuen Filter zeigt es dann nach etwa 0,1 Sekunden. Dafür braucht es ein paar Dinge:

- **Spalten mit einem oder zwei Bytes** in gemeinsamem Speicher. Zwei `Uint16Array` für den Ort und ein `Uint8Array`
  für die Farbe sind bei einer Milliarde Zeilen 5 GB.
- **Einfache Styles im Streudiagramm**, etwa eine Farbe nach einem Wert. Mehrere Regeln für dieselben Zeilen oder
  Größen und Formen aus Formeln brauchen bis zu 8 Byte mehr pro Punkt auf der Grafikkarte. Auch die Werte, die sie
  lesen, bleiben dort, zusammen höchstens 1 GB und nur, wenn Platz ist. So geht die nächste Änderung schnell. In
  Parallelkoordinaten brauchen gemischte Farben 4 Byte. Linien und Histogramme brauchen dafür keinen Speicher pro Zeile.
- **WebGPU** und eine Grafikkarte, auf der dieselben Spalten noch einmal Platz haben. WebGL2 braucht 4 Byte pro Wert.
- **Keine Liste aller Zeilen.** Lies bei einer großen Auswahl nicht `sourceIndices`, denn das kostet 4 Byte pro Zeile.
  Die Zahl steht in `selectedCount`, und die Maske einer [Verknüpfung](/guides/linked-plots/) braucht ein Bit pro Zeile.

## Speicher

Am meisten braucht Text. Eine Million IDs sind etwa 50 MB, eine Million Zahlen 4 MB. Bei vielen Millionen
Zeilen lässt du die IDs erst beim Lesen entstehen:

::code{name="ids"}

Tabellen brauchen gar keine `ids`. Für mehrere Diagramme mit WebGPU und denselben Zeilen teilst du den
Grafikspeicher über [ein Gerät](/guides/linked-plots/#eine-grafikkarte-gemeinsam-nutzen).

Eine Karte belegt auf der Grafikkarte 16 Byte für jeden Punkt, den sie gezeichnet hat, egal welche Typen die
Spalten haben, und in deiner Seite 12 Byte je Zeile für deren Reihenfolge.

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
