import {
  encodeFastScatterSchemaRows,
  type FastScatterDatasetSchema,
  type FastScatterEncodedSchemaColumns,
  type FastScatterPlotSpec,
} from '@matthiaslettl/m-charts';

import { createLazySingleTableRecordIdentityArray, createLazySingleValueArray, type SingleTableRecordIdentity } from './identity.ts';
import { MIXED_TABLE_NAMES, type MixedTableFixture } from './mixedTableFixtures.ts';

/** Files that tests open instead of the rows that the demo makes. */
export const FAST_PLOT_E2E_TABLE_FIXTURE_PARAM = '__e2eFastTableFixture';
export const FAST_PLOT_E2E_SCHEMA_DATA_URL_PARAM = '__e2eScatterFastSchemaDataUrl';
export const FAST_PLOT_E2E_SCHEMA_URL_PARAM = '__e2eScatterFastSchemaUrl';

const getTestParam = (searchParams: URLSearchParams, key: string) => (import.meta.env?.DEV ? searchParams.get(key) : null);

export const resolveFastPlotFixtureUrl = (searchParams: URLSearchParams) => getTestParam(searchParams, FAST_PLOT_E2E_TABLE_FIXTURE_PARAM);

export interface ScatterFastSchemaUrls {
  readonly datasetUrl: string;
  readonly schemaUrl: string;
}

export function resolveScatterFastSchemaUrls(searchParams: URLSearchParams): ScatterFastSchemaUrls | null {
  const datasetUrl = getTestParam(searchParams, FAST_PLOT_E2E_SCHEMA_DATA_URL_PARAM);
  const schemaUrl = getTestParam(searchParams, FAST_PLOT_E2E_SCHEMA_URL_PARAM);
  return datasetUrl === null || schemaUrl === null ? null : { datasetUrl, schemaUrl };
}

async function fetchJson(url: string) {
  const startedAt = performance.now();
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Fixture not found at ${url}.`);
  const text = await response.text();
  const fetchedAt = performance.now();
  const json: unknown = JSON.parse(text);
  return { fetchMs: fetchedAt - startedAt, json, parseMs: performance.now() - fetchedAt };
}

export async function loadFastPlotMixedTableFixture(fixtureUrl: string): Promise<{ fetchMs: number; fixture: MixedTableFixture; parseMs: number }> {
  const { fetchMs, json, parseMs } = await fetchJson(fixtureUrl);
  if (!isMixedTableFixturePayload(json)) throw new Error(`Mixed-table fixture at ${fixtureUrl} is invalid.`);
  return { fetchMs, fixture: json, parseMs };
}

export async function loadScatterFastFixture({ datasetUrl, schemaUrl }: ScatterFastSchemaUrls): Promise<{
  readonly columns: FastScatterEncodedSchemaColumns & {
    readonly recordIdentityBySourceIndex: readonly SingleTableRecordIdentity[];
    readonly tableBySourceIndex: readonly string[];
  };
  readonly decodeMs: number;
  readonly fetchMs: number;
  readonly parseMs: number;
  readonly spec: FastScatterPlotSpec;
}> {
  const [data, schema] = await Promise.all([fetchJson(datasetUrl), fetchJson(schemaUrl)]);
  const { records } = data.json as { readonly records?: unknown };
  if (!Array.isArray(records)) throw new Error('Scatter-fast schema dataset must include records.');
  const startedAt = performance.now();
  const { columns, spec } = encodeFastScatterSchemaRows(
    records as readonly Readonly<Record<string, unknown>>[], schema.json as FastScatterDatasetSchema,
  );
  return {
    columns: {
      ...columns,
      recordIdentityBySourceIndex: createLazySingleTableRecordIdentityArray(columns.ids, MIXED_TABLE_NAMES[0]),
      tableBySourceIndex: createLazySingleValueArray<string>(columns.ids.length, MIXED_TABLE_NAMES[0]),
    },
    decodeMs: performance.now() - startedAt,
    fetchMs: data.fetchMs,
    parseMs: data.parseMs,
    spec,
  };
}

export function isMixedTableFixturePayload(payload: unknown): payload is MixedTableFixture {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    Array.isArray((payload as { tables?: unknown }).tables) &&
    typeof (payload as { metadata?: { count?: unknown } }).metadata?.count === 'number'
  );
}
