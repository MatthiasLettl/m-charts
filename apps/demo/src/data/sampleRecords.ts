import {
  MIXED_TABLE_AXES,
  MIXED_TABLE_COLUMNS,
  MIXED_TABLE_NAMES,
  MIXED_TABLE_STYLE_METADATA,
  type MixedTableFixtureMetadata,
  type MixedTableRecord,
} from './mixedTableFixtures.ts';
import {
  SCATTER_CATEGORIES,
  SCATTER_SHAPES,
  SCATTER_STYLE_GROUPS,
  SCATTER_STYLE_LIMITS,
  SCATTER_Y_ATTRIBUTES,
  type ScatterDatasetMetadata,
  type ScatterShape,
} from './types.ts';

interface SampleOptions {
  count: number;
  seed: number;
}

/** Mulberry32 by Tommy Ettinger, which is in the public domain: https://gist.github.com/tommyettinger/46a874533244883189143505d203312c */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function deterministicCreatedAt(seed: number, count: number): string {
  const baseTimeMs = Date.UTC(2024, 0, 1, 0, 0, 0, 0);
  const oneYearMs = 366 * 24 * 60 * 60 * 1000;
  const seedBits = seed >>> 0;
  const countBits = count >>> 0;
  const mixed = Math.imul(seedBits ^ 0x9e3779b9, 2_654_435_761) ^ countBits;
  const offsetMs = (mixed >>> 0) % oneYearMs;

  return new Date(baseTimeMs + offsetMs).toISOString();
}

export function createMetadata(options: SampleOptions): ScatterDatasetMetadata {
  return {
    count: options.count,
    seed: options.seed,
    createdAt: deterministicCreatedAt(options.seed, options.count),
    attributes: {
      id: 'id',
      x: 'x',
      y: SCATTER_Y_ATTRIBUTES,
      category: 'category',
      styleGroup: 'styleGroup',
      color: 'color',
      opacity: 'opacity',
      rotation: 'rotation',
      size: 'size',
      shape: 'shape',
    },
    categories: SCATTER_CATEGORIES,
    styleGroups: SCATTER_STYLE_GROUPS,
    styles: {
      color: {
        attribute: 'color',
        format: '#RRGGBB',
      },
      opacity: {
        attribute: 'opacity',
        max: SCATTER_STYLE_LIMITS.opacity.max,
        min: SCATTER_STYLE_LIMITS.opacity.min,
      },
      rotation: {
        attribute: 'rotation',
        max: SCATTER_STYLE_LIMITS.rotation.max,
        min: SCATTER_STYLE_LIMITS.rotation.min,
        nullable: true,
        unit: SCATTER_STYLE_LIMITS.rotation.unit,
      },
      size: {
        attribute: 'size',
        max: SCATTER_STYLE_LIMITS.size.max,
        min: SCATTER_STYLE_LIMITS.size.min,
        unit: SCATTER_STYLE_LIMITS.size.unit,
      },
      shape: {
        attribute: 'shape',
        values: SCATTER_SHAPES,
      },
    },
  };
}

export function createMixedTableMetadata(
  options: SampleOptions,
  tableCounts: readonly number[],
): MixedTableFixtureMetadata {
  const totalCount = tableCounts.reduce((sum, count) => sum + count, 0);
  return {
    axes: MIXED_TABLE_AXES,
    columns: MIXED_TABLE_COLUMNS,
    count: totalCount,
    createdAt: deterministicCreatedAt(options.seed, totalCount),
    seed: options.seed,
    styles: MIXED_TABLE_STYLE_METADATA,
    tableNames: MIXED_TABLE_NAMES,
    tables: MIXED_TABLE_NAMES.map((name, index) => ({
      count: tableCounts[index] ?? 0,
      name,
    })),
    version: 1,
  };
}

export interface ScatterFastRecord {
  id: string;
  timestampNs: string;
  phase: 'idle' | 'ramp' | 'steady' | 'cooldown';
  accepted: boolean;
  signalValue: number;
  color: string;
  opacity: number;
  rotation: number;
  size: number;
  shape: ScatterShape;
}

