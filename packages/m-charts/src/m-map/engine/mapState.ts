import type { XyCursorState, XyRenderSnapshot } from '../../xy-plot/engine/state.js';
import type {
  MapMarker, MapMeasurementEvent, MapProjection, MapSelectionFilter, ResolvedMapViewport,
} from '../core/types.js';
import type { MapOverlayDescriptor } from './mapOverlays.js';

export type MapCursorState = XyCursorState | 'grab' | 'move';
/** What a selection gesture draws. */
export type MapSelectionMode = 'lasso' | 'select';
export type MapRenderSnapshot = XyRenderSnapshot;

export interface MapStateSnapshot {
  cursor: MapCursorState;
  hoverSourceIndex: number | null;
  markers: readonly MapMarker[];
  measurement: MapMeasurementEvent | null;
  mode: MapSelectionMode;
  opacityScale: number;
  overlays: readonly MapOverlayDescriptor[];
  pointMarkerSourceIndices: readonly number[];
  projection: MapProjection;
  render: MapRenderSnapshot;
  selectedSourceIndices: Uint32Array;
  selectionFilters: readonly MapSelectionFilter[];
  sizeScale: number;
  viewport: ResolvedMapViewport;
}
