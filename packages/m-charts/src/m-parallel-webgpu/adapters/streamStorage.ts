import type {
  ParallelBuffers,
  ParallelFastColumns,
  ParallelSelectedRecord,
  ParallelWebgpuPackedPage,
} from '../../m-parallel/core/index.js';
import { changeAxisMetadata, createTimeMetadata, getAxisTimes } from '../../m-parallel/core/axisTimes.js';
import { createParallelBatchBuffers, type ParallelAxisEncoder } from '../../m-parallel/core/buffers.js';
import { boundParallelBuffers } from '../../m-parallel/core/keptLineCounts.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { createReadonlyArrayView, GrowingColumn, PartList, Parts, type NumberColumn } from '../../plot-engine/core/growingColumn.js';
import type { ParallelWebgpuStreamBatch, ParallelWebgpuStreamSource } from './streaming.js';

type Values = ParallelBuffers['rawValuesByAxis'][string];
type Colors = NonNullable<ParallelBuffers['styleBuffers']>['color'];
type AxisMetadata = NonNullable<ParallelBuffers['axisMetadataByAxis']>[string];
type TimeMetadata = Extract<AxisMetadata, { readonly kind: 'datetime-ns' }>;
type Identities = Pick<ParallelFastColumns, 'recordIdentityBySourceIndex' | 'tableBySourceIndex'>;
/** What all batches have in common. */
interface BatchShape { readonly axisOrder: readonly string[]; readonly hasColor: boolean; readonly hasPages: boolean }
interface CompactValues { readonly [row: number]: number; readonly __parallelCompactGetValue?: (row: number) => number; readonly length: number }

const readValue = (values: CompactValues, row: number) => values.__parallelCompactGetValue?.(row) ?? values[row]!;

/** The values of one axis. Compact views of a decoder stay as they are, because numbers take more memory. */
class AxisValues {
  private readonly parts: Parts<CompactValues> | null;
  private column: GrowingColumn | null = null;

  constructor(first: Values, private readonly capacity: number, private readonly isExpected: boolean) {
    this.parts = ArrayBuffer.isView(first) ? null : new Parts();
    if (ArrayBuffer.isView(first)) this.column = new GrowingColumn<NumberColumn>(first, capacity, { isExpected });
  }

  append(values: Values): void {
    if (this.parts !== null) {
      this.parts.add(ArrayBuffer.isView(values) ? values.slice() : values, values.length);
    } else if (this.column!.accepts(values)) {
      this.column!.append(values);
    } else {
      // Doubles hold the numbers of all other types.
      const doubles = Float64Array.from({ length: values.length }, (_, row) => readValue(values, row));
      if (!this.column!.accepts(doubles)) {
        const wider = new GrowingColumn<NumberColumn>(doubles, this.capacity, { isExpected: this.isExpected });
        wider.append(Float64Array.from(this.column!.view() as Float64Array));
        this.column = wider;
      }
      this.column!.append(doubles);
    }
  }

  /** The values of the first rows. */
  view(rowCount: number): Values {
    const { parts } = this;
    if (parts === null) return this.column!.view(0, rowCount) as Values;
    const getValue = (row: number) => parts.read(row, readValue) ?? Number.NaN;
    return createCompactView({ __parallelCompactGetValue: getValue, __parallelCompactNumericView: true, length: rowCount }, getValue) as Values;
  }
}

/** The exact times of one axis. */
class ExactTimes {
  private isWhole = true;
  private readonly column: GrowingColumn<BigInt64Array>;
  /** Used once a batch has a time that does not fit into 64 bits. */
  private texts: PartList<string | undefined> | null = null;

  constructor(capacity: number, isExpected: boolean) {
    this.column = new GrowingColumn(new BigInt64Array(0), capacity, { isExpected });
  }

  append(metadata: TimeMetadata, start: number): void {
    const times = getAxisTimes(metadata);
    if (this.texts === null && times !== undefined) {
      this.column.append(times.epochs);
      this.isWhole &&= times.isWhole;
      return;
    }
    if (this.texts === null) {
      this.texts = new PartList();
      if (start > 0) this.texts.append(createTimeMetadata(metadata, { epochs: this.column.view(0, start), isWhole: this.isWhole }).epochNsValues);
    }
    this.texts.append(metadata.epochNsValues);
  }

