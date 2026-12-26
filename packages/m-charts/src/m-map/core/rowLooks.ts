import { createRowStyles, type RowStyles } from '../../xy-plot/core/rowStyles.js';
import { getStylePainting } from '../../xy-plot/core/styleColumns.js';
import { packPointStyle, packStrokeStyle, PART_ROWS, STROKE_WORDS, type StrokePoints } from './buffers.js';
import {
  DEFAULT_MAP_POINT_SIZE_CSS_PX, getLayerLook, MAP_SHAPES, type ResolvedMapLayer, type ResolvedMapSpec,
} from './spec.js';
import type { MapColor, MapColumns } from './types.js';

const DEGREES = Math.PI / 180;
/** Colors, or opacities and sizes, of the rows of one part. */
const partColors = new Uint32Array(PART_ROWS);
const partNumbers = new Float32Array(PART_ROWS);

/** RGBA bytes in the order of the GPU. */
export function packMapColor([red, green, blue, alpha]: MapColor, opacity = 1): number {
  const channel = (value: number) => Math.round(Math.min(255, Math.max(0, value)));
  return (channel(red) | channel(green) << 8 | channel(blue) << 16 | channel(alpha * opacity) << 24) >>> 0;
}

/** Channels from 0 to 1 instead of 0 to 255. */
export const packUnitColor = ([red, green, blue, alpha]: readonly [number, number, number, number]): number =>
  packMapColor([red * 255, green * 255, blue * 255, alpha * 255]);

/** Resolves the looks of the rows in one layer: row, series, layer, theme. */
export class RowLooks {
  readonly hasDashes: boolean;
  /** All rows look the same. */
  readonly isUniform: boolean;
  /** Radius of the largest point or half the width of the widest stroke in CSS pixels. */
  readonly maxRadius: number;
  private readonly largestSize: number;
  private readonly angles: ArrayLike<number> | undefined;
  private readonly colors: Uint32Array;
  private readonly dashes: Uint8Array;
  /** Four bytes for each row. */
  private readonly channels: Uint8Array | undefined;
  private readonly ownColors: RowStyles | undefined;
  private readonly opacities: Float32Array;
  /** The same for all points, unless rows have a style of their own. */
  private readonly pointStyle: number | undefined;
  private readonly rowOpacity: RowStyles | undefined;
  private readonly rotation: ArrayLike<number> | undefined;
  private readonly rotationScale: number;
  private readonly series: ArrayLike<number> | undefined;
  private readonly shape: number;
  private readonly shapes: ArrayLike<number> | undefined;
  private readonly size: number;
  private readonly sizes: RowStyles | undefined;
  private readonly widths: Float32Array;

  constructor(
    readonly layer: ResolvedMapLayer, spec: ResolvedMapSpec, layerIndex: number, columns: MapColumns, seriesCount: number,
    palette: readonly MapColor[],
    /** The looks of the rows before `start`, which stay as they are. */
    previous: { readonly looks: RowLooks | undefined; readonly start: number } = { looks: undefined, start: 0 },
  ) {
    const looks = Array.from({ length: seriesCount }, (_, series) =>
      getLayerLook(spec, layerIndex, columns.series === undefined ? undefined : series, palette));
    this.colors = Uint32Array.from(looks, ({ color, opacity }) => packMapColor(color, opacity));
    this.opacities = Float32Array.from(looks, ({ opacity }) => opacity);
    this.widths = Float32Array.from(looks, ({ width }) => width);
    this.dashes = Uint8Array.from(looks, ({ dash }) => dash);
    this.hasDashes = this.dashes.some((dash) => dash !== 0);
    this.series = seriesCount > 1 ? columns.series : undefined;
    const isPoint = layer.type === 'point';
    this.shape = isPoint ? Math.max(0, MAP_SHAPES.indexOf(layer.shape ?? 'circle')) : 0;
    this.size = isPoint ? layer.size ?? DEFAULT_MAP_POINT_SIZE_CSS_PX : 0;
    this.angles = isPoint && layer.angleKey !== undefined ? columns.y[layer.angleKey] : undefined;
    this.rotationScale = 1;
    if (layer.rowStyles !== false) {
      if (getStylePainting(columns, 'color') === undefined && columns.color instanceof Uint8Array) this.channels = columns.color;
      else {
        this.ownColors = createRowStyles(columns, 'color');
        if (this.ownColors !== undefined && columns.colorFormat === 'rgba8') throw new TypeError('Uint32 color columns must use the rgba32 format.');
      }
      this.rowOpacity = createRowStyles(columns, 'opacity');
      this.sizes = createRowStyles(columns, isPoint ? 'size' : 'width');
      if (isPoint) {
        const { rotation, rotationDegrees, rotationRadians, shape } = columns;
        this.shapes = shape;
        this.rotation = rotationRadians ?? rotationDegrees ?? rotation;
        if (rotationRadians === undefined && rotationDegrees !== undefined) this.rotationScale = DEGREES;
      }
    }
    this.isUniform = this.series === undefined && [
      this.angles, this.channels, this.ownColors, this.rotation, this.rowOpacity, this.shapes, this.sizes,
    ].every((column) => column === undefined);
    if ([this.angles, this.rotation, this.shapes, this.sizes].every((column) => column === undefined)) this.pointStyle = this.getPointStyle(0);
    const largest = Math.max(previous.looks?.largestSize ?? 0, this.sizes?.getLargestNumber(previous.start) ?? 0);
    this.largestSize = largest;
    this.maxRadius = isPoint ? Math.max(this.size, largest) : Math.max(...this.widths, largest) / 2;
  }

