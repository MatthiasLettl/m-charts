import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';

import { MIXED_TABLE_NAMES } from '../apps/demo/src/data/mixedTableFixtures.ts';
import {
  createScatterWebgpuDatasetGenerator,
  SCATTER_WEBGPU_SCHEMA,
  type ScatterWebgpuGeneratedPage,
} from '../apps/demo/src/data/scatterWebgpuDatasetFormat.ts';
import {
  appendScatterFastColumnarRecord,
  createMetadata,
  createMixedTableMetadata,
  createMixedTableRecord,
  createRandom,
  createScatterFastColumnarBuilder,
  createScatterFastColumnarChunks,
  createScatterFastRecord,
  createStyleRangeSample,
  clamp,
  normalizeDegrees,
  deterministicCreatedAt,
  round,
  type ScatterFastColumnarBuilder,
  type ScatterFastRecord,
} from '../apps/demo/src/data/sampleRecords.ts';
import { createDemoColumns, createSecondaryTable, DEMO_SAMPLES } from '../apps/demo/src/data/demoSamples.ts';

import {
  PARALLEL_PARAMETERS,
  SCATTER_CATEGORIES,
  SCATTER_SHAPES,
  SCATTER_STYLE_GROUPS,
  SCATTER_STYLE_LIMITS,
  type ParallelDatasetMetadata,
  type ParallelRecord,
  type ScatterShape,
  type ScatterRecord,
  type ScatterStyleGroup,
} from '../apps/demo/src/data/types.ts';
import type { FastScatterDatasetSchema } from '@matthiaslettl/m-charts/m-scatter';

type DatasetKind =
  | 'scatter'
  | 'scatter-fast'
  | 'scatter-webgpu'
  | 'parallel'
  | 'mixed-tables'
  | 'histogram-bars';

interface GeneratorOptions {
  columnarOut?: string;
  count: number;
  kind: DatasetKind;
  pageSize: number;
  schemaOut?: string;
  secondaryCount: number;
  secondaryOut?: string;
  seed: number;
  out: string;
}

const DEFAULT_OPTIONS: GeneratorOptions = {
  count: 1_000_000,
  kind: 'scatter',
  pageSize: 250_000,
  secondaryCount: 1_000,
  seed: 1,
  out: 'apps/demo/public/data/scatter-sample.json',
};

const PARALLEL_DEFAULT_COUNT = 100_000;
const PARALLEL_DEFAULT_OUT = 'apps/demo/public/data/parallel-sample.json';
const SCATTER_FAST_DEFAULT_OUT = 'apps/demo/public/data/scatter-fast-sample.json';
const SCATTER_FAST_DEFAULT_SCHEMA_OUT = 'apps/demo/public/data/scatter-fast-schema.json';
const SCATTER_WEBGPU_DEFAULT_OUT = 'apps/demo/public/data/scatter-webgpu-10m.json';
const SCATTER_WEBGPU_DEFAULT_COUNT = 10_000_000;
const MIXED_TABLES_DEFAULT_OUT = 'apps/demo/public/data/mixed-table-fixture.json';
const MIXED_TABLES_DEFAULT_COUNT = 1_000_000;
const MIXED_TABLES_DEFAULT_SECONDARY_COUNT = 1_000;
const HISTOGRAM_BARS_DEFAULT_OUT = 'apps/demo/public/data/histogram-bars-sample.json';
const HISTOGRAM_BARS_DEFAULT_COUNT = 48;

const USAGE = `Usage: pnpm generate:data -- [--kind scatter|scatter-fast|scatter-webgpu|parallel|mixed-tables|histogram-bars] [--count <records-or-bars>] [--page-size <records>] [--secondary-count <records>] [--secondary-out <path>] [--seed <integer>] [--out <path>] [--schema-out <path>] [--columnar-out <path>]

Defaults:
  --kind ${DEFAULT_OPTIONS.kind}
  --count ${DEFAULT_OPTIONS.count}
  --seed ${DEFAULT_OPTIONS.seed}
  --out ${DEFAULT_OPTIONS.out}

Parallel defaults when --kind parallel is set without explicit --count/--out:
  --count ${PARALLEL_DEFAULT_COUNT}
  --out ${PARALLEL_DEFAULT_OUT}

Scatter-fast defaults when --kind scatter-fast is set without explicit --out/schema-out:
  --out ${SCATTER_FAST_DEFAULT_OUT}
  --schema-out ${SCATTER_FAST_DEFAULT_SCHEMA_OUT}
  --columnar-out ${deriveColumnarManifestPath(SCATTER_FAST_DEFAULT_OUT)}

Scatter WebGPU streaming defaults when --kind scatter-webgpu is set without explicit --count/out:
  --count ${SCATTER_WEBGPU_DEFAULT_COUNT}
  --page-size ${DEFAULT_OPTIONS.pageSize}
  --out ${SCATTER_WEBGPU_DEFAULT_OUT}
  --schema-out ${SCATTER_FAST_DEFAULT_SCHEMA_OUT}

Mixed-table defaults when --kind mixed-tables is set without explicit --count/out:
  --count ${MIXED_TABLES_DEFAULT_COUNT} primary records
  --secondary-count ${MIXED_TABLES_DEFAULT_SECONDARY_COUNT} secondary records
  --out ${MIXED_TABLES_DEFAULT_OUT}
  --secondary-out optionally writes the exact secondary table as a compact sidecar

Histogram bar-mode defaults when --kind histogram-bars is set without explicit --count/out:
  --count ${HISTOGRAM_BARS_DEFAULT_COUNT} bars per parameter
  --out ${HISTOGRAM_BARS_DEFAULT_OUT}
`;

