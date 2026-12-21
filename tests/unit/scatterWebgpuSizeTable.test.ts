import assert from 'node:assert/strict';

import {
  FAST_SCATTER_WEBGPU_SIZE_CODES,
  FastScatterWebgpuSizeTable,
  normalizeFastScatterWebgpuPointSize,
} from '../../packages/m-charts/src/m-scatter-webgpu/core/sizeTable.ts';

const lattice = Array.from({ length: FAST_SCATTER_WEBGPU_SIZE_CODES }, (_, code) => code + 1);

{
  // 4-byte inputs keep their codes: code c still draws c + 1 px.
  const table = new FastScatterWebgpuSizeTable();
  assert.deepEqual([...table.sizes], lattice);
  assert.equal(table.identity, true);
  for (const size of lattice) assert.equal(table.encode(size), size - 1);
  assert.equal(table.identity, true, 'lattice sizes leave the table unchanged');
  assert.equal(table.encode(24), -1, 'every lattice code is in use');
  assert.equal(table.nearest(24), 7);
}

{
  // Up to eight distinct sizes, including ones above the 8 px lattice, stay exact.
  const table = new FastScatterWebgpuSizeTable();
  const sizes = [24, 4, 2.5, 12, 0, 511.75, 4, 24];
  const codes = sizes.map((size) => table.encode(size));
  assert.ok(codes.every((code) => code >= 0 && code < FAST_SCATTER_WEBGPU_SIZE_CODES));
  for (const [index, size] of sizes.entries()) assert.equal(table.sizes[codes[index]!], size);
  assert.equal(codes[1], 3, 'a free lattice size keeps its 4-byte code');
  assert.equal(codes[0], codes[7], 'repeated sizes share a code');
  assert.equal(new Set(codes).size, 6);
  assert.equal(table.identity, false);
  // Two more sizes fill the table; a ninth size has no exact code.
  assert.ok(table.encode(7) >= 0);
  assert.ok(table.encode(30) >= 0);
  assert.equal(table.encode(31), -1);
  assert.equal(table.sizes[table.nearest(31)], 30);
  // Existing codes never change their size.
  for (const [index, size] of sizes.entries()) assert.equal(table.sizes[codes[index]!], size);
}

{
  // Copies keep the source codes and extend independently.
  const source = new FastScatterWebgpuSizeTable();
  const sourceCode = source.encode(20);
  const copy = new FastScatterWebgpuSizeTable(source);
  assert.equal(copy.encode(20), sourceCode);
  const copyCode = copy.encode(40);
  assert.notEqual(copyCode, sourceCode);
  assert.equal(copy.sizes[copyCode], 40);
  assert.notEqual(source.sizes[copyCode], 40);
}

{
  // 4-byte words reserve the lattice codes they use; the others stay free.
  const word = (code: number) => (code << 29) >>> 0;
  const table = new FastScatterWebgpuSizeTable();
  table.reserveIdentityCodes(Uint32Array.of(word(2), word(7)));
  assert.equal(table.encode(3), 2);
  const free = table.encode(24);
  assert.ok(free >= 0 && free !== 2 && free !== 7);
  assert.equal(table.sizes[2], 3);
  assert.equal(table.sizes[7], 8);
  const full = new FastScatterWebgpuSizeTable();
  full.reserveIdentityCodes(Uint32Array.from({ length: 8 }, (_, code) => word(code)));
  assert.equal(full.encode(2.5), -1);
  const custom = new FastScatterWebgpuSizeTable();
  custom.encode(24);
  assert.throws(() => custom.reserveIdentityCodes(new Uint32Array(1)), /identity/);
}

// Both renderers draw float32 sizes; invalid sizes draw like size 0 (the 1 px minimum).
assert.equal(normalizeFastScatterWebgpuPointSize(0.1), Math.fround(0.1));
assert.equal(normalizeFastScatterWebgpuPointSize(-3), 0);
assert.equal(normalizeFastScatterWebgpuPointSize(Number.NaN), 0);
assert.equal(normalizeFastScatterWebgpuPointSize(Number.POSITIVE_INFINITY), 0);
{
  const table = new FastScatterWebgpuSizeTable();
  assert.equal(table.sizes[table.encode(0.1)], Math.fround(0.1));
}