export interface ScatterFastColumnarBuilder {
  accepted: Float64Array;
  color: Uint8Array;
  idPrefix: string;
  idWidth: number;
  opacity: Float32Array;
  phase: Float64Array;
  rotationDegrees: Float32Array;
  rotationRadians: Float32Array;
  shape: Uint8Array;
  signalValue: Float64Array;
  size: Float32Array;
  sourceIndex: Uint32Array;
  timestampNs: BigInt64Array;
  timestampOriginNs: bigint | null;
  x: Float64Array;
}

const SCATTER_FAST_OVERLAP_BLOCK_SIZE = 24;
const SCATTER_FAST_OVERLAP_GROUPS = [
  { anchorOffset: 2, size: 3 },
  { anchorOffset: 14, size: 2 },
] as const;

export function createScatterFastRecord(
  index: number,
  count: number,
  random: () => number,
  idWidth: number,
): ScatterFastRecord {
  const progress = count > 1 ? index / (count - 1) : 0;
  const basePhase = progress < 0.18
    ? 'idle'
    : progress < 0.42
      ? 'ramp'
      : progress < 0.82
        ? 'steady'
        : 'cooldown';
  const accepted = basePhase === 'steady' ? random() > 0.08 : random() > 0.22;
  const wave = Math.sin(progress * Math.PI * 18);
  const signalValue =
    42 +
    progress * 28 +
    wave * 9 +
    (accepted ? -4 : 18) +
    (random() - 0.5) * 8;
  const baseNs = 1_717_200_000_000_000_000n;
  const stepNs = 250_000_000n;
  const jitterNs = BigInt(Math.floor(random() * 40_000_000));
  const overlapProfile = createScatterFastOverlapProfile(index, count);
  const phase = overlapProfile?.phase ?? basePhase;
  const phaseIndex = { cooldown: 3, idle: 0, ramp: 1, steady: 2 }[phase];
  const finalAccepted = overlapProfile?.accepted ?? accepted;
  const finalSignalValue = overlapProfile?.signalValue ?? round(clamp(signalValue, 1, 160), 3);
  const timestampNs =
    overlapProfile?.timestampNs ?? (baseNs + BigInt(index) * stepNs + jitterNs).toString();
  const phaseColor = {
    cooldown: '#7C3AED',
    idle: '#64748B',
    ramp: '#2563EB',
    steady: '#059669',
  }[phase];
  const rejectedColor = index % 2 === 0 ? '#DC2626' : '#EA580C';
  const size = 3.25 + (index % 4) * 0.55 + (finalAccepted ? 0 : 1.25);
  const opacity = 0.56 + (index % 5) * 0.07 + (finalAccepted ? 0 : 0.16);
  const shape =
    SCATTER_SHAPES[(index + phaseIndex + (finalAccepted ? 0 : 2)) % SCATTER_SHAPES.length];
  const rangeSample = createStyleRangeSample(index, count);

  return {
    accepted: finalAccepted,
    color: finalAccepted ? phaseColor : rejectedColor,
    id: `sf-${String(index).padStart(idWidth, '0')}`,
    signalValue: finalSignalValue,
    opacity: rangeSample?.opacity ?? round(clamp(opacity, 0.42, 0.94), 2),
    phase,
    rotation: rangeSample?.rotation ?? round((index * 13) % 360, 1),
    shape,
    size: rangeSample?.size ?? round(clamp(size, 3, 6.5), 2),
    timestampNs,
  };
}

function createScatterFastOverlapProfile(
  index: number,
  count: number,
):
  | {
      accepted: boolean;
      phase: ScatterFastRecord['phase'];
      signalValue: number;
      timestampNs: string;
    }
  | null {
  const overlapAnchorIndex = getScatterFastOverlapAnchorIndex(index, count);
  if (overlapAnchorIndex === null) {
    return null;
  }

  const progress = count > 1 ? overlapAnchorIndex / (count - 1) : 0;
  const phase = progress < 0.18
    ? 'idle'
    : progress < 0.42
      ? 'ramp'
      : progress < 0.82
        ? 'steady'
        : 'cooldown';
  const acceptanceCode = (overlapAnchorIndex * 17 + count * 11) % (phase === 'steady' ? 13 : 9);
  const accepted = phase === 'steady' ? acceptanceCode !== 0 : acceptanceCode > 1;
  const wave = Math.sin(progress * Math.PI * 18);
  const modulation = Math.cos(overlapAnchorIndex * 0.41) * 2.75 + ((overlapAnchorIndex % 5) - 2) * 0.35;
  const signalValue = round(
    clamp(42 + progress * 28 + wave * 9 + (accepted ? -4 : 18) + modulation, 1, 160),
    3,
  );
  const baseNs = 1_717_200_000_000_000_000n;
  const stepNs = 250_000_000n;
  const jitterNs = BigInt((overlapAnchorIndex * 17 + count * 29) % 40_000_000);

  return {
    accepted,
    phase,
    signalValue,
    timestampNs: (baseNs + BigInt(overlapAnchorIndex) * stepNs + jitterNs).toString(),
  };
}