function parseArgs(argv: string[]): GeneratorOptions {
  const options = { ...DEFAULT_OPTIONS };
  let countWasProvided = false;
  let outWasProvided = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--') {
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }

    const [flag, inlineValue] = arg.split('=', 2);
    const value = inlineValue ?? argv[index + 1];

    if (inlineValue === undefined) {
      index += 1;
    }

    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${flag}.\n\n${USAGE}`);
    }

    switch (flag) {
      case '--kind':
        options.kind = parseKind(value);
        if (options.kind === 'parallel') {
          if (!countWasProvided) {
            options.count = PARALLEL_DEFAULT_COUNT;
          }
          if (!outWasProvided) {
            options.out = PARALLEL_DEFAULT_OUT;
          }
        } else if (options.kind === 'scatter-fast') {
          if (!countWasProvided) {
            options.count = DEFAULT_OPTIONS.count;
          }
          if (!outWasProvided) {
            options.out = SCATTER_FAST_DEFAULT_OUT;
          }
          options.schemaOut ??= SCATTER_FAST_DEFAULT_SCHEMA_OUT;
        } else if (options.kind === 'scatter-webgpu') {
          if (!countWasProvided) {
            options.count = SCATTER_WEBGPU_DEFAULT_COUNT;
          }
          if (!outWasProvided) {
            options.out = SCATTER_WEBGPU_DEFAULT_OUT;
          }
          options.schemaOut ??= SCATTER_FAST_DEFAULT_SCHEMA_OUT;
        } else if (options.kind === 'mixed-tables') {
          if (!countWasProvided) {
            options.count = MIXED_TABLES_DEFAULT_COUNT;
          }
          if (!outWasProvided) {
            options.out = MIXED_TABLES_DEFAULT_OUT;
          }
        } else if (options.kind === 'histogram-bars') {
          if (!countWasProvided) {
            options.count = HISTOGRAM_BARS_DEFAULT_COUNT;
          }
          if (!outWasProvided) {
            options.out = HISTOGRAM_BARS_DEFAULT_OUT;
          }
        } else {
          if (!countWasProvided) {
            options.count = DEFAULT_OPTIONS.count;
          }
          if (!outWasProvided) {
            options.out = DEFAULT_OPTIONS.out;
          }
        }
        break;
      case '--count':
        options.count = parseCount(value);
        countWasProvided = true;
        break;
      case '--page-size':
        options.pageSize = parsePositiveCount(value, '--page-size');
        break;
      case '--secondary-count':
        options.secondaryCount = parseCount(value);
        break;
      case '--secondary-out':
        options.secondaryOut = value;
        break;
      case '--seed':
        options.seed = parseSeed(value);
        break;
      case '--out':
        options.out = value;
        outWasProvided = true;
        break;
      case '--schema-out':
        options.schemaOut = value;
        break;
      case '--columnar-out':
        options.columnarOut = value;
        break;
      default:
        throw new Error(`Unknown option: ${flag}.\n\n${USAGE}`);
    }
  }

  return options;
}

function parseKind(value: string): DatasetKind {
  if (
    value === 'scatter' ||
    value === 'scatter-fast' ||
    value === 'scatter-webgpu' ||
    value === 'parallel' ||
    value === 'mixed-tables' ||
    value === 'histogram-bars'
  ) {
    return value;
  }

  throw new Error(
    `--kind must be "scatter", "scatter-fast", "scatter-webgpu", "parallel", "mixed-tables", or "histogram-bars". Received: ${value}`,
  );
}

function parsePositiveCount(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive safe integer. Received: ${value}`);
  }
  return parsed;
}

