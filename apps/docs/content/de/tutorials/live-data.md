---
title: Live-Daten
description: Zeichne Messwerte, während sie eintreffen, folge den neuesten, und halte an, wenn jemand genauer hinsieht.
source: 7b18de3899c8
---

In dieser Anleitung zeichnest du eine Linie, die pro Sekunde um tausend Werte wächst. Das dauert etwa
zehn Minuten. [Dein erstes Diagramm](/tutorials/first-chart/) solltest du vorher gebaut haben.

::example{name="live" height="480"}

Probier es aus: Zoom in die Linie, während sie wächst. Die Ansicht bleibt, wo du bist, und der Knopf
springt zurück zu den neuesten Werten.

Der Code oben ist vollständig. Das sind seine Schritte:

## 1. Eine Quelle

Das Diagramm nimmt ein *async iterable*. Das ist eine Funktion, die mit `yield` ein Paket nach dem
anderen herausgibt. Hier erfindet ein Timer die Zahlen. In deiner App ist es ein WebSocket, eine
Antwort von `fetch` oder eine Datei, siehe [Pakete senden](/guides/streaming/#pakete-senden).

Ein Paket hat dieselbe Form wie die Spalten eines normalen Diagramms:

::code{name="batch"}

Sammle die Werte kurz, statt jeden einzeln zu senden. Fünf Pakete pro Sekunde sehen flüssig aus und
lassen Zeit für alles andere.

## 2. Das Diagramm

`createLineStreamingPlot` wartet auf das erste Paket und zeigt dann das Diagramm. Der Rest kommt im
Hintergrund. `expectedCount` sagt, wie viel Speicher reserviert werden soll. Eine Schätzung reicht.

## 3. Folgen und anhalten

Mit `viewportPolicy: 'expand'` wächst die Ansicht mit den Daten. Sobald jemand zoomt, bleibt sie
stehen, denn nichts stört mehr als ein Diagramm, das sich beim Lesen wegbewegt. Das Ereignis
`followingchange` meldet es dir, und der Knopf schaltet das Folgen wieder ein.

## 4. Das Ende

::code{name="end"}

Ruf `plot.dispose()` auf, wenn das Diagramm die Seite verlässt. Das beendet auch deine Quelle,
sobald sie ihr nächstes Paket liefert. Eine Quelle, die lange warten kann, etwa ein WebSocket, braucht ein
Signal, um sofort aufzuhören, siehe [Pakete senden](/guides/streaming/#pakete-senden).

## Wie es weitergeht

- [Live-Daten im Detail](/guides/streaming/), mit JSON, Fehlern und allen Optionen.
- [Linien](/guides/lines/) mit mehreren Reihen, Flächen und Lücken.
