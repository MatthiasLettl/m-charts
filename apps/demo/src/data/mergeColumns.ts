import type { NumberSummary } from './csvBytes.ts';
import { categoryDomain, roundDomain, type Range, type TableColumn } from './explorerTable.ts';
import { READINGS, type ColumnContent, type Style } from './readings.ts';
import { MAX_NAMES, parseDrawable, summarize, type ColumnReport, type ColumnTarget, type PartReader, type TargetValues } from './tableParts.ts';

const MAX_CATEGORIES = 24;
const MAX_DECIMALS = 7;

/** Where the values of one part of a column are. */
interface StoredPart { readonly column: number; readonly id: number; readonly reader: PartReader; readonly rowCount: number }

/** A column without its values, and how to get them. */
interface FinishedColumn {
  readonly codes: readonly (Uint8Array | null)[];
  readonly column: Omit<TableColumn, 'values'>;
  readonly isAmbiguous: boolean;
  readonly isOther: boolean;
  readonly origin: number;
  readonly type: ColumnTarget['type'];
}

/** Puts the parts of one column together. */
export class ColumnMerge {
  /** The first value that two readings understand differently. */
  example: string | null = null;
  readonly parts: StoredPart[] = [];
  private summaries: readonly [NumberSummary, NumberSummary] = [summarize([]), summarize([])];
  private unreadableCounts: readonly [number, number] = [0, 0];
  /** Null stands for an empty cell. */
  private readonly codes = new Map<string | null, number>();
  private readonly counts: number[] = [];
  /** The codes of the names of each part. */
  private readonly partCodes: Uint16Array[] = [];
  private hasTooManyNames = false;

  constructor(readonly label: string, readonly content: ColumnContent, private readonly usesSemicolons: boolean) {}

  /** The same parts, without those that come later. */
  copy(): ColumnMerge {
    return Object.assign(new ColumnMerge(this.label, this.content, this.usesSemicolons), this, {
      codes: new Map(this.codes), counts: [...this.counts], partCodes: [...this.partCodes], parts: [...this.parts],
    });
  }

  add(part: StoredPart, report: ColumnReport | null): void {
    this.parts.push(part);
    if (report === null || this.hasTooManyNames) return;
    const { example, names, summaries, unreadable } = report;
    this.example ??= example;
    this.unreadableCounts = [this.unreadableCounts[0] + unreadable[0], this.unreadableCounts[1] + unreadable[1]];
    this.summaries = [summarize([this.summaries[0], summaries[0]!]), summarize([this.summaries[1], summaries.at(-1)!])];
    if (names === null) return;
    this.partCodes.push(Uint16Array.from(names.names ?? [], (name, index) => {
      const code = this.codes.get(name) ?? this.codes.size;
      this.codes.set(name, code);
      this.counts[code] = (this.counts[code] ?? 0) + names.counts[index]!;
      return code;
    }));
    this.hasTooManyNames = names.names === null || this.codes.size > MAX_NAMES;
  }

  private get readings(): readonly number[] {
    return this.content.kind === 'number' || this.content.kind === 'time' ? this.content.readings : [];
  }

  private get styles(): readonly (Style | null)[] {
    return this.readings.map((reading) => READINGS[reading]!.style);
  }

  get isText(): boolean {
    return this.content.kind === 'text' || this.hasTooManyNames;
  }

  /** What the values say about the style of the file, or null when they fit both. */
  get style(): Style | null {
    const [first = null, second = null] = this.styles;
    const [unreadable, others] = this.unreadableCounts;
    return this.readings.length < 2 ? first : unreadable === others ? null : unreadable < others ? first : second;
  }

  getUnreadable(isOther: boolean): number {
    return this.unreadableCounts[isOther ? 1 : 0];
  }

  /** The example as the column shows it. */
  getExampleValue(isOther: boolean): number {
    return parseDrawable(this.example!, this.readings[isOther ? 1 : 0]!);
  }

  /** The column, or null when it holds nothing that a plot can show. `styles` are those that other columns prove. */
  async finish(key: string, styles: ReadonlySet<Style | null>): Promise<FinishedColumn | null> {
    if (this.isText) return null;
    if (this.content.kind === 'category') return this.finishCategories(key);
    const { isAmbiguous, isOther } = this.example === null ? { isAmbiguous: false, isOther: false } : this.chooseReading(styles);
    return this.finishNumbers(key, isAmbiguous, isOther);
  }

  private chooseReading(styles: ReadonlySet<Style | null>): { isAmbiguous: boolean; isOther: boolean } {
    const [first, second] = this.styles as [Style | null, Style | null];
    const [unreadable, others] = this.unreadableCounts;
    if (unreadable !== others) return { isAmbiguous: false, isOther: others < unreadable };
    if (styles.has(first) !== styles.has(second)) return { isAmbiguous: false, isOther: styles.has(second) };
    if (second !== 'comma') return { isAmbiguous: true, isOther: false };
    // Files with 1,5 for one and a half separate their cells with semicolons. In others a point is a point.
    const hasComma = this.example!.includes(',');
    return { isAmbiguous: hasComma || this.usesSemicolons, isOther: hasComma && this.usesSemicolons };
  }

