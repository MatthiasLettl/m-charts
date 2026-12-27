import { CATEGORY_COLORS, HIGH_COLOR, LOW_COLOR, OTHER_COLOR, type TableColumn } from './explorerTable.ts';
import { loadRows } from './loadRows.ts';
import { makeRows, type RowMaker, splitRows } from './rowMaker.ts';

type Request = Pick<TableColumn, 'domain' | 'kind' | 'values'>;
type Colors = { readonly color: Uint32Array };

const pack = (color: readonly number[]) => new Uint32Array(Uint8Array.of(...color, 255).buffer)[0]!;

/** One color per row: a hue per category, or light to dark for numbers. */
export const rowColorMaker: RowMaker<Request, Colors> = {
  countRows: ({ values }) => values.length,
  getColumns: () => ({ color: 'u32' }),
  kind: 'rowColors',
  start({ domain: { max, min }, kind, values }) {
    const starts = splitRows(values.length);
    const other = pack(OTHER_COLOR);
    const palette = CATEGORY_COLORS.map(pack);
    const ramp = Array.from({ length: 256 }, (_, index) =>
      pack(LOW_COLOR.map((low, channel) => Math.round(low + (HIGH_COLOR[channel]! - low) * index / 255))));
    const scale = 255 / (max - min || 1);
    return {
      starts,
      fill(chunk, { color }) {
        const start = starts[chunk]!;
        if (kind === 'category') {
          for (let row = 0; row < color.length; row += 1) color[row] = palette[values[start + row]!] ?? other;
          return;
        }
        for (let row = 0; row < color.length; row += 1) {
          const value = values[start + row]!;
          color[row] = Number.isNaN(value) ? other : ramp[Math.max(0, Math.min(255, Math.round((value - min) * scale)))]!;
        }
      },
    };
  },
};

const getRequest = ({ domain, kind, values }: TableColumn): Request => ({ domain, kind, values });
const toBytes = ({ color }: Colors) => new Uint8Array(color.buffer);

/** So many rows take a moment on this thread. Others, and those that the workers would have to copy, stay here. */
export const areColorsSlow = ({ values }: TableColumn): boolean =>
  values.length > 1_000_000 && globalThis.crossOriginIsolated && values.buffer instanceof SharedArrayBuffer;
export const createRowColors = (column: TableColumn): Uint8Array => toBytes(makeRows(rowColorMaker, getRequest(column)));
export const loadRowColors = async (column: TableColumn, signal: AbortSignal): Promise<Uint8Array> =>
  toBytes(await loadRows(rowColorMaker, getRequest(column), signal));
