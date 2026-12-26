import { MIXED_TABLE_NAMES } from './mixedTableFixtures.ts';
import { createMixedTableMetadata, createMixedTableRecord } from './sampleRecords.ts';

export const DEMO_SAMPLES = {
  count: 1_000_000,
  secondaryCount: 1_000,
  seed: 1,
};

/** Their random numbers follow the ones of the first table. */
export function createSecondaryTable(options: typeof DEMO_SAMPLES, random: () => number) {
  const { count, secondaryCount } = options;
  const width = Math.max(6, String(Math.max(count, secondaryCount) - 1).length);
  const name = MIXED_TABLE_NAMES[1];
  const records = Array.from({ length: secondaryCount }, (_, i) =>
    createMixedTableRecord(name, 1, i, secondaryCount, count + i, random, width),
  );
  return {
    metadata: createMixedTableMetadata(options, [0, secondaryCount]),
    tables: [{ name, records }],
  };
}
