export type HistogramParameterKey = string;
export type HistogramSubplotId = string;
export type HistogramTableKey = string;

export type HistogramNumericArray =
  | Float32Array
  | Float64Array
  | Uint8Array
  | Uint16Array
  | Uint32Array;
export type HistogramSourceIndexArray = Uint32Array;
export type HistogramColorArray = Uint8Array | Uint32Array;
export type HistogramColorFormat = 'rgba8' | 'rgba32';

export type HistogramParameterKind =
  | 'numeric'
  | 'datetime-ns'
  | 'categorical'
  | 'boolean';

export type HistogramDataMode = 'histogram' | 'bar';
export type HistogramBinSizeMode = 'continuous' | 'fixed-category';
export type HistogramBinSizeAdjustment = 'none' | 'increase' | 'decrease' | 'set';
export type HistogramContinuousBinResolutionStatus =
  | 'applied'
  | 'clamped'
  | 'defaulted'
  | 'warned';

export type HistogramSelectionKind = 'replace' | 'append';
export type HistogramSelectionTool = 'rectangle' | 'lasso' | 'programmatic';
export type HistogramSourceIndicesStatus = 'available' | 'pending' | 'unavailable';

export type HistogramViewportChangeReason =
  | 'stream'
  | 'fit'
  | 'initial'
  | 'reset'
  | 'wheel'
  | 'drag'
  | 'rectangle-zoom'
  | 'programmatic';

export type HistogramViewportChangePhase = 'preview' | 'commit';

export interface HistogramRange {
  readonly max: number;
  readonly min: number;
}

export interface HistogramSelectionSource {
  readonly datasetKey?: string;
  readonly fieldKey?: string;
  readonly tableKey?: string;
}

export interface HistogramCategorySpec {
  readonly encoded: number;
  readonly label: string;
  readonly order?: number;
  readonly value: boolean | number | string;
}

export interface HistogramParameterSpec {
  /** The categories in the order of their bars, with the number stored in the column. */
  readonly categories?: readonly HistogramCategorySpec[];
  /** Time that the stored values count from, in nanoseconds since 1970. */
  readonly datetimeOriginNs?: string;
  /** Lossless semantic values when the column stores millisecond offsets. */
  readonly epochNsValues?: readonly string[];
  /** Milliseconds per stored unit of a time column. */
  readonly encodedScaleMs?: number;
  /** Smallest and largest value to show. Read from the data without it. */
  readonly domain?: HistogramRange;
  /** Column key. */
  readonly key: HistogramParameterKey;
  /** How the values are read: as numbers, categories, booleans or times. */
  readonly kind: HistogramParameterKind;
  /** Name shown to the user. */
  readonly label: string;
  /** Where the column comes from. Returned with selections. */
  readonly source?: HistogramSelectionSource;
  /** Names of the tables that have this column. */
  readonly sourceTables?: readonly HistogramTableKey[];
  /** Unit shown after the label. */
  readonly unit?: string;
}

export interface HistogramSubplotSpec {
  /** Unique id of the subplot. */
  readonly id: HistogramSubplotId;
  /** Label of the subplot. */
  readonly label: string;
  /** The parameter it shows. */
  readonly parameterKey: HistogramParameterKey;
}

export interface HistogramPlotSpec {
  /** `'histogram'` counts the rows: numbers in bins, categories with one bar each. `'bar'` draws bars that you counted yourself. */
  readonly mode: HistogramDataMode;
  /** The columns that can be shown, with their kind, label and unit. */
  readonly parameters: readonly HistogramParameterSpec[];
  /** One entry per subplot, stacked from top to bottom. */
  readonly subplots: readonly HistogramSubplotSpec[];
}

export interface HistogramSubplotViewport {
  readonly x: HistogramRange;
  readonly y: HistogramRange;
}

export interface HistogramViewport {
  /** Visible x and y range of each subplot. */
  readonly subplotById: Readonly<Record<HistogramSubplotId, HistogramSubplotViewport>>;
}

export type HistogramValueColumn =
  | HistogramNumericArray
  | readonly (bigint | boolean | number | string | null | undefined)[];

export interface HistogramDisplayField {
  readonly key: string;
  readonly label: string;
}

export interface HistogramRecordIdentity {
  readonly id: string;
  readonly sourceIndex: number;
  readonly table?: HistogramTableKey;
}

