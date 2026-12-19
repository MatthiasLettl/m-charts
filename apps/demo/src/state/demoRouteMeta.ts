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