function parseCount(value: string): number {
  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`--count must be a non-negative safe integer. Received: ${value}`);
  }

  return parsed;
}

function parseSeed(value: string): number {
  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`--seed must be a safe integer. Received: ${value}`);
  }

  return parsed;
}

function createParallelMetadata(options: GeneratorOptions): ParallelDatasetMetadata {
  return {
    count: options.count,
    seed: options.seed,
    createdAt: deterministicCreatedAt(options.seed, options.count),
    attributes: {
      id: 'id',
      parameters: PARALLEL_PARAMETERS,
    },
  };
}

interface HistogramBarsPayload {
  metadata: {
    barsPerParameter: number;
    createdAt: string;
    seed: number;
    version: 1;
  };
  parameters: HistogramBarsParameter[];
  source: string;
}

interface HistogramBarsParameter {
  bins: HistogramBarsBin[];
  key: string;
  label: string;
  source: string;
  table: string;
  unit: string;
}

interface HistogramBarsBin {
  colorCounts?: Record<string, number>;
  count: number;
  max: number;
  min: number;
}

const HISTOGRAM_BAR_PARAMETERS = [
  {
    amplitude: 0.52,
    baseCount: 840,
    key: 'latencyMs',
    label: 'Latency',
    max: 240,
    min: 0,
    period: 2.4,
    source: 'search-aggregation:latencyMs',
    stacked: true,
    table: 'benchmark-primary',
    unit: 'ms',
  },
  {
    amplitude: 0.34,
    baseCount: 520,
    key: 'signalValue',
    label: 'Signal value',
    max: 160,
    min: 0,
    period: 3.2,
    source: 'search-aggregation:signalValue',
    stacked: true,
    table: 'benchmark-primary',
    unit: 'a.u.',
  },
  {
    amplitude: 0.46,
    baseCount: 360,
    key: 'secondarySignal',
    label: 'Secondary signal',
    max: 120,
    min: 0,
    period: 2.9,
    source: 'search-aggregation:secondarySignal',
    stacked: true,
    table: 'benchmark-secondary',
    unit: 'a.u.',
  },
] as const;

const HISTOGRAM_STACK_COLORS = ['#059669', '#2563EB', '#D97706', '#DC2626'] as const;

function createHistogramBarsPayload(options: GeneratorOptions): HistogramBarsPayload {
  const random = createRandom(options.seed);
  const barsPerParameter = options.count;

  return {
    metadata: {
      barsPerParameter,
      createdAt: deterministicCreatedAt(options.seed, barsPerParameter),
      seed: options.seed,
      version: 1,
    },
    parameters: HISTOGRAM_BAR_PARAMETERS.map((parameter, parameterIndex) => ({
      bins: createHistogramBarBins(parameter, parameterIndex, barsPerParameter, random),
      key: parameter.key,
      label: parameter.label,
      source: parameter.source,
      table: parameter.table,
      unit: parameter.unit,
    })),
    source: 'generated-histogram-bars',
  };
}

function createHistogramBarBins(
  parameter: (typeof HISTOGRAM_BAR_PARAMETERS)[number],
  parameterIndex: number,
  count: number,
  random: () => number,
): HistogramBarsBin[] {
  const bins: HistogramBarsBin[] = [];
  const width = count > 0 ? (parameter.max - parameter.min) / count : 1;

  for (let binIndex = 0; binIndex < count; binIndex += 1) {
    const progress = count > 1 ? binIndex / (count - 1) : 0.5;
    const peak = Math.exp(-((progress - 0.58) ** 2) / 0.055);
    const shoulder = Math.exp(-((progress - 0.22) ** 2) / 0.018) * 0.42;
    const wave = Math.sin((progress * Math.PI * 2 + parameterIndex * 0.7) * parameter.period);
    const jitter = (random() - 0.5) * parameter.baseCount * 0.09;
    const rawCount = parameter.baseCount *
      (0.18 + peak * parameter.amplitude + shoulder + wave * 0.08) +
      jitter;
    const binCount = Math.max(0, Math.round(rawCount));
    const min = round(parameter.min + width * binIndex, 6);
    const max = round(binIndex === count - 1 ? parameter.max : parameter.min + width * (binIndex + 1), 6);
    const colorCounts = parameter.stacked
      ? createHistogramBarColorCounts(binCount, binIndex, parameterIndex, random)
      : undefined;

    bins.push({
      ...(colorCounts === undefined ? {} : { colorCounts }),
      count: binCount,
      max,
      min,
    });
  }

  return bins;
}

