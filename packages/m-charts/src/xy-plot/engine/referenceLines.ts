import type { XyCssPoint } from './overlays.js';

export interface XyReferenceLineStyle {
  color?: string;
  dash?: readonly number[];
  opacity?: number;
  widthCssPx?: number;
}

/**
 * An application-owned vertical annotation in the plot's encoded X
 * coordinate space. Datetime, categorical, boolean, and numeric axes all use
 * the same finite numeric coordinate system exposed by the plotted X column.
 */
export interface XyReferenceLine {
  /** Always `'x'`: the line is vertical. */
  axis: 'x';
  /** Lets the user move the line. */
  draggable?: boolean;
  /** Unique id of the line. */
  id: string;
  /** Text at the top of the line. */
  label?: string;
  /** Subplots that show the line. All of them without it. */
  plotIds?: readonly string[];
  /** Color, width and dash of the line. */
  style?: XyReferenceLineStyle;
  /** Position on the x axis. */
  value: number;
}

export type XyReferenceLineChangePhase =
  | 'cancel'
  | 'commit'
  | 'preview'
  | 'start';

export type XyReferenceLineChangeSource = 'pointer' | 'programmatic';

export interface XyReferenceLineChangeEvent {
  formattedValue: string;
  id: string;
  line: XyReferenceLine;
  phase: XyReferenceLineChangePhase;
  previousValue: number;
  source: XyReferenceLineChangeSource;
  value: number;
}

export interface XyReferenceLineCreateRequestEvent {
  axis: 'x';
  canvasPoint: XyCssPoint;
  formattedValue: string;
  plotId: string;
  source: 'pointer' | 'programmatic';
  value: number;
  xKey: string | null;
}

export interface XyReferenceLineHoverEvent {
  canvasPoint: XyCssPoint;
  detailsVisible: boolean;
  formattedValue: string;
  id: string;
  line: XyReferenceLine;
  plotId: string;
  value: number;
}

export interface XyReferenceLineHit {
  distanceCssPx: number;
  formattedValue: string;
  id: string;
  line: XyReferenceLine;
  plotId: string;
  value: number;
  xCssPx: number;
}
