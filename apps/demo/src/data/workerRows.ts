/** Asks a worker for rows, one message after the other. */
export function createRowWorker<Request, Rows>(worker: Worker, signal: AbortSignal) {
  let fail: (reason: unknown) => void = () => {};
  signal.addEventListener('abort', () => {
    worker.terminate();
    fail(signal.reason);
  }, { once: true });
  return {
    ask: (message: { count: number; start?: Request }) => new Promise<Rows | null>((resolve, reject) => {
      signal.throwIfAborted();
      fail = reject;
      worker.onmessage = ({ data }: MessageEvent<Rows | null>) => resolve(data);
      worker.onerror = ({ message: text }) => reject(new Error(text || 'The worker that makes the measurements stopped.'));
      worker.postMessage(message);
    }),
    stop: () => worker.terminate(),
  };
}
