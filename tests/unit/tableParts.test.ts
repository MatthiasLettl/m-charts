import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { READINGS } from '../../apps/demo/src/data/readings.ts';
import { CsvRows, findLayout, readTableFile, TableFileError, type ReadLimits, type ReadOptions, type TableFileData } from '../../apps/demo/src/data/readTableFile.ts';
import { createPartReader } from '../../apps/demo/src/data/tableParts.ts';
import { receiveStream, sendStream, type TableInput } from '../../apps/demo/src/data/tableSource.ts';
import { writeParquet } from './support/writeParquet.ts';

// The parts of a file, its bytes on their way and several readers must give the same table as reading it in one go.
const LIMITS: ReadLimits = { rows: 1_000_000, values: 10_000_000 };

function createRandom(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const int = (max: number) => Math.floor(random() * max);
  return { chance: (share: number) => random() < share, int, pick: <T>(list: readonly T[]) => list[int(list.length)]!, random };
}
type Random = ReturnType<typeof createRandom>;

/** Pieces of any size, so that they end inside of quotes, characters and line ends. */
function cut(bytes: Uint8Array, { int }: Random, maxPiece: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at === bytes.length) {
        controller.close();
        return;
      }
      const end = Math.min(bytes.length, at + 1 + int(maxPiece));
      controller.enqueue(bytes.slice(at, end));
      at = end;
    },
  });
}

/** Readers that answer like workers: later, out of order and with copies. */
const openReaders = ({ chance, int }: Random) => ({
  isShared: chance(0.5),
  open: () => Array.from({ length: 1 + int(4) }, () => {
    const reader = createPartReader();
    const answer = async <T>(result: Promise<T>) => {
      if (chance(0.3)) await new Promise((resolve) => { setTimeout(resolve); });
      return structuredClone(await result);
    };
    return { ...reader, readCsv: (part) => answer(reader.readCsv(part)), readParquet: (part) => answer(reader.readParquet(part)) } satisfies typeof reader;
  }),
});

const read = async (input: TableInput, limits: ReadLimits, options?: ReadOptions): Promise<TableFileData | string> => {
  try {
    return await readTableFile(input, limits, undefined, options);
  } catch (error) {
    if (error instanceof TableFileError) return error.problem;
    throw error;
  }
};

function createCsv(random: Random) {
  const { chance, int, pick } = random;
  const two = (value: number) => String(value).padStart(2, '0');
  const names = ['Süd', 'Nord', 'say "hi"', 'two\nlines', 'a,b;c', '日本', '😀 end\r\n', 'NA'];
  const makers = [
    () => String(int(2000) - 1000), () => String(int(2 ** 31) * 4096), () => (int(1e6) / 100).toFixed(2), () => `${random.random() * 100}`,
    () => (int(1e6) / 100).toFixed(2).replace('.', ','), () => (int(1e8) / 100).toLocaleString('en-US'), () => `${1 + int(9)}.${100 + int(900)}`,
    () => `${int(100)}.${int(1000)}e${int(20) - 10}`, () => `2024-${two(1 + int(12))}-${two(1 + int(31))}T${two(int(24))}:${two(int(60))}:${two(int(60))}.${int(1000)}Z`,
    () => `${1 + int(12)}/${1 + int(31)}/2024 ${int(24)}:${two(int(60))}`, () => `${1 + int(31)}.${1 + int(12)}.${1900 + int(200)}`, () => pick(names), () => '',
  ];
  const ambiguous = [() => `${1 + int(9)},${100 + int(900)}`, () => `${1 + int(12)}/${1 + int(12)}/2024`];
  const columns = Array.from({ length: 1 + int(6) }, () => pick(chance(0.2) ? ambiguous : makers));
  const delimiter = pick([',', ';', '\t']);
  const lineEnd = pick(['\n', '\r\n']);
  const [missing, odd, quoted] = [pick([0, 0.1]), pick([0, 0.01]), pick([0, 1])];
  const cell = (make: () => string) => {
    const text = chance(missing) ? pick(['', 'NA', '-']) : chance(odd) ? pick(['.5', '+7', '1e400', '0x1F', '1_0', '12345678901234567890', '1,5', 'x', ' 5 ']) : make();
    return chance(quoted) || /[",;\t\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const rows = Array.from({ length: pick([1, 30, 400, 2500]) }, () => {
    const cells = columns.map(cell);
    if (chance(odd)) cells.push('more');
    if (chance(odd)) cells.pop();
    return cells.join(delimiter);
  });
  return [columns.map((_, index) => `column ${index}`).join(delimiter), ...rows].join(lineEnd) + pick(['', lineEnd]);
}

