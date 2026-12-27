import { createKernelMemory, type KernelMemory } from '../../plot-engine/core/rowKernels.js';
import { LINE_BLOCK_1, LINE_BLOCK_2, LINE_COUNT_LIMIT, LINE_EDGE_LINES } from './lineDrawing.js';

/**
 * Draws lines on the CPU for computers without a graphics card, whose browser runs shaders there too, only much slower: a pixel of a
 * sum reads each of its cells on its own, while a kernel adds up whole rows of them. The sums are those of `webglLineImages.ts`.
 */

/** Numbers of a line: the heights of its ends from 0 to 1, two of no use, and its color. */
export const STROKE_NUMBERS = 8;
const STROKES = 2 ** 12;
/** See `View` in `packages/m-charts-kernels/src/picture.rs`, also for `MARGIN`: its words, the columns of a half, and its fractions. */
const VIEW_WORDS = 23;
const VIEW_HALF = 13;
const VIEW_FRACTIONS = 17;
const MARGIN = 8;

export interface PaintView {
  /** Columns and rows of pixels. */
  readonly columns: number;
  readonly rows: number;
  /** Columns of pixels between the axes, whose last one can be a part. */
  readonly width: number;
  readonly channels: 1 | 4;
  /** Also mixes the colors of a pixel by the shares that lines have in it. */
  readonly shares: boolean;
}

export interface PaintTable {
  readonly table: Uint32Array;
  /** Entries of a line of the table. */
  readonly entries: number;
  /** Entries below each row of pixels, for the left and then for the right axis. */
  readonly edges: Uint32Array;
  /** Steps per row of pixels, 2 for the best quality and with shares. */
  readonly fine: 1 | 2;
  readonly samples: number;
  readonly scale: number;
  /** From a stored sum to its lines, and how many of them need no second look. */
  readonly lines: number;
  readonly crowd: number;
}

export interface LinePainter {
  /** Draws the lines of a table and these strokes. The next picture overwrites the result, which has one row of pixels after the other. */
  paint(view: PaintView, table: PaintTable | null, strokes: Float32Array): Float32Array;
  /** Frees the memory. */
  rest(): void;
}

interface PictureKernels {
  line_cells(view: number, row: number): void;
  line_half(view: number): void;
  line_means(view: number): void;
  line_strokes(view: number, strokes: number, count: number): void;
}

export function createLinePainter(): LinePainter {
  let memory: KernelMemory | null = null;
  let size = 0;
  return {
    paint({ channels, columns, rows, shares, width }, table, strokes) {
      const middle = Math.ceil(width / 2 - 0.5);
      const fine = table?.fine ?? 1;
      let bytes = 0;
      const take = (numbers: number) => {
        const at = bytes;
        bytes += Math.ceil(numbers / 4) * 16;
        return at;
      };
      const layers = shares ? 2 : 1;
      const places = {
        view: take(VIEW_WORDS),
        strokes: take(STROKES * STROKE_NUMBERS),
        out: take(columns * rows * channels * layers),
        ...(table !== null && {
          columns: take(Math.max(middle, columns - middle) * (rows + 2) * channels * layers),
          edges: take(rows + 1),
          lines: take(table.entries * channels * 2),
          cells: take(rows * rows * channels),
          small: take(LINE_BLOCK_2 / LINE_BLOCK_1 * (LINE_BLOCK_1 + 1) * fine * (rows + LINE_BLOCK_1 + 1) * channels),
          large: take(((rows + LINE_BLOCK_2 + 2) * fine + ((rows + LINE_BLOCK_2) * fine + MARGIN * 2) * 2) * channels),
        }),
      };
      if (memory === null || size < bytes) {
        memory = createKernelMemory(bytes);
        size = bytes;
      }
      if (memory === null) throw new Error('No memory is left for a picture of lines.');
      const { base, buffer } = memory;
      const kernels = memory.exports as unknown as PictureKernels;
      const at = (place: number | undefined) => base + (place ?? 0);
      const view = at(places.view);
      const words = new Uint32Array(buffer, view, VIEW_WORDS);
      words.set([
        0, 0, at(places.edges), at(places.cells), at(places.small), at(places.large), at(places.columns), at(places.out),
        rows, channels, fine, table?.samples ?? 1, columns, 0, 0, 0, shares ? 1 : 0,
      ]);
      new Float32Array(buffer, view + VIEW_FRACTIONS * 4, VIEW_WORDS - VIEW_FRACTIONS).set([width, table?.scale ?? 1, table?.lines ?? 1, table?.crowd ?? 0, LINE_EDGE_LINES, LINE_COUNT_LIMIT]);
      const picture = new Float32Array(buffer, at(places.out), columns * rows * channels * layers);
      if (table === null) picture.fill(0);
      else {
        const stride = table.entries * channels;
        const lines = [0, 1].map((line) => new Uint32Array(buffer, at(places.lines) + line * stride * 4, stride));
        new Uint32Array(buffer, at(places.edges), rows + 1).set(table.edges.subarray(0, rows + 1));
        const load = (line: number, entry: number) => lines[line]!.set(table.table.subarray(entry * stride, (entry + 1) * stride));
        // Lines spread from the nearer axis.
        for (const [from, to, swap] of [[0, middle, 0], [middle, columns, 1]] as const) {
          if (to <= from) continue;
          words.set([from, to, swap], VIEW_HALF);
          let current = 0;
          let below = table.edges[rows + 1]!;
          load(0, below);
          for (let row = 0; row < rows; row++) {
            const above = table.edges[rows + 2 + row]!;
            const next = above === below ? current : 1 - current;
            if (next !== current) load(next, above);
            words.set([lines[current]!.byteOffset, lines[next]!.byteOffset]);
            kernels.line_cells(view, row);
            current = next;
            below = above;
          }
          kernels.line_half(view);
        }
      }
      for (let first = 0; first < strokes.length; first += STROKES * STROKE_NUMBERS) {
        const part = strokes.subarray(first, first + STROKES * STROKE_NUMBERS);
        new Float32Array(buffer, at(places.strokes), part.length).set(part);
        kernels.line_strokes(view, at(places.strokes), part.length / STROKE_NUMBERS);
      }
      if (shares) kernels.line_means(view);
      return picture.subarray(0, columns * rows * channels);
    },
    rest() {
      memory = null;
      size = 0;
    },
  };
}
