export type ParallelFastAxisKey = string;

export interface ParallelFastRange {
  max: number;
  min: number;
}

export interface ParallelFastSelectionSource {
  readonly datasetKey?: string;
  readonly fieldKey?: string;
  readonly tableKey?: string;
}

export interface ParallelFastAxisSpec {
  /** The categories in the order they appear on the axis. */
  categories?: readonly ParallelFastCategorySpec[];
  /** How the values are read: as numbers, categories, booleans or times. */
  kind?: ParallelFastAxisKind;
  /** Column key. */
  key: ParallelFastAxisKey;
  /** Name shown to the user. */
  label?: string;
  /** Where the column comes from. Returned with selections. */
  source?: ParallelFastSelectionSource;
  /** Unit shown after the label. */
  unit?: string;
}

export type ParallelFastAxisKind =
  | 'numeric'
  | 'categorical'
  | 'boolean'
  | 'datetime-ns';

export interface ParallelFastCategorySpec {
  label?: string;
  order?: number;
  value: boolean | number | string;
}

export interface ParallelFastPlotSpec {
  axes: readonly ParallelFastAxisSpec[];
}

export type ParallelFastNumericArray =
  | Float32Array
  | Float64Array
  | Uint8Array
  | Uint16Array
  | Uint32Array
  | Int8Array
  | Int16Array
  | Int32Array;
export type ParallelFastValueArray =
  | ParallelFastNumericArray
  | readonly (bigint | boolean | number | string | null | undefined)[];
export type ParallelFastColorArray =
  | Uint8Array
  | ParallelFastRgbaView
  | readonly (`#${string}` | string | null | undefined)[];
export interface ParallelFastRgbaView {
  readonly __parallelCompactGetPackedRgba?: (sourceIndex: number) => number;
  readonly __parallelCompactRgbaView: true;
  readonly [index: number]: number;
  readonly length: number;
}
export type ParallelFastOpacityArray =
  | Float32Array
  | Float64Array
  | readonly (number | null | undefined)[];

export interface ParallelFastEncodedCategory {
  encoded: number;
  label: string;
  value: string;
}

export interface ParallelFastAxisMetadataBase {
  domain: ParallelFastRange;
  key: ParallelFastAxisKey;
  kind: ParallelFastAxisKind;
  label: string;
  source?: ParallelFastSelectionSource;
  unit?: string;
}

export interface ParallelFastNumericAxisMetadata
  extends ParallelFastAxisMetadataBase {
  kind: 'numeric';
}

export interface ParallelFastCategoricalAxisMetadata
  extends ParallelFastAxisMetadataBase {
  categories: readonly ParallelFastEncodedCategory[];
  kind: 'categorical' | 'boolean';
}

export interface ParallelFastDatetimeNsAxisMetadata
  extends ParallelFastAxisMetadataBase {
  datetimeOriginNs: string;
  datetimeOriginNsBigInt: bigint;
  epochNsValues: readonly (string | undefined)[];
  kind: 'datetime-ns';
}

export type ParallelFastAxisMetadata =
  | ParallelFastNumericAxisMetadata
  | ParallelFastCategoricalAxisMetadata
  | ParallelFastDatetimeNsAxisMetadata;

export interface ParallelFastColumns {
  /** Axis keys from left to right. */
  axisOrder: readonly ParallelFastAxisKey[];
  /** Label, kind, unit and range of each axis. */
  axes?: readonly ParallelFastAxisSpec[];
  /** One color per row. */
  color?: ParallelFastColorArray;
  /** `'rgba8'` for four bytes per row, `'hex'` for CSS hex strings. */
  colorFormat?: 'rgba8' | 'hex';
  /** One stable id per row. */
  ids: readonly string[];
  /** One opacity per row, from 0 to 1. */
  opacity?: ParallelFastOpacityArray;
  /** Source rows to highlight before the user filters. */
  preselectedSourceIndices?: Uint32Array;
  /** Your own record keys per source row, for looking up the original records. */
  recordIdentityBySourceIndex?: readonly {
    id: string;
    sourceIndex: number;
    table: string;
  }[];
  /** Name of the table each source row came from. */
  tableBySourceIndex?: readonly string[];
  /** The values of each axis, one per row. */
  valuesByAxis: Readonly<Record<ParallelFastAxisKey, ParallelFastValueArray>>;
}
