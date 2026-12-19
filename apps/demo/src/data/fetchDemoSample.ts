import type { DemoSample } from './demoSamples.ts';

const samples = new Map<string, DemoSample>([
  ['/data/scatter-fast-sample.columnar.bin', 'columns'],
  ['/data/scatter-fast-sample.json', 'scatter-fast'],
  ['/data/mixed-table-fixture.json', 'mixed'],
]);

const pending = new Map<DemoSample, Promise<Blob>>();

async function loadSample(key: DemoSample): Promise<Blob> {
  const worker = new Worker(new URL('./demoSamples.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Blob | string>) => {
        if (typeof data === 'string') reject(new Error(data));
        else resolve(data);
      };
      worker.onerror = (error) => reject(new Error(error.message));
      worker.postMessage(key);
    });
  } finally {
    worker.terminate();
    pending.delete(key);
  }
}

// Only replace built-in demo requests in the hosted build. Preserve local
// benchmark files, custom dataset URLs and small HTTP streaming fixtures.
export async function fetchDemoSample(url: string, init: RequestInit): Promise<Response> {
  if (import.meta.env?.VITE_BROWSER_FIXTURES === '1') {
    const target = new URL(url, location.href);
    const key = target.origin === location.origin && !target.search && samples.get(target.pathname);
    if (key) {
      const sample = pending.get(key) ?? loadSample(key);
      pending.set(key, sample);
      return new Response(await sample);
    }
  }
  return fetch(url, init);
}
