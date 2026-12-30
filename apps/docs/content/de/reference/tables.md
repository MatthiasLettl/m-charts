---
title: Tabellen
description: Jede Option, jeder Befehl und jedes Ereignis einer Tabelle.
source: f2a92baa904b
---

Wie du sie nutzt, beschreibt [Tabellen](/guides/tables/).

## Optionen

::api{name="TablePlotOptions"}

## Spec

::api{name="TablePlotSpec"}

Eine Spalte in `columns`:

::api{name="TableColumnSpec"}

## Spalten

Die Daten:

::api{name="TableColumns"}

## Sichtbarer Bereich

::api{name="TableViewport"}

## Befehle

::api{name="TablePlotCommands"}

### Zellauswahl und Fokus

`selectCells` nimmt dieselben Zeilen wie `selectRows`, dazu Spalten-IDs und auf Wunsch die Art der Auswahl.

::type{name="TableRowRequest"}

::type{name="TableCellRequest"}

`setFocusedCell` nimmt diese Adresse oder `null`.

::api{name="TableCellAddress"}

`selectedCellRanges` enthält eine Liste dieser Blöcke.

::api{name="TableCellRange"}

### Kopieren

`getSelectionText` und `copySelection` haben dieselben Optionen.

::api{name="TableTextOptions"}

## Ereignisse

::api{name="TableEngineEvents"}

Der Inhalt von `selectionchange`:

::api{name="TableSelectionEvent"}

`cellselectionchange` meldet Zellblöcke unabhängig von der Zeilenauswahl.

::api{name="TableCellSelectionEvent"}

`copy` meldet, wie das Kopieren in die Zwischenablage ausgegangen ist.

::api{name="TableCopyEvent"}

Der Inhalt von `hoverchange`:

::api{name="TableHoverEvent"}

Der Inhalt von `sortchange`:

::api{name="TableSortChangeEvent"}

## Theme

::api{name="TableTheme"}

## Gesten

Optionen von `createDefaultTableBindings`:

::api{name="DefaultTableBindingsOptions"}

Lege in `gestures` die Aktion `{ action: 'select', range: true }` auf eine Taste,
um vom Zeilenanker bis einschließlich der fokussierten Zeile auszuwählen.
Siehe [Tabellengesten](/reference/gestures/#tabellen).
