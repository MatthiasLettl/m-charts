import type { Disposable, Unsubscribe } from '../../plot-engine/core/index.js';
import type { GpuInfo } from '../../plot-engine/core/gpuInfo.js';
import type { XyEngineOptions } from '../../xy-plot/engine/types.js';
import type { LineClientViewBinding } from '../core/clientView.js';
import type { ResolvedLinePlotSpec } from '../core/spec.js';
import type { LineColumns, LineHoverEvent, LineLooks, LinePlotSpec } from '../core/types.js';
import type { LinePlotCommands } from './lineCommands.js';
import type { LineEngineEventName, LineEngineEvents } from './lineEvents.js';

export interface LineEngineOptions extends LineLooks, Omit<XyEngineOptions, 'columns' | 'onHoverChange' | 'spec'> {
  /** The data. Columns are used as they are and must not be changed afterwards. */
  columns: LineColumns;
  /** Called with every `hoverchange`. */
  onHoverChange?: (hover: LineHoverEvent | null) => void;
  /** What to draw: subplots, axes and layers. */
  spec: LinePlotSpec;
}

export interface LinePlotOptions extends LineEngineOptions {
  /** Creation-only pipeline over resident source rows. */
  clientView?: LineClientViewBinding;
  /** Keeps the last frame readable, for example for screenshots. Costs speed. */
  preserveDrawingBuffer?: boolean;
}

export type LinePlotUpdateOptions = Partial<Omit<LineEngineOptions, 'canvasClassName' | 'canvasLabel' | 'hostClassName' | 'overlayClassName'>>;

export type LineBinding =
  | ((plot: LinePlotInstance) => Disposable | (() => void) | void)
  | { attach(plot: LinePlotInstance): Disposable | (() => void) | void };

export interface LinePlotInstance extends Disposable {
  readonly canvas: HTMLCanvasElement;
  readonly commands: LinePlotCommands;
  readonly hostElement: HTMLElement;
  readonly overlayElement: HTMLDivElement;
  dispose(): void;
  /** GPU behind the WebGL2 renderer. */
  getGpuInfo?(): GpuInfo;
  on<K extends LineEngineEventName>(event: K, handler: (payload: LineEngineEvents[K]) => void): Unsubscribe;
  update(options: LinePlotUpdateOptions): void;
  use(binding: LineBinding): Disposable;
}

/** @internal What the shared X/Y engine works with. */
export interface LineXyOptions extends LineLooks, XyEngineOptions {
  spec: ResolvedLinePlotSpec;
}