/** Compares every value with what the plain readers of texts make of its cell. */
function checkValues(text: string, table: TableFileData) {
  const { delimiter, header, start, width } = findLayout(text, true);
  const rows: string[][] = [];
  const reader = new CsvRows(delimiter, (cells) => rows.push(cells));
  reader.push(text);
  reader.end();
  const kept = rows.slice(start).filter((cells) => cells.length <= width);
  assert.equal(table.rowCount, kept.length);
  for (const { categories, kind, label, origin = 0, values } of table.columns.slice(0, -1)) {
    const at = header!.indexOf(label);
    if (kind === 'category') {
      const names = kept.map((cells) => cells[at]?.trim() || '(empty)');
      names.forEach((name, row) => assert.equal(categories![values[row]!], categories!.includes(name) ? name : categories!.at(-1)));
      continue;
    }
    const fits = READINGS.some(({ parse }) => kept.every((cells, row) => {
      const text = (cells[at] ?? '').trim();
      const number = /^(-|na)?$/iu.test(text) ? NaN : parse(text);
      const expected = Math.abs(number) <= 1e37 ? number : NaN;
      return Object.is(values[row]! + 0, (values instanceof Float32Array ? Math.fround(expected) : expected - origin) + 0);
    }));
    assert.ok(fits, `${label} has other values`);
  }
}

let checked = 0;
for (let seed = 1; seed <= 120; seed += 1) {
  const random = createRandom(seed);
  const { int, pick } = random;
  const text = createCsv(random);
  const encoding = pick(['utf-8', 'utf-8', 'bom', 'utf-16le']);
  const bytes = encoding === 'utf-8' ? Buffer.from(text) : Buffer.from(`\ufeff${text}`, encoding === 'bom' ? 'utf-8' : 'utf16le');
  const limits = pick([LIMITS, LIMITS, { rows: 100, values: 1000 }]);
  const whole = await read(new Blob([bytes]), limits);
  if (typeof whole !== 'string' && whole.rowCount === whole.totalRows) {
    checkValues(text, whole);
    checked += 1;
  }
  const first = 1 + int(4000);
  const partBytes = { first, max: first * (1 + int(4)), overlap: int(300) };
  const previews: TableFileData[] = [];
  const options = { onRows: (table: TableFileData) => previews.push(table), partBytes, workers: openReaders(random) };
  assert.deepEqual(await read(new Blob([bytes]), limits, options), whole, `parts of seed ${seed}`);
  assert.deepEqual(await read(cut(bytes, random, pick([3, 500, 100_000])), limits, options), whole, `stream of seed ${seed}`);
  for (const { columns, rowCount } of previews) {
    assert.ok(typeof whole === 'string' || rowCount <= whole.rowCount);
    for (const { values } of columns) assert.equal(values.length, rowCount);
  }
}
assert.ok(checked > 50);

// Every way to cut a file in two, also inside of quotes, a character and a line end.
{
  const bytes = Buffer.from('name,value\r\n"a ""quoted""\r\nü, €",1.5\r\n😀,2\r\n"a ""quoted""\r\nü, €",3');
  const whole = await read(new Blob([bytes]), LIMITS);
  assert.ok(typeof whole !== 'string');
  assert.deepEqual(whole.columns.map(({ label, values }) => [label, [...values]]), [['name', [1, 0, 1]], ['value', [1.5, 2, 3]], ['Row number', [1, 2, 3]]]);
  assert.deepEqual(whole.columns[0]!.categories, ['😀', 'a "quoted"\r\nü, €']);
  for (let at = 0; at <= bytes.length; at += 1) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes.subarray(0, at)));
        controller.enqueue(new Uint8Array(bytes.subarray(at)));
        controller.close();
      },
    });
    assert.deepEqual(await read(stream, LIMITS, { partBytes: { first: Math.max(1, at), max: 7, overlap: 5 } }), whole);
  }
}

