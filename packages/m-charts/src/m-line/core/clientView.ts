import type { ClientDataSet, ClientDataView } from '../../client-data-view/index.js';
import { createClientDataView } from '../../client-data-view/index.js';
import { decodeClientField } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import {
  createXyClientDataSet, evaluateXyClientView, type CreateXyClientDataViewOptions, type XyClientViewBinding, type XyClientViewEvaluation,
} from '../../xy-plot/core/clientView.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { LineColumns } from './types.js';

export type LineClientViewBinding = XyClientViewBinding;

export interface CreateLineClientDataViewOptions extends Omit<CreateXyClientDataViewOptions, 'columns'> {
  readonly columns: LineColumns;
}

/** Filters, formulas and styles over the columns of a line plot. `series` is a field as well. */
export function createLineClientDataView(options: CreateLineClientDataViewOptions): ClientDataView {
  return createClientDataView({
    asyncEvaluator: options.asyncEvaluator,
    dataset: createLineClientDataSet(options),
    onListenerError: options.onListenerError,
    state: options.state,
  });
}

export function createLineClientDataSet(options: Omit<CreateLineClientDataViewOptions, 'state'>): ClientDataSet {
  const { columns, fields } = options;
  return createXyClientDataSet({
    ...options,
    columns: columns as XyColumns,
    fields: { ...(columns.series && { series: decodeClientField(columns.series) }), ...fields },
  });
}

/** @internal Styles call the width of a line `size`, like the size of a point. */
export function createLineViewSource(columns: LineColumns): XyColumns {
  return { ...columns, size: columns.width } as XyColumns;
}

/** @internal Rows without a style keep the color and width of their line. */
export function evaluateLineClientView(binding: LineClientViewBinding, source: XyColumns): XyClientViewEvaluation {
  const evaluation = evaluateXyClientView(binding, source, [0, 0, 0, 0], 0);
  const { size: width, ...interactionColumns } = evaluation.interactionColumns;
  return extendEvaluation(evaluation, { interactionColumns: { ...interactionColumns, width } as XyColumns });
}
