import type { Earth } from './earth.ts';
import type { Stars } from './galaxy.ts';
import type { Homes } from './homes.ts';
import type { Rides } from './rides.ts';
import LabWorker from './lab.worker.ts?worker&inline';
import type { Swarm } from './swarm.ts';

export type LabRequest =
  | { readonly homes: number; readonly kind: 'homes'; readonly steps: number }
  | { readonly count: number; readonly kind: 'earth' | 'rides' | 'stars' }
  | { readonly count: number; readonly isDark: boolean; readonly kind: 'swarm' };
interface LabRows { readonly earth: Earth; readonly homes: Homes; readonly rides: Rides; readonly stars: Stars; readonly swarm: Swarm }
export type LabReply = { readonly share: number } | { readonly rows: LabRows[keyof LabRows] };

/** Asks a worker for rows. The page stays usable meanwhile, and the worker ends with the answer or the signal. */
export async function loadLabRows<Request extends LabRequest>(
  request: Request, signal: AbortSignal, onProgress: (share: number) => void = () => {},
): Promise<LabRows[Request['kind']]> {
  // Part of the page, so that a new number of rows asks for nothing from the network.
  const worker = new LabWorker();
  // The signal of the device test lives through all levels. It must not hold their rows.
  const answered = new AbortController();
  return new Promise<LabRows[Request['kind']]>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true, signal: answered.signal });
    worker.onmessage = ({ data }: MessageEvent<LabReply>) => {
      if ('rows' in data) resolve(data.rows as LabRows[Request['kind']]);
      else onProgress(data.share);
    };
    worker.onerror = (event) => reject(new Error(event.message || 'The worker did not start.'));
    if (signal.aborted) abort();
    else worker.postMessage(request);
  }).finally(() => {
    answered.abort();
    worker.terminate();
  });
}
