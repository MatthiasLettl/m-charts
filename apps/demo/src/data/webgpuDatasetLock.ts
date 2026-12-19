/**
 * Cross-tab coordination for the shared browser-local WebGPU demo datasets.
 * Generation and user-triggered deletion of one dataset run under the same
 * Web Lock, so a tab never deletes pages another tab is still writing.
 */

type DatasetLockManager = Pick<LockManager, 'request'>;

export function webgpuDatasetLockName(datasetId: string): string {
  return `m-charts:webgpu-dataset:${datasetId}`;
}

export function datasetCancelledError(): DOMException {
  return new DOMException('Dataset generation was cancelled.', 'AbortError');
}

export function throwIfDatasetCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw datasetCancelledError();
}

function defaultLockManager(): DatasetLockManager | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.locks;
}

/**
 * Runs `task` while holding the dataset's lock. Without Web Locks (insecure
 * origins, old browsers) the task runs directly. An abort while waiting for
 * the lock rejects with an AbortError.
 */
export async function withWebgpuDatasetLock<T>(
  datasetId: string,
  task: () => Promise<T>,
  options: { locks?: DatasetLockManager; signal?: AbortSignal } = {},
): Promise<T> {
  throwIfDatasetCancelled(options.signal);
  const locks = 'locks' in options ? options.locks : defaultLockManager();
  if (locks === undefined) return task();
  return locks.request(
    webgpuDatasetLockName(datasetId),
    options.signal === undefined ? {} : { signal: options.signal },
    task,
  );
}

/**
 * Reuses a dataset another tab finished while this one waited, otherwise
 * generates it. A cancel during the lookup wins over a found dataset.
 */
export async function reuseOrGenerateDataset<T>(options: {
  generate: () => Promise<T>;
  lookup: () => Promise<T | null>;
  signal: AbortSignal;
}): Promise<T> {
  const stored = await options.lookup();
  throwIfDatasetCancelled(options.signal);
  return stored ?? options.generate();
}
