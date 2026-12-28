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

// A character has two halves in JavaScript, and texts can end in the middle of one.
assert.equal(runNow(encodeTexts(['\ud83d', '\ude00', 'hello', 'test'])), null);
{
  const halves = ['\ud83d', 'hello', '\ude00', '\ud83d\ude00'];
  const { bytes, starts } = runNow(encodeTexts(halves))!;
  assert.deepEqual(halves.map((_, row) => decoder.decode(bytes.slice(starts[row], starts[row + 1]))), ['\ufffd', 'hello', '\ufffd', '\ud83d\ude00']);
}

console.log('Text column tests passed');
