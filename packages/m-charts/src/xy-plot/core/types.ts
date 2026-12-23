
export type XyTypedNumericArray =
  | Float32Array
  | Float64Array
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
  x: XyRange;
  yByPlot: Readonly<Record<string, XyRange>>;
}

export interface XyColumns {
  /** Optional visibility bits in source row order. */
  readonly activeMask?: Uint32Array;
  ids: readonly string[];
  x: XyTypedNumericArray;
  xKey?: string;
  xOrder?: Uint32Array;
  y: Readonly<Record<string, XyTypedNumericArray>>;
  color?: XyColorArray;
  colorFormat?: 'rgba8' | 'rgba32';
  opacity?: Float32Array;
  size?: Float32Array;
  rotation?: Float32Array;
  rotationDegrees?: Float32Array;
  rotationRadians?: Float32Array;
  shape?: Uint8Array;
  recordIdentityBySourceIndex?: readonly XyRecordIdentity[];
  sourceIndex?: Uint32Array;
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
  xLabel: string;
  plots: readonly XySubplotSpec[];
}

export interface XySubplotSpec {
  id: string;
  label: string;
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
}

export interface XyCanvasPoint {
  canvasX: number;
  canvasY: number;
}

export interface XySelectionEvent {
  filters: readonly XySelectionFilter[];
  sourceIndices: Uint32Array;
  selectedCount: number;
  kind: XySelectionKind;
  tool: XySelectionTool;
  durationMs?: number;
  plotId?: string;
  sampleIds?: readonly string[];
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
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly source?: XySelectionSource;
  readonly yKey: string;
  /** Every column of a subplot with several lines. */
  readonly yKeys?: readonly string[];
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
  point: XyPointRef;
  canvasPoint: XyCanvasPoint;
  candidateCount: number;
  distancePx: number;
  durationMs: number;
  pinned: boolean;
  source: 'measure' | 'programmatic' | 'shift-hover';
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
