import type { ClientDataSet, ClientDataView } from '../../client-data-view/index.js';
import { createClientDataView } from '../../client-data-view/index.js';
import { decodeClientField } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import {
  createXyClientDataSet, evaluateXyClientView, type CreateXyClientDataViewOptions, type XyClientViewBinding, type XyClientViewEvaluation,
} from '../../xy-plot/core/clientView.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { MapColumns, MapPlotSpec } from './types.js';

export type MapClientViewBinding = XyClientViewBinding;

export interface CreateMapClientDataViewOptions extends Omit<CreateXyClientDataViewOptions, 'columns'> {
  readonly columns: MapColumns;
}

/** Filters, formulas and styles over the columns of a map. `series` is a field as well. */
export function createMapClientDataView(options: CreateMapClientDataViewOptions): ClientDataView {
  return createClientDataView({
    asyncEvaluator: options.asyncEvaluator,
    dataset: createMapClientDataSet(options),
    onListenerError: options.onListenerError,
    state: options.state,
  });
}

export function createMapClientDataSet(options: Omit<CreateMapClientDataViewOptions, 'state'>): ClientDataSet {
  const { columns, fields } = options;
  return createXyClientDataSet({
    ...options,
    columns: columns as XyColumns,
    fields: { ...(columns.series && { series: decodeClientField(columns.series) }), ...fields },
  });
}

/** @internal The style `size` changes the points, or the lines of a map without points. */
export const hasMapPoints = ({ layers }: MapPlotSpec): boolean => layers.some(({ type }) => type === 'point');

/** @internal */
export function createMapViewSource(columns: MapColumns, hasPoints: boolean): XyColumns {
  return (hasPoints ? columns : { ...columns, size: columns.width }) as XyColumns;
}

/** @internal Rows without a style keep the color and size of their layer. */
export function evaluateMapClientView(binding: MapClientViewBinding, source: XyColumns, hasPoints: boolean): XyClientViewEvaluation {
  const evaluation = evaluateXyClientView(binding, source, [0, 0, 0, 0], 0, false, hasPoints);
  if (hasPoints) return evaluation;
  const { size: width, ...interactionColumns } = evaluation.interactionColumns;
  return extendEvaluation(evaluation, { interactionColumns: { ...interactionColumns, width } as XyColumns });
}
