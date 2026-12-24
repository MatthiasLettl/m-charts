import { DEFAULT_LINE_COLORS, DEFAULT_LINE_COLORS_DARK, type HistogramRendererTheme, type MapTheme } from '@matthiaslettl/m-charts';

import type { ThemeMode } from '../state/themeMode.ts';

export type RgbaTuple = readonly [number, number, number, number];

export interface PlotTheme {
  axisLabelHex: string;
  axisLineRgba: RgbaTuple;
  axisTitleHex: string;
  backgroundRgba: RgbaTuple;
  bubbleRgba8: readonly [number, number, number, number];
  defaultPointRgba8: readonly [number, number, number, number];
  gridBoundaryRgba: RgbaTuple;
  gridMajorRgba: RgbaTuple;
  gridMinorRgba: RgbaTuple;
  lineRgba: RgbaTuple;
  navigatorBackgroundRgba: RgbaTuple;
  navigatorBorderRgba: RgbaTuple;
  navigatorDefocusRgba: RgbaTuple;
  navigatorHandleRgba: RgbaTuple;
  navigatorKnobRgba: RgbaTuple;
  parallelNormalRgba: RgbaTuple;
  parallelUnselectedRgba: RgbaTuple;
  preselectedRgba: RgbaTuple;
  scatterSeriesHex: {
    a: string;
    b: string;
    c: string;
  };
  selectedHex: string;
  selectedRgba: RgbaTuple;
  seriesBackgroundRgba: RgbaTuple;
  subplotBackgroundRgba: RgbaTuple;
  zeroLineRgba: RgbaTuple;
}

// Dark fast routes share the neutral zinc surfaces of the demo shell. Marks
// keep their higher alpha so dense data stays legible on the dark background.
const FAST_ROUTE_DARK_THEME = {
  backgroundRgba: [17, 17, 19, 255] as const,
  bubbleRgba8: [255, 255, 255, 220] as const,
  defaultPointRgba8: [244, 244, 245, 255] as const,
  lineRgba: [120, 165, 255, 46] as const,
  preselectedRgba: [255, 191, 92, 222] as const,
  selectedRgba: [255, 112, 94, 236] as const,
  subplotBackgroundRgba: [21, 21, 24, 255] as const,
} as const;

export const LIGHT_PLOT_THEME: PlotTheme = {
  axisLabelHex: '#52525b',
  axisLineRgba: [113, 113, 122, 120],
  axisTitleHex: '#3f3f46',
  backgroundRgba: [255, 255, 255, 255],
  bubbleRgba8: [0, 0, 0, 220],
  defaultPointRgba8: [0, 0, 0, 255],
  gridBoundaryRgba: [63, 63, 70, 34],
  gridMajorRgba: [63, 63, 70, 50],
  gridMinorRgba: [63, 63, 70, 22],
  lineRgba: [25, 95, 170, 28],
  navigatorBackgroundRgba: [250, 250, 250, 255],
  navigatorBorderRgba: [212, 212, 216, 170],
  navigatorDefocusRgba: [63, 63, 70, 36],
  navigatorHandleRgba: [31, 94, 255, 210],
  navigatorKnobRgba: [255, 255, 255, 220],
  parallelNormalRgba: [34, 94, 168, 18],
  parallelUnselectedRgba: [107, 114, 128, 10],
  preselectedRgba: [234, 179, 8, 178],
  scatterSeriesHex: {
    a: '#1f5eff',
    b: '#0f766e',
    c: '#b42318',
  },
  selectedHex: '#e11d48',
  selectedRgba: [224, 77, 62, 178],
  seriesBackgroundRgba: [255, 255, 255, 255],
  subplotBackgroundRgba: [250, 250, 250, 255],
  zeroLineRgba: [24, 24, 27, 132],
};

export const DARK_PLOT_THEME: PlotTheme = {
  axisLabelHex: '#d4d4d8',
  axisLineRgba: [161, 161, 170, 150],
  axisTitleHex: '#e4e4e7',
  backgroundRgba: [17, 17, 19, 255],
  bubbleRgba8: [125, 211, 252, 225],
  defaultPointRgba8: [226, 232, 240, 255],
  gridBoundaryRgba: [161, 161, 170, 44],
  gridMajorRgba: [161, 161, 170, 58],
  gridMinorRgba: [161, 161, 170, 26],
  lineRgba: [96, 165, 250, 42],
  navigatorBackgroundRgba: [20, 20, 22, 255],
  navigatorBorderRgba: [82, 82, 91, 170],
  navigatorDefocusRgba: [0, 0, 0, 92],
  navigatorHandleRgba: [125, 211, 252, 230],
  navigatorKnobRgba: [39, 39, 42, 235],
  parallelNormalRgba: [96, 165, 250, 28],
  parallelUnselectedRgba: [161, 161, 170, 18],
  preselectedRgba: [250, 204, 21, 210],
  scatterSeriesHex: {
    a: '#7dd3fc',
    b: '#5eead4',
    c: '#fda4af',
  },
  selectedHex: '#fb7185',
  selectedRgba: [251, 113, 133, 220],
  seriesBackgroundRgba: [17, 17, 19, 255],
  subplotBackgroundRgba: [21, 21, 24, 255],
  zeroLineRgba: [228, 228, 231, 150],
};