function getScatterFastOverlapAnchorIndex(index: number, count: number): number | null {
  if (count < 3) {
    return null;
  }

  const blockStart = Math.floor(index / SCATTER_FAST_OVERLAP_BLOCK_SIZE) *
    SCATTER_FAST_OVERLAP_BLOCK_SIZE;
  const offset = index - blockStart;

  for (const group of SCATTER_FAST_OVERLAP_GROUPS) {
    const anchorIndex = blockStart + group.anchorOffset;
    if (anchorIndex >= count) {
      continue;
    }
    if (offset >= group.anchorOffset && offset < group.anchorOffset + group.size) {
      return anchorIndex;
    }
  }

  return null;
}

export function createMixedTableRecord(
  tableName: (typeof MIXED_TABLE_NAMES)[number],
  tableIndex: number,
  localIndex: number,
  tableCount: number,
  globalIndex: number,
  random: () => number,
  idWidth: number,
): MixedTableRecord {
  const baseRecord = createScatterFastRecord(localIndex, tableCount, random, idWidth);

  return {
    ...baseRecord,
    id: `${tableIndex === 0 ? 'sf' : 'sf-b'}-${String(localIndex).padStart(idWidth, '0')}`,
    ...(tableIndex === 1
      ? {
          secondaryDrift: round(
            clamp(baseRecord.signalValue * 0.18 + Math.cos(globalIndex * 0.11) * 7, 0, 80),
            3,
          ),
          secondarySignal: round(
            clamp(baseRecord.signalValue * 0.72 + Math.sin(globalIndex * 0.17) * 12, 0, 160),
            3,
          ),
        }
      : {}),
    table: tableName,
  };
}

export function createScatterFastColumnarBuilder(
  count: number,
  idWidth: number,
): ScatterFastColumnarBuilder {
  return {
    accepted: new Float64Array(count),
    color: new Uint8Array(count * 4),
    idPrefix: 'sf-',
    idWidth,
    opacity: new Float32Array(count),
    phase: new Float64Array(count),
    rotationDegrees: new Float32Array(count),
    rotationRadians: new Float32Array(count),
    shape: new Uint8Array(count),
    signalValue: new Float64Array(count),
    size: new Float32Array(count),
    sourceIndex: new Uint32Array(count),
    timestampNs: new BigInt64Array(count),
    timestampOriginNs: null,
    x: new Float64Array(count),
  };
}

export function appendScatterFastColumnarRecord(
  builder: ScatterFastColumnarBuilder,
  index: number,
  record: ScatterFastRecord,
): void {
  const timestampNs = BigInt(record.timestampNs);
  const origin = builder.timestampOriginNs ?? timestampNs;
  builder.timestampOriginNs = origin;
  builder.timestampNs[index] = timestampNs;
  builder.x[index] = Number(timestampNs - origin) / 1_000_000;
  builder.phase[index] = phaseToCode(record.phase);
  builder.accepted[index] = record.accepted ? 1 : 0;
  builder.signalValue[index] = record.signalValue;
  writeHexColor(builder.color, index, record.color);
  builder.opacity[index] = record.opacity;
  builder.rotationDegrees[index] = normalizeDegrees(record.rotation);
  builder.rotationRadians[index] = normalizeRadians((record.rotation * Math.PI) / 180);
  builder.size[index] = record.size;
  builder.shape[index] = shapeToCode(record.shape);
  builder.sourceIndex[index] = index;
}

function phaseToCode(phase: ScatterFastRecord['phase']): number {
  switch (phase) {
    case 'idle':
      return 0;
    case 'ramp':
      return 1;
    case 'steady':
      return 2;
    case 'cooldown':
      return 3;
  }
}

