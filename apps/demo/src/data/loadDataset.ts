import type { ParallelDataset } from './types.ts';

const viteEnv = import.meta.env as Record<string, string | undefined> | undefined;

export const PARALLEL_SAMPLE_DATASET_URL =
  viteEnv?.VITE_PARALLEL_DATASET_URL ?? '/data/parallel-sample.json';

export interface ParallelDatasetLoadResult {
  dataset: ParallelDataset;
  metrics: {
    fetchMs: number;
    parseMs: number;
  };
}

export async function loadParallelDataset(
  url = PARALLEL_SAMPLE_DATASET_URL,
): Promise<ParallelDataset> {
  const result = await loadParallelDatasetWithMetrics(url);

  return result.dataset;
}

export async function loadParallelDatasetWithMetrics(
  url = PARALLEL_SAMPLE_DATASET_URL,
): Promise<ParallelDatasetLoadResult> {
  const fetchStartedAt = performance.now();
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
    },
  });
  const fetchMs = performance.now() - fetchStartedAt;

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        `Parallel dataset not found at ${url}. Generate it with: pnpm generate:data -- --kind parallel --count 100000 --seed 1`,
      );
    }

    throw new Error(`Failed to load parallel dataset from ${url}: HTTP ${response.status}`);
  }

  const parseStartedAt = performance.now();
  const payload: unknown = await response.json();
  const parseMs = performance.now() - parseStartedAt;

  return {
    dataset: assertParallelDataset(payload, url),
    metrics: {
      fetchMs,
      parseMs,
    },
  };
}

function assertParallelDataset(payload: unknown, url: string): ParallelDataset {
  if (!isObject(payload)) {
    throw new Error(`Parallel dataset at ${url} is not a JSON object.`);
  }

  const metadata = payload.metadata;
  const records = payload.records;

  if (!isObject(metadata) || !Array.isArray(records)) {
    throw new Error(`Parallel dataset at ${url} must include metadata and records.`);
  }

  const metadataCount = metadata.count;

  if (
    typeof metadataCount !== 'number' ||
    !Number.isSafeInteger(metadataCount) ||
    metadataCount < 0
  ) {
    throw new Error(`Parallel dataset at ${url} has invalid metadata.count.`);
  }

  if (metadataCount !== records.length) {
    throw new Error(
      `Parallel dataset at ${url} reports ${metadataCount} records but contains ${records.length}.`,
    );
  }

  if (!isObject(metadata.attributes)) {
    throw new Error(`Parallel dataset at ${url} has invalid metadata.attributes.`);
  }

  if (metadata.attributes.id !== 'id') {
    throw new Error(`Parallel dataset at ${url} has invalid metadata.attributes.id.`);
  }

  if (!isValidParallelParameterList(metadata.attributes.parameters)) {
    throw new Error(
      `Parallel dataset at ${url} has invalid metadata.attributes.parameters.`,
    );
  }

  const parameters = metadata.attributes.parameters;
  const seenIds = new Set<string>();

  for (const [index, record] of records.entries()) {
    assertParallelRecord(record, index, url, parameters);

    const id = (record as { id: string }).id;

    if (seenIds.has(id)) {
      throw new Error(
        `Parallel dataset at ${url} has duplicate id "${id}" at record index ${index}.`,
      );
    }

    seenIds.add(id);
  }

  return payload as unknown as ParallelDataset;
}

function assertParallelRecord(
  record: unknown,
  index: number,
  url: string,
  parameters: readonly string[],
): void {
  if (!isObject(record)) {
    throw new Error(`Parallel dataset at ${url} has an invalid record at index ${index}.`);
  }

  if (typeof record.id !== 'string' || record.id.length === 0) {
    throw new Error(
      `Parallel dataset at ${url} has invalid id at record index ${index}; expected non-empty string.`,
    );
  }

  for (const field of parameters) {
    if (!isFiniteNumber(record[field])) {
      throw new Error(
        `Parallel dataset at ${url} has invalid ${field} at record index ${index}; expected finite number.`,
      );
    }
  }

  if ('selected' in record && typeof record.selected !== 'boolean') {
    throw new Error(
      `Parallel dataset at ${url} has invalid selected at record index ${index}; expected boolean when present.`,
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidParallelParameterList(value: unknown): value is readonly string[] {
  const seenParameters = new Set<string>();

  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => {
      if (typeof item !== 'string' || item.length === 0) {
        return false;
      }
      if (item === 'id' || seenParameters.has(item)) {
        return false;
      }
      seenParameters.add(item);
      return true;
    })
  );
}
