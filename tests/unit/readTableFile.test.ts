import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';

import {
  createLegend, createRowColors, formatTick, formatValue, roundDomain, roundIntegerDomain, suggestCharts, type TableColumn,
} from '../../apps/demo/src/data/explorerTable.ts';
import { CsvRows, readTableFile, TableFileError, type ReadLimits } from '../../apps/demo/src/data/readTableFile.ts';

const LIMITS: ReadLimits = { rows: 1_000_000, values: 10_000_000 };
const read = (text: BlobPart, limits = LIMITS) => readTableFile(new Blob([text]), limits);
const numbers = (column: TableColumn | undefined) => [...column!.values];
const names = (column: TableColumn | undefined) => [...column!.values].map((value) => column!.categories![value]);

// Rows arrive in any pieces, with quotes, escaped quotes, line breaks in cells and both line ends.
{
  const text = 'a,"b ""x"", c",d\r\n1,"two\nlines",\n\n"",5,"6"';
  const expected = [['a', 'b "x", c', 'd'], ['1', 'two\nlines', ''], ['', '5', '6']];
  for (let size = 1; size <= text.length; size += 1) {
    const rows: string[][] = [];
    const reader = new CsvRows(',', (cells) => rows.push(cells));
    for (let at = 0; at < text.length; at += size) reader.push(text.slice(at, at + size));
    reader.end();
    assert.deepEqual(rows, expected, `pieces of ${size}`);
  }
}

// Numbers, dates, categories, missing values and free text.
{
  const { columns, leftOut, rowCount, totalRows, unreadable } = await read([
    'price,when,city,empty,price',
    '1.5,2024-05-31 08:30,Rome,,1',
    'n/a,2024-06-01T00:00:00Z,,,2',
    '-3e2,2024-06-01T02:00:00+02:00,Oslo,,3',
  ].join('\n'));
  assert.deepEqual([rowCount, totalRows, unreadable], [3, 3, 0]);
  assert.deepEqual(leftOut, ['empty']);
  assert.deepEqual(columns.map(({ kind, label }) => [label, kind]), [
    ['price', 'number'], ['when', 'time'], ['city', 'category'], ['price (2)', 'number'], ['Row number', 'number'],
  ]);
  const [price, when, city] = columns;
  assert.deepEqual(numbers(price), [1.5, NaN, -300]);
  assert.equal(when!.origin, Date.UTC(2024, 4, 31, 8, 30));
  assert.deepEqual(numbers(when), [0, 15.5 * 3_600_000, 15.5 * 3_600_000]);
  assert.deepEqual(names(city), ['Rome', '(empty)', 'Oslo']);
  assert.equal(formatValue(when!, 0), '2024-05-31 08:30');
  assert.equal(formatValue(price!, NaN), 'missing');
}

// Excel in many countries writes semicolons, decimal commas and an older encoding.
{
  const text = 'Größe;Datum;Maß\n1.234,5;31.05.2024;1\n0,25;01.06.2024;2\n';
  const { columns } = await read(Uint8Array.from(text, (character) => character.charCodeAt(0)));
  assert.deepEqual(columns.slice(0, 3).map(({ label }) => label), ['Größe', 'Datum', 'Maß']);
  assert.deepEqual(numbers(columns[0]), [1234.5, 0.25]);
  assert.equal(columns[1]!.origin, Date.UTC(2024, 4, 31));
  // Decimal points in such a file stay decimal points.
  assert.deepEqual(numbers((await read('a;b\n0.125;1\n0.250;2')).columns[0]), [0.125, 0.25]);
}
assert.deepEqual(numbers((await read('a\tb\n"1,234.5"\t1\n"7"\t2')).columns[0]), [1234.5, 7]);
// Days above 12 tell day/month from month/day.
assert.equal((await read('d,v\n5/31/2024,1\n6/1/2024,2')).columns[0]!.origin, Date.UTC(2024, 4, 31));
assert.equal((await read('d,v\n31/5/2024,1\n1/6/2024,2')).columns[0]!.origin, Date.UTC(2024, 4, 31));

