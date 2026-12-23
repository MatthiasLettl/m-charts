export {
  columnOrigin as scatterColumnOrigin,
  plotOrigin as scatterPlotOrigin,
  calculateXyDomain as calculateFastScatterDomain,
  createDefaultXyViewport as createDefaultFastScatterViewport,
  normalizeXyViewport as normalizeFastScatterViewport,
  axisToPixel,
  pixelToAxis,
  axisToClip,
  clipToAxis,
  createXyPlotRects as createFastScatterPlotRects,
  createXyLayout as createFastScatterLayout,
  rectToDevicePixels,
  createPaddedXyDomainRange as createPaddedFastScatterDomainRange,
  encodedRange as encodedScatterRange,
  observedRange as observedScatterRange,
} from '../../xy-plot/core/transforms.js';
export type {
  XyDataDomain as FastScatterDataDomain,
  XyPlotRect as FastScatterPlotRect,
  XyLayout as FastScatterLayout,
  XyLayoutOptions as FastScatterLayoutOptions,
} from '../../xy-plot/core/transforms.js';
