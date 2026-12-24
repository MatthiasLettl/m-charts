import type {
  XyCanvasPoint, XyColumns, XyMetricsEvent, XyPointRef, XyRange, XySelectionDimension, XySelectionKind, XySelectionSource,
} from '../../xy-plot/core/types.js';

/** Red, green, blue and alpha from 0 to 255, like the color column of a row. */
export type MapColor = readonly [number, number, number, number];
export type MapDash = 'solid' | 'dashed' | 'dotted' | 'dash-dot';
/** The point shapes of a scatter plot. */
export type MapShape = 'circle' | 'square' | 'triangle' | 'pin' | 'arrow';
export type MapProjection = 'mercator' | 'globe';

/** Longitude `x` and latitude `y` in degrees. */
export interface MapPosition {
  /** Longitude, from -180 to 180. */
  readonly x: number;
  /** Latitude, from -90 to 90. */
  readonly y: number;
}

export interface MapViewport {
  /** Compass direction at the top in degrees. Default 0, north. */
  readonly bearing?: number;
  /** Longitude and latitude in the middle of the map. */
  readonly center: MapPosition;
  /** Tilt from 0, straight down, to 85 degrees. Default 0. */
  readonly pitch?: number;
  /** At 0 the world is 512 CSS pixels wide. Every step doubles it. */
  readonly zoom: number;
}

export type ResolvedMapViewport = Required<MapViewport>;

/** Longitudes and latitudes. `x.max` is above 180 for an area that crosses the antimeridian. */
export interface MapBounds {
  /** Height of the highest mark in meters. A view that fits this area stays above it. */
  readonly altitude?: number;
  readonly x: XyRange;
  readonly y: XyRange;
}

interface MapLayerBase {
  /** Column in `columns.y` with the height above the ground in meters. */
  readonly altitudeKey?: string;
  /** For rows without a color of their own. Defaults to the next color of `theme.layerColors`. */
  readonly color?: MapColor;
  /** Defaults to the type of the layer. */
  readonly id?: string;
  /** Name in legends and tooltips. */
  readonly label?: string;
  /** From 0 to 1. */
  readonly opacity?: number;
  /** False ignores the colors, opacities, sizes and shapes of the rows. Default true. */
  readonly rowStyles?: boolean;
  /** Default true. */
  readonly visible?: boolean;
  /** Column in `columns.y` with the longitude. Defaults to `columns.x`. */
  readonly xKey?: string;
  /** Column in `columns.y` with the latitude. */
  readonly yKey: string;
}

interface MapStroke {
  /** Pattern of the line. Default `solid`. */
  readonly dash?: MapDash;
  /** In CSS pixels. Default 2. */
  readonly width?: number;
}

/** One point per row. */
export interface MapPointLayer extends MapLayerBase {
  /** Draws one point per row. */
  readonly type: 'point';
  /** Column with a direction in degrees clockwise from north. It turns the shape together with the map. */
  readonly angleKey?: string;
  /** Shape of all points without their own. Default `circle`. */
  readonly shape?: MapShape;
  /** Radius in CSS pixels. Default 4. */
  readonly size?: number;
}

/** Connects the rows in their order, one path per series. A row without a position leaves a gap. */
export interface MapLineLayer extends MapLayerBase, MapStroke {
  /** Connects the rows of each series, in their order. */
  readonly type: 'line';
  /** Draws across missing and filtered rows. Default false. */
  readonly connectGaps?: boolean;
}

/** From the position of a row into a direction, for example a bearing or a line of sight. */
export interface MapRayLayer extends MapLayerBase, MapStroke {
  /** Draws a line from the position of a row into a direction. */
  readonly type: 'ray';
  /** Column with the direction in degrees clockwise from north. */
  readonly angleKey: string;
  /** In meters, for rows without a value in `lengthKey`. Default 1000. */
  readonly length?: number;
  /** Column with the length in meters. */
  readonly lengthKey?: string;
}

/** From the position of a row to another one, for example from origin to destination. */
export interface MapSegmentLayer extends MapLayerBase, MapStroke {
  /** Draws a line from the position of a row to another one. */
  readonly type: 'segment';
  /** Column with the altitude of the end in meters. */
  readonly endAltitudeKey?: string;
  /** Column with the longitude of the end. */
  readonly endXKey: string;
  /** Column with the latitude of the end. */
  readonly endYKey: string;
}

export type MapLayerSpec = MapLineLayer | MapPointLayer | MapRayLayer | MapSegmentLayer;
export type MapLayerType = MapLayerSpec['type'];

/** Looks of one series. Wins over the looks of a layer. */
export interface MapSeriesSpec extends MapStroke {
  readonly color?: MapColor;
  readonly label?: string;
  readonly opacity?: number;
}

export interface MapPlotSpec {
  /** From back to front. */
  readonly layers: readonly MapLayerSpec[];
  /** Looks and labels by the codes in `columns.series`. */
  readonly series?: readonly MapSeriesSpec[];
}

/**
 * The columns of a scatter plot, plus `series` and `width`. `x` is the longitude.
 * `y` holds the latitude and every other number that a layer reads.
 */