// A quoted text of any length ends with its quote, also when it has line ends and reaches over many parts.
for (const length of [999_999, 1_000_001, 9_000_000]) {
  const part = 'one line, "" and\nanother\r\n';
  const long = part.repeat(length / part.length).padEnd(length, 'ü');
  const text = `id,text\n1,"${long}"\n2,"Rome, ""Italy"""\n3,Oslo\n`;
  const checkText = (table: TableFileData | string) => {
    assert.ok(typeof table !== 'string');
    assert.deepEqual([table.rowCount, table.longRows, table.shortRows, [...table.columns[0]!.values]], [3, 0, 0, [1, 2, 3]]);
    const { categories, values } = table.columns[1]!;
    assert.deepEqual([...values].map((code) => categories![code]!.length), [long.replaceAll('""', '"').length, 13, 4]);
  };
  const bytes = Buffer.from(text);
  checkText(await read(new Blob([bytes]), LIMITS));
  checkText(await read(cut(bytes, createRandom(length), 200_000), LIMITS, { workers: openReaders(createRandom(5)) }));
  const rows: string[][] = [];
  const reader = new CsvRows(',', (cells) => rows.push(cells));
  reader.push(text.slice(0, 700_000));
  reader.push(text.slice(700_000));
  reader.end();
  assert.deepEqual(rows.slice(1), [['1', long.replaceAll('""', '"')], ['2', 'Rome, "Italy"'], ['3', 'Oslo']]);
}
// A quote that nobody closes stays in its cell, whether there are other quotes far behind it or none.
for (const [count, last] of [[1_500, '1,"Rome, Italy"'], [17_500, '1,Rome']] as const) {
  const rows = Array.from({ length: count }, (_, row) => `${row},${'x'.repeat(1000)}`).join('\n');
  const table = await read(new Blob([`id,text\n7,"stray\n${rows}\n${last}\n`]), LIMITS);
  assert.ok(typeof table !== 'string');
  assert.deepEqual([table.rowCount, table.longRows, table.columns[1]!.categories], [count + 2, 0, ['"stray', last.includes('"') ? 'Rome, Italy' : 'Rome', 'x'.repeat(1000)]]);
}

// The first rows arrive before the end of the response.
{
  const rows = Array.from({ length: 60_000 }, (_, row) => `${row},${row % 7}\n`).join('');
  let finish = () => {};
  const isShown = new Promise<void>((resolve) => { finish = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode(`a,b\n${rows}`));
      await isShown;
      controller.enqueue(new TextEncoder().encode('60000,1\n'));
      controller.close();
    },
  });
  let early = 0;
  const table = await readTableFile(stream, LIMITS, undefined, {
    onRows({ rowCount }) {
      early ||= rowCount;
      finish();
    },
  });
  assert.ok(early > 1000 && early < 60_000);
  assert.equal(table.rowCount, 60_001);
}

// A worker gets a stream through a port, with its end and its errors.
{
  const bytes = Buffer.from('a,b\n1,2\n3,4\n');
  const { port, stop } = sendStream(cut(bytes, createRandom(3), 4));
  assert.deepEqual(await read(receiveStream(port), LIMITS), await read(new Blob([bytes]), LIMITS));
  stop();
  const broken = sendStream(new ReadableStream({ pull(controller) { controller.error(new Error('The connection is gone.')); } }));
  await assert.rejects(readTableFile(receiveStream(broken.port), LIMITS), /The connection is gone/u);
  broken.stop();
}

// An error of the stream reaches the caller.
await assert.rejects(readTableFile(new ReadableStream({
  pull(controller) { controller.error(new Error('The connection is gone.')); },
}), LIMITS), /The connection is gone/u);

