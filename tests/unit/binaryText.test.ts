import assert from 'node:assert/strict';
import { decodeBinary, encodeBinary } from '../../packages/m-charts/src/plot-engine/core/binaryText.js';

// Every byte after every other byte comes back.
const bytes = new Uint8Array(256 * 256 * 2);
for (let index = 0; index < 256 * 256; index += 1) bytes.set([index >> 8, index & 255], index * 2);
const text = encodeBinary(bytes);
assert.ok(Buffer.from(bytes).equals(decodeBinary(text)));
assert.match(text, /^[\x21-\x7e]+$/u);
assert.doesNotMatch(text, /["$'<\\`]/u, 'needs no escape in source code');
assert.equal(decodeBinary('').length, 0);
