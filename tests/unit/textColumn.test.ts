import assert from 'node:assert/strict';

import { encodeTexts } from '../../packages/m-charts/src/client-data-view/core/textColumn.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

// A few long texts at the start say little about the others.
const texts = Array.from({ length: 70_000 }, (_, row) => (row < 1024 ? 'é'.repeat(600) : `${row}`));
const { bytes, isAscii, starts } = runNow(encodeTexts(texts))!;
const length = 1024 * 1200 + texts.slice(1024).join('').length;
assert.equal(starts.at(-1), length);
assert.equal(isAscii, false);
assert.ok(bytes.length < 2 ** 27, `${bytes.length} bytes for ${length}`);
const decoder = new TextDecoder();
for (const row of [0, 1023, 1024, 69_999]) assert.equal(decoder.decode(bytes.slice(starts[row], starts[row + 1])), texts[row]);

console.log('Text column tests passed');