  /** What is known about the axis, with the times of the first rows instead of those of a batch. */
  describe(metadata: TimeMetadata, rowCount: number): AxisMetadata {
    if (this.texts !== null) return changeAxisMetadata(metadata, { epochNsValues: this.texts.view(0, rowCount) });
    return changeAxisMetadata(metadata, {}, { epochs: this.column.view(0, rowCount), isWhole: this.isWhole });
  }
}

/** Four bytes per row, or compact views of a decoder. */
class RowColors {
  private readonly column: GrowingColumn<Uint8Array> | null;
  private readonly parts = new Parts<Colors>();

  constructor(first: Colors, capacity: number, isExpected: boolean) {
    this.column = first instanceof Uint8Array ? new GrowingColumn(first, capacity, { isExpected, width: 4 }) : null;
  }

  append(colors: Colors): void {
    if (this.column === null) this.parts.add(colors, colors.length / 4);
    else this.column.append(colors instanceof Uint8Array ? colors : Uint8Array.from(colors));
  }

  /** The colors of the first rows. */
  view(rowCount: number): Colors {
    const { column, parts } = this;
    if (column !== null) return column.view(0, rowCount);
    const readChannel = (channel: number) => (colors: Colors, row: number) => colors[row * 4 + channel] ?? 0;
    const channels = [0, 1, 2, 3].map(readChannel);
    const readColor = (colors: Colors, row: number) => {
      const packed = '__parallelCompactGetPackedRgba' in colors ? colors.__parallelCompactGetPackedRgba : undefined;
      return packed?.(row) ?? (channels[0]!(colors, row) | channels[1]!(colors, row) << 8 | channels[2]!(colors, row) << 16 | channels[3]!(colors, row) << 24) >>> 0;
    };
    return createCompactView({
      __parallelCompactGetPackedRgba: (row: number) => parts.read(row, readColor) ?? 0, __parallelCompactRgbaView: true, length: rowCount * 4,
    }, (index) => parts.read(index >>> 2, channels[index & 3]!) ?? 0) as Colors;
  }
}

/** Reads numbers in place of the elements of an array. Its own properties are quick to reach. */
function createCompactView<T extends { readonly length: number }>(properties: T, getValue: (index: number) => number): unknown {
  return new Proxy(properties, {
    get(target, property) {
      if (property in target) return target[property as keyof T];
      return typeof property === 'string' && /^\d+$/u.test(property) && Number(property) < target.length ? getValue(Number(property)) : undefined;
    },
  });
}

/** The rows of a stream. A batch costs what it has, never what is already there. */
export class ParallelStreamStorage {
  /** Rows that the source has announced, or room that doubles as they arrive. */
  capacity: number;
  count = 0;
  private readonly axes: Map<string, AxisValues>;
  private readonly axisTimes = new Map<string, ExactTimes>();
  private colors: RowColors | null;
  /** What the values of the axes stand for, which all batches share. */
  private readonly encoders = new Map<string, ParallelAxisEncoder>();
  private axisMetadata: ParallelBuffers['axisMetadataByAxis'];
  /** The parts of the first buffers that hold no rows. */
  private readonly first: ParallelBuffers;
  private hasIdentities = false;
  private readonly identities = new Parts<Identities>();
  private readonly ids = new PartList<string>();
  private readonly packedPages: ParallelWebgpuPackedPage[] = [];
  private readonly preselected = new GrowingColumn(new Uint32Array(0), 1024);
  private readonly shape: BatchShape;
  private shown: ParallelBuffers | null = null;
  private shownPages = 0;

  constructor(batch: ParallelWebgpuStreamBatch, private readonly source: ParallelWebgpuStreamSource) {
    const { axisOrder, color } = batch.columns;
    const count = validateBatch(batch.columns, null);
    this.shape = { axisOrder, hasColor: color !== undefined, hasPages: batch.packedPage !== undefined };
    this.capacity = Math.max(count, source.expectedCount ?? source.initialCapacity ?? 1024);
    const isExpected = source.expectedCount !== undefined;
    const first = this.encode(batch.columns);
    this.first = { ...first, ids: [], rawValuesByAxis: {}, recordIdentityBySourceIndex: undefined, styleBuffers: undefined };
    this.axes = new Map(first.axisOrder.map((axis) => [axis, new AxisValues(first.rawValuesByAxis[axis]!, this.capacity, isExpected)]));
    this.colors = first.styleBuffers === undefined ? null : new RowColors(first.styleBuffers.color, this.capacity, isExpected);
    this.add(first, batch);
  }

