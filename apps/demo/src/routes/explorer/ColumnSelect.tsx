import { cn } from '../../lib/utils.ts';
import type { TableColumn } from '../../data/explorerTable.ts';

const NONE = '';

/** Picks one column. `null` stands for none, where that is allowed. */
export function ColumnSelect<Key extends string | null>({ className, columns, label, noneLabel, onChange, value }: {
  className?: string;
  columns: readonly TableColumn[];
  label: string;
  /** Offers to pick no column under this name. */
  noneLabel?: null extends Key ? string : never;
  onChange: (key: Key) => void;
  value: Key;
}) {
  return (
    <select
      aria-label={label}
      // Safari on phones zooms into the page for smaller text.
      className={cn(
        'h-7 min-h-0 max-w-44 truncate border-transparent bg-muted py-0 pr-7 pl-2 font-semibold shadow-none hover:border-border-strong pointer-coarse:h-9 pointer-coarse:text-base pointer-coarse:font-medium',
        className,
      )}
      onChange={({ target }) => onChange((target.value === NONE ? null : target.value) as Key)}
      title={label}
      value={value ?? NONE}
    >
      {noneLabel === undefined ? null : <option value={NONE}>{noneLabel}</option>}
      {columns.map((column) => (
        <option key={column.key} value={column.key}>
          {column.label}{column.unit === undefined ? '' : ` (${column.unit})`}
        </option>
      ))}
    </select>
  );
}
