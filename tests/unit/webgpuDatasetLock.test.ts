import assert from 'node:assert/strict';

import {
  reuseOrGenerateDataset,
  withWebgpuDatasetLock,
} from '../../apps/demo/src/data/webgpuDatasetLock.ts';

assert.ok(globalThis.navigator?.locks, 'These tests need Web Locks (Node 22.12+).');

const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === 'AbortError';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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
  await new Promise((resolve) => setTimeout(resolve, 10));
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

console.log('WebGPU dataset lock tests passed');