function createHistogramBarColorCounts(
  count: number,
  binIndex: number,
  parameterIndex: number,
  random: () => number,
): Record<string, number> {
  const rawWeights = HISTOGRAM_STACK_COLORS.map((_, colorIndex) => {
    const wave = Math.sin((binIndex + 1) * (colorIndex + 2) * 0.27 + parameterIndex);
    return 0.2 + colorIndex * 0.08 + Math.max(0, wave) * 0.42 + random() * 0.12;
  });
  const weightSum = rawWeights.reduce((sum, weight) => sum + weight, 0);
  let remaining = count;

  return Object.fromEntries(
    HISTOGRAM_STACK_COLORS.map((color, colorIndex) => {
      const segmentCount =
        colorIndex === HISTOGRAM_STACK_COLORS.length - 1
          ? remaining
          : Math.min(remaining, Math.round((count * rawWeights[colorIndex]!) / weightSum));
      remaining -= segmentCount;

      return [color, segmentCount];
    }),
  );
}

function createRecord(
  index: number,
  count: number,
  random: () => number,
  idWidth: number,
): ScatterRecord {
  const progress = count > 1 ? index / (count - 1) : 0;
  const t = progress * Math.PI * 28;
  const xJitter = index === 0 || index === count - 1 ? 0 : (random() - 0.5) * 0.35;
  const x = round(index + xJitter, 6);

  const anomalyRoll = random();
  const baseCategoryIndex = Math.floor(progress * 9 + random() * 2) % 3;
  const category =
    anomalyRoll > 0.985 ? SCATTER_CATEGORIES[3] : SCATTER_CATEGORIES[baseCategoryIndex];
  const styleOffset = category === 'anomaly' ? 3 : baseCategoryIndex;
  const styleGroup =
    SCATTER_STYLE_GROUPS[(index * 7 + styleOffset + Math.floor(random() * 3)) % SCATTER_STYLE_GROUPS.length];
  const pointStyle = createPointStyle(index, baseCategoryIndex, styleGroup, category === 'anomaly');

  const clusterOffset = (baseCategoryIndex - 1) * 8;
  const longTrend = (progress - 0.5) * 30;
  const pulse = Math.sin(t * 0.17 + baseCategoryIndex) * 9;
  const aNoise = (random() - 0.5) * 7;
  const bNoise = (random() - 0.5) * 5;
  const cNoise = (random() - 0.5) * 6;
  const anomalyBoost = category === 'anomaly' ? 26 + random() * 18 : 0;

  const a = Math.sin(t) * 32 + Math.cos(t * 0.23) * 12 + longTrend + clusterOffset + aNoise + anomalyBoost;
  const b = a * 0.45 + Math.cos(t * 0.74) * 24 - longTrend * 0.2 + bNoise - anomalyBoost * 0.35;
  const c = (a - b) * 0.35 + Math.sin(t * 1.31) * 18 + pulse + cNoise + anomalyBoost * 0.2;
  const rotation = createPointRotation(index, a, b, c, category === 'anomaly');
  const rangeSample = createStyleRangeSample(index, count);

  return {
    id: `pt-${String(index).padStart(idWidth, '0')}`,
    x,
    a: round(a, 4),
    b: round(b, 4),
    c: round(c, 4),
    category,
    styleGroup,
    color: pointStyle.color,
    opacity: rangeSample?.opacity ?? pointStyle.opacity,
    rotation: rangeSample?.rotation ?? rotation,
    size: rangeSample?.size ?? pointStyle.size,
    shape: pointStyle.shape,
  };
}

function createParallelRecord(
  index: number,
  count: number,
  random: () => number,
  idWidth: number,
): ParallelRecord {
  const progress = count > 1 ? index / (count - 1) : 0;
  const t = progress * Math.PI * 18;
  const workloadBand = index % 5;
  const spike = random() > 0.985 ? 1 : 0;

  const throughput =
    340 +
    workloadBand * 58 +
    Math.sin(t) * 42 +
    Math.cos(t * 0.13) * 24 +
    (random() - 0.5) * 34 -
    spike * 120;
  const latency =
    94 -
    throughput * 0.08 +
    workloadBand * 6 +
    Math.sin(t * 0.7 + workloadBand) * 12 +
    random() * 18 +
    spike * 45;
  const errorRate =
    0.15 +
    workloadBand * 0.08 +
    Math.max(0, latency - 72) * 0.018 +
    random() * 0.45 +
    spike * 2.2;
  const cpuLoad =
    38 +
    throughput * 0.075 +
    Math.sin(t * 1.4) * 9 +
    (random() - 0.5) * 10 +
    spike * 13;
  const memoryUsage =
    46 +
    workloadBand * 7 +
    progress * 26 +
    Math.cos(t * 0.41) * 8 +
    random() * 9 +
    spike * 11;

  return {
    id: `pc-${String(index).padStart(idWidth, '0')}`,
    throughput: round(clamp(throughput, 50, 950), 3),
    latency: round(clamp(latency, 2, 220), 3),
    errorRate: round(clamp(errorRate, 0, 8), 4),
    cpuLoad: round(clamp(cpuLoad, 0, 100), 3),
    memoryUsage: round(clamp(memoryUsage, 0, 100), 3),
  };
}