// Later rows decide, and a tie is told.
{
  const days = Array.from({ length: 31 }, (_, day) => day + 1);
  const sorted = [...days.slice(0, 12).flatMap((day) => Array.from({ length: 300 }, () => `${day}/1/2024`)), ...days.slice(12).map((day) => `${day}/1/2024`)];
  const { ambiguousDates, columns, unreadable } = await read(`d\n${sorted.join('\n')}`);
  assert.deepEqual([ambiguousDates, unreadable, columns[0]!.origin], [[], 0, Date.UTC(2024, 0, 1)]);
  assert.equal(formatValue(columns[0]!, columns[0]!.values[300]!), '2024-01-02 00:00');
  assert.deepEqual((await read('d,v\n1/2/2024,1\n3/4/2024,2')).ambiguousDates, ['d']);
}
// Times of day with AM and PM, and values that are no time.
{
  const { columns } = await read('t\n1/31/2024 12:05 AM\n1/31/2024 1:05:09 PM');
  assert.deepEqual([...columns[0]!.values].map((value) => formatValue(columns[0]!, value)), ['2024-01-31 00:05', '2024-01-31 13:05:09']);
  const rows = Array.from({ length: 98 }, () => '2024-01-31 10:00');
  const { unreadable } = await read(['t', ...rows, '2024-01-31 24:57', '2024-01-31T10:00:00+98:85'].join('\n'));
  assert.equal(unreadable, 2);
}

// Rows of other lengths never shift values into other columns.
{
  const { columns, longRows, rowCount, shortRows } = await read('a,b,c\n1,2,3\n4,5\n1,234,6,7\n7,8,9,\n10,11,12');
  assert.deepEqual([rowCount, longRows, shortRows], [4, 1, 1]);
  assert.deepEqual(columns.slice(0, 3).map(numbers), [[1, 4, 7, 10], [2, 5, 8, 11], [3, NaN, 9, 12]]);
  assert.deepEqual((await read('a,b,c\n1,2\n3,4\n5,6,7')).columns.slice(0, 3).map(numbers), [[1, 3, 5], [2, 4, 6], [NaN, NaN, 7]]);
}
// Titles, Excel's separator line, row names without a header, and a delimiter after every row.
{
  const labels = async (text: string) => {
    const { columns, skippedLines } = await read(text);
    return [skippedLines, ...columns.slice(0, -1).map(({ label }) => label)];
  };
  assert.deepEqual(await labels('Report of May\n\na;b\n1;2\n3;4\n5;6'), [1, 'a', 'b']);
  assert.deepEqual(await labels('sep=;\r\na;b\r\n1,5;2\r\n3,5;4'), [0, 'a', 'b']);
  assert.deepEqual(await labels('"a","b"\n"x",1,2\n"y",3,4\n"x",5,6'), [0, 'Column 1', 'a', 'b']);
  assert.deepEqual(await labels('a,b\n1,2,\n3,4,\n5,6,'), [0, 'a', 'b']);
  assert.deepEqual(await labels('PK,qty\n1,2\n2,3'), [0, 'PK', 'qty']);
  const german = (await read('1,5;2,5\n3,5;4,5')).columns;
  assert.deepEqual(german.slice(0, 2).map(numbers), [[1.5, 3.5], [2.5, 4.5]]);
}
// Text after a closing quote stays.
{
  const rows: string[][] = [];
  const reader = new CsvRows(',', (cells) => rows.push(cells));
  reader.push('1,"2"3,4\n"5" ,6\n');
  reader.end();
  assert.deepEqual(rows, [['1', '"2"3', '4'], ['5', '6']]);
}
// Answers such as "NA" are no gaps, and labels of the page differ from those of the file.
{
  const { columns } = await read(['c,n', 'NA,1', 'None,2', 'Other,3', ',4', '(empty),5', 'NA,6'].join('\n'));
  assert.deepEqual(names(columns[0]), ['NA', 'None', 'Other', '(empty) *', '(empty)', 'NA']);
}
// Details show the value of the file, also where single precision ends.
{
  const { columns, unreadable } = await read(['id,amount,time,share', '1234567,1234567.89,1700000001,0.123456789',
    '7654321,0.1,1700000002,0.1'].join('\n'));
  const shown = columns.slice(0, 4).map((column) => [...column.values].map((value) => formatValue(column, value)));
  assert.deepEqual(shown, [
    ['1,234,567', '7,654,321'], ['1,234,567.89', '0.1'], ['1,700,000,001', '1,700,000,002'], ['0.123456789', '0.1'],
  ]);
  assert.equal(unreadable, 0);
  // The plots draw with single precision.
  const time = columns[2]!;
  assert.equal(new Set(Float32Array.from(time.values)).size, 2);
  assert.ok(time.domain.min <= time.values[0]! && time.domain.max >= time.values[1]!);
  assert.equal(formatTick(time, 1_700_000_001 - time.origin!, time.domain), '1700000001');
  // Rounded ids would be other ids.
  assert.equal((await read(`id\n${'9'.repeat(19)}\n${'1\n'.repeat(40)}`)).unreadable, 1);
}

