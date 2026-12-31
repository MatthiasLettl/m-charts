---
title: Dokumentation von m-charts
description: m-charts zeichnet Streudiagramme, Linien, Karten, Histogramme, parallele Koordinaten und Tabellen mit Millionen Zeilen im Browser. Hier lernst du, wie es geht.
source: 7015be2455bc
---

::code{name="install"}

::download{}

::example{name="scatter" code="false"}

## Einstieg

- **[Dein erstes Diagramm](/tutorials/first-chart/)** führt dich in zehn Minuten von einem leeren
  Projekt zu einer Million Punkten.
- **[Ein verknüpftes Dashboard](/tutorials/linked-charts/)** verbindet drei Diagramme, sodass eine
  Auswahl in einem die anderen filtert.
- **[Live-Daten](/tutorials/live-data/)** zeichnet Werte, während sie eintreffen.

## Diagramme

| Diagramm | Gut für |
| --- | --- |
| [Streudiagramme](/guides/scatter/) | Zwei Messwerte pro Zeile, Häufungen und Ausreißer |
| [Linien](/guides/lines/) | Werte im Zeitverlauf, eine Reihe oder Tausende |
| [Karten](/guides/maps/) | Orte, Strecken und Flüge |
| [Histogramme und Balken](/guides/histograms/) | Wie sich Werte verteilen |
| [Parallele Koordinaten](/guides/parallel-coordinates/) | Viele Spalten auf einmal |
| [Tabellen](/guides/tables/) | Die Zeilen selbst |

## So findest du dich zurecht

- **Rezepte** beantworten einzelne Fragen: [Daten laden](/guides/loading-data/),
  [filtern](/guides/filter-and-style/), [Gesten ändern](/guides/gestures/),
  [einen Tooltip zeigen](/guides/axes-and-overlays/).
- **Hintergrund** erklärt, [warum es schnell ist](/explanation/how-it-works/) und
  [was in deiner App bleibt](/explanation/versions/).
- **Referenz** listet jede Option, jeden Befehl und jedes Ereignis auf.

## Für deinen Coding-Agenten

Der [Prompt auf der Startseite](https://m-charts.matthiaslettl.com/docs/de/#agent-prompt) ist für einen Agenten,
der in deinem Projekt arbeitet. Das npm-Paket enthält die ganze Doku als `llms.md`, immer in der
Version, die du installiert hast. Ein Agent ohne Zugriff auf dein Projekt, etwa ein Chat, sieht sie
nicht. Lade dafür die [Doku als Datei](https://m-charts.matthiaslettl.com/docs/llms-full.txt) herunter und häng sie dort an.
Prompt und Datei sind auf Englisch.

Jede Seite gibt es auch als reines Markdown. Nimm dafür den Knopf unter dem Titel, oder ersetze den `/`
am Ende ihrer Adresse durch `.md`. Bei dieser Startseite hängst du `index.md` an. [`llms.txt`](https://m-charts.matthiaslettl.com/docs/llms.txt) listet
alle Seiten auf. Auch diese Liste ist auf Englisch.