  /** Returns the number of new rows. */
  append(batch: ParallelWebgpuStreamBatch): number {
    const count = validateBatch(batch.columns, this.shape);
    if (count === 0) return 0;
    if ((batch.packedPage !== undefined) !== this.shape.hasPages) {
      throw new Error('Every streamed parallel batch must consistently supply packed pages.');
    }
    this.add(this.encode(batch.columns), batch);
    return count;
  }

  /** The first rows, or all rows so far, without a copy of their values. */
  getBuffers(count = this.count): ParallelBuffers {
    const { colors, first, identities, packedPages, shown, source } = this;
    if (shown?.recordCount === count) return shown;
    const all = this.preselected.view();
    const preselected = count === this.count ? all : all.filter((row) => row < count);
    const ids = source.idAt === undefined ? this.ids.view(0, count) : createReadonlyArrayView(count, source.idAt);
    const buffers: ParallelBuffers = {
      ...first,
      axisMetadataByAxis: this.getAxisMetadata(count),
      domainsByAxis: source.domainsByAxis,
      ids,
      missingValueCountByAxis: source.missingValueCountByAxis ?? first.missingValueCountByAxis,
      preselectedCount: preselected.length,
      preselectedSourceIndices: preselected,
      rawValuesByAxis: Object.fromEntries([...this.axes].map(([axis, values]) => [axis, values.view(count)])),
      recordCount: count,
      recordIdentityBySourceIndex: !this.hasIdentities ? undefined : createReadonlyArrayView(count, (sourceIndex) =>
        identities.read(sourceIndex, (part, row): ParallelSelectedRecord => ({
          ...(part.recordIdentityBySourceIndex?.[row] ?? {
            id: ids[sourceIndex] ?? String(sourceIndex), table: part.tableBySourceIndex?.[row] ?? '',
          }),
          sourceIndex,
        }))),
      styleBuffers: colors === null ? undefined : {
        color: colors.view(count), colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: count,
      },
      ...(packedPages.length > 0 && {
        webgpuPackedData: {
          async *createPages() {
            for (const page of packedPages) if (page.start < count) yield page;
          },
          streamingCapacity: this.capacity,
        },
      }),
    };
    boundParallelBuffers.add(buffers);
    if (shown !== null && shown.recordCount < count) {
      markAppended(buffers, shown);
      for (const axis of this.axes.keys()) markAppended(buffers.rawValuesByAxis[axis]!, shown.rawValuesByAxis[axis]!);
      if (buffers.styleBuffers && shown.styleBuffers) markAppended(buffers.styleBuffers, shown.styleBuffers);
    }
    return this.shown = buffers;
  }

  /** The packed pages since the last call. */
  takePackedPages(): ParallelWebgpuPackedPage[] {
    const pages = this.packedPages.slice(this.shownPages);
    this.shownPages = this.packedPages.length;
    return pages;
  }

  private add(buffers: ParallelBuffers, { columns, packedPage }: ParallelWebgpuStreamBatch): void {
    const { recordCount } = buffers;
    if (packedPage !== undefined) {
      validatePackedPage(packedPage, this.count, recordCount, columns.axisOrder.length);
      this.packedPages.push(packedPage);
    }
    for (const [axis, values] of this.axes) values.append(buffers.rawValuesByAxis[axis]!);
    this.axisMetadata = buffers.axisMetadataByAxis;
    for (const [axis, metadata] of Object.entries(buffers.axisMetadataByAxis ?? {})) {
      if (metadata.kind !== 'datetime-ns') continue;
      const times = this.axisTimes.get(axis) ?? new ExactTimes(this.capacity, this.source.expectedCount !== undefined);
      times.append(metadata, this.count);
      this.axisTimes.set(axis, times);
    }
    // One batch without colors takes them from all rows.
    if (buffers.styleBuffers === undefined) this.colors = null;
    this.colors?.append(buffers.styleBuffers!.color);
    if (this.source.idAt === undefined) this.ids.append(columns.ids);
    const { recordIdentityBySourceIndex, tableBySourceIndex } = columns;
    if (recordIdentityBySourceIndex !== undefined) this.hasIdentities = true;
    this.identities.add({ recordIdentityBySourceIndex, tableBySourceIndex }, recordCount);
    if (buffers.preselectedCount > 0) this.preselected.append(buffers.preselectedSourceIndices.map((row) => this.count + row));
    this.count += recordCount;
    while (this.capacity < this.count) this.capacity = Math.max(this.count, this.capacity * 2);
  }