function createScatterFastSchema(): FastScatterDatasetSchema {
  return {
    version: 1,
    columns: [
      { key: 'id', role: 'id' },
      {
        axisType: 'datetime-ns',
        key: 'timestampNs',
        parameterName: 'Timestamp',
        role: 'x',
        unit: 'UTC',
      },
      {
        axisType: 'categorical',
        categories: [
          { label: 'Idle', order: 0, value: 'idle' },
          { label: 'Ramp', order: 1, value: 'ramp' },
          { label: 'Steady', order: 2, value: 'steady' },
          { label: 'Cooldown', order: 3, value: 'cooldown' },
        ],
        key: 'phase',
        parameterName: 'Process phase',
        role: 'y',
      },
      {
        axisType: 'boolean',
        categories: [
          { label: 'Rejected', value: false },
          { label: 'Accepted', value: true },
        ],
        key: 'accepted',
        parameterName: 'Acceptance',
        role: 'y',
      },
      {
        axisType: 'numeric',
        key: 'signalValue',
        parameterName: 'Signal value',
        role: 'y',
        unit: 'a.u.',
      },
      { key: 'color', role: 'style' },
      { key: 'opacity', role: 'style' },
      { key: 'rotation', role: 'style', unit: 'deg' },
      { key: 'size', role: 'style', unit: 'px' },
      { key: 'shape', role: 'style' },
    ],
    plots: [
      { id: 'phase', y: { column: 'phase' } },
      { id: 'accepted', y: { column: 'accepted' } },
      { id: 'signal', y: { column: 'signalValue' } },
    ],
    x: { column: 'timestampNs' },
  };
}

const CATEGORY_COLORS = ['#2563EB', '#059669', '#D97706', '#DC2626'] as const;

const STYLE_GROUP_OPACITY: Record<ScatterStyleGroup, number> = {
  accent: 0.82,
  default: 0.72,
  highlight: 0.95,
  large: 0.88,
  'low-opacity': 0.35,
  muted: 0.55,
};

const STYLE_GROUP_SIZE: Record<ScatterStyleGroup, number> = {
  accent: 4,
  default: 3,
  highlight: 5,
  large: 7,
  'low-opacity': 3,
  muted: 2.5,
};

interface PointStyle {
  color: string;
  opacity: number;
  shape: ScatterShape;
  size: number;
}

function createPointStyle(
  index: number,
  categoryIndex: number,
  styleGroup: ScatterStyleGroup,
  isAnomaly: boolean,
): PointStyle {
  const color = isAnomaly
    ? CATEGORY_COLORS[3]
    : CATEGORY_COLORS[(categoryIndex + index) % 3];
  const opacity = clamp(
    STYLE_GROUP_OPACITY[styleGroup] + ((index % 4) - 1) * 0.04 + (isAnomaly ? 0.08 : 0),
    SCATTER_STYLE_LIMITS.opacity.min,
    SCATTER_STYLE_LIMITS.opacity.max,
  );
  const size = clamp(
    STYLE_GROUP_SIZE[styleGroup] + (index % 3) * 0.5 + (isAnomaly ? 1 : 0),
    SCATTER_STYLE_LIMITS.size.min,
    SCATTER_STYLE_LIMITS.size.max,
  );
  const shape = SCATTER_SHAPES[(index + categoryIndex) % SCATTER_SHAPES.length];

  return {
    color,
    opacity: round(opacity, 2),
    shape,
    size: round(size, 2),
  };
}

function createPointRotation(
  index: number,
  a: number,
  b: number,
  c: number,
  isAnomaly: boolean,
): number {
  const signalAngle = (Math.atan2(b - a, c - b) * 180) / Math.PI;
  const anomalyOffset = isAnomaly ? 37 : 0;

  return round(normalizeDegrees(signalAngle + index * 11 + anomalyOffset), 1);
}

async function writeChunk(
  stream: NodeJS.WritableStream,
  chunk: string | Uint8Array,
): Promise<void> {
  if (!stream.write(chunk)) {
    await once(stream, 'drain');
  }
}

