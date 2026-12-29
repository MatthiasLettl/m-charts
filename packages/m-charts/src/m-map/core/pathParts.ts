import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { PathDistances } from './pathDistances.js';
import { PathLevels } from './pathLevels.js';
import { PathTable, type PathColumns } from './pathTable.js';
import type { PathView } from './strokeCulling.js';

/** So many new rows are sorted within a frame, in about half a millisecond. */
export const DIRECT_ROWS = 32_768;
/** Rows behind a part join it when there are this many of them for each of its own. */
const TAIL_SHARE = 0.25;
/** With more parts new rows wait until others are one. */
const MAX_PARTS = 8;

/**
 * The paths of a layer in parts, each with the rows behind the ones of the part before. A map starts with one part. The
 * rows that a stream adds get parts of their own, since only these have to be sorted and drawn again then.
 *
 * A part joins the ones behind it when they have a share of its rows. So there are only a few parts, and every row
 * moves a few times, however many follow, like in https://en.wikipedia.org/wiki/Dynamization. It happens in small steps,
 * while frames show the parts as they are.
 */
export class PathParts {
  /** From old to new rows. Later ones are in front of the ones before, until they are one part. */
  parts: readonly PathLevels[];
  private readonly lengths: PathDistances;
  /** Parts that will take the place of others with the same rows, or have rows that no frame shows yet. */
  private next: readonly PathLevels[] = [];

  /** Goes on with the tables of `known`, which are for the same columns. */
  constructor(private columns: PathColumns, public mask: RowMask | undefined, readonly connectsGaps: boolean, known?: PathParts) {
    this.lengths = known?.lengths ?? new PathDistances();
    const tables = known?.parts.map(({ table }) => table) ?? [new PathTable(columns)];
    // Without the way over gaps other rows lead to the later ones.
    this.parts = (connectsGaps || known?.connectsGaps === true ? tables.slice(0, 1) : tables).map((table) => new PathLevels(table, mask, connectsGaps));
  }

  /** Steps from the start of its path to every row. */
  get distances(): Uint32Array {
    return this.lengths.read(this.columns);
  }

  /** Whether a frame can show all rows, and has what it needs for that. */
  get isSettled(): boolean {
    return this.shownRows === this.rowCount && this.parts.every(({ isSettled }) => isSettled);
  }

  /** Whether `advance` has nothing to do before the next frame. */
  get isIdle(): boolean {
    return this.findWork(true) === undefined;
  }

  /** Whether the parts have all rows. */
  get hasAllRows(): boolean {
    return this.shownRows === this.rowCount;
  }

  /** Whether rows are missing, or have too many parts to draw. */
  get isBehind(): boolean {
    return !this.hasAllRows || this.parts.length >= MAX_PARTS;
  }

  private get rowCount(): number {
    return this.columns.points.rowCount;
  }

  /** The parts have the rows up to this one. */
  get shownRows(): number {
    return this.parts.at(-1)!.table.rows.end;
  }

  /** Whether these are the columns, with as many rows. */
  matches({ altitude, points, series }: PathColumns): boolean {
    const { columns } = this;
    return points === columns.points && altitude === columns.altitude && series === columns.series;
  }

  /** The same columns with more rows. Another filter needs other parts. */
  append(columns: PathColumns, mask: RowMask | undefined): void {
    this.columns = columns;
    if (continues(mask ?? null, this.mask ?? null)) this.mask = mask;
  }

  /** Before a frame with this view. */
  update(view: PathView): void {
    this.parts[0]!.start();
    this.next = this.next.filter((part) => {
      if (!part.table.isReady || part.find(view) === null) return true;
      this.show(part);
      return false;
    });
    this.addRows();
    this.joinParts();
  }

  /** Puts all rows together, as if they had been there from the start. False when they are. */
  join(): boolean {
    if (this.parts.length === 1 && this.hasAllRows) return false;
    if (this.parts[0]!.table.isReady && this.next.every(({ table }) => table.rows.start > 0)) this.prepare(0, this.rowCount);
    return true;
  }

  /** Does a small part of the work. True when nothing is left that can happen before the next frame. */
  advance(): boolean {
    this.findWork(true)?.advance();
    return this.isIdle;
  }

  /** Does everything at once that a frame with all rows needs. */
  finish(): void {
    for (let part = this.findWork(false); part !== undefined; part = this.findWork(false)) part.finish();
  }