export function getPlotTheme(themeMode: ThemeMode): PlotTheme {
  return themeMode === 'dark' ? DARK_PLOT_THEME : LIGHT_PLOT_THEME;
}

export function rgbaToUnitTuple(rgba: RgbaTuple): readonly [number, number, number, number] {
  return [rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, rgba[3] / 255];
}

function getFastRoutePlotTheme(themeMode: ThemeMode): Pick<
  PlotTheme,
  | 'backgroundRgba'
  | 'bubbleRgba8'
  | 'defaultPointRgba8'
  | 'lineRgba'
  | 'preselectedRgba'
  | 'subplotBackgroundRgba'
> {
  return themeMode === 'dark'
    ? FAST_ROUTE_DARK_THEME
    : getPlotTheme(themeMode);
}

export function getCommittedSelectionOverlayColor(
  themeMode: ThemeMode,
): readonly [number, number, number, number] {
  // This is the canonical visible committed-selection color for custom plots.
  // The source token is still named preselectedRgba because scatter established
  // the yellow/orange overlay before the cross-plot theme semantics were named.
  return rgbaToUnitTuple(getFastRoutePlotTheme(themeMode).preselectedRgba);
}

export function getFastScatterTheme(themeMode: ThemeMode): {
  alphaScaleMultiplier?: number;
  backgroundColor: readonly [number, number, number, number];
  bubbleColor: readonly [number, number, number, number];
  colorMixAmount?: number;
  colorMixColor?: readonly [number, number, number];
  defaultPointColor: readonly [number, number, number, number];
  selectedOverlayColor: readonly [number, number, number, number];
  subplotBackgroundColor: readonly [number, number, number, number];
} {
  const plotTheme = getFastRoutePlotTheme(themeMode);

  return {
    ...(themeMode === 'dark'
      ? {
          alphaScaleMultiplier: 2.65,
          colorMixAmount: 0.18,
          colorMixColor: [255, 255, 255] as const,
        }
      : {}),
    backgroundColor: rgbaToUnitTuple(plotTheme.backgroundRgba),
    bubbleColor: plotTheme.bubbleRgba8,
    defaultPointColor: plotTheme.defaultPointRgba8,
    selectedOverlayColor: getCommittedSelectionOverlayColor(themeMode),
    subplotBackgroundColor: rgbaToUnitTuple(plotTheme.subplotBackgroundRgba),
  };
}

export function getLineTheme(themeMode: ThemeMode) {
  const plotTheme = getFastRoutePlotTheme(themeMode);
  const dark = themeMode === 'dark';
  return {
    backgroundColor: rgbaToUnitTuple(plotTheme.backgroundRgba),
    hoverGuideColor: dark ? [0.83, 0.83, 0.85, 0.55] as const : [0.25, 0.25, 0.3, 0.5] as const,
    lineColors: dark ? DEFAULT_LINE_COLORS_DARK : DEFAULT_LINE_COLORS,
    selectedOverlayColor: getCommittedSelectionOverlayColor(themeMode),
    subplotBackgroundColor: rgbaToUnitTuple(plotTheme.subplotBackgroundRgba),
  };
}

/** The map below brings the background. */
export function getMapTheme(themeMode: ThemeMode): MapTheme {
  return {
    hoverColor: themeMode === 'dark' ? [1, 1, 1, 0.95] : [0.07, 0.07, 0.1, 0.95],
    selectedOverlayColor: getCommittedSelectionOverlayColor(themeMode),
  };
}

export function getParallelFastTheme(themeMode: ThemeMode): {
  backgroundColor: readonly [number, number, number, number];
  lineColor: readonly [number, number, number, number];
  preselectedColor: readonly [number, number, number, number];
  selectedColor: readonly [number, number, number, number];
} {
  const plotTheme = getFastRoutePlotTheme(themeMode);

  return {
    backgroundColor: rgbaToUnitTuple(plotTheme.backgroundRgba),
    lineColor: rgbaToUnitTuple(plotTheme.lineRgba),
    preselectedColor: rgbaToUnitTuple(plotTheme.preselectedRgba),
    selectedColor: getCommittedSelectionOverlayColor(themeMode),
  };
}

export function createHistogramRendererTheme(themeMode: ThemeMode): HistogramRendererTheme {
  const theme = getPlotTheme(themeMode);
  return {
    backgroundColor: rgbaToUnitTuple(theme.backgroundRgba),
    defaultBarColor: rgbaToUnitTuple(theme.lineRgba),
    gridLineColor: rgbaToUnitTuple(theme.gridMajorRgba),
    hoverOverlayColor: rgbaToUnitTuple(theme.preselectedRgba),
    outOfRangeMarkerColor:
      themeMode === 'dark'
        ? [0.769, 0.71, 0.992, 0.82]
        : [0.545, 0.361, 0.965, 0.82],
    selectedOverlayColor: getCommittedSelectionOverlayColor(themeMode),
    subplotBackgroundColor: rgbaToUnitTuple(theme.subplotBackgroundRgba),
  };
}