  /** A later batch can bring more categories. */
  private getAxisMetadata(count: number): ParallelBuffers['axisMetadataByAxis'] {
    return this.axisMetadata && Object.fromEntries(Object.entries(this.axisMetadata).map(([axis, metadata]) =>
      [axis, metadata.kind === 'datetime-ns' ? this.axisTimes.get(axis)!.describe(metadata, count) : metadata]));
  }

  private encode(columns: ParallelFastColumns): ParallelBuffers {
    const { domainsByAxis, missingValueCountByAxis } = this.source;
    return createParallelBatchBuffers(columns, {
      preparedDomainsByAxis: domainsByAxis, preparedMissingValueCountByAxis: missingValueCountByAxis, trustedEncodedTypedColumns: true,
    }, this.encoders);
  }
}

function validatePackedPage(
  page: ParallelWebgpuPackedPage | undefined,
  expectedStart: number,
  expectedCount: number,
  axisCount: number,
): void {
  if (page === undefined) return;
  if (page.start !== expectedStart || page.count !== expectedCount) {
    throw new Error(
      `Streamed parallel packed page starts at ${page.start} with ${page.count} records; expected ${expectedStart} with ${expectedCount}.`,
    );
  }
  const expectedValueWords = Math.max(
    1,
    Math.ceil((expectedCount * axisCount) / 2),
  );
  if (page.values.length !== expectedValueWords) {
    throw new Error(
      `Streamed parallel packed values contain ${page.values.length} words; expected ${expectedValueWords}.`,
    );
  }
  const expectedStyleWords = Math.max(1, Math.ceil(expectedCount / 2));
  if (page.densityStyles.length !== expectedStyleWords) {
    throw new Error(
      `Streamed parallel packed styles contain ${page.densityStyles.length} words; expected ${expectedStyleWords}.`,
    );
  }
}

function validateBatch(
  columns: ParallelFastColumns,
  previous: BatchShape | null,
): number {
  const count = columns.ids.length;
  if (columns.axisOrder.length === 0) {
    throw new Error('A streamed parallel batch requires at least one axis.');
  }
  if (
    previous !== null &&
    (previous.axisOrder.length !== columns.axisOrder.length ||
      previous.axisOrder.some((axis, index) => axis !== columns.axisOrder[index]))
  ) {
    throw new Error('Every streamed parallel batch must use the same axis order.');
  }
  for (const axis of columns.axisOrder) {
    const values = columns.valuesByAxis[axis];
    if (values?.length !== count) {
      throw new Error(`Streamed parallel axis "${axis}" does not match the batch count.`);
    }
    if (
      !ArrayBuffer.isView(values) &&
      !(typeof values === 'object' && '__parallelCompactNumericView' in values)
    ) {
      throw new Error(
        `Streamed parallel axis "${axis}" must already be a numeric typed column.`,
      );
    }
  }
  if (columns.opacity !== undefined && columns.opacity.length !== count) {
    throw new Error('Streamed parallel opacity does not match the batch count.');
  }
  const colorStride = columns.colorFormat === 'rgba8' ||
      (columns.colorFormat === undefined && columns.color?.length === count * 4)
    ? 4
    : 1;
  if (columns.color !== undefined && columns.color.length !== count * colorStride) {
    throw new Error('Streamed parallel color does not match the batch count.');
  }
  if (
    previous !== null &&
    previous.hasColor !== (columns.color !== undefined)
  ) {
    throw new Error('Every streamed parallel batch must consistently supply color.');
  }
  return count;
}
