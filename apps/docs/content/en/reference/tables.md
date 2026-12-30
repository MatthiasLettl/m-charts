---
title: Tables
description: Every option, command and event of a table.
---

How to use them is described in [Tables](/guides/tables/).

## Options

::api{name="TablePlotOptions"}

## Spec

::api{name="TablePlotSpec"}

A column in `columns`:

::api{name="TableColumnSpec"}

## Columns

The data:

::api{name="TableColumns"}

## Viewport

::api{name="TableViewport"}

## Commands

::api{name="TablePlotCommands"}

### Cell selection and focus

`selectCells` takes the same row request as `selectRows`, plus column IDs and an optional selection kind.

::type{name="TableRowRequest"}

::type{name="TableCellRequest"}

`setFocusedCell` accepts this address or `null`.

::api{name="TableCellAddress"}

`selectedCellRanges` holds a list of these blocks.

::api{name="TableCellRange"}

### Copy

`getSelectionText` and `copySelection` share these options.

::api{name="TableTextOptions"}

## Events

::api{name="TableEngineEvents"}

The payload of `selectionchange`:

::api{name="TableSelectionEvent"}

`cellselectionchange` reports cell blocks independently of rows.

::api{name="TableCellSelectionEvent"}

`copy` reports the result of a clipboard request.

::api{name="TableCopyEvent"}

The payload of `hoverchange`:

::api{name="TableHoverEvent"}

The payload of `sortchange`:

::api{name="TableSortChangeEvent"}

## Theme

::api{name="TableTheme"}

## Gestures

Options of `createDefaultTableBindings`:

::api{name="DefaultTableBindingsOptions"}

In `gestures`, bind `{ action: 'select', range: true }` to a key to select
from the row anchor through the focused row. See [table gestures](/reference/gestures/#tables).
