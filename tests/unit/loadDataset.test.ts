import assert from 'node:assert/strict';

import { loadParallelDatasetWithMetrics } from '../../apps/demo/src/data/loadDataset.ts';
import type { ParallelDataset } from '../../apps/demo/src/data/types.ts';

const originalFetch = globalThis.fetch;

const validParallelDataset: ParallelDataset = {
  metadata: {
    attributes: {
      id: 'id',
      parameters: ['throughput', 'latency', 'errorRate', 'cpuLoad', 'memoryUsage'],
    },
    count: 2,
    createdAt: '2024-01-01T00:00:00.000Z',
    seed: 1,
  },
  records: [
    {
      id: 'pc-000000',
      throughput: 420,
      latency: 48,
      errorRate: 0.2,
      cpuLoad: 68,
      memoryUsage: 54,
    },
    {
      id: 'pc-000001',
      throughput: 440,
      latency: 45,
      errorRate: 0.18,
      cpuLoad: 71,
      memoryUsage: 58,
    },
  ],
};

try {
  let requestedUrl: unknown = null;
  let requestedAccept: unknown = null;

  installJsonFetch(validParallelDataset, 200, (input, init) => {
    requestedUrl = input;
    requestedAccept = (init?.headers as Record<string, string> | undefined)?.Accept;
  });

  const parallelResult = await loadParallelDatasetWithMetrics('/parallel.json');
  assert.deepEqual(parallelResult.dataset, validParallelDataset);
  assert.equal(requestedUrl, '/parallel.json');
  assert.equal(requestedAccept, 'application/json');
  assert.equal(typeof parallelResult.metrics.fetchMs, 'number');
  assert.equal(typeof parallelResult.metrics.parseMs, 'number');

  const dynamicParallelDataset = {
    metadata: {
      ...validParallelDataset.metadata,
      attributes: {
        id: 'id',
        parameters: ['alpha', 'beta', 'gamma'],
      },
      count: 2,
    },
    records: [
      { alpha: 1, beta: 2, gamma: 3, id: 'dyn-1' },
      { alpha: 4, beta: 5, gamma: 6, id: 'dyn-2' },
    ],
  };
  installJsonFetch(dynamicParallelDataset, 200);
  assert.deepEqual(
    (await loadParallelDatasetWithMetrics('/parallel-dynamic.json')).dataset,
    dynamicParallelDataset,
  );

  const preselectedParallelDataset = {
    ...validParallelDataset,
    records: [
      { ...validParallelDataset.records[0], selected: true },
      validParallelDataset.records[1],
    ],
  };
  installJsonFetch(preselectedParallelDataset, 200);
  assert.deepEqual(
    (await loadParallelDatasetWithMetrics('/parallel-preselected.json')).dataset,
    preselectedParallelDataset,
  );

  installJsonFetch(validParallelDataset, 404);
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/missing-parallel.json'),
    /Parallel dataset not found at \/missing-parallel\.json/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      metadata: {
        ...validParallelDataset.metadata,
        count: 3,
      },
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-bad-count.json'),
    /reports 3 records but contains 2/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      records: [
        {
          ...validParallelDataset.records[0],
          id: '',
        },
      ],
      metadata: {
        ...validParallelDataset.metadata,
        count: 1,
      },
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-bad-id.json'),
    /invalid id at record index 0; expected non-empty string/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      records: [
        validParallelDataset.records[0],
        {
          ...validParallelDataset.records[1],
          id: validParallelDataset.records[0].id,
        },
      ],
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-duplicate-id.json'),
    /duplicate id "pc-000000" at record index 1/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      records: [
        {
          ...validParallelDataset.records[0],
          errorRate: Number.NaN,
        },
      ],
      metadata: {
        ...validParallelDataset.metadata,
        count: 1,
      },
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-bad-record.json'),
    /invalid errorRate at record index 0; expected finite number/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      records: [
        {
          ...validParallelDataset.records[0],
          selected: 'yes',
        },
      ],
      metadata: {
        ...validParallelDataset.metadata,
        count: 1,
      },
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-bad-selected.json'),
    /invalid selected at record index 0; expected boolean when present/,
  );

  installJsonFetch(
    {
      ...validParallelDataset,
      metadata: {
        ...validParallelDataset.metadata,
        attributes: {
          ...validParallelDataset.metadata.attributes,
          parameters: ['latency', 'latency'],
        },
      },
    },
    200,
  );
  await assert.rejects(
    () => loadParallelDatasetWithMetrics('/parallel-bad-parameters.json'),
    /invalid metadata\.attributes\.parameters/,
  );
} finally {
  globalThis.fetch = originalFetch;
}

console.log('loadDataset tests passed');

function installJsonFetch(
  payload: unknown,
  status: number,
  inspectRequest?: (input: unknown, init: RequestInit | undefined) => void,
): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    inspectRequest?.(input, init);

    return new Response(JSON.stringify(payload), {
      status,
    });
  }) as typeof fetch;
}
