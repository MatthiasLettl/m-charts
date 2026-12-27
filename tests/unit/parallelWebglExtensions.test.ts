import assert from 'node:assert/strict';

import { WebglLineImages } from '../../packages/m-charts/src/m-parallel/core/webglLineImages.ts';

// Firefox writes a warning for every draw into floats when a page asks for the second extension first.
const asked: string[] = [];
new WebglLineImages(new Proxy({}, {
  get: (_, key) => (name: string) => {
    if (key === 'getExtension') asked.push(name);
    return {};
  },
}) as WebGL2RenderingContext);
assert.deepEqual(asked.filter((name) => name.includes('float')), ['EXT_color_buffer_float', 'EXT_float_blend']);
