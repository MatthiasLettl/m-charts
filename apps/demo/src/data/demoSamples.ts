import { MIXED_TABLE_NAMES } from './mixedTableFixtures.ts';
import {
  appendScatterFastColumnarRecord,
  createMetadata,
  createMixedTableMetadata,
  createMixedTableRecord,
  createRandom,
  createScatterFastColumnarBuilder,
  createScatterFastColumnarChunks,
  createScatterFastRecord,
} from './sampleRecords.ts';

export const DEMO_SAMPLES = {
  count: 1_000_000,
  secondaryCount: 1_000,
  seed: 1,
};

type Options = typeof DEMO_SAMPLES;
export type DemoSample = 'columns' | 'mixed' | 'scatter-fast';

function idWidth(count: number) {
  return Math.max(6, String(count - 1).length);
}

export function createDemoColumns({ count }: Options, random: () => number) {
  const width = idWidth(count);
  const builder = createScatterFastColumnarBuilder(count, width);
  for (let i = 0; i < count; i++) {
    appendScatterFastColumnarRecord(builder, i, createScatterFastRecord(i, count, random, width));
  }
  return builder;
}

// Continue the primary table's random stream so WebGPU's small sidecar
// and WebGL's full fixture contain exactly the same secondary rows.
export function createSecondaryTable(options: Options, random: () => number) {
  const { count, secondaryCount } = options;
  const width = idWidth(Math.max(count, secondaryCount));
  const name = MIXED_TABLE_NAMES[1];
  const records = Array.from({ length: secondaryCount }, (_, i) =>
    createMixedTableRecord(name, 1, i, secondaryCount, count + i, random, width),
  );
  return {
    metadata: createMixedTableMetadata(options, [0, secondaryCount]),
    tables: [{ name, records }],
  };
}

// Bound temporary string/record allocations even for the million-row fixtures.
function jsonRows(count: number, row: (index: number) => unknown): Blob {
  const pieces: Blob[] = [];
  let batch = '';
  for (let i = 0; i < count; i++) {
    batch += (i ? ',' : '') + JSON.stringify(row(i));
    if (batch.length >= 1_000_000) {
      pieces.push(new Blob([batch]));
      batch = '';
    }
  }
  return new Blob([...pieces, batch]);
}

export function generateDemoSample(kind: DemoSample, options = DEMO_SAMPLES): Blob {
  const random = createRandom(options.seed);
  if (kind === 'columns') {
    const chunks = createScatterFastColumnarChunks(createDemoColumns(options, random));
    return new Blob(chunks.flatMap(({ padding, array }) => [padding, array.buffer as ArrayBuffer]),
      { type: 'application/octet-stream' });
  }

  const { count } = options;
  const json = { type: 'application/json' };
  if (kind === 'mixed') {
    const width = idWidth(Math.max(count, options.secondaryCount));
    const metadata = createMixedTableMetadata(options, [count, options.secondaryCount]);
    const name = MIXED_TABLE_NAMES[0];
    const rows = jsonRows(count, (i) =>
      createMixedTableRecord(name, 0, i, count, i, random, width),
    );
    const secondary = createSecondaryTable(options, random).tables[0];
    return new Blob([
      `{"metadata":${JSON.stringify(metadata)},"tables":[{"name":${JSON.stringify(name)},"records":[`,
      rows, `]},${JSON.stringify(secondary)}]}`,
    ], json);
  }

  const metadata = createMetadata(options);
  const width = idWidth(count);
  return new Blob([
    `{"metadata":${JSON.stringify(metadata)},"records":[`,
    jsonRows(count, (i) => createScatterFastRecord(i, count, random, width)), ']}',
  ], json);
}
