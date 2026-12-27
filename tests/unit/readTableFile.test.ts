import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';

import {
  createLegend, findPlaces, formatTick, formatValue, roundDomain, roundIntegerDomain, sampleRows, suggestCharts, type TableColumn,
} from '../../apps/demo/src/data/explorerTable.ts';
import { createRowColors } from '../../apps/demo/src/data/rowColors.ts';
import { getExplorerTexts } from '../../apps/demo/src/intl/texts/explorer.ts';
import { fitBarNames } from '../../apps/demo/src/routes/explorer/barNames.ts';
import { translateFile, translateLabel } from '../../apps/demo/src/routes/explorer/translateTable.ts';
import { CsvRows, readTableFile, TableFileError, type ReadLimits } from '../../apps/demo/src/data/readTableFile.ts';

const EN = 'en-US';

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
  assert.equal(formatValue(when!, 0, EN), '2024-05-31 08:30');
  assert.equal(formatValue(price!, NaN, EN), null);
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
  assert.equal(formatValue(columns[0]!, columns[0]!.values[300]!, EN), '2024-01-02 00:00');
  assert.deepEqual((await read('d,v\n1/2/2024,1\n3/4/2024,2')).ambiguousDates, ['d']);
}
// Times of day with AM and PM, and values that are no time.
{
  const { columns } = await read('t\n1/31/2024 12:05 AM\n1/31/2024 1:05:09 PM');
  assert.deepEqual([...columns[0]!.values].map((value) => formatValue(columns[0]!, value, EN)), ['2024-01-31 00:05', '2024-01-31 13:05:09']);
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
// Titles that fill up their line with empty cells, empty rows, and names that count from 0.
{
  const table = async (text: string) => {
    const { columns, longRows, rowCount, skippedLines, unnamedFirst } = await read(text);
    return { labels: columns.slice(0, -1).map(({ label }) => label), longRows, rowCount, skippedLines, unnamedFirst };
  };
  const plain = { longRows: 0, skippedLines: 0, unnamedFirst: false };
  assert.deepEqual(await table('Report 2024,,\n,,\nCity,Amount,Qty\nRome,1,2\nOslo,3,4\nRome,5,6\n,,'),
    { ...plain, labels: ['City', 'Amount', 'Qty'], rowCount: 3, skippedLines: 1 });
  assert.deepEqual(await table(',0,1\n0,5,6\n1,7,8'), { ...plain, labels: ['Column 1', '0', '1'], rowCount: 2 });
  assert.deepEqual(await table('a,b\nx,1,2\ny,3,4\nx,5,6'), { ...plain, labels: ['Column 1', 'a', 'b'], rowCount: 3, unnamedFirst: true });
  // Thousands without quotes, not names of rows.
  assert.deepEqual(await table('price,qty\n1,234,5\n2,345,6\n42,7'), { ...plain, labels: ['price', 'qty'], longRows: 2, rowCount: 1 });
  await assert.rejects(read('price,qty\n1,234,5\n2,345,6'), /more cells than its header/u);
  // Decimal commas split the rows as well as the semicolons do.
  const short = Array.from({ length: 30 }, (_, row) => `City ${row % 2};0,${row}${row === 0 || row === 7 ? '' : `;${row}`}`);
  assert.deepEqual((await table(`Stadt;Quote;Menge\n${short.join('\n')}`)).labels, ['Stadt', 'Quote', 'Menge']);
  assert.deepEqual((await table('Umsatz, Mai\nStadt;Quote\nUlm;1,5\nBonn;2,5\nUlm;3,5')).labels, ['Stadt', 'Quote']);
  assert.deepEqual((await table(`City;Amount;Count\nUlm;1,5\nLeipzig;2,5\n${'Berlin;3,5;12\n'.repeat(12)}`)).labels, ['City', 'Amount', 'Count']);
  assert.deepEqual((await table('Station Berlin, Mitte\nJanuar, Februar\nTag;Temperatur\n1.1.2024;0,5\n2.1.2024;1,5\n3.1.2024;2,5')).labels,
    ['Tag', 'Temperatur']);
  // A delimiter after every row but the header names no rows, and the index of a table has no name.
  assert.deepEqual(await table('city,qty\nRome,1,\nOslo,2,\nParis,3,'), { ...plain, labels: ['city', 'qty'], rowCount: 3 });
  assert.deepEqual(await table(',amount\n0,5\n1,7'), { ...plain, labels: ['Column 1', 'amount'], rowCount: 2 });
  assert.deepEqual(await table(',0\n0,5\n1,7'), { ...plain, labels: ['Column 1', '0'], rowCount: 2 });
  assert.deepEqual((await table('id,place\n5,1.2;3.4\n6,1.3;3.5')).labels, ['id', 'place']);
}
// Marks with two meanings follow the rest of the file. Without a hint the page tells how it read them.
{
  const amounts = async (text: string) => {
    const { ambiguousNumbers, columns } = await read(text);
    return [numbers(columns[1]).map((value) => value + (columns[1]!.origin ?? 0)), ambiguousNumbers] as const;
  };
  assert.deepEqual(await amounts('a;n;q\nx;1.500;0,5\ny;987;1,5'), [[1500, 987], []]);
  assert.deepEqual(await amounts('a;n;q\nx;1.500;0.5\ny;2.250;1.5'), [[1.5, 2.25], []]);
  assert.deepEqual(await amounts('a;n\nx;1.500\ny;2.250'), [[1.5, 2.25], [{ label: 'n', text: '1.500', value: 1.5 }]]);
  assert.deepEqual(await amounts('a;n\nx;1,500\ny;2,250'), [[1.5, 2.25], [{ label: 'n', text: '1,500', value: 1.5 }]]);
  assert.deepEqual(await amounts('a,n\nx,1.500\ny,2.250'), [[1.5, 2.25], []]);
  assert.deepEqual(await amounts('a,n\nx,"1,500"\ny,"2,250"'), [[1500, 2250], [{ label: 'n', text: '1,500', value: 1500 }]]);
  assert.deepEqual(await amounts('a,n\nx,"0,125"\ny,"0,250"'), [[0.125, 0.25], []]);
  // The rest of the column decides, also after many values that fit both.
  const late = [...Array.from({ length: 3000 }, () => 'x;1.500'), 'y;1.234,5'];
  assert.equal((await amounts(`a;n\n${late.join('\n')}`))[0].at(-1), 1234.5);
  const days = ['5/31/2024', ...Array.from({ length: 1999 }, () => '1/2/2024'), ...Array.from({ length: 100 }, () => '31/5/2024')];
  const { ambiguousDates, unreadable } = await read(`d\n${days.join('\n')}`);
  assert.deepEqual([ambiguousDates, unreadable], [[], 1]);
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
// The page only translates the names that it made up.
{
  const german = getExplorerTexts('de');
  const shown = async (text: string) => {
    const table = { ...await read(text), name: 'test', rowsLabel: 'rows' };
    return translateFile(table, german).columns.map(({ categories, label }) => [label, ...categories ?? []]);
  };
  assert.deepEqual(await shown('zone,,Column 9\nA,1,2\n,1,2\nB,3,4'), [['zone', 'A', 'B', '(leer)'], ['Spalte 2'], ['Column 9'], ['Zeilennummer']]);
  assert.deepEqual((await shown('zone,b\n(leer),1\n,1\n(empty),3'))[0], ['zone', '(empty)', '(leer)', '(leer) *']);
  assert.deepEqual((await shown('zone,b\n(empty),1\n(3 others),1\nA,3'))[0], ['zone', '(3 others)', '(empty)', 'A']);
  const many = Array.from({ length: 300 }, (_, row) => `${row % 3 === 0 && row < 90 ? `rare ${row}` : row % 2 === 0 ? 'A' : 'B'},1`);
  assert.deepEqual((await shown(`zone,b\n${many.join('\n')}`))[0]!.slice(-1), ['(9 weitere)']);
  const { leftOut, unnamed } = await read(`a,\n${Array.from({ length: 300 }, (_, row) => `${row},text ${row}`).join('\n')}`);
  assert.deepEqual(leftOut.map((label) => translateLabel(label, { unnamed }, german)), ['Spalte 2']);
}
// Details show the value of the file, also where single precision ends.
{
  const { columns, unreadable } = await read(['id,amount,time,share', '1234567,1234567.89,1700000001,0.123456789',
    '7654321,0.1,1700000002,0.1'].join('\n'));
  const shown = columns.slice(0, 4).map((column) => [...column.values].map((value) => formatValue(column, value, EN)));
  assert.deepEqual(shown, [
    ['1,234,567', '7,654,321'], ['1,234,567.89', '0.1'], ['1,700,000,001', '1,700,000,002'], ['0.123456789', '0.1'],
  ]);
  assert.equal(unreadable, 0);
  // The plots draw with single precision.
  const time = columns[2]!;
  assert.equal(new Set(Float32Array.from(time.values)).size, 2);
  assert.ok(time.domain.min <= time.values[0]! && time.domain.max >= time.values[1]!);
  assert.equal(formatTick(time, 1_700_000_001 - time.origin!, time.domain, EN), '1700000001');
  // Rounded ids would be other ids.
  assert.equal((await read(`id\n${'9'.repeat(19)}\n${'1\n'.repeat(40)}`)).unreadable, 1);
}

// Axes hold what the plots draw, and numbers that no plot can draw are told.
{
  for (const text of ['0.1\n0.2\n0.3', '1700000000.1\n1700000000.2\n1700000000.3', '0.1234567891\n0.7']) {
    const { domain, values } = (await read(`v\n${text}`)).columns[0]!;
    for (const value of Float32Array.from(values)) assert.ok(value >= domain.min && value <= domain.max, text);
  }
  const { columns, unreadable } = await read(`v,big,d\n0,9007199254740993.0,0001-01-01\n1.7e308,1,2024-01-01\n${'2,3,2024-01-02\n'.repeat(60)}`);
  assert.equal(unreadable, 3);
  assert.deepEqual(columns[0]!.domain, { max: 2, min: 0 });
  const cents = (await read('v\n1234567890123.01\n1234567890123.00')).columns[0]!;
  assert.deepEqual([...cents.values].map((value) => formatValue(cents, value, EN)), ['1,234,567,890,123.01', '1,234,567,890,123']);
  const signed = (await read('v\n-30000000000000.01\n30000000000000.01')).columns[0]!;
  assert.equal(formatValue(signed, signed.values[1]!, EN), '30,000,000,000,000.01');
  const large = (await read('v\n30000000000000.01\n30000000000000.00')).columns[0]!;
  assert.deepEqual([...large.values].map((value) => formatValue(large, value, EN)), ['30,000,000,000,000.01', '30,000,000,000,000']);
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
  assert.equal(formatTick(column, 0.25, { max: 1, min: 0 }, EN), '0.25');
  assert.equal(formatTick(column, 1_250_000, { max: 5e6, min: 0 }, EN), '1.25M');
  assert.equal(formatTick(column, 1_250_001, { max: 1_250_004, min: 1_250_000 }, EN), '1250001');
  assert.equal(formatTick(column, 5e29, { max: 2e30, min: 0 }, EN), '5e+29');
  assert.equal(formatValue(column, 2 ** 100, EN), '1.267651e+30');
  const time = { ...column, kind: 'time', origin: Date.UTC(2024, 4, 31) } as const;
  assert.equal(formatTick(time, 86_400_000, { max: 8 * 86_400_000, min: 0 }, EN), '2024-06-01');
  assert.equal(formatTick(time, 1.75 * 86_400_000, { max: 7 * 86_400_000, min: 0 }, EN), '06-01 18:00');
  // Every tick of an axis has the same form.
  assert.equal(formatTick(time, 0, { max: 7 * 86_400_000, min: 0 }, EN), '05-31 00:00');
  assert.equal(formatTick(time, 86_400_000, { max: 4 * 86_400_000, min: 0 }, EN), '2024-06-01');
  assert.equal(formatTick(time, 75_000, { max: 300_000, min: 0 }, EN), '00:01:15');
  assert.notEqual(formatTick(time, 1e16, { max: 2e16, min: 0 }, EN), '');
  assert.equal(formatTick(time, 3_600_000, { max: 4 * 3_600_000, min: 0 }, EN), '01:00');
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
  const colors = createRowColors(kind);
  assert.notDeepEqual(colors.slice(0, 4), colors.slice(4, 8));
  assert.deepEqual(colors.slice(0, 4), colors.slice(8, 12));
  assert.deepEqual(createLegend(kind, EN, String).map((item) => item.label), ['a', 'b']);
}

// Places need the names and the range of degrees, and both halves of the same pair.
{
  const places = async (header: string, row: string) => {
    const { columns } = await read([header, row, row].join('\n'));
    const found = findPlaces(columns);
    const label = (key: string) => columns.find((column) => column.key === key)!.label;
    return found && [label(found.x), label(found.y)];
  };
  assert.deepEqual(await places('id,lat,lon', '1,47.4,8.5'), ['lon', 'lat']);
  assert.deepEqual(await places('Breitengrad;Längengrad', '47,4;8,5'), ['Längengrad', 'Breitengrad']);
  assert.deepEqual(await places('pickup_lat,pickupLng,size', '47.4,8.5,3'), ['pickupLng', 'pickup_lat']);
  assert.deepEqual(await places('start_lon,end_lon,end_lat', '1.5,2.5,3.5'), ['end_lon', 'end_lat']);
  // Meters of a national grid, half a pair, and words that only contain the names.
  assert.equal(await places('lat,lon', '1247000.5,2683000.5'), null);
  assert.equal(await places('lat,size', '47.4,8.5'), null);
  assert.equal(await places('flat,long_jump', '47.4,8.5'), null);
  const { columns } = await read('size,lat,lon\n1.5,47.4,8.5\n2.5,47.5,8.6');
  const charts = suggestCharts({ columns, name: 'test', rowCount: 2, rowsLabel: 'rows' });
  assert.deepEqual([charts.x, charts.y], [columns[2]!.key, columns[1]!.key]);
}

// Names below bars never overlap, stay apart from each other and end before the panel does.
{
  const measure = (text: string) => [...text].reduce((sum, letter) => sum + (letter > '\u2e80' ? 11 : 6), 0);
  const fit = (names: readonly string[], barWidth: number, canCut = true) =>
    fitBarNames(names, { barWidth, canCut, end: names.length * barWidth + 6, measure, start: 0 });
  assert.deepEqual(fit(['Rome', 'Oslo'], 60), ['Rome', 'Oslo']);
  assert.deepEqual(fit(['International Airport', 'Rome'], 200), ['International Airport', 'Rome']);
  assert.deepEqual(fit(['2012', '2013', '2014', '2015'], 20, false), ['2012', '', '2014', '']);
  assert.deepEqual(fit(Array.from({ length: 9 }, (_, index) => `Region${index}`), 26).at(-1), 'Reg…n8');
  // Pages of text take no longer than a few letters.
  let measured = 0;
  fitBarNames(['a', 'b'].map((letter) => letter.repeat(100_000)), {
    barWidth: 80, canCut: true, end: 166, measure: (text) => { measured += text.length; return text.length * 6; }, start: 0,
  });
  assert.ok(measured < 50_000);
  const regions = Array.from({ length: 13 }, (_, index) => `Region${index}`);
  const districts = ['千代田区丸の内一丁目', '中央区日本橋二丁目', '港区六本木三丁目', '新宿区西新宿二丁目', '文京区本郷七丁目', '台東区上野公園前'];
  for (const names of [regions, districts, ['Self-employed worker', 'Student', 'Retired', 'Employed full time', 'Self-employed'],
    ['United Arab Emirates', 'United Kingdom', 'United States', 'Uganda', 'Ukraine', 'Uruguay'],
    ['Class A Airspace', 'Class B Airspace', 'Class C Airspace', 'Class D Airspace']]) {
    for (const barWidth of [15, 24, 40, 60, 90]) {
      const labels = fit(names, barWidth);
      const shown = labels.flatMap((label, index) => (label === '' ? [] : [{ center: (index + 0.5) * barWidth, half: measure(label) / 2, label }]));
      assert.ok(shown.length > 0);
      assert.equal(new Set(shown.map(({ label }) => label)).size, shown.length, `${barWidth} ${labels.join()}`);
      shown.forEach(({ center, half }, index) => {
        const next = shown[index + 1];
        assert.ok(next === undefined ? center + half <= names.length * barWidth + 6 : center + half < next.center - next.half, `${barWidth} ${labels.join()}`);
      });
    }
  }
}

// A sample of a large table keeps the axes of all rows, and says how many rows each of its own stands for.
{
  const values = Float32Array.from({ length: 7_000_000 }, (_, row) => (row % 6 === 0 ? NaN : row));
  const extent = { max: 6_999_999, min: 1 };
  const table = {
    columns: [{ domain: { max: 8e6, min: 0 }, extent, integer: true, key: 'a', kind: 'number', label: 'A', missing: 1_166_667, values }],
    name: 'test', rowCount: values.length, rowsLabel: 'rows',
  } as const;
  const sample = sampleRows(table)!;
  assert.deepEqual([sample.step, sample.rowCount, sample.columns[0]!.missing], [3, 2_333_334, 1_166_667]);
  assert.deepEqual([...sample.columns[0]!.values.slice(0, 3)], [NaN, 3, NaN]);
  assert.deepEqual([sample.columns[0]!.domain, sample.columns[0]!.extent], [table.columns[0].domain, extent]);
  assert.equal(sampleRows({ ...table, rowCount: 5_000_000 }), null);
}

console.log('table file tests passed');