async function writeDataset(options: GeneratorOptions): Promise<void> {
  const outPath = resolve(options.out);
  await mkdir(dirname(outPath), { recursive: true });

  if (options.kind === 'scatter-webgpu') {
    await writeScatterWebgpuPagedDataset(options, outPath);
    return;
  }

  if (options.kind === 'histogram-bars') {
    await writeHistogramBarsDataset(options, outPath);
    return;
  }

  if (options.kind === 'mixed-tables') {
    await writeMixedTableDataset(options, outPath);
    return;
  }

  if (options.kind === 'scatter-fast') {
    await writeScatterFastSchema(options);
  }

  const random = createRandom(options.seed);
  const idWidth = Math.max(6, String(Math.max(0, options.count - 1)).length);
  const scatterFastColumnar =
    options.kind === 'scatter-fast'
      ? createScatterFastColumnarBuilder(options.count, idWidth)
      : null;
  const metadata =
    options.kind === 'parallel' ? createParallelMetadata(options) : createMetadata(options);
  const stream = createWriteStream(outPath, { encoding: 'utf8' });
  const finishedWriting = finished(stream);

  await writeChunk(stream, '{\n  "metadata": ');
  await writeChunk(stream, JSON.stringify(metadata, null, 2).replaceAll('\n', '\n  '));
  await writeChunk(stream, ',\n  "records": [\n');

  for (let index = 0; index < options.count; index += 1) {
    const record =
      options.kind === 'parallel'
        ? createParallelRecord(index, options.count, random, idWidth)
        : options.kind === 'scatter-fast'
          ? createScatterFastRecord(index, options.count, random, idWidth)
          : createRecord(index, options.count, random, idWidth);
    if (scatterFastColumnar !== null) {
      appendScatterFastColumnarRecord(scatterFastColumnar, index, record as ScatterFastRecord);
    }
    const suffix = index === options.count - 1 ? '\n' : ',\n';
    await writeChunk(stream, `    ${JSON.stringify(record)}${suffix}`);
  }

  await writeChunk(stream, '  ]\n}\n');
  stream.end();
  await finishedWriting;

  console.log(
    `Wrote ${options.count} ${options.kind} records to ${outPath} using seed ${options.seed}. ` +
      'metadata.createdAt is deterministic from seed and count.',
  );

  if (scatterFastColumnar !== null) {
    await writeScatterFastColumnar(options, scatterFastColumnar);
  }
}

async function writeScatterWebgpuPagedDataset(
  options: GeneratorOptions,
  manifestPath: string,
): Promise<void> {
  await writeScatterFastSchema(options, SCATTER_WEBGPU_SCHEMA);
  const generator = createScatterWebgpuDatasetGenerator({
    count: options.count,
    pageSize: options.pageSize,
    seed: options.seed,
  });
  for (let pageIndex = 0; pageIndex < generator.pageCount; pageIndex += 1) {
    const page = generator.createNextPage();
    if (page === null) break;
    await writeScatterWebgpuPage(dirname(manifestPath), page);
    console.log(
      `Wrote WebGPU scatter page ${pageIndex + 1}/${generator.pageCount} (${page.manifest.count} records).`,
    );
  }
  const manifest = generator.createManifest();
  const stream = createWriteStream(manifestPath, { encoding: 'utf8' });
  const done = finished(stream);
  stream.end(`${JSON.stringify(manifest, null, 2)}\n`);
  await done;
  console.log(
    `Wrote ${options.count} deterministic scatter-fast records as ${manifest.pages.length} streamed WebGPU pages to ${manifestPath}.`,
  );
}

async function writeScatterWebgpuPage(
  directory: string,
  page: ScatterWebgpuGeneratedPage,
): Promise<void> {
  const stream = createWriteStream(resolve(directory, page.manifest.binary));
  const done = finished(stream);
  stream.end(new Uint8Array(page.coordinateBuffer));
  await done;
  const styleStream = createWriteStream(resolve(directory, page.manifest.styleBinary));
  const stylesDone = finished(styleStream);
  styleStream.end(new Uint8Array(page.styleBuffer));
  await stylesDone;
}

async function writeHistogramBarsDataset(options: GeneratorOptions, outPath: string): Promise<void> {
  const payload = createHistogramBarsPayload(options);
  const stream = createWriteStream(outPath, { encoding: 'utf8' });
  const finishedWriting = finished(stream);

  stream.end(`${JSON.stringify(payload, null, 2)}\n`);
  await finishedWriting;

  console.log(
    `Wrote ${payload.parameters.length} histogram bar parameters with ${options.count} bars each to ${outPath} using seed ${options.seed}. ` +
      'metadata.createdAt is deterministic from seed and count.',
  );
}

