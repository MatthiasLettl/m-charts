import { areOpaque, createRowStyles, RowStyles } from '../../xy-plot/core/rowStyles.js';
import { getStylePainting } from '../../xy-plot/core/styleColumns.js';
import { packPointStyle, packStrokeStyle, PART_ROWS, STROKE_WORDS, type StrokePoints } from './buffers.js';
import { SEE_THROUGH } from './hiddenStrokes.js';
import {
  DEFAULT_MAP_POINT_SIZE_CSS_PX, getLayerLook, MAP_SHAPES, type ResolvedMapLayer, type ResolvedMapSpec,
} from './spec.js';
import type { StrokeForms } from './strokeCulling.js';
import type { MapColor, MapColumns } from './types.js';

const DEGREES = Math.PI / 180;
/** What a column costs for each row, in milliseconds. */
const COLUMN_MS = 2e-5;
/** Fewer points say little about the time for one. */
const MIN_MEASURED_POINTS = 8192;
/** A pixel can not count as many strokes as it takes to hide others when they let more through. */
const MIN_HIDING_OPACITY = 1 / 64;
/** More than any stroke has. */
const NOTHING_HIDES = 2;
/** Rows that tell how opaque most of them are. */
const SAMPLED_ROWS = 256;
const createPart = () => ({
  partColors: new Uint32Array(PART_ROWS), partNumbers: new Float32Array(PART_ROWS), partPaths: new Uint32Array(PART_ROWS),
  partShapes: new Float32Array(PART_ROWS), partTurns: new Float32Array(PART_ROWS),
});
let values: ReturnType<typeof createPart> | undefined;
/** Values of the rows of one part. Apps without a map need no memory for them. */
const getPart = () => values ??= createPart();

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
  /** Of all points, or null when they can differ. */
  readonly commonShape: number | null;
  readonly hasDashes: boolean;
  /** All rows look the same. */
  readonly isUniform: boolean;
  /** The same object as long as only new rows follow. */
  readonly origin: object;
  /** Radius of the largest point or half the width of the widest stroke in CSS pixels. */
  readonly maxRadius: number;
  /** About how long the color and the style of a row take. */
  readonly rowMs: number;
  /** The same for a point of a stroke, as far as it is known. */
  pointMs: number;
  /** Of the most transparent series, without the opacities of single rows. */
  readonly opacity: number;
  private readonly largestSize: number;
  private readonly smallestSize: number;
  private readonly angles: ArrayLike<number> | undefined;
  private readonly colors: Uint32Array;
  private readonly dashes: Uint8Array;
  /** Four bytes for each row. */
  private readonly channels: Uint8Array | undefined;
  private readonly ownColors: RowStyles | undefined;
  /** Whether the colors of single rows are at least as opaque as the ones of their series. */
  private readonly hasOpaqueColors: boolean;
  /** Whether all strokes are as wide as each other, and at least as opaque as the most transparent series. */
  private readonly hasSameForms: boolean;
  private readonly opacities: Float32Array;
  /** Of some strokes at one scale, from the most transparent one on. */
  private readonly sample: { opacities: readonly number[]; scale: number };
  /** The same for all points, unless rows have a style of their own. */
  private readonly pointStyle: number | undefined;
  private readonly rowOpacity: RowStyles | undefined;
  private readonly rotations: RowStyles | undefined;
  private readonly rotationScale: number = 1;
  private readonly rowCount: number;
  private readonly series: ArrayLike<number> | undefined;
  private readonly shape: number;
  private readonly shapes: RowStyles | undefined;
  private readonly size: number;
  private readonly sizes: RowStyles | undefined;
  private readonly widths: Float32Array;

  constructor(
    readonly layer: ResolvedMapLayer, spec: ResolvedMapSpec, layerIndex: number, columns: MapColumns, seriesCount: number,
    palette: readonly MapColor[],
    /** The looks of the rows before `start`, which stay as they are. */
    previous: { readonly looks: RowLooks | undefined; readonly start: number } = { looks: undefined, start: 0 },
  ) {
    const known = previous.looks;
    this.origin = known?.origin ?? this;
    if (known?.colors.length === seriesCount) ({ colors: this.colors, dashes: this.dashes, opacities: this.opacities, widths: this.widths } = known);
    else {
      const looks = Array.from({ length: seriesCount }, (_, series) =>
        getLayerLook(spec, layerIndex, columns.series === undefined ? undefined : series, palette));
      this.colors = Uint32Array.from(looks, ({ color, opacity }) => packMapColor(color, opacity));
      this.opacities = Float32Array.from(looks, ({ opacity }) => opacity);
      this.widths = Float32Array.from(looks, ({ width }) => width);
      this.dashes = Uint8Array.from(looks, ({ dash }) => dash);
    }
    this.opacity = this.colors.reduce((least, color) => Math.min(least, (color >>> 24) / 255), 1);
    this.hasDashes = this.dashes.some((dash) => dash !== 0);
    this.series = seriesCount > 1 ? columns.series : undefined;
    const isPoint = layer.type === 'point';
    this.shape = isPoint ? Math.max(0, MAP_SHAPES.indexOf(layer.shape ?? 'circle')) : 0;
    this.size = isPoint ? layer.size ?? DEFAULT_MAP_POINT_SIZE_CSS_PX : 0;
    this.angles = isPoint && layer.angleKey !== undefined ? columns.y[layer.angleKey] : undefined;
    if (layer.rowStyles !== false) {
      if (getStylePainting(columns, 'color') === undefined && columns.color instanceof Uint8Array) this.channels = columns.color;
      else {
        this.ownColors = createRowStyles(columns, 'color');
        if (this.ownColors !== undefined && columns.colorFormat === 'rgba8') throw new TypeError('Uint32 color columns must use the rgba32 format.');
      }
      this.rowOpacity = createRowStyles(columns, 'opacity');
      this.sizes = createRowStyles(columns, isPoint ? 'size' : 'width');
      if (isPoint) {
        const { rotationDegrees } = columns;
        this.shapes = createRowStyles(columns, 'shape');
        this.rotations = createRowStyles(columns, 'rotationRadians');
        if (this.rotations === undefined && rotationDegrees !== undefined) {
          this.rotations = new RowStyles(null, rotationDegrees, rotationDegrees.length);
          this.rotationScale = DEGREES;
        }
        this.rotations ??= createRowStyles(columns, 'rotation');
      }
    }
    this.commonShape = this.shapes === undefined ? this.shape : null;
    const columnCount = [this.angles, this.channels, this.ownColors, this.rotations, this.rowOpacity, this.series, this.shapes, this.sizes]
      .filter((column) => column !== undefined).length;
    this.isUniform = columnCount === 0;
    this.rowMs = this.pointMs = columnCount * COLUMN_MS;
    if ([this.angles, this.rotations, this.shapes, this.sizes].every((column) => column === undefined)) {
      this.pointStyle = packPointStyle(this.size, this.shape, 0, false);
    }
    const [least, most] = this.sizes?.getPositiveRange(previous.start) ?? [Infinity, 0];
    const largest = Math.max(known?.largestSize ?? 0, most);
    this.largestSize = largest;
    this.smallestSize = Math.min(known?.smallestSize ?? Infinity, least);
    this.hasOpaqueColors = known?.hasOpaqueColors !== false && layer.type === 'line' && this.findOpaqueColors(previous.start);
    this.hasSameForms = this.hasOpaqueColors && this.rowOpacity === undefined && this.sizes === undefined && !this.hasDashes &&
      this.widths.every((width) => width === this.widths[0]);
    this.sample = known?.sample ?? { opacities: [], scale: 0 };
    this.rowCount = columns.x.length;
    this.maxRadius = isPoint ? Math.max(this.size, largest) : Math.max(...this.widths, largest) / 2;
  }

  getSeries(row: number): number {
    return this.series === undefined ? 0 : this.series[row]!;
  }

  /** Color and style of points for the GPU, one after the other. */
  readonly writePoints = (rows: Uint32Array, out: Uint32Array): void => {
    for (let start = 0; start < rows.length; start += PART_ROWS) {
      const part = rows.subarray(start, start + PART_ROWS);
      const own = out.subarray(start * 2, (start + part.length) * 2);
      this.writeColors(part, own);
      this.writePointStyles(part, own);
    }
  };

  /**
   * Color and style of the points of strokes. With `isRanked` strokes of later
   * series are in front. A stroke that stands for others behind it is as
   * opaque as all of them, which depends on the `opacity` of the layer.
   */
  paintStrokes({ count, rows, weights, words }: StrokePoints, isRanked: boolean, opacity = 1): void {
    const { dashes, series, sizes, widths } = this;
    const { partNumbers, partPaths } = getPart();
    const startedAt = performance.now();
    const hasPaths = series !== undefined;
    const styles = Uint32Array.from(widths, (width, path) => packStrokeStyle(width, dashes[path]!, isRanked && hasPaths ? path : 0));
    for (let start = 0; start < count; start += PART_ROWS) {
      const part = rows.subarray(start, Math.min(count, start + PART_ROWS));
      const out = words.subarray(start * STROKE_WORDS, (start + part.length) * STROKE_WORDS);
      this.writeColors(part, out, STROKE_WORDS, 2);
      if (weights !== null) stackOpacities(out, weights.subarray(start, start + part.length), opacity);
      sizes?.readNumbers(part, partNumbers.subarray(0, part.length));
      for (let index = 0; index < part.length; index += 1) {
        const at = index * STROKE_WORDS + 3;
        // The end of a stroke.
        if (out[at] === 0) continue;
        const path = hasPaths ? partPaths[index]! : 0;
        const own = sizes === undefined ? 0 : partNumbers[index]!;
        out[at] = own > 0 ? packStrokeStyle(own, dashes[path]!, isRanked ? path : 0) : styles[path]!;
      }
    }
    if (count >= MIN_MEASURED_POINTS) this.pointMs = (performance.now() - startedAt) / count;
  }

  /** See `hasOpaqueColors`. It is known for the rows before `start`. */
  private findOpaqueColors(start: number): boolean {
    const { channels, ownColors } = this;
    return ownColors?.hasOpaqueColors(start) !== false &&
      (channels === undefined || (channels.byteOffset % 4 === 0 && areOpaque(new Uint32Array(channels.buffer, channels.byteOffset, channels.length / 4), 24, start)));
  }

  /** Tells which strokes hide others. Null when all of them do, and are as wide as each other. */
  getStrokeForms(scale: number, opacityScale: number): StrokeForms | null {
    const { dashes, sample, series, sizes, widths } = this;
    if (this.hasSameForms && this.opacity * opacityScale >= MIN_HIDING_OPACITY) return null;
    const visit = (rows: Uint32Array, onStroke: (index: number, opacity: number, widthPx: number) => void) => {
      const { length } = rows;
      const colors = new Uint32Array(length);
      const { partNumbers, partPaths } = getPart();
      this.writeColors(rows, colors, 1, 0, !this.hasOpaqueColors);
      sizes?.readNumbers(rows, partNumbers.subarray(0, length));
      for (let index = 0; index < length; index += 1) {
        const path = series === undefined ? 0 : partPaths[index]!;
        const own = sizes === undefined ? 0 : partNumbers[index]!;
        const widthPx = (own > 0 ? own : widths[path]!) * scale;
        // Others show between the parts of a pattern.
        onStroke(index, dashes[path] === 0 ? (colors[index]! >>> 24) / 255 * Math.min(1, widthPx) : 0, widthPx);
      }
    };
    if (sample.scale !== scale) {
      const found: number[] = [];
      const step = Math.max(1, this.rowCount / SAMPLED_ROWS);
      visit(Uint32Array.from({ length: Math.min(this.rowCount, SAMPLED_ROWS) }, (_, index) => index * step), (_, own) => found.push(own));
      Object.assign(sample, { opacities: found.sort((left, right) => left - right), scale });
    }
    const hiding = sample.opacities.filter((own) => own * opacityScale >= MIN_HIDING_OPACITY);
    // With the few most transparent ones, many more strokes would have to be in front of others.
    const opacity = hiding[Math.floor(hiding.length / 4)] ?? NOTHING_HIDES;
    const narrowest = Math.max(1, Math.min(this.smallestSize, ...widths) * scale);
    return {
      key: this.origin, opacity, scale,
      read: (rows, out) => (opacity === NOTHING_HIDES && this.hasSameForms ? out.fill(SEE_THROUGH, 0, rows.length) : visit(rows, (index, own, widthPx) => {
        out[index] = Math.min(127, Math.round((widthPx - narrowest) / 2)) + (own >= opacity ? 0 : SEE_THROUGH);
      })),
    };
  }

  /** Leaves the series of the rows in `partPaths`. Without `hasOwn` the rows have the colors of their series. */
  private writeColors(rows: Uint32Array, out: Uint32Array, size = 2, first = 0, hasOwn = true): void {
    const { colors, opacities, rowOpacity, series } = this;
    const [channels, ownColors] = hasOwn ? [this.channels, this.ownColors] : [];
    const { partColors, partNumbers, partPaths } = getPart();
    const { length } = rows;
    const hasPaths = series !== undefined;
    if (hasPaths) for (let index = 0; index < length; index += 1) partPaths[index] = series[rows[index]!]!;
    if (channels === undefined && ownColors === undefined && rowOpacity === undefined) {
      const [color] = colors;
      for (let index = 0; index < length; index += 1) out[index * size + first] = hasPaths ? colors[partPaths[index]!]! : color!;
      return;
    }
    ownColors?.readColors(rows, partColors);
    rowOpacity?.readNumbers(rows, partNumbers.subarray(0, length));
    const hasColors = ownColors !== undefined;
    const hasOpacity = rowOpacity !== undefined;
    for (let index = 0; index < length; index += 1) {
      const path = hasPaths ? partPaths[index]! : 0;
      const own = hasColors ? partColors[index]! : 0;
      // A row without a color of its own has the color of its layer.
      let color = colors[path]!;
      if ((own & 255) !== 0) {
        const alpha = Math.round((own & 255) * opacities[path]!);
        color = own >>> 24 | own >>> 8 & 0xff00 | (own & 0xff00) << 8 | alpha << 24;
      } else if (channels !== undefined) {
        const at = rows[index]! * 4;
        const alpha = channels[at + 3]!;
        if (alpha !== 0) color = channels[at]! | channels[at + 1]! << 8 | channels[at + 2]! << 16 | Math.round(alpha * opacities[path]!) << 24;
      }
      if (hasOpacity) color = color & 0xff_ffff | Math.round((color >>> 24) * Math.min(1, Math.max(0, partNumbers[index]!))) << 24;
      out[index * size + first] = color;
    }
  }

  private writePointStyles(rows: Uint32Array, out: Uint32Array): void {
    const { angles, pointStyle, rotationScale, rotations } = this;
    const { length } = rows;
    if (pointStyle !== undefined) {
      for (let index = 0; index < length; index += 1) out[index * 2 + 1] = pointStyle;
      return;
    }
    const { partNumbers, partShapes, partTurns } = getPart();
    const [radii, shapes, turns] = [partNumbers, partShapes, partTurns].map((numbers) => numbers.subarray(0, length)) as [Float32Array, Float32Array, Float32Array];
    this.readForms(rows, radii, shapes);
    if (rotations === undefined) turns.fill(0);
    else rotations.readNumbers(rows, turns);
    for (let index = 0; index < length; index += 1) {
      const angle = angles === undefined ? NaN : angles[rows[index]!]!;
      const follows = Number.isFinite(angle);
      // The angle of a map runs clockwise, the rotation of a point against it.
      out[index * 2 + 1] = packPointStyle(radii[index]!, shapes[index]!, follows ? -angle * DEGREES : turns[index]! * rotationScale, follows);
    }
  }

  /** Radii in CSS pixels and shapes of some points. One by one they would take long in an order that has nothing to do with the table. */
  readForms(rows: Uint32Array, radii: Float32Array | Float64Array, shapes: Float32Array): void {
    const { shape, size } = this;
    if (this.sizes === undefined) radii.fill(size);
    else {
      this.sizes.readNumbers(rows, radii);
      for (let index = 0; index < radii.length; index += 1) if (!(radii[index]! > 0)) radii[index] = size;
    }
    if (this.shapes === undefined) shapes.fill(shape);
    else this.shapes.readNumbers(rows, shapes);
  }

  /** Width of a stroke in CSS pixels. */
  getWidth(row: number): number {
    const own = this.sizes?.getNumber(row) ?? 0;
    return own > 0 ? own : this.widths[this.getSeries(row)]!;
  }
}

/** Opacity bytes of up to 255 strokes with one on top of the other, by the opacity byte of one of them. */
const stacked = new Uint8Array(256 * 256);
let stackedOpacity = -1;

function stackOpacities(words: Uint32Array, weights: Uint8Array, opacity: number): void {
  if (opacity !== stackedOpacity) {
    stackedOpacity = opacity;
    for (let index = 0; index < stacked.length; index += 1) {
      stacked[index] = Math.round(255 * (1 - (1 - Math.min(1, index % 256 / 255 * opacity)) ** Math.max(1, Math.floor(index / 256))));
    }
  }
  for (let index = 0; index < weights.length; index += 1) {
    const at = index * STROKE_WORDS + 2;
    const color = words[at]!;
    words[at] = (color & 0xff_ffff | stacked[weights[index]! * 256 + (color >>> 24)]! << 24) >>> 0;
  }
}
