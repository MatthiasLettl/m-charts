import type { XyDisplayColumns } from '../../xy-plot/core/axisDisplay.js';
import type { TableColumns } from './types.js';

/** The rows of a scatter plot, a line plot or a map as a table. The arrays are shared, not copied. */
export function createTableColumns(columns: XyDisplayColumns): TableColumns {
  const { activeMask, axisByColumn, color, colorFormat, ids, opacity, recordIdentityBySourceIndex, sourceIndex, x, xKey = 'x', y } = columns;
  return {
    activeMask, axisByColumn, color, colorFormat, ids, opacity, recordIdentityBySourceIndex, rowCount: x.length, sourceIndex, values: { [xKey]: x, ...y },
  };
}
