import { getRowColors, RowColors } from '../../xy-plot/core/rowColors.js';
import { packPointStyle, packStrokeStyle, PART_ROWS } from './buffers.js';
import {
  DEFAULT_MAP_POINT_SIZE_CSS_PX, getLayerLook, MAP_SHAPES, type ResolvedMapLayer, type ResolvedMapSpec,
} from './spec.js';
import type { MapColor, MapColumns } from './types.js';

const DEGREES = Math.PI / 180;
/** Colors of one part. */
const painted = new Uint32Array(PART_ROWS);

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
  private readonly angles: ArrayLike<number> | undefined;
  private readonly colors: Uint32Array;
  private readonly dashes: Uint8Array;
  private readonly ownColors: ArrayLike<number> | RowColors | undefined;
  private readonly opacities: Float32Array;
  /** The same for all points, unless rows have a style of their own. */
  private readonly pointStyle: number | undefined;
  private readonly rowOpacity: ArrayLike<number> | undefined;
  private readonly rotation: ArrayLike<number> | undefined;
  private readonly rotationScale: number;
  private readonly series: ArrayLike<number> | undefined;
  private readonly shape: number;
  private readonly shapes: ArrayLike<number> | undefined;
  private readonly size: number;
  private readonly sizes: ArrayLike<number> | undefined;
  private readonly widths: Float32Array;

  constructor(
    readonly layer: ResolvedMapLayer, spec: ResolvedMapSpec, layerIndex: number, columns: MapColumns, seriesCount: number,
    palette: readonly MapColor[],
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
      const { color, colorFormat, opacity, rotation, rotationDegrees, rotationRadians, shape, size, width } = columns;
      if (color instanceof Uint32Array && colorFormat === 'rgba8') {
        throw new TypeError('Uint32 color columns must use the rgba32 format.');
      }
      this.ownColors = getRowColors(columns) ?? color;
      this.rowOpacity = opacity;
      this.sizes = isPoint ? size : width;
      if (isPoint) {
        this.shapes = shape;
        this.rotation = rotationRadians ?? rotationDegrees ?? rotation;
        if (rotationRadians === undefined && rotationDegrees !== undefined) this.rotationScale = DEGREES;
      }
    }
    this.isUniform = this.series === undefined && [
      this.angles, this.ownColors, this.rotation, this.rowOpacity, this.shapes, this.sizes,
    ].every((column) => column === undefined);
    if ([this.angles, this.rotation, this.shapes, this.sizes].every((column) => column === undefined)) this.pointStyle = this.getPointStyle(0);
    let max = isPoint ? this.size : Math.max(...this.widths) / 2;
    const sizes = this.sizes ?? [];
    for (let row = 0; row < sizes.length; row += 1) {
      const radius = isPoint ? sizes[row]! : sizes[row]! / 2;
      if (radius > max) max = radius;
    }
    this.maxRadius = max;
  }

  getSeries(row: number): number {
    return this.series === undefined ? 0 : this.series[row]!;
  }

  getColor(row: number): number {
    const series = this.getSeries(row);
    const { ownColors, rowOpacity } = this;
    let color = this.colors[series]!;
    if (ownColors !== undefined) {
      if (ownColors instanceof Uint32Array || ownColors instanceof RowColors) {
        const own = ownColors instanceof RowColors ? ownColors.read(row) : ownColors[row]!;
        // A row without a color of its own has the color of its layer.
        if ((own & 255) !== 0) {
          const alpha = Math.round((own & 255) * this.opacities[series]!);
          color = (own >>> 24 | own >>> 8 & 0xff00 | (own & 0xff00) << 8 | alpha << 24) >>> 0;
        }
      } else if (ownColors[row * 4 + 3]! !== 0) {
        const alpha = Math.round(ownColors[row * 4 + 3]! * this.opacities[series]!);
        color = (ownColors[row * 4]! | ownColors[row * 4 + 1]! << 8 | ownColors[row * 4 + 2]! << 16 | alpha << 24) >>> 0;
      }
    }
    if (rowOpacity !== undefined) {
      const alpha = Math.round((color >>> 24) * Math.min(1, Math.max(0, rowOpacity[row]!)));
      color = (color & 0xff_ffff | alpha << 24) >>> 0;
    }
    return color;
  }

  /** Color and style of points for the GPU, one after the other. */
  writePoints(rows: Uint32Array, start: number, count: number, out: Uint32Array): void {
    this.writeColors(rows, start, count, out);
    this.writePointStyles(rows, start, count, out);
  }

  /** Large tables mostly have one source of colors, which needs no look at the other ones for every row. */
  private writeColors(rows: Uint32Array, start: number, count: number, out: Uint32Array): void {
    const { colors, opacities, ownColors, rowOpacity, series } = this;
    if (rowOpacity === undefined && ownColors === undefined) {
      if (series === undefined) for (let index = 0; index < count; index += 1) out[index * 2] = colors[0]!;
      else for (let index = 0; index < count; index += 1) out[index * 2] = colors[series[rows[start + index]!]!]!;
      return;
    }
    if (rowOpacity === undefined && series === undefined && (ownColors instanceof Uint32Array || ownColors instanceof RowColors)) {
      const alphas = Uint32Array.from({ length: 256 }, (_, alpha) => Math.round(alpha * opacities[0]!) << 24);
      const isPainted = ownColors instanceof RowColors;
      if (isPainted) ownColors.readRows(rows.subarray(start, start + count), painted);
      const from: Uint32Array = isPainted ? painted : ownColors;
      for (let index = 0; index < count; index += 1) {
        const own = from[isPainted ? index : rows[start + index]!]!;
        out[index * 2] = (own & 255) === 0 ? colors[0]! : own >>> 24 | own >>> 8 & 0xff00 | (own & 0xff00) << 8 | alphas[own & 255]!;
      }
      return;
    }
    for (let index = 0; index < count; index += 1) out[index * 2] = this.getColor(rows[start + index]!);
  }

  private writePointStyles(rows: Uint32Array, start: number, count: number, out: Uint32Array): void {
    const { angles, pointStyle, rotation, shape, shapes, size, sizes } = this;
    if (pointStyle !== undefined) {
      for (let index = 0; index < count; index += 1) out[index * 2 + 1] = pointStyle;
    } else if (sizes instanceof Float32Array && angles === undefined && rotation === undefined && shapes === undefined) {
      for (let index = 0; index < count; index += 1) {
        const own = sizes[rows[start + index]!]!;
        out[index * 2 + 1] = packPointStyle(own > 0 ? own : size, shape, 0, false);
      }
    } else {
      for (let index = 0; index < count; index += 1) out[index * 2 + 1] = this.getPointStyle(rows[start + index]!);
    }
  }

  /** Radius of a point in CSS pixels. */
  getRadius(row: number): number {
    const own = this.sizes?.[row] ?? 0;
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
    const own = this.sizes?.[row] ?? 0;
    return own > 0 ? own : this.widths[this.getSeries(row)]!;
  }

  getStrokeStyle(row: number, rank: number, extraWidth = 0): number {
    return packStrokeStyle(this.getWidth(row) + extraWidth, extraWidth > 0 ? 0 : this.dashes[this.getSeries(row)]!, rank);
  }
}
