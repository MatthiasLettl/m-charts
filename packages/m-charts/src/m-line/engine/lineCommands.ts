import type { XyPlotCommands } from '../../xy-plot/engine/commands.js';
import type { XyStateSnapshot } from '../../xy-plot/engine/state.js';
import type { LineHoverEvent, LineLegendItem, LineVisualizationMode } from '../core/types.js';
import type { LineWidthAdjustRequestEvent } from './lineEvents.js';

export interface LineStateSnapshot extends XyStateSnapshot {
  lineWidthScale: number;
  opacityScale: number;
  visualizationMode: LineVisualizationMode;
}

export interface LinePlotCommands extends XyPlotCommands {
  /** Every Y column of a subplot, optionally limited to one named scale. */
  getPlotYKeys(plotId: string, yAxisId?: string): readonly string[];
  /** Label and looks of every line, for example for a legend. */
  getLines(): readonly LineLegendItem[];
  /** The current state: viewport, selection, hover and options. */
  getStateSnapshot(): LineStateSnapshot;
  /** Finds the row at a point, shows it as hovered and emits `hoverchange`. */
  hoverAtPoint(request: Parameters<XyPlotCommands['hoverAtPoint']>[0]): LineHoverEvent | null;
  /** Emits `linewidthadjustrequest`. */
  requestLineWidthAdjust(request: Pick<LineWidthAdjustRequestEvent, 'delta'> & Partial<LineWidthAdjustRequestEvent>): void;
}

export type {
  XyLassoSelectionRequest as LineLassoSelectionRequest,
  XyRectangleSelectionRequest as LineRectangleSelectionRequest,
} from '../../xy-plot/engine/commands.js';
