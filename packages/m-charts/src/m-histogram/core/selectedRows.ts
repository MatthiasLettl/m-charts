import { combineRowMasks, countRowMask, equalRowMasks, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { collectSourceIndices, getCollectedMask } from './sourceIndices.js';

/** What a selection made of whole bars knows without looking at a row. */
export interface SelectedBins {
  readonly bins: ReadonlySet<number>;
  /** The `BinRows` and the visible rows of the bars. */
  readonly mask: RowMask | null;
  readonly owner: object;
}

/** Rows of a selection. They are looked up when something needs them, first as a mask and only then as a list. */
export class SelectedRows {
  static readonly none = SelectedRows.fromList(new Uint32Array(0));
  private mask: RowMask | null = null;

  private constructor(
    readonly count: number,
    private list: Uint32Array | null,
    private work: RowWork<RowMask> | null,
    readonly source: SelectedBins | null,
  ) {}

  /** Sorted rows without duplicates. */
  static fromList(rows: Uint32Array): SelectedRows {
    return new SelectedRows(rows.length, rows, null, null);
  }

  /** Bars whose rows are their own source rows. */
  static fromBins(count: number, work: RowWork<RowMask>, source: SelectedBins | null): SelectedRows {
    return new SelectedRows(count, null, work, source);
  }

  static fromMask(mask: RowMask, count: number): SelectedRows {
    const rows = new SelectedRows(count, null, null, null);
    rows.mask = mask;
    return rows;
  }

  /** Whether the rows are known without a list of them. */
  get isMask(): boolean {
    return this.mask !== null || this.work !== null;
  }

  /** Whether `findMask` only has to return its result. */
  get isFound(): boolean {
    return this.work === null;
  }

  /** Null for rows that are only known as a list. */
  *findMask(): RowWork<RowMask | null> {
    while (this.work !== null) {
      const step = this.work.next();
      if (step.done) {
        this.mask = step.value;
        this.work = null;
      } else yield;
    }
    return this.mask ?? getCollectedMask(this.list!) ?? null;
  }

  getList(): Uint32Array {
    return this.list ??= rowMaskToIndices(runNow(this.findMask())!);
  }

  /** The first rows. */
  getFirst(limit: number): Uint32Array {
    if (this.list !== null) return this.list.subarray(0, limit);
    const mask = runNow(this.findMask())!;
    const rows: number[] = [];
    for (let word = 0; word < mask.length && rows.length < limit; word += 1) {
      for (let bits = mask[word]!; bits !== 0 && rows.length < limit; bits &= bits - 1) rows.push(word * 32 + 31 - Math.clz32(bits & -bits));
    }
    return Uint32Array.from(rows);
  }

  /** Whether somebody got this list from here. */
  isListedAs(rows: Uint32Array | readonly number[]): boolean {
    return this.list === rows;
  }

  equals(other: SelectedRows): boolean {
    if (this === other || (this.list !== null && this.list === other.list)) return true;
    if (this.count !== other.count) return false;
    const [left, right] = [this, other].map((rows) => runNow(rows.findMask()));
    if (left && right) return left.length === right.length && equalRowMasks(left, right);
    return this.getList().every((row, index) => row === other.getList()[index]);
  }

  merge(other: SelectedRows): SelectedRows {
    if (this.count === 0) return other;
    if (other.count === 0) return this;
    const masks = [this, other].map((rows) => runNow(rows.findMask()));
    if (masks[0] && masks[1] && masks[0].length === masks[1].length) {
      const mask = combineRowMasks(masks[0], masks[1], 'union');
      return SelectedRows.fromMask(mask, countRowMask(mask));
    }
    return SelectedRows.fromList(collectSourceIndices([this.getList(), other.getList()]));
  }
}
