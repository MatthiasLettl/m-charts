---
title: Client data view
description: Fields, filters, calculated fields and style rules of a client data view, and the methods to change them.
---

How to use it is described in [Filters, calculated fields and styles](/guides/filter-and-style/).

## Create

The functions `createScatterClientDataView`, `createLineClientDataView`, `createMapClientDataView`,
`createHistogramClientDataView`, `createParallelClientDataView` and `createTableClientDataView` take
`columns`, for parallel coordinates `buffers`, and the options below except `dataset`.
`createClientDataView` takes a dataset that you put together yourself.

::api{name="CreateClientDataViewOptions"}

A field in `fields`:

::api{name="ClientDataField"}

## Methods

::api{name="ClientDataViewInstance"}

## Filters

::api{name="ClientDataFilter"}

::type{name="ClientDataPredicate"}

- `and` without conditions is true, `or` without conditions is false.
- `between` includes both ends, unless `inclusive` is `false`.
- Categories compare exactly: `1` is not `'1'`.
- Times take nanoseconds since 1970 as text or a safe integer.
- `in` without values matches nothing. `notIn` without values matches all that are not missing.

## Calculated fields

::type{name="ClientDataTransformation"}

::type{name="ClientDataExpression"}

A result that does not exist, such as a division by zero, is missing. `concat` treats missing
parts as empty.

## Styles

::api{name="ClientStyleRule"}

::type{name="ClientStyleExpression"}

| Chart | Looks it can draw |
| --- | --- |
| Scatter | `color`, `opacity`, `size`, `shape`, `rotation` |
| Lines | `color`, `opacity`, `size` as the width of the line |
| Map | `color`, `opacity`, `size`, `shape`, `rotation` |
| Histogram, parallel coordinates, table | `color`, `opacity` |

## Which field a chart draws

`clientView` takes the view and, optionally, other names for what the chart draws. They cannot
change later.

| Chart | Names |
| --- | --- |
| Scatter, lines, map | `xField`, `yFieldByKey` |
| Histogram | `fieldByParameter` |
| Parallel coordinates | `fieldByAxis` |
| Table | `fieldByKey` |