  private finishCategories(key: string): FinishedColumn | null {
    const { codes, counts } = this;
    let names = [...codes.keys()];
    if (names.length > MAX_CATEGORIES) {
      // A few common values are still useful next to the rest. Free text has none.
      names = names.sort((a, b) => counts[codes.get(b)!]! - counts[codes.get(a)!]!).slice(0, MAX_CATEGORIES - 1);
      const covered = names.reduce((sum, name) => sum + counts[codes.get(name)!]!, 0);
      if (covered < counts.reduce((sum, count) => sum + count, 0) / 2) return null;
    }
    names.sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en', { numeric: true })));
    const order = new Uint8Array(codes.size).fill(names.length);
    names.forEach((name, index) => { order[codes.get(name)!] = index; });
    const rest = codes.size - names.length;
    const categories: string[] = names.filter((name) => name !== null);
    // The file can use the same words.
    const addLabel = (label: string) => categories.push(codes.has(label) ? `${label} *` : label);
    if (names.includes(null)) addLabel('(empty)');
    if (rest > 0) addLabel(`(${rest} others)`);
    return {
      codes: this.partCodes.map((part) => Uint8Array.from(part, (code) => order[code]!)),
      column: { categories, domain: categoryDomain(categories.length), key, kind: 'category', label: this.label, madeUp: Number(names.includes(null)) + Number(rest > 0) },
      isAmbiguous: false, isOther: false, origin: 0, type: 'byte',
    };
  }

  private async finishNumbers(key: string, isAmbiguous: boolean, isOther: boolean): Promise<FinishedColumn | null> {
    const { isInteger: integer, isSingle, max, min, missing, ...summary } = this.summaries[isOther ? 1 : 0];
    if (min > max) return null;
    const base = { key, label: this.label, missing };
    const result = { codes: this.parts.map(() => null), isAmbiguous, isOther };
    if (this.content.kind === 'time') {
      const domain = max > min ? coverSingle({ max: max - min, min: 0 }, 0, max - min) : { max: 1000, min: -1000 };
      return { ...result, column: { ...base, domain, extent: { max: max - min, min: 0 }, kind: 'time', origin: min }, origin: min, type: 'double' };
    }
    const size = Math.max(Math.abs(min), Math.abs(max));
    let digits = summary.decimals;
    if (integer) digits = 0;
    // Rounding can change such large numbers, so that the order of the values counts.
    else if (size * 10 ** MAX_DECIMALS >= 2 ** 51) {
      digits = 0;
      for (const { column, id, reader } of this.parts) digits = await reader.countDecimals(id, column, isOther, digits);
    }
    const decimals = digits > MAX_DECIMALS ? null : digits;
    // Half the memory, as long as every digit of the file survives.
    const fits = integer ? size <= 2 ** 24 : decimals === null ? isSingle : size * 10 ** decimals <= 2 ** 23;
    const domain = roundDomain({ max, min });
    const column = { ...base, ...(decimals === null ? {} : { decimals }), integer, kind: 'number' as const };
    if (fits) {
      const extent = { max: Math.fround(max), min: Math.fround(min) };
      return { ...result, column: { ...column, domain: coverSingle(domain, min, max), extent }, origin: 0, type: 'single' };
    }
    // Large values that are close together, such as times in seconds, count from the start of the axis.
    const origin = min < 0 && max > 0 ? 0 : integer ? Math.floor(domain.min) : domain.min;
    const extent = { max: max - origin, min: min - origin };
    const moved = coverSingle({ max: domain.max - origin, min: domain.min - origin }, extent.min, extent.max);
    return { ...result, column: { ...column, domain: moved, extent, origin }, origin, type: 'double' };
  }
}

/** Single precision can move the smallest and largest value a bit out of a range that they end. */
const coverSingle = (domain: Range, min: number, max: number): Range =>
  ({ max: Math.max(domain.max, Math.fround(max)), min: Math.min(domain.min, Math.fround(min)) });

const VALUES = { byte: Uint8Array, double: Float64Array, single: Float32Array } as const;

export function createValues(type: ColumnTarget['type'], rowCount: number, isShared: boolean): TargetValues {
  const Type = VALUES[type];
  return isShared ? new Type(new SharedArrayBuffer(rowCount * Type.BYTES_PER_ELEMENT) as unknown as ArrayBuffer) : new Type(rowCount);
}

/**
 * Writes the values of all columns for the plots. Every reader writes its own parts, one after the other. `canWrite` tells
 * whether the readers reach the memory of this thread, and `isFinal` whether nobody needs the parts again.
 */
export async function writeColumns(
  merges: readonly ColumnMerge[], finished: readonly (FinishedColumn | null)[], rowCount: number,
  { canWrite, isFinal, isShared }: { readonly canWrite: boolean; readonly isFinal: boolean; readonly isShared: boolean },
): Promise<(TargetValues | null)[]> {
  const results = finished.map((column) => column && createValues(column.type, rowCount, isShared));
  const jobs = new Map<PartReader, Map<number, { readonly result: TargetValues; readonly target: ColumnTarget }[]>>();
  merges.forEach(({ parts }, index) => {
    const column = finished[index]!;
    let offset = 0;
    parts.forEach((part, at) => {
      if (!jobs.has(part.reader)) jobs.set(part.reader, new Map());
      const ids = jobs.get(part.reader)!;
      if (!ids.has(part.id)) ids.set(part.id, []);
      if (column !== null) {
        const { codes, isOther, origin, type } = column;
        const result = results[index]!;
        ids.get(part.id)!.push({
          result, target: { codes: codes[at]!, column: part.column, isOther, offset, origin, part: part.id, type, values: canWrite ? result : null },
        });
      }
      offset += part.rowCount;
    });
  });
  await Promise.all([...jobs].map(async ([reader, ids]) => {
    for (const [id, columns] of ids) {
      const pieces = await reader.write(columns.map(({ target }) => target));
      pieces.forEach((piece, index) => { if (piece !== null) columns[index]!.result.set(piece, columns[index]!.target.offset); });
      if (isFinal) await reader.drop(id);
    }
  }));
  return results;
}
