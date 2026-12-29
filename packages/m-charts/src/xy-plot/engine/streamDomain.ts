import { getValueRows, setValueRowsFrom } from '../../client-data-view/core/formulaColumn.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { XyEncodedAxis } from '../core/encodedAxis.js';
import { createPaddedXyDomainRange, encodedRange, hasNumber, observedRange, type XyDataDomain } from '../core/transforms.js';
import type { XyPlotSpec, XyRange, XyTypedNumericArray } from '../core/types.js';
import type { XyStreamStorage } from './streamColumns.js';
import type { XyStreamChart, XyStreamColumns } from './streaming.js';
import type { XyStreamView } from './streamView.js';

type StreamAxes = NonNullable<XyStreamColumns['axisByColumn']>;
type StreamPositions = Pick<XyStreamColumns, 'axisByColumn' | 'x' | 'xKey' | 'y'>;

interface StreamDomainOptions {
  readonly chart: XyStreamChart;
  /** The range that the source gives, which nothing changes. */
  readonly given?: XyDataDomain;
  readonly spec: XyPlotSpec;
  readonly storage: XyStreamStorage;
}

/** @internal The range of the rows that the chart of a stream has. Later ones can wait for other charts. */
export class StreamDomain {
  /** The range of what the chart shows, which differs from the one of the source when a client view calculates positions. */
  shown: XyDataDomain;
  private axes?: StreamAxes;
  /** Rows of the source whose range is known. */
  private count = 0;
  private readonly given?: XyDataDomain;
  private source: XyDataDomain;
  private readonly sourceRanges: StreamRanges;
  private shownRanges: StreamRanges;
  /** Rows of the view whose range is known. */
  private viewCount = 0;
  private readonly waiting: { readonly axes?: StreamAxes; end: number; readonly start: number }[] = [];

  /** The storage has the first batch. */
  constructor(private readonly options: StreamDomainOptions) {
    const { given, storage } = options;
    this.given = given;
    this.shownRanges = this.sourceRanges = this.createRanges();
    this.add(storage.count, storage.axisByColumn);
    this.shown = this.source = given ?? { x: { max: 1, min: 0 }, yByPlot: {} };
    this.admit(storage.count);
  }

  /** The storage has another batch, with the axes that describe it. */
  add(count: number, axes: StreamAxes | undefined): void {
    const last = this.waiting.at(-1);
    if (last !== undefined && last.axes === undefined && axes === undefined) last.end += count;
    else {
      const start = last?.end ?? this.count;
      this.waiting.push({ axes, end: start + count, start });
    }
  }

  /** The chart gets the first `rowCount` rows. */
  admit(rowCount: number): void {
    const { given, options: { storage }, sourceRanges, waiting } = this;
    while (this.count < rowCount) {
      const { axes, end, start } = waiting[0]!;
      this.axes = axes ?? this.axes;
      if (given === undefined) {
        // The encoding of a batch describes the range of all its rows. A batch without one still has the categories of the last one.
        const isDescribed = axes !== undefined && end <= rowCount;
        const { x, xKey, y } = storage.getColumns(isDescribed ? start : this.count, Math.min(end, rowCount));
        this.source = sourceRanges.extend({ axisByColumn: isDescribed ? axes : mapAxes(this.axes, () => undefined), x, xKey, y });
      }
      this.count = Math.min(end, rowCount);
      if (end <= rowCount) waiting.shift();
    }
    if (this.axes !== undefined) storage.axisByColumn = this.describeAxes(this.axes);
    if (this.shownRanges === sourceRanges) this.shown = this.source;
  }

  /** The chart shows these positions of a client view. With `keepsPositions`, the rows so far stay where they are. */
  showView({ evaluation: { interactionColumns: columns, transformedX, transformedYKeys }, hasOwnPositions }: XyStreamView, keepsPositions: boolean): void {
    if (this.given !== undefined) return;
    const { sourceRanges } = this;
    if (!hasOwnPositions) {
      this.shownRanges = sourceRanges;
      this.shown = this.source;
      return;
    }
    if (this.shownRanges === sourceRanges || !keepsPositions) {
      this.shownRanges = this.createRanges();
      this.viewCount = 0;
    }
    const { axisByColumn, xKey } = columns as XyStreamColumns;
    // The axes of the source have some space around their numbers already.
    const axes = mapAxes(axisByColumn, (key, range) => (key === xKey ? transformedX : transformedYKeys.has(key)) ? range : sourceRanges.byColumn.get(key));
    this.shown = this.shownRanges.extend(skipRows(columns, this.viewCount, axes));
    this.viewCount = columns.x.length;
  }

  /** `current`, and what the chart shows. */
  expandRange(id: string | null, current: XyRange, fitted: XyRange): XyRange {
    return this.shownRanges.expandRange(id, current, fitted);
  }

  private createRanges(): StreamRanges {
    return new StreamRanges(this.options.spec, this.options.chart);
  }

