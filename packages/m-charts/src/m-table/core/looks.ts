import { getStylePaints } from '../../client-data-view/core/styles.js';
import type { ClientComputedStyleChannel, ClientComputedStyles } from '../../client-data-view/core/types.js';
import { createRowPainter } from '../../plot-engine/core/rowKernels.js';
import type { TableColumns } from './types.js';

/** How the rows of a table look. A table only shows a few of them at once, so each row is looked up when it is drawn. */
export interface TableRowLooks {
  /** As in 0xRRGGBBAA. Missing when no row has a color of its own. */
  readonly readColor?: (row: number) => number;
  readonly readOpacity?: (row: number) => number;
}

export function createRowLooks({ color, colorFormat, opacity }: TableColumns): TableRowLooks {
  return {
    ...(color !== undefined && { readColor: color instanceof Uint32Array && colorFormat !== 'rgba8'
      ? (row: number) => color[row]!
      : (row: number) => (color[row * 4]! << 24 | color[row * 4 + 1]! << 16 | color[row * 4 + 2]! << 8 | color[row * 4 + 3]!) >>> 0 }),
    ...(opacity !== undefined && { readOpacity: (row: number) => opacity[row] ?? 1 }),
  };
}

/** The styles of a client view over the looks of the columns. */
export function createStyledLooks(own: TableRowLooks, { color, opacity }: Pick<ClientComputedStyles, 'color' | 'opacity'>): TableRowLooks {
  return {
    readColor: color === undefined ? own.readColor : createStyleReader(color, own.readColor ?? (() => 0), (bits) => bits),
    readOpacity: opacity === undefined ? own.readOpacity : createStyleReader(opacity, own.readOpacity ?? (() => 1), toFloat),
  };
}

const bits = new Uint32Array(1);
const float = new Float32Array(bits.buffer);
function toFloat(value: number): number {
  bits[0] = value;
  return float[0]!;
}

/** Remembers a few thousand rows, since the overview draws the same ones again in every frame. */
const CACHED_ROWS = 4096;
const WINDOW_ROWS = 32;

function createStyleReader(
  channel: ClientComputedStyleChannel<Float32Array | Uint32Array>, readOwn: (row: number) => number, fromBits: (bits: number) => number,
): (row: number) => number {
  const paints = getStylePaints(channel);
  // A row without a style shows what is below. Only then the two results differ.
  const first = paints && createRowPainter({ base: 0, paints });
  const second = paints && createRowPainter({ base: 0xffff_ffff, paints });
  if (!first || !second) return (row) => channel.assigned[row] === 0 ? readOwn(row) : channel.values[row]!;
  const rows = new Uint32Array(CACHED_ROWS).fill(0xffff_ffff);
  const values = new Float64Array(CACHED_ROWS);
  const window = new Uint32Array(WINDOW_ROWS);
  return (row) => {
    const slot = row % CACHED_ROWS;
    if (rows[slot] === row) return values[slot]!;
    const start = row - row % WINDOW_ROWS;
    const paint = (painter: typeof first) => {
      painter.paint(start, row + 1, window, 0);
      return window[row - start]!;
    };
    const painted = paint(first);
    rows[slot] = row;
    return values[slot] = painted === paint(second) ? fromBits(painted) : readOwn(row);
  };
}

/** Null for a color that nobody can see. */
export function toCssColor(color: number): string | null {
  return (color & 255) === 0 ? null : `rgb(${color >>> 24} ${color >>> 16 & 255} ${color >>> 8 & 255} / ${(color & 255) / 255})`;
}