export interface HistogramColumns {
  /** Optional row visibility bitset; source columns and indexes remain immutable. */
  readonly activeMask?: Uint32Array;
  /** One color per row, used to split the bars. */
  readonly color?: HistogramColorArray;
  /** `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. */
  readonly colorFormat?: HistogramColorFormat;
  /** Extra columns to show in your own details view. */
  readonly displayFields?: readonly HistogramDisplayField[];
  /** One stable id per row. */
  readonly ids: readonly string[];
  /** Column descriptions, when they are not part of the spec. */
  readonly parameters?: readonly HistogramParameterSpec[];
  /** Your own record keys per source row, for looking up the original records. */
  readonly recordIdentityBySourceIndex?: readonly HistogramRecordIdentity[];
  /** Source row of each entry, when the columns are a subset or in another order. */
  readonly sourceIndex?: HistogramSourceIndexArray;
  /** Name of the table each source row came from. */
  readonly tableBySourceIndex?: readonly HistogramTableKey[];
  /** The values of each parameter, one per row. */
  readonly valuesByParameter: Readonly<
    Record<HistogramParameterKey, HistogramValueColumn>
  >;
}

export interface HistogramBinSizeState {
  /** Whether the size was raised, lowered or set. */
  readonly adjustment?: HistogramBinSizeAdjustment;
  /** Width of a bin in the unit of the values. */
  readonly binSize: number;
  /** `'continuous'` for numbers and times, `'fixed-category'` for one bar per category. */
  readonly mode: HistogramBinSizeMode;
  /** The parameter it belongs to. */
  readonly parameterKey: HistogramParameterKey;
  /** The subplot it belongs to. */
  readonly subplotId: HistogramSubplotId;
}

export interface HistogramContinuousBinResolution {
  readonly effectiveBinSize: number;
  readonly effectiveVisibleBinCount: number;
  readonly hardMaxVisibleBinCount: number;
  readonly minBinSize: number;
  readonly requestedBinSize: number | null;
  readonly requestedVisibleBinCount: number | null;
  readonly softMaxVisibleBinCount: number;
  readonly status: HistogramContinuousBinResolutionStatus;
  readonly visibleRange: HistogramRange;
}

export interface HistogramBinMembershipSpan {
  readonly count: number;
  readonly offset: number;
  readonly sourceIndicesAvailable: boolean;
}

export interface HistogramBinDescriptor {
  readonly category?: HistogramCategorySpec;
  readonly center: number;
  readonly index: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly max: number;
  readonly min: number;
  readonly parameterKey: HistogramParameterKey;
  readonly source?: string;
  readonly subplotId: HistogramSubplotId;
  readonly table?: HistogramTableKey;
}

export interface HistogramColorStackSegment {
  readonly color: number;
  readonly count: number;
  readonly endCount: number;
  readonly startCount: number;
}

export interface HistogramBin {
  readonly descriptor: HistogramBinDescriptor;
  readonly hovered?: boolean;
  readonly membership?: HistogramBinMembershipSpan;
  readonly selectedCount?: number;
  readonly stack: readonly HistogramColorStackSegment[];
  readonly totalCount: number;
}

export interface HistogramBarBinInput {
  readonly category?: HistogramCategorySpec;
  readonly categoryEncoded?: number;
  readonly categoryLabel?: string;
  readonly categoryValue?: boolean | number | string;
  readonly colorStack?: readonly Pick<HistogramColorStackSegment, 'color' | 'count'>[];
  readonly count?: number;
  readonly max?: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly min?: number;
  readonly source?: string;
  readonly sourceIndexRange?: HistogramSourceIndexRange;
  readonly sourceIndices?: HistogramSourceIndexArray | readonly number[];
  readonly sourceMembership?: HistogramBinMembershipSpan;
  readonly table?: HistogramTableKey;
  readonly totalCount?: number;
}

export interface HistogramSourceIndexRange {
  readonly count: number;
  readonly start: number;
}

export interface HistogramBarSeries {
  readonly bins: readonly HistogramBarBinInput[];
  readonly label?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly parameter?: HistogramParameterSpec;
  readonly parameterKey: HistogramParameterKey;
  readonly parameterName?: string;
  readonly source?: string;
  readonly sourceIndices?: HistogramSourceIndexArray | readonly number[];
  readonly subplotId: HistogramSubplotId;
  readonly table?: HistogramTableKey;
}

export interface HistogramSubplotBins {
  readonly binCount: number;
  readonly bins: readonly HistogramBin[];
  readonly continuousBinResolution?: HistogramContinuousBinResolution;
  readonly dataMode: HistogramDataMode;
  readonly domain?: HistogramRange;
  readonly parameterKey: HistogramParameterKey;
  readonly sourceIndices?: HistogramSourceIndexArray;
  readonly sourceIndicesAvailable: boolean;
  readonly sourceIndicesState?: HistogramSourceIndicesStatus;
  readonly subplotId: HistogramSubplotId;
}

export interface HistogramAggregationBuildMetrics {
  readonly aggregateBuildMs?: number;
  readonly binCount: number;
  readonly colorSegmentCount: number;
  readonly excludedValueCount: number;
  readonly invalidValueCount: number;
  readonly missingValueCount: number;
  readonly outOfDomainValueCount: number;
  readonly sourceIndexCount: number;
  readonly totalCount: number;
}

