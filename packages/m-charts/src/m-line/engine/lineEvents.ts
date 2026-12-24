import type { XyEngineEvents } from '../../xy-plot/engine/events.js';
import type { LineHoverEvent } from '../core/types.js';

export interface LineWidthAdjustRequestEvent {
  /** 1 asks for wider lines, -1 for thinner ones. */
  delta: number;
  lineWidthScale: number;
  source: 'command' | 'keyboard' | 'wheel';
}

export interface LineEngineEvents extends XyEngineEvents {
  /** Another row is hovered, or none (`null`). */
  hoverchange: LineHoverEvent | null;
  /** The user asked for thicker or thinner lines. */
  linewidthadjustrequest: LineWidthAdjustRequestEvent;
}

export type LineEngineEventName = keyof LineEngineEvents & string;

export type {
  XyActivePlotChangeEvent as LineActivePlotChangeEvent,
  XyBrushEvent as LineBrushEvent,
  XyContextEvent as LineContextEvent,
  XyCursorChangeEvent as LineCursorChangeEvent,
  XyLayoutChangeEvent as LineLayoutChangeEvent,
  XyLayoutSnapshot as LineLayoutSnapshot,
  XyOverlayChangeEvent as LineOverlayChangeEvent,
  XyRenderStateEvent as LineRenderStateEvent,
  XyViewportChangeEvent as LineViewportChangeEvent,
  XyViewportRenderEvent as LineViewportRenderEvent,
  XyViewportUndoRequestEvent as LineViewportUndoRequestEvent,
} from '../../xy-plot/engine/events.js';