async function writeMixedTableDataset(options: GeneratorOptions, outPath: string): Promise<void> {
  const tableCounts = createMixedTableCounts(options.count, options.secondaryCount);
  const metadata = createMixedTableMetadata(options, tableCounts);
  const random = createRandom(options.seed);
  const idWidth = Math.max(6, String(Math.max(0, Math.max(...tableCounts) - 1)).length);
  const stream = createWriteStream(outPath, { encoding: 'utf8' });
  const finishedWriting = finished(stream);
  const secondaryOutPath = options.secondaryOut === undefined
    ? null
    : resolve(options.secondaryOut);
  if (secondaryOutPath === outPath) {
    throw new Error('--secondary-out must differ from --out.');
  }
  if (secondaryOutPath !== null) {
    await mkdir(dirname(secondaryOutPath), { recursive: true });
  }
  const secondaryStream = secondaryOutPath === null
    ? null
    : createWriteStream(secondaryOutPath, { encoding: 'utf8' });
  const secondaryFinishedWriting = secondaryStream === null
    ? null
    : finished(secondaryStream);

  await writeChunk(stream, '{\n  "metadata": ');
  await writeChunk(stream, JSON.stringify(metadata, null, 2).replaceAll('\n', '\n  '));
  await writeChunk(stream, ',\n  "tables": [\n');
  if (secondaryStream !== null) {
    const secondaryMetadata = createMixedTableMetadata(
      options,
      [0, options.secondaryCount],
    );
    await writeChunk(secondaryStream, '{\n  "metadata": ');
    await writeChunk(
      secondaryStream,
      JSON.stringify(secondaryMetadata, null, 2).replaceAll('\n', '\n  '),
    );
    await writeChunk(
      secondaryStream,
      `,\n  "tables": [\n    {"name":"${MIXED_TABLE_NAMES[1]}","records":[`,
    );
  }

  let globalIndex = 0;
  for (let tableIndex = 0; tableIndex < MIXED_TABLE_NAMES.length; tableIndex += 1) {
    const tableName = MIXED_TABLE_NAMES[tableIndex]!;
    const tableCount = tableCounts[tableIndex] ?? 0;
    const tablePrefix = tableIndex === 0 ? '    ' : ',\n    ';
    const tableHeader = { name: tableName };
    await writeChunk(
      stream,
      `${tablePrefix}${JSON.stringify(tableHeader).replace(/\}$/u, ',"records":[')}`,
    );

    for (let localIndex = 0; localIndex < tableCount; localIndex += 1) {
      const record = createMixedTableRecord(
        tableName,
        tableIndex,
        localIndex,
        tableCount,
        globalIndex,
        random,
        idWidth,
      );
      const prefix = localIndex === 0 ? '\n      ' : ',\n      ';
      await writeChunk(stream, `${prefix}${JSON.stringify(record)}`);
      if (secondaryStream !== null && tableIndex === 1) {
        await writeChunk(secondaryStream, `${prefix}${JSON.stringify(record)}`);
      }
      globalIndex += 1;
    }

    await writeChunk(stream, tableCount > 0 ? '\n    ]}' : ']}');
  }

  await writeChunk(stream, '\n  ]\n}\n');
  stream.end();
  await finishedWriting;
  if (secondaryStream !== null && secondaryFinishedWriting !== null) {
    await writeChunk(
      secondaryStream,
      options.secondaryCount > 0 ? '\n    ]}\n  ]\n}\n' : ']}\n  ]\n}\n',
    );
    secondaryStream.end();
    await secondaryFinishedWriting;
  }

  console.log(
    `Wrote ${tableCounts.reduce((sum, count) => sum + count, 0)} mixed-table records across ${MIXED_TABLE_NAMES.length} tables to ${outPath} using seed ${options.seed}. ` +
      'metadata.createdAt is deterministic from seed and count.',
  );
  if (secondaryOutPath !== null) {
    console.log(
      `Wrote ${options.secondaryCount} exact secondary-table records to ${secondaryOutPath}.`,
    );
  }
}

function createMixedTableCounts(count: number, secondaryCount: number): number[] {
  return [count, secondaryCount];
}

async function writeScatterFastSchema(
  options: GeneratorOptions,
  schema = createScatterFastSchema(),
): Promise<void> {
  const schemaOutPath = resolve(options.schemaOut ?? SCATTER_FAST_DEFAULT_SCHEMA_OUT);
  await mkdir(dirname(schemaOutPath), { recursive: true });
  const stream = createWriteStream(schemaOutPath, { encoding: 'utf8' });
  const finishedWriting = finished(stream);

  stream.end(`${JSON.stringify(schema, null, 2)}\n`);
  await finishedWriting;
}

