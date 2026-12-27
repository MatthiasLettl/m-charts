import type { ClientDataField, ClientStyleRule } from '@matthiaslettl/m-charts';

import { benchmarkRowMaker, LOOK_COLORS } from './benchmarkRows.ts';
import { loadRows } from './loadRows.ts';

/** Phase and acceptance in one byte. With a billion rows, every byte of a row takes a gigabyte. */
export const LOOKS = ['Idle', 'Ramp', 'Steady', 'Cooldown'].flatMap((phase) => [`${phase}, rejected`, phase]);
const LOOK_STYLE: ClientStyleRule = { channels: { color: { field: 'look', op: 'categorical', values: Object.fromEntries(LOOK_COLORS.entries()) } }, id: 'look' };

/** Colors and filters of a table that is too large for a panel with fields of its own. */
export const getLargeViewOptions = (chart: string, fields: Readonly<Record<string, ClientDataField>>) =>
  ({ datasetKey: `${chart}-large-demo`, fields, state: { styles: [LOOK_STYLE] } });

/** The three columns of the histogram and the parallel plot. Neither has scales for its columns, so the signal takes four bytes. */
export async function loadLargeColumns(rows: number, signal: AbortSignal, onProgress: (share: number) => void) {
  const { coarseTime, look, signalValue } = await loadRows(benchmarkRowMaker, { columns: ['coarseTime', 'look', 'signalValue'], rows }, signal, { onProgress });
  return { coarseTime: coarseTime!, look: look!, signalValue: signalValue! };
}