// Files without names, and with years as names.
assert.deepEqual((await read('5.1,3.5,setosa\n4.9,3.0,setosa')).columns.map(({ label }) => label),
  ['Column 1', 'Column 2', 'Column 3', 'Row number']);
assert.deepEqual((await read('country,2019,2020\nPeru,1,2\nChad,3,4')).columns.map(({ label }) => label),
  ['country', '2019', '2020', 'Row number']);

// Limits stop reading and say so. Values that do not fit are counted.
{
  const rows = Array.from({ length: 5000 }, (_, row) => (row === 4000 ? 'oops,1' : `${row},1`));
  const text = `a,b\n${rows.join('\n')}`;
  const all = await read(text);
  assert.deepEqual([all.rowCount, all.totalRows, all.unreadable], [5000, 5000, 1]);
  const some = await read(text, { rows: 5000, values: 200 });
  assert.deepEqual([some.rowCount, some.totalRows], [100, null]);
}

// Many different names: common ones stay, free text is left out.
{
  const mostlyTwo = Array.from({ length: 1000 }, (_, row) => (row % 10 === 0 ? `rare ${row}` : row % 2 === 0 ? 'left' : 'right'));
  const { columns, leftOut } = await read(['side,note', ...mostlyTwo.map((side, row) => `${side},note ${row}`)].join('\n'));
  assert.deepEqual(leftOut, ['note']);
  const { categories } = columns[0]!;
  assert.ok(categories!.includes('left') && categories!.includes('right'));
  assert.equal(categories!.at(-1), '(79 others)');
  assert.equal(categories!.length, 24);
}

await assert.rejects(read(''), TableFileError);
await assert.rejects(read('a,b\n'), TableFileError);
await assert.rejects(read('PK\x03\x04'), /Save the spreadsheet as CSV/u);
await assert.rejects(read(`note\n${Array.from({ length: 60 }, (_, row) => `text ${row}`).join('\n')}`), /no columns with numbers/u);

// Parquet with two groups of rows, missing values and a column that no plot can show.
{
  const file = await openAsBlob(new URL('./fixtures/table.parquet', import.meta.url));
  const { columns, leftOut, rowCount, totalRows } = await readTableFile(file, LIMITS);
  assert.deepEqual([rowCount, totalRows, leftOut], [4, 4, ['tags']]);
  const [id, price, when, city, paid] = columns;
  assert.deepEqual(numbers(id), [1, 2, 3, 4]);
  assert.deepEqual(numbers(price), [1.5, NaN, 3, 4.25]);
  assert.deepEqual([when!.kind, when!.origin], ['time', Date.UTC(2024, 4, 31, 8, 30)]);
  assert.deepEqual(names(city), ['Rome', 'Oslo', '(empty)', 'Rome']);
  assert.deepEqual(names(paid), ['true', 'false', 'true', 'true']);
  assert.deepEqual((await readTableFile(file, { rows: 2, values: 100 })).columns[0]!.values.length, 2);
}

