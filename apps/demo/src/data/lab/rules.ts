/** What a rule reads. */
export interface RuleRows {
  readonly size: Float32Array<ArrayBuffer>;
  readonly temperature: Uint16Array<ArrayBuffer>;
}
export const RULE_LOOKS = ['color', 'shape', 'alone'] as const;
export type RuleLook = (typeof RULE_LOOKS)[number];
export interface Rule {
  readonly isDark: boolean;
  /** Kelvin. */
  readonly above: number;
  readonly look: RuleLook;
}

/** Only the columns that the rule changes. */
export interface RuleResult {
  /** One bit per row. */
  readonly activeMask?: Uint32Array<ArrayBuffer>;
  readonly color?: Uint32Array<ArrayBuffer>;
  readonly matches: number;
  readonly shape?: Uint8Array<ArrayBuffer>;
  readonly size?: Float32Array<ArrayBuffer>;
}

/** `[others, matches]`, for a light and for a dark sky. */
export const RULE_COLORS = { dark: [0x5a_60_78_70, 0xff_b0_20_ff], light: [0x9a_96_90_80, 0xc2_41_0c_ff] } as const;
const TRIANGLE = 2;

/** The same few lines that the page shows, for millions of rows. */
export function applyRule({ size, temperature }: RuleRows, { above, isDark, look }: Rule): RuleResult {
  const count = temperature.length;
  let matches = 0;
  if (look === 'alone') {
    const activeMask = new Uint32Array(Math.ceil(count / 32));
    for (let row = 0; row < count; row += 1) {
      if (temperature[row]! <= above) continue;
      activeMask[row >>> 5]! |= 1 << (row & 31);
      matches += 1;
    }
    return { activeMask, matches };
  }
  if (look === 'shape') {
    const shape = new Uint8Array(count);
    const larger = new Float32Array(count);
    for (let row = 0; row < count; row += 1) {
      const isMatch = temperature[row]! > above;
      shape[row] = isMatch ? TRIANGLE : 0;
      larger[row] = isMatch ? size[row]! * 3 + 3 : size[row]!;
      if (isMatch) matches += 1;
    }
    return { matches, shape, size: larger };
  }
  const color = new Uint32Array(count);
  const [other, match] = RULE_COLORS[isDark ? 'dark' : 'light'];
  for (let row = 0; row < count; row += 1) {
    const isMatch = temperature[row]! > above;
    color[row] = isMatch ? match : other;
    if (isMatch) matches += 1;
  }
  return { color, matches };
}