  /** Makes sure that the parts have all rows, in small steps. */
  * complete(): Generator<undefined, readonly PathLevels[]> {
    while (!this.parts[0]!.table.advance()) yield;
    while (!this.hasAllRows) {
      this.addRows();
      const part = this.next.find(({ table }) => table.rows.end > this.shownRows);
      if (part === undefined) continue;
      while (!part.table.advance()) yield;
      this.next = this.next.filter((other) => other !== part);
      // A frame can have shown others with the same rows meanwhile.
      const { end, start } = part.table.rows;
      const isNext = start === this.shownRows || this.parts.some(({ table: { rows } }) => rows.start === start);
      if (isNext && end > this.shownRows) this.show(part);
    }
    return this.parts;
  }

  /** The row at the other end of the stroke that starts at a row, or -1. */
  findNext(row: number, part?: PathLevels): number {
    for (const { connectsGaps, mask, table } of part === undefined ? this.parts : [part]) {
      const next = row < table.rows.end ? table.findNext(row, mask, connectsGaps, part === undefined) : -1;
      if (next >= 0) return next;
    }
    return -1;
  }

  /** Frames come before new rows, and these before parts that only join others. */
  private findWork(hasTime: boolean): PathLevels | undefined {
    const isWaiting = ({ isSettled }: PathLevels) => !isSettled;
    return this.parts.find(isWaiting) ?? this.next.find((part) => isWaiting(part) && part.table.rows.end > this.shownRows) ??
      (hasTime ? [...this.next].reverse().find(isWaiting) : undefined);
  }

  /** Gives the new rows a part, together with a few that came before them. More rows get one in small steps. */
  private addRows(): void {
    const { parts, rowCount, shownRows } = this;
    // The rows before them have to be there first.
    if (shownRows === rowCount || !parts[0]!.table.isReady || this.next.some(({ table }) => table.rows.end > shownRows)) return;
    const from = this.next.at(-1)?.table.rows.end ?? 0;
    const starts = [...parts.map(({ table }) => table.rows.start), shownRows].filter((start) => start >= from);
    const start = starts.find((row) => rowCount - row <= DIRECT_ROWS);
    if (start !== undefined) {
      const part = this.create(start, rowCount);
      part.table.finish();
      this.show(part);
      return;
    }
    // The time to sort them depends on their number, unless there are too many parts to draw.
    this.prepare((parts.length >= MAX_PARTS ? this.findJoined(rowCount) : starts.find((row) => shownRows - row <= rowCount - shownRows)) ?? shownRows, rowCount);
  }

  private joinParts(): void {
    const { shownRows } = this;
    const start = this.findJoined(shownRows);
    if (start !== undefined) this.prepare(start, shownRows);
  }

  /** Where the first part starts that has enough rows behind it, and that no other one takes the place of. */
  private findJoined(last: number): number | undefined {
    const isReplaced = (row: number) => this.next.some(({ table: { rows: { end, start } } }) => start <= row && end > row);
    return this.parts.map(({ table: { rows } }) => rows).find((rows) => hasManyBehind(rows, last) && !isReplaced(rows.start))?.start;
  }

  /** Starts to work on a part with these rows. It takes the place of smaller ones that others wait for. */
  private prepare(start: number, end: number): void {
    const part = this.create(start, end);
    part.isShown = false;
    this.next = replaceRows(this.next, part);
  }

  private create(start: number, end: number): PathLevels {
    const { columns, connectsGaps, mask, parts } = this;
    const leads = start === 0 ? null : parts.filter(({ table: { rows } }) => rows.start < start).at(-1)!.leads;
    return new PathLevels(new PathTable(columns, { end, leads, start }), mask, connectsGaps);
  }

  private show(part: PathLevels): void {
    part.isShown = true;
    this.parts = replaceRows(this.parts, part);
  }
}

/** Whether a part of the rows has to join the ones behind it, up to the row `last`. */
export const hasManyBehind = ({ end, start }: { readonly end: number; readonly start: number }, last: number): boolean =>
  last - end >= Math.max(DIRECT_ROWS, (end - start) * TAIL_SHARE);

/** Puts a part in the place of the ones with the same rows. */
function replaceRows(parts: readonly PathLevels[], part: PathLevels): readonly PathLevels[] {
  const { end, start } = part.table.rows;
  return [...parts.filter(({ table: { rows } }) => rows.start < start), part, ...parts.filter(({ table: { rows } }) => rows.start >= end)];
}
