
export type XyTypedNumericArray =
  | Float32Array
  | Float64Array
  | Int8Array
  | Int16Array
  | Int32Array
  | Uint8Array
  | Uint16Array
  | Uint32Array;

export type XyColorArray = Uint8Array | Uint32Array;

export type XyInteractionMode =
  | 'zoom'
  | 'pan'
  | 'select'
  | 'lasso'
  | 'hover'
  | 'measure';

export type XyAxisMode = 'x' | 'y' | 'xy';

export type XySelectionKind = 'replace' | 'append';

export type XySelectionTool = 'rectangle' | 'lasso' | 'programmatic';

export type XyViewportChangeReason =
  | 'stream'
  | 'fit'
  | 'initial'
  | 'reset'
  | 'wheel'
  | 'drag'
  | 'rectangle-zoom'
  | 'navigator'
  | 'programmatic';

export type XyViewportChangePhase = 'preview' | 'commit';

export interface XyRange {
  min: number;
  max: number;
}

export interface XySelectionSource {
  readonly datasetKey?: string;
  readonly fieldKey?: string;
  readonly tableKey?: string;
}

export interface XyViewport {
  /** Visible x range, shared by all subplots. */
  x: XyRange;
  /** Visible range of the primary Y axis of each subplot, by subplot id. */
  yByPlot: Readonly<Record<string, XyRange>>;
  /** Additional Y ranges of line subplots, by subplot id and then axis id. */
  yByAxis?: Readonly<Record<string, Readonly<Record<string, XyRange>>>>;
}

export interface XyColumns {
  /** Optional visibility bits in source row order. */
  readonly activeMask?: Uint32Array;
  /** One stable id per row. */
  ids: readonly string[];
  /** The x values, one per row. */
  x: XyTypedNumericArray;
  /** Name of the x column, returned with selections and hovers. */
  xKey?: string;
  /** Row numbers sorted by x, if you already have them. Saves sorting unsorted data. */
  xOrder?: Uint32Array;
  /** The y columns by key, each with one value per row. */
  y: Readonly<Record<string, XyTypedNumericArray>>;
  /** One color per row. */
  color?: XyColorArray;
  /** `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. */
  colorFormat?: 'rgba8' | 'rgba32';
  /** One opacity per row, from 0 to 1. */
  opacity?: Float32Array;
  /** One point size per row, in CSS pixels. */
  size?: Float32Array;
  /** One rotation per row, in radians. Same as `rotationRadians`. */
  rotation?: Float32Array;
  /** One rotation per row, in degrees. */
  rotationDegrees?: Float32Array;
  /** One rotation per row, in radians. */
  rotationRadians?: Float32Array;
  /** One shape number per row, see `FAST_SCATTER_SHAPE_CODES`. */
  shape?: Uint8Array;
  /** Your own record keys per source row, for looking up the original records. */
  recordIdentityBySourceIndex?: readonly XyRecordIdentity[];
  /** Source row of each entry, when the columns are a subset or in another order. */
  sourceIndex?: Uint32Array;
  /** Name of the table each source row came from. */
  tableBySourceIndex?: readonly string[];
}

export interface XyRecordIdentity {
  datasetKey?: string;
  id: string;
  sourceIndex: number;
  table: string;
  tableKey?: string;
}

export type XyPointAxisKind =
  | 'numeric'
  | 'categorical'
  | 'boolean'
  | 'datetime-ns';

export type XyPointAxisMetadata =
  | XyNumericPointAxisMetadata
  | XyCategoricalPointAxisMetadata
  | XyDatetimeNsPointAxisMetadata;

export interface XyPointAxisMetadataBase {
  columnKey?: string;
  domain?: XyRange;
  parameterName?: string;
  source?: XySelectionSource;
  title?: string;
  unit?: string;
}

export interface XyNumericPointAxisMetadata
  extends XyPointAxisMetadataBase {
  kind: 'numeric';
}

export interface XyCategoricalPointAxisMetadata
  extends XyPointAxisMetadataBase {
  categories: readonly XySelectionCategoryValue[];
  kind: 'categorical' | 'boolean';
}

export interface XyDatetimeNsPointAxisMetadata
  extends XyPointAxisMetadataBase {
  kind: 'datetime-ns';
}

export interface XyPlotSpec {
  /** Label of the shared x axis. */
  xLabel: string;
  /** One entry per subplot, stacked from top to bottom. */
  plots: readonly XySubplotSpec[];
}

export interface XySubplotSpec {
  /** Unique id of the subplot. */
  id: string;
  /** Label of its y axis. */
  label: string;
  /** Column in `columns.y` to draw. */
  yKey: string;
}

