---
title: Maps
description: Every option, command and event of a map.
---

How to use them is described in [Maps](/guides/maps/).

## Options

::api{name="MapPlotOptions"}

## Spec

::api{name="MapPlotSpec"}

A layer in `layers`. Which fields apply depends on its `type`:

::api{name="MapLayerSpec"}

## Columns

::api{name="MapColumns"}

## Viewport

::api{name="MapViewport"}

## Markers

::api{name="MapMarker"}

## Commands

::api{name="MapPlotCommands"}

## Events

::api{name="MapEngineEvents"}

The payload of `selectionchange`:

::api{name="MapSelectionEvent"}

The payload of `hoverchange`:

::api{name="MapHoverEvent"}

## Theme

::api{name="MapTheme"}

## Gestures

Options of `createDefaultMapBindings`:

::api{name="DefaultMapBindingsOptions"}

## Overlays

Options of `createDefaultMapOverlays`, which draws boxes, distances and pins:

::api{name="DefaultMapOverlaysOptions"}

All of its class names start with `map-plot-`.
