import assert from 'node:assert/strict';

import {
  deleteStoredScatterWebgpuDataset,
  scatterWebgpuDatasetId,
} from '../../apps/demo/src/data/scatterWebgpuDatasetStore.ts';
import {
  reuseOrGenerateDataset,
  webgpuDatasetLockName,
  withWebgpuDatasetLock,
} from '../../apps/demo/src/data/webgpuDatasetLock.ts';

/**
 * Minimal exclusive Web Locks stand-in for Node versions without
 * `navigator.locks`: FIFO per name, and an abort while waiting rejects.
 */
function createTestLockManager(): LockManager {
  const tails = new Map<string, Promise<void>>();
  const request = async (
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => Promise<unknown>,
  ) => {
    const { signal } = options;
    if (signal?.aborted) throw signal.reason;
    const previous = tails.get(name) ?? Promise.resolve();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    tails.set(name, previous.then(() => held));
    try {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal?.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        void previous.then(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    } catch (error) {
      release();
      throw error;
    }
    try {
      return await callback(null);
    } finally {
      release();
    }
  };
  return { query: async () => ({ held: [], pending: [] }), request } as unknown as LockManager;
}

const nativeLocks = globalThis.navigator?.locks !== undefined;
if (!nativeLocks) {
  if (globalThis.navigator === undefined) {
    // Older Node versions, or --no-experimental-global-navigator.
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  }
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: createTestLockManager(),
  });
}

const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

// A delete requested while another tab generates waits for the generation.
{
  const order: string[] = [];
  const generationMayFinish = deferred();
  const generation = withWebgpuDatasetLock('lock-order', async () => {
    order.push('generate:start');
    await generationMayFinish.promise;
    order.push('generate:end');
  });
  const deletion = withWebgpuDatasetLock('lock-order', async () => {
    order.push('delete');
  });
  await tick();
  assert.deepEqual(order, ['generate:start']);
  generationMayFinish.resolve();
  await Promise.all([generation, deletion]);
  assert.deepEqual(order, ['generate:start', 'generate:end', 'delete']);
}

// Cancel while waiting for the lock rejects without running the task.
{
  const holderMayFinish = deferred();
  const holder = withWebgpuDatasetLock('lock-wait', () => holderMayFinish.promise);
  const controller = new AbortController();
  let ran = false;
  const waiting = withWebgpuDatasetLock(
    'lock-wait',
    async () => {
      ran = true;
    },
    { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(waiting, isAbortError);
  holderMayFinish.resolve();
  await holder;
  assert.equal(ran, false);
}

// An already cancelled request never takes the lock.
{
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    withWebgpuDatasetLock('lock-cancelled', async () => 'ran', { signal: controller.signal }),
    isAbortError,
  );
}

// Without Web Locks the task runs directly.
assert.equal(
  await withWebgpuDatasetLock('lock-none', async () => 'direct', { locks: undefined }),
  'direct',
);

// A dataset another tab finished is reused instead of generated again.
{
  let generated = false;
  const result = await reuseOrGenerateDataset({
    generate: async () => {
      generated = true;
      return 'fresh';
    },
    lookup: async () => 'stored',
    signal: new AbortController().signal,
  });
  assert.equal(result, 'stored');
  assert.equal(generated, false);
}

// Cancel during the lookup wins over a found dataset, so the screen can leave
// the progress state.
{
  const controller = new AbortController();
  let generated = false;
  await assert.rejects(
    reuseOrGenerateDataset({
      generate: async () => {
        generated = true;
        return 'fresh';
      },
      lookup: async () => {
        controller.abort();
        return 'stored';
      },
      signal: controller.signal,
    }),
    isAbortError,
  );
  assert.equal(generated, false);
}

// A missing dataset is generated.
assert.equal(
  await reuseOrGenerateDataset({
    generate: async () => 'fresh',
    lookup: async () => null,
    signal: new AbortController().signal,
  }),
  'fresh',
);

// The store's public delete waits for a generation holding the dataset lock.
{
  const generationMayFinish = deferred();
  const lockName = webgpuDatasetLockName(scatterWebgpuDatasetId(1_000_000));
  const generation = navigator.locks.request(lockName, {}, () => generationMayFinish.promise);
  let settled = false;
  // Node has no IndexedDB, so the delete fails exactly when it reaches the database.
  const deletion = assert.rejects(
    deleteStoredScatterWebgpuDataset(1_000_000).finally(() => {
      settled = true;
    }),
    /IndexedDB is not available/,
  );
  await tick();
  assert.equal(settled, false, 'delete must wait for the generation lock');
  generationMayFinish.resolve();
  await generation;
  await deletion;
}

console.log(
  `WebGPU dataset lock tests passed (${nativeLocks ? 'native' : 'test'} Web Locks)`,
);
