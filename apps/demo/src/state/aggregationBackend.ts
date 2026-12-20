import type { AggregationBackend } from '@matthiaslettl/m-charts/plots';

export const AGGREGATION_BACKEND_PARAM = 'aggregationBackend';

export function parseAggregationBackend(params: URLSearchParams): AggregationBackend {
  const value = params.get(AGGREGATION_BACKEND_PARAM);
  return value === 'rust-wasm' || value === 'typescript' ? value : 'auto';
}
