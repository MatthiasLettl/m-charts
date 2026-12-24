---
title: Karten
description: Jede Option, jeder Befehl und jedes Ereignis einer Karte.
source: c6b7baa31de4
---

Wie du sie nutzt, beschreibt [Karten](/guides/maps/).

## Optionen

::api{name="MapPlotOptions"}

## Spec

::api{name="MapPlotSpec"}

Eine Ebene in `layers`. Welche Felder gelten, hängt von ihrem `type` ab:

::api{name="MapLayerSpec"}

## Spalten

::api{name="MapColumns"}

## Ansicht

::api{name="MapViewport"}

## Pins

::api{name="MapMarker"}

## Befehle

::api{name="MapPlotCommands"}

## Ereignisse

::api{name="MapEngineEvents"}

Der Inhalt von `selectionchange`:

::api{name="MapSelectionEvent"}

Der Inhalt von `hoverchange`:

::api{name="MapHoverEvent"}

## Theme

::api{name="MapTheme"}

## Gesten

Optionen von `createDefaultMapBindings`:

::api{name="DefaultMapBindingsOptions"}

## Einblendungen

Optionen von `createDefaultMapOverlays`, das Rahmen, Entfernungen und Pins zeichnet:

::api{name="DefaultMapOverlaysOptions"}

Alle seine Klassennamen beginnen mit `map-plot-`.
