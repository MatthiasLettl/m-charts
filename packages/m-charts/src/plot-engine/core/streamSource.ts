/** Observe cancellation even when the source has stalled inside next(). */
export async function nextWithAbort<T>(iterator: AsyncIterator<T>, signal?: AbortSignal) {
  if (!signal) return iterator.next();
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([iterator.next(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Iterator cleanup never supersedes a transport, startup or cancellation error. */
export function closeIterator(iterator: AsyncIterator<unknown>): void {
  try {
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  } catch {
    // A user-supplied return() can also throw synchronously.
  }
}

/** Like for-await, also closing a stalled source when the owner is disposed. */
export async function* iterateWithAbort<T>(source: AsyncIterable<T>, signal?: AbortSignal) {
  const iterator = source[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      const result = await nextWithAbort(iterator, signal);
      if (result.done) {
        finished = true;
        return;
      }
      yield result.value;
    }
  } finally {
    if (!finished) closeIterator(iterator);
  }
}
