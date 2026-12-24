import type { XyCssPoint, XyCssRect, XyOverlayBase } from '../../xy-plot/engine/overlays.js';
import type { XySelectionKind } from '../../xy-plot/core/types.js';
import type { MapOutOfRangeMarker } from '../core/outOfRange.js';
import type { MapMarker, MapMeasurementEvent } from '../core/types.js';

export interface MapRectangleZoomOverlay extends XyOverlayBase {
  kind: 'rectangle-zoom';
  rect: XyCssRect;
}

export interface MapRectangleSelectionOverlay extends XyOverlayBase {
  kind: 'rectangle-selection';
  rect: XyCssRect;
  selectionKind?: XySelectionKind;
}

export interface MapLassoOverlay extends XyOverlayBase {
  kind: 'lasso';
  points: readonly XyCssPoint[];
  selectionKind?: XySelectionKind;
}

export interface MapMeasurementOverlay extends XyOverlayBase {
  kind: 'measurement-guide';
  current: XyCssPoint;
  measurement: MapMeasurementEvent;
  /** The way on the ground, which is a curve on a globe and over long distances. */
  path: readonly XyCssPoint[];
  reference: XyCssPoint;
}

/** A row that a double click marked. */
export interface MapPointMarkerOverlay extends XyOverlayBase {
  kind: 'point-marker';
  label: string;
  point: XyCssPoint;
  sourceIndex: number;
}

/** A place from `markers`. */
export interface MapMarkerOverlay extends XyOverlayBase {
  dragging: boolean;
  kind: 'marker';
  marker: MapMarker;
  point: XyCssPoint;
}

export interface MapOutOfRangeMarkersOverlay extends XyOverlayBase {
  kind: 'out-of-range-markers';
  markers: readonly MapOutOfRangeMarker[];
}

export type MapOverlayDescriptor =
  | MapLassoOverlay
  | MapMarkerOverlay
  | MapMeasurementOverlay
  | MapOutOfRangeMarkersOverlay
  | MapPointMarkerOverlay
  | MapRectangleSelectionOverlay
  | MapRectangleZoomOverlay;

export type MapOverlayKind = MapOverlayDescriptor['kind'];