  private describeAxes(axes: StreamAxes): StreamAxes {
    const { options: { chart: { getYKeys }, spec, storage: { xKey } }, source } = this;
    const ranges = new Map(spec.plots.flatMap((plot) => {
      const range = source.yByPlot[plot.id];
      return range === undefined ? [] : getYKeys(plot).map((key) => [key, range] as const);
    }));
    if (xKey !== undefined) ranges.set(xKey, ranges.get(xKey) ?? source.x);
    return mapAxes(axes, (key, range) => ranges.get(key) ?? range)!;
  }
}

function mapAxes(axes: StreamAxes | undefined, getRange: (key: string, range: XyRange) => XyRange | undefined): StreamAxes | undefined {
  return axes && Object.fromEntries(Object.entries(axes).map(([key, axis]) => [key, { ...axis, domain: getRange(key, axis.domain) } as XyEncodedAxis]));
}

/** @internal The positions of the rows from about `start` on, also of the ones that a filter hides. */
export function skipRows(columns: StreamPositions, start: number, axisByColumn = columns.axisByColumn): StreamPositions {
  const { x, xKey, y } = columns;
  // A row mask starts at a multiple of 32. The range has the rows before `start` already.
  const from = start - start % 32;
  const rest = { axisByColumn, x: x.subarray(from), xKey, y: Object.fromEntries(Object.entries(y).map(([key, values]) => [key, values.subarray(from)])) };
  setValueRowsFrom(from, columns, rest, [[x, rest.x], ...Object.entries(y).map(([key, values]) => [values, rest.y[key]!] as const)]);
  return rest;
}

/**
 * Merges raw extrema before it adds space around them. A single timestamp can have a large temporary display range, which
 * must not become part of the observed data.
 */
class StreamRanges {
  /** The numbers of each column with an encoding. */
  readonly byColumn = new Map<string, XyRange>();
  private readonly byPlot = new Map<string | null, XyRange>();

  constructor(private readonly spec: XyPlotSpec, private readonly chart: XyStreamChart) {}

  /** The range of the rows so far and the ones of `columns`. */
  extend(columns: StreamPositions): XyDataDomain {
    const { chart: { getYKeys, needsX = false }, spec } = this;
    const { x, xKey, y } = columns;
    return {
      x: this.extendPlot(null, columns, [[x, xKey, getValueRows(columns, [x])]]),
      yByPlot: Object.fromEntries(spec.plots.map((plot) => [
        plot.id,
        this.extendPlot(
          plot.id, columns, getYKeys(plot).map((yKey) => [y[yKey]!, yKey, getValueRows(columns, needsX ? [x, y[yKey]] : [y[yKey]])] as const), needsX ? x : undefined,
        ),
      ])),
    };
  }

  expandRange(id: string | null, current: XyRange, fitted: XyRange): XyRange {
    const extent = this.byPlot.get(id);
    if (!extent) return current;
    // Don't expand a supplied viewport to include provisional singleton padding.
    return mergeRanges(current, extent.min === extent.max ? extent : fitted);
  }

  /** `rows` are the ones that a formula has a value for. */
  private extendPlot(
    id: string | null, { axisByColumn }: StreamPositions, columns: readonly (readonly [XyTypedNumericArray, key: string | undefined, rows: RowMask | null])[], x?: XyTypedNumericArray,
  ): XyRange {
    const getAxis = (key: string | undefined) => key === undefined ? undefined : axisByColumn?.[key];
    // The encoded range also counts rows without a finite X.
    const readRange = (own: XyEncodedAxis | undefined) =>
      x !== undefined && own?.kind !== 'categorical' && own?.kind !== 'boolean' ? undefined : encodedRange(own);
    for (const [values, key, rows] of columns) {
      const own = readRange(getAxis(key));
      const range = own === undefined ? observedRange(values, rows ?? undefined, x) : hasNumber(values, rows ?? undefined) ? own : undefined;
      if (range === undefined) continue;
      addRange(this.byPlot, id, range);
      if (key !== undefined) addRange(this.byColumn, key, range);
    }
    const axis = getAxis(columns[0]?.[1]);
    const extent = this.byPlot.get(id);
    if (extent && extent.min === extent.max) {
      // A stream may stay at one timestamp. Use a local display range until
      // the first distinct value arrives, as the schema encoder does.
      const unit = Math.max(1, Math.abs(extent.min) * Number.EPSILON);
      return createPaddedXyDomainRange({ min: extent.min - unit, max: extent.max + unit }, axis);
    }
    return createPaddedXyDomainRange(extent ?? readRange(axis) ?? { min: 0, max: 1 }, axis);
  }
}

function addRange<Key>(ranges: Map<Key, XyRange>, key: Key, range: XyRange): void {
  const known = ranges.get(key);
  ranges.set(key, known ? mergeRanges(known, range) : range);
}

function mergeRanges(current: XyRange, next: XyRange): XyRange {
  return { min: Math.min(current.min, next.min), max: Math.max(current.max, next.max) };
}
