export {
  resolveXyRectangleZoomAxisMode as resolveFastScatterRectangleZoomAxisMode,
  resolveXyRectangleZoomEffectiveAxisMode as resolveFastScatterRectangleZoomEffectiveAxisMode,
  zoomXyViewportAtPointer as zoomFastScatterViewportAtPointer,
  findXyPlotRectAtPoint as findFastScatterPlotRectAtPoint,
  createXyRectangleZoomFeedback as createFastScatterRectangleZoomFeedback,
  zoomXyViewportToRectangle as zoomFastScatterViewportToRectangle,
} from '../../xy-plot/core/zoom.js';
export type {
  XyWheelZoomInput as FastScatterWheelZoomInput,
  XyWheelZoomResult as FastScatterWheelZoomResult,
  XyRectangleZoomFeedbackInput as FastScatterRectangleZoomFeedbackInput,
  XyRectangleZoomInput as FastScatterRectangleZoomInput,
  XyRectangleZoomFeedback as FastScatterRectangleZoomFeedback,
  XyRectangleZoomResult as FastScatterRectangleZoomResult,
  XyRectangleZoomAxisModeStrategy as FastScatterRectangleZoomAxisModeStrategy,
} from '../../xy-plot/core/zoom.js';
