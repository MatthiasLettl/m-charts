---
title: Streudiagramme
description: Jede Option, jeder Befehl und jedes Ereignis eines Streudiagramms.
source: da2d139ace3f
---

Wie du sie nutzt, beschreibt [Streudiagramme](/guides/scatter/).

## Optionen

::api{name="ScatterPlotOptions"}

## Spec

::api{name="ScatterPlotSpec"}

Ein Teildiagramm in `plots`:

::api{name="FastScatterSubplotSpec"}

## Spalten

::api{name="FastScatterPointColumns"}

## Sichtbarer Bereich

::api{name="ScatterViewport"}

## Befehle

::api{name="ScatterPlotCommands"}

## Ereignisse

::api{name="ScatterEngineEvents"}

Der Inhalt von `selectionchange`:

::api{name="FastScatterSelectionEvent"}

Der Inhalt von `hoverchange`:

::api{name="FastScatterHoverEvent"}

## Theme

::api{name="FastScatterTheme"}

## Gesten

Optionen von `createDefaultScatterBindings`. Die Gesten selbst stehen unter
[Gesten](/reference/gestures/).

::api{name="DefaultScatterBindingsOptions"}

## Achsen

Optionen von `createDefaultScatterAxes`:

::api{name="DefaultScatterAxesOptions"}

| Klassenname | Element |
| --- | --- |
| `scatter-fast-overlay` | Das `<svg>` mit allem |
| `scatter-fast-overlay-plot-frame` | Rahmen eines Teildiagramms |
| `scatter-fast-overlay-grid-line` | Gitterlinien |
| `scatter-fast-overlay-axis-line`, `scatter-fast-overlay-axis-tick` | Achse und ihre Striche |
| `scatter-fast-overlay-x-label`, `scatter-fast-overlay-y-label` | Werte an den Strichen |
| `scatter-fast-overlay-x-title`, `scatter-fast-overlay-y-title` | Titel |

## Senkrechte Linien

Linien für `setReferenceLines`:

::api{name="FastScatterReferenceLine"}

## Helfer

| Funktion | Ergebnis |
| --- | --- |
| `calculateScatterDomain(columns, spec)` | Kleinste und größte Werte, für `dataDomain` |
| `createDefaultScatterViewport(domain)` | Ein sichtbarer Bereich mit etwas Rand |
| `encodeScatterSchemaRows(rows, schema)` | [Spalten und Spec](/guides/axes-and-overlays/#kategorien-und-zeiten) aus Objekten |
| `createScatterClientDataView(options)` | Eine [Datenansicht](/reference/client-data-view/) |
