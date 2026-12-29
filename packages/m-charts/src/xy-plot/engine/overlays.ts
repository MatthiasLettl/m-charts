import type {
  XyOutOfRangeMarker,
  XyRange,
  XySelectionKind,
} from '../core/index.js';
import type {
  XyReferenceLine,
  XyReferenceLineStyle,
} from './referenceLines.js';

export interface XyCssPoint {
  xCssPx: number;
  yCssPx: number;
}

export interface XyCssRect {
  heightCssPx: number;
  widthCssPx: number;
  xCssPx: number;
  yCssPx: number;
}

export interface XyOverlayBase {
  id: string;
  plotId?: string;
  zIndex?: number;
}

export interface XyRectangleZoomOverlay extends XyOverlayBase {
  kind: 'rectangle-zoom';
  rect: XyCssRect;
}

export interface XyColorRuleBrushOverlay extends XyOverlayBase {
  kind: 'color-rule-brush';
  rect: XyCssRect;
}

export interface XyRectangleSelectionOverlay extends XyOverlayBase {
  kind: 'rectangle-selection';
  rect: XyCssRect;
  selectionKind?: XySelectionKind;
}

export interface XyLassoOverlay extends XyOverlayBase {
  kind: 'lasso';
  points: readonly XyCssPoint[];
  selectionKind?: XySelectionKind;
}

export interface XyCommittedSelectionOverlay extends XyOverlayBase {
  kind: 'committed-selection';
  shapes: readonly (
    | {
        kind: 'rectangle';
        plotId?: string;
        rect: XyCssRect;
      }
    | {
        kind: 'lasso';
        plotId?: string;
        points: readonly XyCssPoint[];
      }
  )[];
}

export interface XyHoverGuideOverlay extends XyOverlayBase {
  kind: 'hover-guide';
  yAxisId?: string;
  anchor: XyCssPoint;
  sourceIndex?: number;
}

export interface XyMeasurementGuideOverlay extends XyOverlayBase {
  kind: 'measurement-guide';
  current: XyCssPoint;
  reference: XyCssPoint;
}

export interface XyCursorTooltipOverlay extends XyOverlayBase {
  kind: 'cursor-tooltip';
  yAxisId?: string;
  anchor: XyCssPoint;
  sourceIndex?: number;
}

export interface XyNavigatorOverlay extends XyOverlayBase {
  kind: 'navigator';
  domain: XyRange;
  rect: XyCssRect;
  window: XyRange;
  windowLabel: {
    max: string;
    min: string;
  };
  viewportRect: XyCssRect;
}

export interface XyOutOfRangeMarkersOverlay extends XyOverlayBase {
  kind: 'out-of-range-markers';
  candidateCount?: number;
  durationMs?: number;
  markers: readonly XyOutOfRangeMarker[];
}

export interface XyPointMarkerOverlay extends XyOverlayBase {
  kind: 'point-marker';
  yAxisId?: string;
  label: string;
  line: {
    xCssPx: number;
    y1CssPx: number;
    y2CssPx: number;
  };
  point: XyCssPoint;
  sourceIndex: number;
  yKey: string;
}

export interface XyReferenceLineOverlay extends XyOverlayBase {
  dragging: boolean;
  formattedValue: string;
  hovered: boolean;
  kind: 'reference-line';
  label?: string;
  line: XyReferenceLine;
  referenceLineId: string;
  segments: readonly {
    plotId: string;
    xCssPx: number;
    y1CssPx: number;
    y2CssPx: number;
  }[];
  style?: XyReferenceLineStyle;
  value: number;
}

export type XyOverlayDescriptor =
  | XyRectangleZoomOverlay
  | XyColorRuleBrushOverlay
  | XyRectangleSelectionOverlay
  | XyLassoOverlay
  | XyCommittedSelectionOverlay
  | XyHoverGuideOverlay
  | XyMeasurementGuideOverlay
  | XyCursorTooltipOverlay
  | XyNavigatorOverlay
  | XyOutOfRangeMarkersOverlay
  | XyPointMarkerOverlay
  | XyReferenceLineOverlay;

export type XyOverlayKind = XyOverlayDescriptor['kind'];
