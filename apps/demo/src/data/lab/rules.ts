import { type ColumnType, type RowMaker, splitRows } from '../rowMaker.ts';
import { getKelvin, type Stars } from './galaxy.ts';

export const RULE_LOOKS = ['color', 'shape', 'alone'] as const;
export type RuleLook = (typeof RULE_LOOKS)[number];
export interface Rule {
  readonly isDark: boolean;
  /** Kelvin. */
  readonly above: number;
  readonly look: RuleLook;
}

/** Only the columns that the rule changes. */
export interface RuleColumns {
  /** One bit per star, so there are fewer of them than stars. */
  readonly activeMask?: Uint32Array;
  readonly color?: Uint32Array;
  readonly shape?: Uint8Array;
  readonly size?: Float32Array;
}
export interface RuleRequest {
  /** Every chunk adds how many of its stars match. */
  readonly matches: Int32Array;
  readonly rule: Rule;
  readonly stars: Pick<Stars, 'size' | 'tone'>;
}

/** `[others, matches]`, for a light and for a dark sky. */
export const RULE_COLORS = { dark: [0x5a_60_78_70, 0xff_b0_20_ff], light: [0x9a_96_90_80, 0xc2_41_0c_ff] } as const;
const TRIANGLE = 2;

const COLUMNS = { alone: { activeMask: 'u32' }, color: { color: 'u32' }, shape: { shape: 'u8', size: 'f32' } } as const satisfies Record<RuleLook, Record<string, ColumnType>>;
const TONES = 512;

/** The same few lines that the page shows, for millions of rows. */
export const ruleMaker: RowMaker<RuleRequest, RuleColumns> = {
  countRows: ({ rule, stars }) => (rule.look === 'alone' ? Math.ceil(stars.tone.length / 32) : stars.tone.length),
  getColumns: ({ rule }) => COLUMNS[rule.look],
  kind: 'rule',
  start({ matches, rule: { above, isDark, look }, stars: { size: sizes, tone } }) {
    const count = tone.length;
    const starts = splitRows(look === 'alone' ? Math.ceil(count / 32) : count);
    const isHotter = Uint8Array.from({ length: TONES }, (_, index) => Number(getKelvin(index) > above));
    const [other, match] = RULE_COLORS[isDark ? 'dark' : 'light'];
    return {
      starts,
      fill(chunk, { activeMask, color, shape, size }) {
        const start = starts[chunk]!;
        let found = 0;
        if (activeMask !== undefined) {
          for (let word = 0; word < activeMask.length; word += 1) {
            const first = (start + word) * 32;
            const end = Math.min(32, count - first);
            let bits = 0;
            for (let bit = 0; bit < end; bit += 1) {
              const isMatch = isHotter[tone[first + bit]!]!;
              bits |= isMatch << bit;
              found += isMatch;
            }
            activeMask[word] = bits;
          }
        } else if (color !== undefined) {
          for (let row = 0; row < color.length; row += 1) {
            const isMatch = isHotter[tone[start + row]!]!;
            color[row] = isMatch === 1 ? match : other;
            found += isMatch;
          }
        } else if (shape !== undefined && size !== undefined) {
          for (let row = 0; row < shape.length; row += 1) {
            const isMatch = isHotter[tone[start + row]!]!;
            shape[row] = isMatch === 1 ? TRIANGLE : 0;
            size[row] = isMatch === 1 ? sizes[start + row]! * 3 + 3 : sizes[start + row]!;
            found += isMatch;
          }
        }
        Atomics.add(matches, 0, found);
      },
    };
  },
};
