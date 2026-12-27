import type { ClientDataPredicate, ClientDataFilter, ClientStyleRule } from '@matthiaslettl/m-charts';

import { CHUNK_ROWS, type RowMaker } from '../rowMaker.ts';
import { createStarPalette, KELVIN } from './galaxy.ts';

export const RULE_LOOKS = ['color', 'shape', 'alone'] as const;
export type RuleLook = (typeof RULE_LOOKS)[number];
export interface Rule {
  /** Kelvin. */
  readonly above: number;
  readonly isDark: boolean;
  readonly look: RuleLook;
}

/** For the stars that match, and for all others. */
export const RULE_COLORS = { dark: { glow: '#ffb020', rest: '#5a607870' }, light: { glow: '#c2410c', rest: '#9a969080' } } as const;
export const TRIANGLE = { shape: 2, size: 9 } as const;

/** What the data view of the chart gets for a rule. */
export function describeRule({ above, isDark, look }: Rule): { readonly filters: readonly ClientDataFilter[]; readonly styles: readonly ClientStyleRule[] } {
  const isHot: ClientDataPredicate = { field: 'kelvin', op: 'gt', value: above };
  const { glow, rest } = RULE_COLORS[isDark ? 'dark' : 'light'];
  const palette = createStarPalette(isDark);
  const sky: ClientStyleRule = {
    channels: {
      color: look === 'color' ? { op: 'constant', value: rest } : { field: 'kelvin', op: 'categorical', values: Object.fromEntries(Array.from(KELVIN, (kelvin, index) => [kelvin, palette[index]!])) },
    },
    id: 'sky',
  };
  if (look === 'alone') return { filters: [{ id: 'rule', predicate: isHot }], styles: [sky] };
  const channels: ClientStyleRule['channels'] = look === 'color' ? { color: { op: 'constant', value: glow } }
    : { shape: { op: 'constant', value: TRIANGLE.shape }, size: { op: 'constant', value: TRIANGLE.size } };
  return { filters: [], styles: [sky, { channels, id: 'rule', when: isHot }] };
}

const COUNTS = KELVIN.length;

/** How many stars have each temperature. Every chunk of them has counts of its own, in the order of `KELVIN`. */
export const kelvinCounter: RowMaker<{ readonly kelvin: Uint16Array }, { readonly counts: Uint32Array }> = {
  countRows: ({ kelvin }) => Math.ceil(kelvin.length / CHUNK_ROWS) * COUNTS,
  getColumns: () => ({ counts: 'u32' }),
  kind: 'kelvin-counts',
  start({ kelvin }) {
    const places = new Uint16Array(KELVIN.at(-1)! + 1);
    KELVIN.forEach((value, index) => { places[value] = index; });
    return {
      fill(chunk, { counts }) {
        const end = Math.min(kelvin.length, (chunk + 1) * CHUNK_ROWS);
        for (let row = chunk * CHUNK_ROWS; row < end; row += 1) counts[places[kelvin[row]!]!]! += 1;
      },
      starts: Array.from({ length: Math.ceil(kelvin.length / CHUNK_ROWS) + 1 }, (_, chunk) => chunk * COUNTS),
    };
  },
};

/** Tells how many stars are hotter than something. */
export function createStarCounter(counts: Uint32Array): (above: number) => number {
  const all = new Float64Array(COUNTS);
  counts.forEach((count, index) => { all[index % COUNTS]! += count; });
  return (above) => all.reduce((sum, count, index) => (KELVIN[index]! > above ? sum + count : sum), 0);
}