export interface HistogramAggregationSet {
  readonly metrics: HistogramAggregationBuildMetrics;
  readonly mode: HistogramDataMode;
  readonly pointCount: number;
  readonly subplots: readonly HistogramSubplotBins[];
}

export interface HistogramCanvasPoint {
  readonly canvasX: number;
  readonly canvasY: number;
}

export interface HistogramBinRef {
  readonly bin: HistogramBinDescriptor;
  readonly count: number;
  readonly membership?: HistogramBinMembershipSpan;
  readonly sampleIds?: readonly string[];
  readonly source?: HistogramSelectionSource;
  readonly stack: readonly HistogramColorStackSegment[];
}

export interface HistogramHoverEvent {
  /** The hovered bar with its range and count. */
  readonly bin: HistogramBinRef;
  /** Position in the canvas, in CSS pixels. */
  readonly canvasPoint: HistogramCanvasPoint;
  /** Number of items that were compared. */
  readonly candidateCount: number;
  /** Time the lookup took. */
  readonly durationMs: number;
  /** Whether the hover stays when the pointer leaves. */
  readonly pinned: boolean;
  /** Whether the pointer, the keyboard or your code caused it. */
  readonly source: 'measure' | 'programmatic' | 'shift-hover';
}

export interface HistogramMeasurementReference extends HistogramBinRef {
  readonly canvasPoint?: HistogramCanvasPoint;
}

export interface HistogramMeasurementEvent {
  readonly current: HistogramMeasurementReference | null;
  readonly reference: HistogramMeasurementReference;
}

export interface HistogramSelectionEvent {
  /** The selected bars. */
  readonly binDescriptors: readonly HistogramBinDescriptor[];
  /** Time the lookup took. */
  readonly durationMs?: number;
  /** The selected bars as filters, for repeating the selection elsewhere. */
  readonly filters: readonly HistogramSelectionFilter[];
  /** How the new rows were combined with the previous selection. */
  readonly kind: HistogramSelectionKind;
  /** Ids of the first selected rows. */
  readonly sampleIds?: readonly string[];
  /** Number of selected bars. */
  readonly selectedBinCount: number;
  /** Number of rows in the selected bars. */
  readonly selectedSourceCount: number;
  /** Source rows of the selection. */
  readonly sourceIndices: HistogramSourceIndexArray;
  /** Whether `sourceIndices` lists the rows. */
  readonly sourceIndicesAvailable: boolean;
  /** Whether `sourceIndices` is ready, still being computed or not possible. */
  readonly sourceIndicesStatus?: HistogramSourceIndicesStatus;
  /** Id of the subplot it happened in. */
  readonly subplotId?: HistogramSubplotId;
  /** The tool that made the selection. */
  readonly tool: HistogramSelectionTool;
  /** The visible range at that moment. */
  readonly viewport: HistogramViewport;
}

export interface HistogramSelectionFilter {
  readonly binDescriptors: readonly HistogramBinDescriptor[];
  readonly dimensions: readonly HistogramSelectionDimension[];
  readonly parameterKey: HistogramParameterKey;
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly ranges: {
    readonly value: HistogramRange;
    readonly x: HistogramRange;
    readonly y?: HistogramRange;
  };
  readonly shape: Extract<HistogramSelectionTool, 'lasso' | 'programmatic' | 'rectangle'>;
  readonly source?: HistogramSelectionSource;
  readonly subplotId: HistogramSubplotId;
}

export interface HistogramSelectionDimension {
  readonly axis: 'value';
  readonly parameterKey: HistogramParameterKey;
  readonly range: HistogramRange;
  readonly source?: HistogramSelectionSource;
  readonly valueType: HistogramParameterKind | 'unknown';
  readonly values?: readonly HistogramSelectionCategoryValue[];
}

export interface HistogramSelectionCategoryValue {
  readonly encoded: number;
  readonly label: string;
  readonly value: boolean | number | string;
}

export interface HistogramMetricsEvent {
  readonly aggregateBuildMs?: number;
  readonly at: number;
  readonly binCount?: number;
  readonly colorSegmentCount?: number;
  readonly detail?: string;
  readonly drawCalls?: number;
  readonly durationMs?: number;
  readonly gpuDurationMs?: number;
  readonly gpuTimerSupported?: boolean;
  readonly mode?: HistogramDataMode;
  readonly phase:
    | 'init'
    | 'aggregation'
    | 'bar-normalize'
    | 'buffer-upload'
    | 'render'
    | 'interaction'
    | 'selection'
    | 'hover'
    | 'measurement'
    | 'dispose';
  readonly pointCount?: number;
  readonly selectedBinCount?: number;
  readonly selectedSourceCount?: number;
  readonly stackSegmentCount?: number;
  readonly subplotCount?: number;
  readonly uploadBytes?: number;
  readonly visibleBinCount?: number;
}
