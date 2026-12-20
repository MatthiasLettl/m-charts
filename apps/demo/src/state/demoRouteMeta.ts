export const REPOSITORY_URL = 'https://github.com/MatthiasLettl/m-charts';

/** Short label for a dataset metric while no dataset is loaded. */
export function describePendingDataset(status: string): string {
  if (status === 'missing') return 'not generated';
  if (status === 'generating') return 'generating';
  if (status === 'error') return 'unavailable';
  return 'loading';
}

export function describeRouteVariant({
  barMode = false,
  streamKind = null,
  tableMode,
}: {
  barMode?: boolean;
  streamKind?: string | null;
  tableMode: string;
}): string {
  if (barMode) return 'Pre-aggregated bars';
  if (streamKind === 'function') return 'Server stream';
  if (streamKind === 'http') return 'HTTP stream';
  if (streamKind !== null) return 'Streaming';
  return tableMode === 'multi' ? 'Multiple tables' : 'One table';
}

/** Bare WebGL2 URLs retain the original sample fixtures. Either renderer can
 * open the same paged or streaming dataset by its existing URL parameters. */
export function usesPagedDataset(renderer: 'webgpu' | 'webgl2', params: URLSearchParams) {
  return renderer === 'webgpu' || params.has('points') || params.has('webgpuData');
}

export function parseStreamKind(params: URLSearchParams): 'function' | 'local' | null {
  const value = params.get('webgpuData');
  if (value === 'stream-local') return 'local';
  if (value === 'stream-function') return 'function';
  return null;
}