export interface XyPointRef {
  sourceIndex: number;
  id: string;
  record?: XyRecordIdentity;
  x: number;
  y: number;
  plotId: string;
  yKey: string;
  /** Scale of a point in a subplot with named Y axes. */
  yAxisId?: string;
}

export interface XyCanvasPoint {
  canvasX: number;
  canvasY: number;
}

export interface XySelectionEvent {
  /** The drawn shape as a filter, for repeating the selection elsewhere. */
  filters: readonly XySelectionFilter[];
  /** Source rows of the selection. */
  sourceIndices: Uint32Array;
  /** Selected source rows by Y axis id. A row can appear on several axes but only once in the union. */
  sourceIndicesByYAxis?: Readonly<Record<string, Uint32Array>>;
  /** Number of selected rows. */
  selectedCount: number;
  /** How the new rows were combined with the previous selection. */
  kind: XySelectionKind;
  /** The tool that made the selection. */
  tool: XySelectionTool;
  /** Time the lookup took. */
  durationMs?: number;
  /** Id of the subplot it happened in. */
  plotId?: string;
  /** Ids of the first selected rows. */
  sampleIds?: readonly string[];
  /** The visible range at that moment. */
  viewport: XyViewport;
}

export interface XySelectionFilter {
  readonly dimensions: readonly XySelectionDimension[];
  readonly parameterKey: string;
  readonly plotId: string;
  readonly ranges: {
    readonly parameter: XyRange;
    readonly x: XyRange;
    readonly y: XyRange;
  };
  readonly shape: Extract<XySelectionTool, 'lasso' | 'rectangle'>;
  /** Original lasso outline. Apply it together with `ranges`, which can limit a pointer selection to the subplot. */
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly source?: XySelectionSource;
  readonly yKey: string;
  /** Every column of a subplot with several lines. */
  readonly yKeys?: readonly string[];
  /** Axis whose data coordinates these ranges and points use. */
  readonly yAxisId?: string;
  /** Restrictions when series of the same column use different axes. */
  readonly seriesByYKey?: Readonly<Record<string, XySeriesRule>>;
}

/** Match these series codes, or all other codes with `exclude`. */
export interface XySeriesRule {
  readonly codes: readonly number[];
  readonly exclude?: boolean;
}

export interface XySelectionDimension {
  readonly axis: 'x' | 'y';
  readonly parameterKey: string;
  readonly range: XyRange;
  readonly source?: XySelectionSource;
  readonly valueType: XyPointAxisKind | 'unknown';
  readonly values?: readonly XySelectionCategoryValue[];
}

export interface XySelectionCategoryValue {
  readonly encoded: number;
  readonly label: string;
  readonly value: boolean | number | string;
}

export interface XyHoverEvent {
  /** The hovered row with its id, values and subplot. */
  point: XyPointRef;
  /** Position in the canvas, in CSS pixels. */
  canvasPoint: XyCanvasPoint;
  /** Number of items that were compared. */
  candidateCount: number;
  /** Distance from the pointer in CSS pixels. */
  distancePx: number;
  /** Time the lookup took. */
  durationMs: number;
  /** Whether the hover stays when the pointer leaves. */
  pinned: boolean;
  /** Whether the pointer, the keyboard or your code caused it. */
  source: 'measure' | 'programmatic' | 'shift-hover';
  /** Position of the row in the columns. */
  sourcePointIndex: number;
}

export interface XyMeasurementReference extends XyPointRef {
  canvasPoint?: XyCanvasPoint;
}

export interface XyMeasurementEvent {
  current: XyMeasurementReference | null;
  reference: XyMeasurementReference;
}

export interface XyMetricsEvent {
  phase:
    | 'init'
    | 'buffer-upload'
    | 'context-lost'
    | 'context-restored'
    | 'render'
    | 'interaction'
    | 'selection'
    | 'hover'
    | 'measurement'
    | 'dispose';
  at: number;
  durationMs?: number;
  pointCount?: number;
  selectedPointCount?: number;
  subplotCount?: number;
  drawCalls?: number;
  gpuDurationMs?: number;
  gpuTimerSupported?: boolean;
  uploadBytes?: number;
  detail?: string;
}

/** Counts the points outside of the viewport at one spot of the edge. */
export interface XyOutOfRangeMarker {
  axis: 'x' | 'y';
  count: number;
  plotId: string;
  side: 'left' | 'right' | 'top' | 'bottom';
  sourceIndex: number;
  xCssPx: number;
  yCssPx: number;
}
