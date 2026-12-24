import { consumeNativeInteraction, isEditableTarget } from '../../plot-engine/core/gestures.js';
import type { NormalizedKeyEvent } from '../../plot-engine/core/index.js';
import { createDefaultXyBindings, type DefaultXyBindingsOptions } from '../../xy-plot/engine/bindings.js';
import type { FastScatterEasterEggPlaybackOptions } from '../core/index.js';
import type { FastScatterBinding, FastScatterPlotInstance } from './types.js';

export type {
  XyDragAction as ScatterDragAction,
  XyPressAction as ScatterPressAction,
  XyPinchAction as ScatterPinchAction,
  XyKeyAction as ScatterKeyAction,
  XyGestureMap as ScatterGestureMap,
  /** `adjust` changes the point size, or the size of heat map cells. */
  XyWheelAction as ScatterWheelAction,
  XyReferenceLinePointerGesture as ScatterReferenceLinePointerGesture,
  XyReferenceLineHoverGesture as ScatterReferenceLineHoverGesture,
  XyReferenceLineGestures as ScatterReferenceLineGestures,
  XyRectangleBrushGesture as ScatterRectangleBrushGesture,
} from '../../xy-plot/engine/bindings.js';

export interface DefaultScatterBindingsOptions extends DefaultXyBindingsOptions {
  /** Settings of the hidden animation. `false` turns it off. */
  easterEgg?: false | ScatterEasterEggBindingOptions;
}

export interface ScatterEasterEggBindingOptions extends FastScatterEasterEggPlaybackOptions {
  sequence?: string;
}

export function createDefaultScatterBindings(options: DefaultScatterBindingsOptions = {}): FastScatterBinding {
  return createDefaultXyBindings<FastScatterPlotInstance>(options, {
    adjust(plot, delta) {
      // Smaller cells show more detail, like larger points.
      if (plot.commands.getStateSnapshot().visualizationMode === 'heatmap') {
        plot.commands.requestHeatmapBinSizeAdjust({ delta: delta === 1 ? -1 : 1, source: 'wheel' });
      } else plot.commands.requestPointSizeAdjust({ delta, source: 'wheel' });
    },
    canMarkPoints: (plot) => (plot.commands.getStateSnapshot().visualizationMode ?? 'points') === 'points',
    createKeyHandler(plot) {
      let buffer = '';
      return (event) => {
        buffer = handleEasterEggKey(plot, event, buffer, options.easterEgg);
      };
    },
  });
}

function handleEasterEggKey(
  plot: FastScatterPlotInstance,
  event: NormalizedKeyEvent,
  currentBuffer: string,
  options: DefaultScatterBindingsOptions['easterEgg'],
): string {
  if (
    options === undefined ||
    options === false ||
    event.type !== 'keydown' ||
    event.repeat ||
    event.defaultPrevented ||
    hasShortcutModifier(event) ||
    isEditableTarget(event.originalEvent.target)
  ) {
    return currentBuffer;
  }

  const sequence = normalizeEasterEggSequence(
    typeof options === 'object' ? options.sequence : undefined,
  );
  const key = normalizeEasterEggKey(event);
  if (key === null) {
    return currentBuffer;
  }

  const nextBuffer = (currentBuffer + key).slice(-sequence.length);
  if (nextBuffer.length > 0 && sequence.startsWith(nextBuffer)) {
    consumeNativeInteraction(event.originalEvent);
  }
  if (nextBuffer !== sequence) {
    return nextBuffer;
  }

  const playbackOptions =
    typeof options === 'object'
      ? {
          color: options.color,
          enterDurationMs: options.enterDurationMs,
          exitDurationMs: options.exitDurationMs,
          holdDurationMs: options.holdDurationMs,
          pointSizePx: options.pointSizePx,
          staggerMs: options.staggerMs,
          word: options.word,
        }
      : undefined;
  if (plot.commands.playEasterEgg(playbackOptions)) {
    consumeNativeInteraction(event.originalEvent);
  }
  return '';
}

function normalizeEasterEggSequence(sequence: string | undefined): string {
  const normalized = (sequence ?? 'future').toLowerCase().replace(/[^a-z0-9]/g, '');
  return normalized.length === 0 ? 'future' : normalized;
}

function normalizeEasterEggKey(event: NormalizedKeyEvent): string | null {
  if (event.key.length === 1 && /^[a-z0-9]$/i.test(event.key)) {
    return event.key.toLowerCase();
  }
  if (/^Key[A-Z]$/.test(event.code)) {
    return event.code.slice(3).toLowerCase();
  }
  if (/^Digit[0-9]$/.test(event.code)) {
    return event.code.slice(5);
  }
  return null;
}

function hasShortcutModifier(event: NormalizedKeyEvent): boolean {
  return event.modifiers.altKey || event.modifiers.ctrlKey || event.modifiers.metaKey;
}