export interface MapColumns extends Omit<XyColumns, 'xOrder'> {
  /** Path of each row from 0. */
  readonly series?: Uint8Array | Uint16Array | Uint32Array;
  /** Width of lines, rays and segments per row in CSS pixels. 0 keeps the width of the layer. */
  readonly width?: Float32Array;
}

/** `selectedOverlayColor`, `hoverColor` and `backgroundColor` have channels from 0 to 1. */
export interface MapTheme {
  /** Transparent by default, so that the basemap or the page shows. */
  readonly backgroundColor?: readonly [number, number, number, number];
  /** Color of the hovered item. */
  readonly hoverColor?: readonly [number, number, number, number];
  /** Colors of the layers, in order. They repeat when there are more layers. */
  readonly layerColors?: readonly MapColor[];
  /** Color of selected rows, as RGBA with channels from 0 to 1. */
  readonly selectedOverlayColor?: readonly [number, number, number, number];
}

/** What draws the same way on both renderers. */
export interface MapLooks {
  /** Multiplies every opacity. Default 1. */
  opacityScale?: number;
  /** Without a basemap. A basemap brings its own projection. Default `mercator`. */
  projection?: MapProjection;
  /** Multiplies the size of points and the width of lines. Default 1. */
  sizeScale?: number;
  /** Colors of the layers, selection and hover. */
  theme?: MapTheme;
}

/** One layer, or one series of it, for a legend. */
export interface MapLegendItem {
  readonly color: MapColor;
  readonly label: string;
  readonly layerId: string;
  /** Code from `columns.series`. */
  readonly series?: number;
  readonly type: MapLayerType;
}

export interface MapPointRef extends XyPointRef {
  /** In meters, from the altitude column of the layer. */
  readonly altitude?: number;
}

export interface MapHoverEvent {
  /** Rows close to the pointer that were compared. */
  readonly candidateCount: number;
  /** Position in the canvas, in CSS pixels. */
  readonly canvasPoint: XyCanvasPoint;
  /** Distance from the pointer in CSS pixels. */
  readonly distancePx: number;
  /** Time the lookup took. */
  readonly durationMs: number;
  /** Id of the hovered layer. */
  readonly layerId: string;
  /** Type of the hovered layer. */
  readonly layerType: MapLayerType;
  /** Whether the hover stays when the pointer leaves. */
  readonly pinned: boolean;
  /** `plotId` is always `map`. */
  readonly point: MapPointRef;
  /** Whether the pointer, the keyboard or your code caused it. */
  readonly source: 'measure' | 'programmatic' | 'shift-hover';
  /** Position of the row in the columns. */
  readonly sourcePointIndex: number;
  /** Points of the layer at the same pixel, including this one. */
  readonly stackCount: number;
}

/** One end of a measured distance: a row, or a free position. */
export interface MapMeasurementReference extends MapPosition {
  readonly point?: MapPointRef;
}

export interface MapMeasurementEvent {
  /** Initial direction in degrees clockwise from north. */
  readonly bearingDegrees: number;
  readonly current: MapMeasurementReference;
  /** Along the ground, on a sphere. */
  readonly distanceMeters: number;
  readonly reference: MapMeasurementReference;
}

export interface MapSelectionFilter {
  readonly dimensions: readonly XySelectionDimension[];
  readonly parameterKey: string;
  readonly plotId: string;
  /** Outline in degrees, also of a rectangle, since a turned or tilted map does not follow the longitudes. */
  readonly points: readonly MapPosition[];
  readonly ranges: { readonly parameter: XyRange; readonly x: XyRange; readonly y: XyRange };
  readonly shape: 'lasso' | 'rectangle';
  readonly source?: XySelectionSource;
  readonly xKey: string;
  readonly yKey: string;
}

export interface MapSelectionEvent {
  /** Time the lookup took. */
  readonly durationMs: number;
  /** The drawn shape as a filter, for repeating the selection elsewhere. */
  readonly filters: readonly MapSelectionFilter[];
  /** How the new rows were combined with the previous selection. */
  readonly kind: XySelectionKind;
  /** Id of the subplot it happened in. */
  readonly plotId: string;
  /** Ids of the first selected rows. */
  readonly sampleIds: readonly string[];
  /** Number of selected rows. */
  readonly selectedCount: number;
  /** Source rows of the selection. */
  readonly sourceIndices: Uint32Array;
  /** The tool that made the selection. */
  readonly tool: 'lasso' | 'programmatic' | 'rectangle';
  /** The visible range at that moment. */
  readonly viewport: ResolvedMapViewport;
}

/** A place that the application marks, for example with a pin. The application owns the list. */
export interface MapMarker extends MapPosition {
  /** Color of the marker. */
  readonly color?: MapColor;
  /** Lets users drag the marker, see `markerchange`. */
  readonly draggable?: boolean;
  /** Unique id of the marker. */
  readonly id: string;
  /** Text next to the marker. */
  readonly label?: string;
}

export type MapMetricsEvent = XyMetricsEvent;
