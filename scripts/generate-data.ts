import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';

import { benchmarkRowMaker } from '../apps/demo/src/data/benchmarkRows.ts';
import {
  createHttpStreamPage, getHttpStreamPath, HTTP_STREAM_COLUMNS, HTTP_STREAM_PAGES, HTTP_STREAM_ROWS,
} from '../apps/demo/src/data/httpStream.ts';
import { MIXED_TABLE_NAMES } from '../apps/demo/src/data/mixedTableFixtures.ts';
import { makeRows } from '../apps/demo/src/data/rowMaker.ts';
import {
  clamp,
  createMetadata,
  createMixedTableMetadata,
  createMixedTableRecord,
  createRandom,
  createScatterFastRecord,
  deterministicCreatedAt,
  round,
} from '../apps/demo/src/data/sampleRecords.ts';
import { PARALLEL_PARAMETERS, type ParallelDatasetMetadata, type ParallelRecord } from '../apps/demo/src/data/types.ts';
import type { FastScatterDatasetSchema } from '@matthiaslettl/m-charts/m-scatter';

type DatasetKind =
  | 'scatter-fast'
  | 'parallel'
  | 'mixed-tables'
  | 'histogram-bars';

interface GeneratorOptions {
  count: number;
  kind: DatasetKind;
  schemaOut?: string;
  secondaryCount: number;
  secondaryOut?: string;
  seed: number;
  out: string;
}

const DEFAULT_OPTIONS: GeneratorOptions = {
  count: 1_000_000,
  kind: 'scatter-fast',
  secondaryCount: 1_000,
  seed: 1,
  out: 'apps/demo/public/data/scatter-fast-sample.json',
};

const PARALLEL_DEFAULT_COUNT = 100_000;
const PARALLEL_DEFAULT_OUT = 'apps/demo/public/data/parallel-sample.json';
const SCATTER_FAST_DEFAULT_SCHEMA_OUT = 'apps/demo/public/data/scatter-fast-schema.json';
const MIXED_TABLES_DEFAULT_OUT = 'apps/demo/public/data/mixed-table-fixture.json';
const MIXED_TABLES_DEFAULT_COUNT = 1_000_000;
const MIXED_TABLES_DEFAULT_SECONDARY_COUNT = 1_000;
const HISTOGRAM_BARS_DEFAULT_OUT = 'apps/demo/public/data/histogram-bars-sample.json';
const HISTOGRAM_BARS_DEFAULT_COUNT = 48;

const USAGE = `Writes the files that tests and benchmarks read. The demo makes its rows itself.

Usage: pnpm generate:data -- [--kind scatter-fast|parallel|mixed-tables|histogram-bars] [--count <records-or-bars>] [--secondary-count <records>] [--secondary-out <path>] [--seed <integer>] [--out <path>] [--schema-out <path>]

Defaults:
  --kind ${DEFAULT_OPTIONS.kind}
  --count ${DEFAULT_OPTIONS.count}
  --seed ${DEFAULT_OPTIONS.seed}
  --out ${DEFAULT_OPTIONS.out}
  --schema-out ${SCATTER_FAST_DEFAULT_SCHEMA_OUT}

Parallel defaults when --kind parallel is set without explicit --count/--out:
  --count ${PARALLEL_DEFAULT_COUNT}
  --out ${PARALLEL_DEFAULT_OUT}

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
      default:
        throw new Error(`Unknown option: ${flag}.\n\n${USAGE}`);
    }
  }

  return options;
}

function parseKind(value: string): DatasetKind {
  if (
    value === 'scatter-fast' ||
    value === 'parallel' ||
    value === 'mixed-tables' ||
    value === 'histogram-bars'
  ) {
    return value;
  }

  throw new Error(
    `--kind must be "scatter-fast", "parallel", "mixed-tables", or "histogram-bars". Received: ${value}`,
  );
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
        : createScatterFastRecord(index, options.count, random, idWidth);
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

async function writeScatterFastSchema(options: GeneratorOptions): Promise<void> {
  const schemaOutPath = resolve(options.schemaOut ?? SCATTER_FAST_DEFAULT_SCHEMA_OUT);
  await mkdir(dirname(schemaOutPath), { recursive: true });
  const stream = createWriteStream(schemaOutPath, { encoding: 'utf8' });
  const finishedWriting = finished(stream);

  stream.end(`${JSON.stringify(createScatterFastSchema(), null, 2)}\n`);
  await finishedWriting;
}

/** The small files that the demo loads: ready-made bars, and the pages that the scatter plot streams over HTTP. */
async function writeSamples(publicDir: string): Promise<void> {
  await writeDataset({
    ...DEFAULT_OPTIONS, kind: 'histogram-bars', count: HISTOGRAM_BARS_DEFAULT_COUNT,
    out: resolve(publicDir, 'data/histogram-bars-sample.json'),
  });
  const rows = makeRows(benchmarkRowMaker, { columns: HTTP_STREAM_COLUMNS, rows: HTTP_STREAM_ROWS });
  for (let page = 0; page < HTTP_STREAM_PAGES; page += 1) {
    await writeFile(resolve(publicDir, `.${getHttpStreamPath(page)}`), createHttpStreamPage(rows, page));
  }
  console.log(`Wrote ${HTTP_STREAM_ROWS} rows in ${HTTP_STREAM_PAGES} pages for the HTTP stream.`);
}

/** The build leaves out `public`, because the test files next to the samples are large. */
async function copyPublicFiles(target: string): Promise<void> {
  for (const file of await readdir('apps/demo/public', { withFileTypes: true })) {
    if (file.isFile()) await copyFile(`apps/demo/public/${file.name}`, resolve(target, file.name));
  }
}

try {
  if (process.argv[2] === '--hosted-assets') {
    await copyPublicFiles('apps/demo/dist');
    await writeSamples('apps/demo/dist');
  } else if (process.argv[2] === '--samples') {
    await writeSamples('apps/demo/public');
  } else {
    await writeDataset(parseArgs(process.argv.slice(2)));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
