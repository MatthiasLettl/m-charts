---
title: Dein erstes Diagramm
description: Installiere die Bibliothek und zeichne eine Million Punkte, die du zoomen, auswählen und untersuchen kannst.
source: ec4274c44391
---

Am Ende dieser Seite hast du ein Streudiagramm mit einer Million Punkten in deinem eigenen
Projekt. Das dauert etwa zehn Minuten.

::example{name="first-chart"}

Probier es aus: Zieh, um in einen Bereich zu zoomen. Halte die Umschalttaste und bewege die Maus,
um einen Punkt zu untersuchen. Zieh mit der rechten Taste, um auszuwählen. Auf dem Handy zoomst du
mit zwei Fingern und tippst für die Werte.

## 1. Installieren

Du brauchst ein Projekt mit einem Bundler, zum Beispiel ein neues Projekt mit
[Vite](https://vite.dev). Ein Framework ist nicht nötig.

::code{name="install"}

## 2. Platz für das Diagramm schaffen

Ein Diagramm füllt sein Element aus. Deshalb braucht das Element eine Höhe.

::code{name="host"}

## 3. Die Daten vorbereiten

Ein Diagramm nimmt Spalten, keine Liste von Objekten. Jede Spalte ist ein typisiertes Array mit
einer Zahl pro Zeile. Darum passen eine Million Zeilen in wenige Megabyte, und die Grafikkarte kann
sie direkt lesen.

::code{name="columns"}

Die Schlüssel in `y` sind deine eigenen Namen. Die `spec` sagt, welche davon gezeichnet werden und
wie die Achsen heißen:

::code{name="spec"}

## 4. Zeichnen

Ein Diagramm entsteht asynchron, weil der Browser zuerst die Grafikkarte freigeben muss. Nimm den
Code unter dem Diagramm oben auf dieser Seite. Drei Teile davon sind wichtig:

- `calculateScatterDomain` findet den kleinsten und den größten Wert, und
  `createDefaultScatterViewport` macht daraus einen sichtbaren Bereich.
- `createDefaultScatterBindings` ergänzt die Gesten für Maus, Finger und Tastatur. Ohne sie
  zeichnet das Diagramm nur.
- `createDefaultScatterAxes` zeichnet die Achsen. Lass es weg, wenn du deine eigenen zeichnest.

## 5. Auf eine Auswahl reagieren

Alles, was im Diagramm passiert, ist ein Ereignis. Dieses sagt dir, welche Zeilen jemand ausgewählt
hat:

::code{name="selection"}

`sourceIndices` sind die Zeilennummern in deinen Spalten. Du entscheidest, was damit passiert:
Details zeigen, einen Export starten oder deinen Server fragen.

## 6. Aufräumen

Ruf `plot.dispose()` auf, bevor du das Element entfernst. Das gibt den Speicher auf der Grafikkarte
frei.

## Wie es weitergeht

- [Verknüpfe mehrere Diagramme](/tutorials/linked-charts/), sodass eine Auswahl in einem die anderen
  filtert.
- [Gestalte einzelne Punkte](/guides/scatter/#farbe-größe-und-form) nach ihrem Wert.
- Nutze die Bibliothek in [React, Vue oder Svelte](/guides/frameworks/).
