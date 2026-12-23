import type { XyEncodedAxis } from './encodedAxis.js';
import { formatXyAxisValue, formatXyDatetimeNsEpochValue } from './axisTicks.js';
import type { XyColumns } from './types.js';

export interface XyDisplayColumns extends XyColumns {
  axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
}

export interface XyFormattedPointValue {
  encodedValue: number;
  label: string;
  sourceValue?: string;
}

export function formatXyColumnValueForDisplay({
  axis,
  encodedValue,
  sourceIndex,
}: {
  axis: XyEncodedAxis | undefined;
  encodedValue: number;
  sourceIndex?: number;
}): XyFormattedPointValue {
  if (
    axis?.kind === 'numeric' &&
    axis.indexDisplay !== undefined &&
    sourceIndex !== undefined
  ) {
    const sourceValue = axis.indexDisplay.sourceValues[sourceIndex];

    if (sourceValue !== undefined && Number.isFinite(sourceValue)) {
      return formatXyColumnValueForDisplay({
        axis: axis.indexDisplay.sourceAxis,
        encodedValue: sourceValue,
        sourceIndex,
      });
    }
  }

  if (
    axis?.kind === 'datetime-ns' &&
    sourceIndex !== undefined &&
    axis.epochNsValues[sourceIndex] !== undefined
  ) {
    const sourceValue = axis.epochNsValues[sourceIndex]!;

    return {
      encodedValue,
      label: formatXyDatetimeNsEpochValue(sourceValue),
      sourceValue: `${sourceValue} ns`,
    };
  }

  return {
    encodedValue,
    label: formatXyAxisValue(axis, encodedValue),
  };
}
