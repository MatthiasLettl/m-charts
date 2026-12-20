import assert from 'node:assert/strict';
import { createWebglGpuTimer } from '../../packages/m-charts/src/plot-engine/core/webglTimer.js';

import { createFastScatterGpuTimer } from '../../packages/m-charts/src/m-scatter/core/index.ts';

const fallbackTimer = createFastScatterGpuTimer({
  getExtension: () => null,
} as unknown as WebGL2RenderingContext);

assert.equal(fallbackTimer.supported, false);
assert.doesNotThrow(() => {
  fallbackTimer.begin();
  fallbackTimer.end();
});
assert.equal(fallbackTimer.poll(), null);

let queryDeleted = false;
const supportedTimer = createFastScatterGpuTimer({
  QUERY_RESULT: 0x8866,
  QUERY_RESULT_AVAILABLE: 0x8867,
  beginQuery: (_target: number, query: WebGLQuery) => {
    assert.deepEqual(query, { id: 1 });
  },
  createQuery: () => ({ id: 1 }) as unknown as WebGLQuery,
  deleteQuery: () => {
    queryDeleted = true;
  },
  endQuery: () => {},
  getExtension: () => ({
    GPU_DISJOINT_EXT: 0x8fbb,
    TIME_ELAPSED_EXT: 0x88bf,
  }),
  getParameter: () => false,
  getQueryParameter: (_query: WebGLQuery, parameter: number) =>
    parameter === 0x8867 ? true : 2_500_000,
  isContextLost: () => false,
} as unknown as WebGL2RenderingContext);

assert.equal(supportedTimer.supported, true);
supportedTimer.begin();
supportedTimer.end();
assert.deepEqual(supportedTimer.poll(), {
  disjoint: false,
  durationMs: 2.5,
});
assert.equal(queryDeleted, true);

// A disjoint sample can remain unavailable. Drop it and allow the next query.
const calls: string[] = [];
const timer = createWebglGpuTimer({
  getExtension: () => ({ GPU_DISJOINT_EXT: 1, TIME_ELAPSED_EXT: 2 }),
  isContextLost: () => false,
  createQuery: () => ({}),
  beginQuery: () => calls.push('begin'),
  endQuery: () => calls.push('end'),
  deleteQuery: () => calls.push('delete'),
  getQueryParameter: () => false,
  getParameter: () => true,
} as unknown as WebGL2RenderingContext);
timer.begin();
timer.end();
assert.deepEqual(timer.poll(), { disjoint: true, durationMs: 0 });
timer.begin();
timer.dispose();
timer.dispose();
timer.begin();
assert.deepEqual(calls, ['begin', 'end', 'delete', 'begin', 'end', 'delete']);
