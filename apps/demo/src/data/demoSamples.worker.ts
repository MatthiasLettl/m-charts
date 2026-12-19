import { generateDemoSample, type DemoSample } from './demoSamples.ts';

// Increment when the sample format, generator or default sizes change.
const CACHE_VERSION = 1;

function openCache(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('m-charts-demo-samples', CACHE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains('samples')) db.deleteObjectStore('samples');
      db.createObjectStore('samples');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Sample cache unavailable'));
  });
}

function readSample(db: IDBDatabase, key: DemoSample): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction('samples').objectStore('samples').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function storeSample(db: IDBDatabase, key: DemoSample, data: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('samples', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('samples').put(data, key);
  });
}

self.onmessage = async ({ data: key }: MessageEvent<DemoSample>) => {
  // Private browsing and low disk space must not prevent opening a chart.
  const db = await openCache().catch(() => null);
  try {
    const cached = db && await readSample(db, key).catch(() => null);
    const sample = cached ?? generateDemoSample(key);
    if (db && !cached) await storeSample(db, key, sample).catch(() => {});
    self.postMessage(sample);
  } catch (error) {
    self.postMessage(String(error));
  } finally {
    db?.close();
  }
};