  getSeries(row: number): number {
    return this.series === undefined ? 0 : this.series[row]!;
  }

  getColor(row: number): number {
    return this.mixColor(row, this.ownColors?.getColor(row) ?? 0, this.rowOpacity?.getNumber(row));
  }

  private mixColor(row: number, own: number, opacity: number | undefined): number {
    const { channels } = this;
    const series = this.getSeries(row);
    // A row without a color of its own has the color of its layer.
    let color = this.colors[series]!;
    if ((own & 255) !== 0) {
      const alpha = Math.round((own & 255) * this.opacities[series]!);
      color = (own >>> 24 | own >>> 8 & 0xff00 | (own & 0xff00) << 8 | alpha << 24) >>> 0;
    } else if (channels !== undefined && channels[row * 4 + 3]! !== 0) {
      const alpha = Math.round(channels[row * 4 + 3]! * this.opacities[series]!);
      color = (channels[row * 4]! | channels[row * 4 + 1]! << 8 | channels[row * 4 + 2]! << 16 | alpha << 24) >>> 0;
    }
    if (opacity === undefined) return color;
    const alpha = Math.round((color >>> 24) * Math.min(1, Math.max(0, opacity)));
    return (color & 0xff_ffff | alpha << 24) >>> 0;
  }

  /** Color and style of points for the GPU, one after the other. */
  writePoints(allRows: Uint32Array, start: number, count: number, out: Uint32Array): void {
    const rows = allRows.subarray(start, start + count);
    this.writeColors(rows, out);
    this.writePointStyles(rows, out);
  }

  /** Color and style of the points of strokes. With `isRanked` strokes of later series are in front. */
  paintStrokes({ count, rows, words }: StrokePoints, isRanked: boolean): void {
    const { dashes, series, sizes, widths } = this;
    const styles = Uint32Array.from(widths, (width, path) => packStrokeStyle(width, dashes[path]!, isRanked && series !== undefined ? path : 0));
    for (let start = 0; start < count; start += PART_ROWS) {
      const part = rows.subarray(start, Math.min(count, start + PART_ROWS));
      const out = words.subarray(start * STROKE_WORDS, (start + part.length) * STROKE_WORDS);
      this.writeColors(part, out, STROKE_WORDS, 2);
      sizes?.readNumbers(part, partNumbers.subarray(0, part.length));
      for (let index = 0; index < part.length; index += 1) {
        const at = index * STROKE_WORDS + 3;
        // The end of a stroke.
        if (out[at] === 0) continue;
        const path = series === undefined ? 0 : series[part[index]!]!;
        const own = sizes === undefined ? 0 : partNumbers[index]!;
        out[at] = own > 0 ? packStrokeStyle(own, dashes[path]!, isRanked ? path : 0) : styles[path]!;
      }
    }
  }

  private writeColors(rows: Uint32Array, out: Uint32Array, size = 2, first = 0): void {
    const { channels, colors, ownColors, rowOpacity, series } = this;
    if (channels === undefined && ownColors === undefined && rowOpacity === undefined) {
      for (let index = 0; index < rows.length; index += 1) out[index * size + first] = colors[series === undefined ? 0 : series[rows[index]!]!]!;
      return;
    }
    ownColors?.readColors(rows, partColors);
    rowOpacity?.readNumbers(rows, partNumbers.subarray(0, rows.length));
    for (let index = 0; index < rows.length; index += 1) {
      out[index * size + first] = this.mixColor(
        rows[index]!, ownColors === undefined ? 0 : partColors[index]!, rowOpacity === undefined ? undefined : partNumbers[index]!,
      );
    }
  }

  private writePointStyles(rows: Uint32Array, out: Uint32Array): void {
    const { angles, pointStyle, rotation, shape, shapes, size, sizes } = this;
    if (pointStyle !== undefined) {
      for (let index = 0; index < rows.length; index += 1) out[index * 2 + 1] = pointStyle;
    } else if (sizes !== undefined && angles === undefined && rotation === undefined && shapes === undefined) {
      sizes.readNumbers(rows, partNumbers.subarray(0, rows.length));
      for (let index = 0; index < rows.length; index += 1) {
        const own = partNumbers[index]!;
        out[index * 2 + 1] = packPointStyle(own > 0 ? own : size, shape, 0, false);
      }
    } else {
      for (let index = 0; index < rows.length; index += 1) out[index * 2 + 1] = this.getPointStyle(rows[index]!);
    }
  }

  /** Radius of a point in CSS pixels. */
  getRadius(row: number): number {
    const own = this.sizes?.getNumber(row) ?? 0;
    return own > 0 ? own : this.size;
  }

  getShape(row: number): number {
    return this.shapes?.[row] ?? this.shape;
  }

  getPointStyle(row: number): number {
    if (this.pointStyle !== undefined) return this.pointStyle;
    const angle = this.angles?.[row];
    const follows = angle !== undefined && Number.isFinite(angle);
    return packPointStyle(
      this.getRadius(row), this.getShape(row),
      // The angle of a map runs clockwise, the rotation of a point against it.
      follows ? -angle * DEGREES : (this.rotation?.[row] ?? 0) * this.rotationScale, follows,
    );
  }

  /** Width of a stroke in CSS pixels. */
  getWidth(row: number): number {
    const own = this.sizes?.getNumber(row) ?? 0;
    return own > 0 ? own : this.widths[this.getSeries(row)]!;
  }
}