// Parquet by column and group, from a file, a stream, and a server with and without parts of files.
{
  const random = createRandom(7);
  const { chance, int, pick } = random;
  const make = <T>(value: () => T) => Array.from({ length: 5000 }, () => (chance(0.1) ? null : value()));
  const bytes = writeParquet([
    { name: 'time', type: 'microseconds', values: make(() => BigInt(1_700_000_000_000 + int(1e9)) * 1000n + 1n) },
    { name: 'day', type: 'date', values: make(() => int(20_000)) },
    { name: 'speed', type: 'double', values: make(() => int(1000) / 10) },
    { name: 'id', type: 'int64', values: make(() => 9_007_199_254_740_000n + BigInt(int(2000))) },
    { name: 'zone', type: 'text', usesDictionary: true, values: make(() => pick(['Nord', 'Süd', ''])) },
    { name: 'text date', type: 'text', values: make(() => `${1 + int(12)}/${1 + int(12)}/2024`) },
    { name: 'free', type: 'text', values: make(() => String(random.random()).slice(2, 9) + pick(['x', 'y'])) },
  ], { groupRows: 700, pageRows: 300, usesSnappy: true });
  const whole = await read(new Blob([bytes]), LIMITS);
  assert.ok(typeof whole !== 'string');
  assert.deepEqual(whole.columns.map(({ kind, label }) => `${label}: ${kind}`),
    ['time: time', 'day: time', 'speed: number', 'id: number', 'zone: category', 'text date: time', 'Row number: number']);
  assert.deepEqual([whole.leftOut, whole.ambiguousDates, whole.rowCount], [['free'], ['text date'], 5000]);
  const previews: number[] = [];
  const options = () => ({ onRows: ({ rowCount }: TableFileData) => previews.push(rowCount), workers: openReaders(random) });
  assert.deepEqual(await read(new Blob([bytes]), LIMITS, options()), whole);
  assert.ok(previews.length > 0 && previews.every((rowCount) => rowCount % 700 === 0));
  assert.deepEqual(await read(cut(bytes, random, 9000), LIMITS, options()), whole);

  const requests: string[] = [];
  const server = createServer(({ headers: { range }, socket, url }, response) => {
    requests.push(range ?? 'all');
    if (url === '/refused' && range !== undefined) {
      socket.destroy();
      return;
    }
    const parts = /^bytes=(\d+)-(\d*)$/u.exec(range ?? '');
    if (url === '/missing') response.writeHead(404).end();
    else if (url === '/page') response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html>');
    else if (url === '/whole' || parts === null) response.writeHead(200, { 'content-length': bytes.length }).end(bytes);
    else {
      const [from, to] = [Number(parts[1]), parts[2] === '' ? bytes.length - 1 : Math.min(bytes.length - 1, Number(parts[2]))];
      response.writeHead(206, { 'content-length': to + 1 - from, 'content-range': `bytes ${from}-${to}/${bytes.length}` }).end(bytes.subarray(from, to + 1));
    }
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  try {
    assert.deepEqual(await read(new URL(`http://127.0.0.1:${port}/parts`), LIMITS, options()), whole);
    assert.ok(requests.length > 10);
    for (const path of ['whole', 'refused']) assert.deepEqual(await read(new URL(`http://127.0.0.1:${port}/${path}`), LIMITS, options()), whole);
    await assert.rejects(readTableFile(new URL(`http://127.0.0.1:${port}/missing`), LIMITS), /no file at this address/u);
    await assert.rejects(readTableFile(new URL(`http://127.0.0.1:${port}/page`), LIMITS), /not a CSV or Parquet file/u);
    await assert.rejects(readTableFile(new URL('http://127.0.0.1:1/'), LIMITS), /does not answer/u);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

// All rows come once, with the result.
{
  const previews: number[] = [];
  const options = { onRows: ({ rowCount }: TableFileData) => previews.push(rowCount) };
  const rows = Array.from({ length: 5000 }, (_, row) => row);
  await read(new Blob([writeParquet([{ name: 'id', type: 'int32', values: rows }], { groupRows: 5000 })]), LIMITS, options);
  await read(new Blob([`id,b\n${rows.map((row) => `${row},1\n`).join('')}`]), LIMITS, options);
  assert.deepEqual(previews, []);
}

// A damaged Parquet file with fewer values than rows must not show others in their place.
{
  const id = { name: 'id', type: 'int32', values: [1, 2, 3, 4] } as const;
  for (const [values, options] of [[[3, 4], {}], [[3, 4, 5], { groupRows: 2, pageRows: 1 }]] as const) {
    await assert.rejects(read(new Blob([writeParquet([id, { name: 'price', type: 'double', values }], options)]), LIMITS), /The column price is damaged/u);
  }
  await assert.rejects(read(new Blob([writeParquet([id, { name: 'zone', type: 'text', values: ['a', 'b'] }])]), LIMITS), /The column zone is damaged/u);
  // A row with a name that the dictionary does not have. Its codes are the last byte before the footer.
  const bytes = writeParquet([id, { name: 'zone', type: 'text', usesDictionary: true, values: ['aa', 'bb', 'cc', 'aa'] }]);
  const codes = bytes.length - 8 - new DataView(bytes.buffer).getUint32(bytes.length - 8, true) - 2;
  assert.equal(bytes[codes], 0b0010_0100);
  bytes[codes] = 0b0011_0100;
  await assert.rejects(read(new Blob([bytes]), LIMITS), /The column zone is damaged/u);
}

console.log('table parts tests passed');