function shapeToCode(shape: ScatterShape): number {
  switch (shape) {
    case 'circle':
      return 0;
    case 'rectangle':
      return 1;
    case 'triangle':
      return 2;
    case 'pin':
      return 3;
    case 'arrow':
      return 4;
  }
}

function writeHexColor(target: Uint8Array, index: number, color: string): void {
  const normalized = color.startsWith('#') ? color.slice(1) : color;
  const value = Number.parseInt(normalized, 16);
  const offset = index * 4;

  target[offset] = (value >>> 16) & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = value & 0xff;
  target[offset + 3] = 0xff;
}

interface StyleRangeSample {
  opacity: number;
  rotation: number;
  size: number;
}

export function createStyleRangeSample(
  index: number,
  count: number,
): StyleRangeSample | undefined {
  if (count < 3) {
    return undefined;
  }

  if (index === 0) {
    return {
      opacity: SCATTER_STYLE_LIMITS.opacity.min,
      rotation: SCATTER_STYLE_LIMITS.rotation.min,
      size: SCATTER_STYLE_LIMITS.size.min,
    };
  }

  if (index === Math.floor((count - 1) / 2)) {
    return {
      opacity: midpoint(SCATTER_STYLE_LIMITS.opacity),
      rotation: midpoint(SCATTER_STYLE_LIMITS.rotation),
      size: midpoint(SCATTER_STYLE_LIMITS.size),
    };
  }

  if (index === count - 1) {
    return {
      opacity: SCATTER_STYLE_LIMITS.opacity.max,
      rotation: SCATTER_STYLE_LIMITS.rotation.max,
      size: SCATTER_STYLE_LIMITS.size.max,
    };
  }

  return undefined;
}

function midpoint(range: { max: number; min: number }): number {
  return (range.min + range.max) / 2;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeDegrees(value: number): number {
  const normalized = value % 360;

  return normalized < 0 ? normalized + 360 : normalized;
}

function normalizeRadians(value: number): number {
  const fullTurn = Math.PI * 2;
  const normalized = value % fullTurn;

  return normalized < 0 ? normalized + fullTurn : normalized;
}

export function round(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

type ScatterFastColumnarArray =
  | BigInt64Array
  | Float32Array
  | Float64Array
  | Uint8Array
  | Uint32Array;

export function createScatterFastColumnarChunks(builder: ScatterFastColumnarBuilder): {
  array: ScatterFastColumnarArray;
  byteOffset: number;
  length: number;
  name: string;
  padding: Uint8Array<ArrayBuffer>;
  type: string;
}[] {
  const definitions: { array: ScatterFastColumnarArray; name: string; type: string }[] = [
    { array: builder.x, name: 'x', type: 'Float64Array' },
    { array: builder.phase, name: 'phase', type: 'Float64Array' },
    { array: builder.accepted, name: 'accepted', type: 'Float64Array' },
    { array: builder.signalValue, name: 'signalValue', type: 'Float64Array' },
    { array: builder.color, name: 'color', type: 'Uint8Array' },
    { array: builder.opacity, name: 'opacity', type: 'Float32Array' },
    { array: builder.rotationDegrees, name: 'rotationDegrees', type: 'Float32Array' },
    { array: builder.rotationRadians, name: 'rotationRadians', type: 'Float32Array' },
    { array: builder.size, name: 'size', type: 'Float32Array' },
    { array: builder.shape, name: 'shape', type: 'Uint8Array' },
    { array: builder.sourceIndex, name: 'sourceIndex', type: 'Uint32Array' },
    { array: builder.timestampNs, name: 'timestampNs', type: 'BigInt64Array' },
  ];
  let byteOffset = 0;

  return definitions.map((definition) => {
    const alignment = bytesPerElement(definition.array);
    const paddingLength = (alignment - (byteOffset % alignment)) % alignment;
    byteOffset += paddingLength;
    const chunk = {
      ...definition,
      byteOffset,
      length: definition.array.length,
      padding: new Uint8Array(paddingLength),
    };
    byteOffset += definition.array.byteLength;

    return chunk;
  });
}

function bytesPerElement(array: ScatterFastColumnarArray): number {
  return array.BYTES_PER_ELEMENT;
}
