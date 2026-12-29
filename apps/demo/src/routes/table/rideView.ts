import { createTableClientDataView, type ClientDataPredicate, type ClientDataViewEvaluation, type ClientDataViewInstance, type RowMask, type TableColumns } from '@matthiaslettl/m-charts';

export interface RideView {
  /** Rows that pass, whatever else hides them. */
  findRows(predicate: ClientDataPredicate): RowMask;
  /** The rows that the filters of the panel keep, whatever the link hides, or null without a filter. */
  getFilteredRows(): RowMask | null;
  /** Change it with `batchAsync` or `replaceStateAsync`, or every filter runs twice. */
  readonly view: ClientDataViewInstance;
}

/** The link hides rows in the view of the table, so a second view without a link applies the rules for it. */
export function createRideView(columns: TableColumns): RideView {
  const rules = createTableClientDataView({ columns });
  const finder = createTableClientDataView({ columns });
  const view = createTableClientDataView({
    asyncEvaluator: {
      evaluate: async (_dataset, state) => {
        rules.replaceState(state);
        // A spread would list all rows.
        return Object.defineProperties({}, {
          ...Object.getOwnPropertyDescriptors(rules.evaluate()), revision: { enumerable: true, value: state.revision },
        }) as ClientDataViewEvaluation;
      },
    },
    columns,
  });
  return {
    findRows(predicate) {
      finder.replaceState({ ...finder.exportState(), filters: [{ id: 'find', predicate }] });
      return finder.evaluate().activeMask;
    },
    getFilteredRows: () => (view.getFilters().some(({ enabled }) => enabled !== false) ? rules.evaluate().activeMask : null),
    view,
  };
}
