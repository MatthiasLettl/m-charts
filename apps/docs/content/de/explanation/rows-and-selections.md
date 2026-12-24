---
title: Zeilen und Auswahl
description: Wie Zeilen über Filter und neue Daten hinweg dieselben bleiben, und was dir ein Auswahl-Ereignis sagt.
source: 9e83245a1cca
---

## Die Zeilennummer

Alles in der Bibliothek bezieht sich auf Zeilen über ihre Nummer, also die Position in deinen
Spalten. Ereignisse nennen sie `sourceIndex`, und Listen davon `sourceIndices`. Sie bleibt gleich,
wenn jemand zoomt, sortiert oder filtert. So kannst du alles in deinen eigenen Daten nachschlagen:

::code{name="lookup"}

Setzen deine Spalten `sourceIndex`, weil sie nur einen Teil der Zeilen oder eine andere Reihenfolge
enthalten, kommt die Nummer von dort. Schlage sie dann in den vollständigen Daten nach, nicht in
diesen Spalten.

Ändern sich die Daten, können die Nummern andere Zeilen meinen. Übersetze sie dann über deine IDs,
oder heb die Auswahl auf.

`sourceIndices` ist ein `Uint32Array`, denn eine Auswahl kann Millionen Zeilen haben. Leg Objekte nur
für die an, die du zeigst.

## Auswahl, Filter und Markierung

Drei Dinge sehen ähnlich aus und sind nicht dasselbe:

| | Was passiert | Wer es tut |
| --- | --- | --- |
| **Auswahl** | Zeilen werden hervorgehoben. Die anderen bleiben. | Eine Geste oder ein Befehl |
| **Filter** | Die anderen Zeilen verschwinden. | Eine [Datenansicht](/guides/filter-and-style/) oder eine [Verknüpfung](/guides/linked-plots/) |
| **Markierung** | Einzelne Punkte behalten ihre Beschriftung. | Ein Doppelklick oder `togglePointMarker` |

Eine Auswahl filtert nie von allein. Deine App entscheidet, was sie bedeutet: ein Filter, eine Liste
mit Details, ein Export oder eine Anfrage an deinen Server.

## Eine Auswahl erfasst alle Zeilen

Ein Rechteck oder Lasso wählt jede Zeile darin aus, auch solche, die unter anderen liegen oder in
dieser Zoomstufe gar nicht gezeichnet werden. Die Zahl in `selectedCount` ist also genau.
Bei Histogrammen heißt sie `selectedSourceCount`.

Bei vielen Zeilen kommt es auf drei Einzelheiten an:

- **Histogramme** melden bei einer großen Auswahl `sourceIndicesStatus: 'pending'` und sammeln die
  Zeilen, [wenn du fragst](/guides/histograms/#auswahl).
- **`selectRectangleAsync` und `selectLassoAsync`** suchen, ohne die Seite anzuhalten. Mit
  `asyncSelection: true` nutzen die Standardgesten sie.
- **Parallele Koordinaten** antworten manchmal einen Moment später. Höre auf `selectionchange`,
  statt direkt nach einem Befehl den Zustand zu lesen.

## Bedingungen statt Zeilen

Neben den Zeilen beschreibt `filters` dieselbe Auswahl als Bereiche und Formen auf den Achsen. Das
schickst du an einen Server, der mehr Zeilen hat als der Browser:

::code{name="conditions"}

Tragen deine Spalten in den Feldern `source` von Spalten und Achsen die Namen ihrer Quelle, stehen
sie auch in den Bedingungen. Tabellen haben keine `filters`, denn ihre Auswahl ist eine Liste von Zeilen.

## Zeilen aus mehreren Tabellen

Zeigt ein Diagramm Zeilen aus mehreren Tabellen, gib ihm `tableBySourceIndex`, oder
`recordIdentityBySourceIndex` mit einer Tabelle und einem Schlüssel pro Zeile. Bei Streudiagrammen,
Linien und Karten enthält `point.record` von `hoverchange` dann beides. Bei einer Auswahl schlägst du
ihre `sourceIndices` in denselben Listen nach.

## Dein Zustand gewinnt

Die Option `selectedSourceIndices` setzt eine Auswahl von außen. `update` ändert das Diagramm still,
ein Befehl meldet ein Ereignis. So dreht sich Zustand, den du zurückgibst, nicht im Kreis:

::code{name="silent"}

Parallele Koordinaten sind die Ausnahme. Dort meldet `update` mit `selectedSourceIndices`,
`brushIntervals`, `axisViewports` oder neuen `buffers` die Ereignisse mit `source: 'command'`. Gehört
die Auswahl deiner App und übergibst du sie mit `update`, ignorier das Ereignis, das darauf antwortet.
