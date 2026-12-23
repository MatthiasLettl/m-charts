export type * from './types.js';
export { createLineClientDataSet, createLineClientDataView } from './clientView.js';
export type { CreateLineClientDataViewOptions, LineClientViewBinding } from './clientView.js';
export {
  calculateLineDomain, DEFAULT_LINE_COLORS, DEFAULT_LINE_COLORS_DARK, DEFAULT_LINE_WIDTH_CSS_PX,
} from './spec.js';
export { createDefaultXyViewport as createDefaultLineViewport } from '../../xy-plot/core/transforms.js';
export { DEFAULT_LINE_THEME } from './lineScene.js';
export { stepLineWidthScale } from './widthScale.js';