async function writeScatterFastColumnar(
  options: GeneratorOptions,
  builder: ScatterFastColumnarBuilder,
): Promise<void> {
  const manifestPath = resolve(options.columnarOut ?? deriveColumnarManifestPath(options.out));
  const binaryPath = manifestPath.replace(/\.json$/u, '.bin');
  await mkdir(dirname(manifestPath), { recursive: true });
  await mkdir(dirname(binaryPath), { recursive: true });

  const chunks = createScatterFastColumnarChunks(builder);
  const binaryStream = createWriteStream(binaryPath);
  const finishedWriting = finished(binaryStream);
  for (const chunk of chunks) {
    await writeChunk(binaryStream, chunk.padding);
    await writeChunk(binaryStream, Buffer.from(chunk.array.buffer));
  }
  binaryStream.end();
  await finishedWriting;

  await writeColumnarManifest(manifestPath, binaryPath, builder, chunks);
  console.log(
    `Wrote ${options.count} scatter-fast columnar records to ${manifestPath} and ${binaryPath}.`,
  );
}

async function writeColumnarManifest(
  manifestPath: string,
  binaryPath: string,
  builder: ScatterFastColumnarBuilder,
  chunks: ReturnType<typeof createScatterFastColumnarChunks>,
): Promise<void> {
  const manifest = {
    version: 1,
    count: builder.x.length,
    idPrefix: builder.idPrefix,
    idWidth: builder.idWidth,
    binary: basename(binaryPath),
    timestampOriginNs: (builder.timestampOriginNs ?? 0n).toString(),
    domains: {
      accepted: { min: 0, max: 1 },
      phase: { min: -0.5, max: 3.5 },
      signalValue: calculateDomain(builder.signalValue),
      timestampNs: {
        min: builder.x[0] ?? 0,
        max: builder.x[builder.x.length - 1] ?? 0,
      },
    },
    columns: Object.fromEntries(
      chunks.map((chunk) => [
        chunk.name,
        {
          byteLength: chunk.array.byteLength,
          byteOffset: chunk.byteOffset,
          length: chunk.length,
          type: chunk.type,
        },
      ]),
    ),
  };
  const manifestStream = createWriteStream(manifestPath, { encoding: 'utf8' });
  const manifestFinished = finished(manifestStream);
  manifestStream.end(`${JSON.stringify(manifest, null, 2)}\n`);
  await manifestFinished;
}

function calculateDomain(values: Float64Array): { max: number; min: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  return {
    max: Number.isFinite(max) ? max : 0,
    min: Number.isFinite(min) ? min : 0,
  };
}

function deriveColumnarManifestPath(outPath: string): string {
  return outPath.replace(/\.json$/u, '.columnar.json');
}

// Write only the small sidecars needed by the hosted demo. Never copy or
// delete the developer's local benchmark datasets.
async function writeHostedAssets(): Promise<void> {
  const dir = resolve('apps/demo/dist/data');
  await mkdir(dir, { recursive: true });
  // Icons and link previews. The folder in there has the local datasets.
  for (const file of await readdir('apps/demo/public', { withFileTypes: true })) {
    if (file.isFile()) await copyFile(`apps/demo/public/${file.name}`, resolve(dir, '..', file.name));
  }
  await writeDataset({
    ...DEFAULT_OPTIONS, kind: 'histogram-bars', count: HISTOGRAM_BARS_DEFAULT_COUNT,
    out: resolve(dir, 'histogram-bars-sample.json'),
  });
  await writeDataset({
    ...DEFAULT_OPTIONS, kind: 'scatter-webgpu', count: 100_000, pageSize: 25_000,
    out: resolve(dir, 'scatter-webgpu-stream.json'),
    schemaOut: resolve(dir, 'scatter-fast-schema.json'),
  });
  const random = createRandom(DEMO_SAMPLES.seed);
  const builder = createDemoColumns(DEMO_SAMPLES, random);
  await writeColumnarManifest(
    resolve(dir, 'scatter-fast-sample.columnar.json'),
    'scatter-fast-sample.columnar.bin', builder, createScatterFastColumnarChunks(builder),
  );
  // The primary table draws exactly the same random values as the columns.
  const secondary = createSecondaryTable(DEMO_SAMPLES, random);
  await writeFile(resolve(dir, 'mixed-table-fixture.secondary.json'), JSON.stringify(secondary));
}

try {
  if (process.argv[2] === '--hosted-assets') {
    await writeHostedAssets();
  } else {
    await writeDataset(parseArgs(process.argv.slice(2)));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
