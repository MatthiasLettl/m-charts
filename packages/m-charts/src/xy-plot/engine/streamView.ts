import { continues } from '../../plot-engine/core/appendedRows.js';
import { appendClientViewRows, createClientDataView } from '../../client-data-view/core/controller.js';
import type { ClientDataFields, GrowingFields } from '../../client-data-view/core/growingFields.js';
import type { ClientDataSet, ClientDataView, CreateClientDataViewOptions } from '../../client-data-view/core/types.js';
import { createXyClientDataSet, evaluateXyClientView, streamedViews, type XyClientViewBinding, type XyClientViewEvaluation } from '../core/clientView.js';
import type { XyColumns } from '../core/types.js';
import { appendToClientBinding } from './clientBinding.js';

/** Filters, formulas and styles for the rows of a stream. The stream creates the view and adds its rows to it. */
export interface StreamClientView {
  /** Gets the errors of listeners of the view. */
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
  /** Filters, formulas and styles at the start. */
  readonly state?: CreateClientDataViewOptions['state'];
}

export interface XyStreamClientView extends StreamClientView {
  /** Field with the horizontal positions, as for a chart without a stream. */
  readonly xField?: string;
  /** Fields with the vertical positions, by Y column. */
  readonly yFieldByKey?: Readonly<Record<string, string>>;
}

/** @internal The client view of a stream. */
export class XyStreamView {
  readonly binding: XyClientViewBinding;
  /** The rows so far. */
  evaluation: XyClientViewEvaluation;

  /** `fields` has the columns of the first batch that the chart does not draw. `getOwnFields` gives more of the ones that it draws. */
  constructor(
    { onListenerError, state, xField, yFieldByKey }: XyStreamClientView, columns: XyColumns,
    private readonly fields: GrowingFields, private readonly getOwnFields?: (columns: XyColumns) => ClientDataFields,
  ) {
    this.binding = { view: createClientDataView({ dataset: this.read(columns), onListenerError, state }), xField, yFieldByKey };
    streamedViews.add(this.binding);
    this.evaluation = evaluateXyClientView(this.binding, columns);
  }

  /** Whether the view calculates the place of a row, or takes it from another field. */
  get hasOwnPositions(): boolean {
    return this.evaluation.transformedX || this.evaluation.transformedYKeys.size > 0;
  }

  get view(): ClientDataView {
    return this.binding.view;
  }

  /** Evaluates the new rows. The chart has to get the result. Says whether the rows before them stay where they are. */
  append(columns: XyColumns): { readonly evaluation: XyClientViewEvaluation; readonly keepsPositions: boolean } {
    appendClientViewRows(this.view, this.read(columns).fields, columns.x.length);
    const previous = this.evaluation;
    this.evaluation = appendToClientBinding(this.binding, columns);
    const { renderColumns: { x, y }, transformedX, transformedYKeys } = this.evaluation;
    const keepsPositions = transformedX === previous.transformedX && (!transformedX || continues(x, previous.renderColumns.x)) &&
      Object.keys(y).every((key) => transformedYKeys.has(key) === previous.transformedYKeys.has(key) &&
        (!transformedYKeys.has(key) || continues(y[key]!, previous.renderColumns.y[key]!)));
    return { evaluation: this.evaluation, keepsPositions };
  }

  private read(columns: XyColumns): ClientDataSet {
    return createXyClientDataSet({ columns, fields: { ...this.getOwnFields?.(columns), ...this.fields.view() } });
  }
}
