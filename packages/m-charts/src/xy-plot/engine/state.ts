import type { XyInteractionMode, XyMeasurementEvent, XySelectionFilter, XyViewport } from '../core/index.js';
import type { XyOverlayDescriptor } from './overlays.js';
import type { XyReferenceLine, XyReferenceLineHoverEvent } from './referenceLines.js';

export type XyRenderState = 'idle' | 'rendering' | 'ready' | 'error';

export type XyCursorState =
  | 'col-resize'
  | 'crosshair'
  | 'default'
  | 'grabbing'
  | 'help';

export interface XyRenderSnapshot {
  /** `width` and `height` are the pixels of the canvas. When the plot gets another size, they follow with its next picture. */
  canvas: {
    cssHeight: number;
    cssWidth: number;
    devicePixelRatio: number;
    height: number;
    width: number;
  };
  renderState: XyRenderState;
  renderStateMessage?: string;
}

export interface XyStateSnapshot {
  activePlotId: string | null;
  cursor: XyCursorState;
  hoverSourceIndex: number | null;
  measurement: XyMeasurementEvent | null;
  mode: XyInteractionMode;
  overlays: readonly XyOverlayDescriptor[];
  pointMarkerSourceIndices: readonly number[];
  referenceLineHover: XyReferenceLineHoverEvent | null;
  referenceLines: readonly XyReferenceLine[];
  render: XyRenderSnapshot;
  selectionFilters: readonly XySelectionFilter[];
  selectedSourceIndices: Uint32Array;
  viewport: XyViewport;
}