// Axes end on round numbers with round steps between them.
for (const [min, max, from, to] of [[0.6, 39, 0, 40], [3, 97, 0, 100], [0, 23, 0, 24], [0, 1, 0, 1], [-7, 12, -10, 10], [5, 5, 4.5, 5.5]] as const) {
  const domain = roundDomain({ max, min });
  assert.ok(domain.min <= min && domain.max >= max, `${min} to ${max}`);
  if (min !== -7) assert.deepEqual([domain.min, domain.max], [from, to]);
}

// Large values stay inside.
{
  const [min, max] = [1_700_000_000_123, 1_700_000_000_999];
  const domain = roundDomain({ max, min });
  assert.ok(domain.min <= min && domain.max >= max);
}
// Axes for bars of whole numbers: hours of a day, years, percentages and many rows.
for (const [min, max, from, to, steps] of [
  [0, 23, 0, 24, 4], [1990, 2024, 1990, 2030, 4], [0, 100, 0, 120, 4], [1, 1_000_000, 0, 1_000_000, 5], [-20, 19, -20, 20, 4],
] as const) assert.deepEqual(roundIntegerDomain({ max, min }), { max: to, min: from, steps });

// Labels get as many digits as the visible range needs.
{
  const column = { domain: { max: 1, min: 0 }, key: 'a', kind: 'number', label: 'A', values: new Float32Array(1) } as const;
  assert.equal(formatTick(column, 0.25, { max: 1, min: 0 }), '0.25');
  assert.equal(formatTick(column, 1_250_000, { max: 5e6, min: 0 }), '1.25M');
  assert.equal(formatTick(column, 1_250_001, { max: 1_250_004, min: 1_250_000 }), '1250001');
  assert.equal(formatTick(column, 5e29, { max: 2e30, min: 0 }), '5e+29');
  assert.equal(formatValue(column, 2 ** 100), '1.267651e+30');
  const time = { ...column, kind: 'time', origin: Date.UTC(2024, 4, 31) } as const;
  assert.equal(formatTick(time, 86_400_000, { max: 8 * 86_400_000, min: 0 }), '2024-06-01');
  assert.equal(formatTick(time, 3_600_000, { max: 4 * 3_600_000, min: 0 }), '01:00');
}

// Suggestions use what a column holds, and a row counter only as a last resort.
{
  const table = await read(['id,when,kind,size,weight', ...Array.from({ length: 30 }, (_, row) =>
    `${row + 1},2024-01-${String(row + 1).padStart(2, '0')},${row % 2 === 0 ? 'a' : 'b'},${row * 3 % 7},${row / 2}`)].join('\n'));
  const label = (key: string | null) => table.columns.find((column) => column.key === key)?.label;
  const charts = suggestCharts({ ...table, name: 'test', rowsLabel: 'rows' });
  assert.deepEqual([label(charts.x), label(charts.y), label(charts.color)], ['when', 'size', 'kind']);
  assert.deepEqual(charts.histograms.map(label), ['weight', 'id', 'Row number']);
  assert.deepEqual(charts.axes.map(label), ['when', 'kind', 'size', 'weight', 'id', 'Row number']);
  const kind = table.columns[2]!;
  const colors = createRowColors(kind, 30);
  assert.notDeepEqual(colors.slice(0, 4), colors.slice(4, 8));
  assert.deepEqual(colors.slice(0, 4), colors.slice(8, 12));
  assert.deepEqual(createLegend(kind).map((item) => item.label), ['a', 'b']);
}

console.log('table file tests passed');
