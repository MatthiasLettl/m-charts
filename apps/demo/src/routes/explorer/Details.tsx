import { useSyncExternalStore } from 'react';

import { formatCount, formatValue, type ExplorerTable, type TableColumn } from '../../data/explorerTable.ts';
import type { DetailsStore } from './detailsStore.ts';

const MAX_VALUES = 8;

/** The app draws the details. The plots only report what the pointer is on. */
export function Details({ columns, store, table }: {
  /** What the charts show, in the order of the details. */
  columns: readonly TableColumn[];
  store: DetailsStore;
  table: ExplorerTable;
}) {
  const shown = useSyncExternalStore(store.subscribe, store.get);
  if (shown === null) return null;
  const { details, x, y } = shown;
  return (
    <div
      className="pointer-events-none absolute z-20 w-max max-w-64 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-foreground shadow-lg"
      data-testid="explorer-details"
      role="status"
      style={{
        left: x, top: y,
        // Away from the edge that is nearer.
        transform: `translate(${x > window.innerWidth / 2 ? 'calc(-100% - 14px)' : '14px'}, ${y < 180 ? '14px' : 'calc(-100% - 14px)'})`,
      }}
    >
      {details.type === 'bar' ? (
        <>
          <p className="m-0 font-semibold">{details.range}</p>
          <p className="m-0 text-muted-foreground">{formatCount(details.count)} {table.rowsLabel}</p>
        </>
      ) : (
        <>
          <p className="m-0 mb-1 font-semibold tabular-nums">
            {details.count > 1 ? `One of ${formatCount(details.count)} ${table.rowsLabel} here` : `Row ${formatCount(details.row + 1)}`}
          </p>
          <dl className="m-0 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5">
            {columns.slice(0, MAX_VALUES).map((column) => (
              <div className="contents" key={column.key}>
                <dt className="m-0 truncate text-muted-foreground">{column.label}</dt>
                <dd className="m-0 truncate text-right font-medium tabular-nums">{formatValue(column, column.values[details.row]!)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </div>
  );
}
