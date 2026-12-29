import assert from 'node:assert/strict';

import { createColumnSource } from '../../packages/m-charts/src/m-table/core/columns.ts';
import { insertRows } from '../../packages/m-charts/src/m-table/core/insertRows.ts';
import { getOrderedNumbers, sortRows } from '../../packages/m-charts/src/m-table/core/sort.ts';
import { rankTexts } from '../../packages/m-charts/src/m-table/core/textRanks.ts';
import { runNow } from '../../packages/m-charts/src/m-table/core/work.ts';

let seed = 11;
const pick = (count: number) => {
  seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) % count;
};

/** Characters with something special in the order of a language, such as letters that count as two or two that count as one. */
const alphabets = {
  ar: 'ابتثab1', 'ar-u-co-compat': 'آأا', br: "c'hCHaA’1", cs: 'cčhCHaá 12', da: 'aåAÅøæz 3', de: 'ẞæaäsßAÄoöz 1', 'de-u-co-phonebk': 'aäeAÄoöuüß', en: 'abcABC 019-_.é😀', es: 'nñllchNÑ 1',
  bn: 'কগেো াৌ', ha: "y'aYkƙz -1", fr: 'œæOoeEaéè 1', 'fr-CA': 'eéèêcçôoE', hu: 'cszgydCSáö1', kl: "kKqQ'ĸa1", ja: 'あいアイカガキーゝゞヽ漢字ab1', ko: '가나다라각힣漢ab1é', lt: 'iyIYķkz1', ru: 'абвАБВёе 1',
  lo: 'ກຂໂແໃ,ວ', nl: 'iIjJĳĲĵñş 1',
  sv: 'aåäöéwvAÅ1', tr: 'iıİIgğ 1', zh: '中文字漢一丁七万丈三上下不与ab1Ä',
};

for (const [locale, alphabet] of [...Object.entries(alphabets), ['ar', 'أآ'], ['ar', 'اأآإٱبab1'], ['fa', 'اأآإabß'], ['en-US-posix', 'ſßsSæa'], ['zh', 'ŉʼnNrR']] as const) {
  const characters = [...alphabet];
  const { compare } = new Intl.Collator(locale, { numeric: true });
  for (const [count, length] of [[1, 3], [700, 3], [9000, 2], [9000, 7], [3000, 40]] as const) {
    const create = () => Array.from({ length: pick(length + 1) }, () => {
      // Some texts have a character that has no weight, or a number that is too long for one.
      const kind = pick(400);
      return kind === 0 ? '①' : kind === 1 ? '987654321'.repeat(8) : kind < 9 ? `00${pick(200)}` : characters[pick(characters.length)]!;
    }).join('');
    const texts = Array.from({ length: count }, () => pick(20) === 0 ? null : create());
    const ranks = runNow(rankTexts((row) => texts[row]!, count, locale))!;
    const rows = Array.from(texts.keys()).filter((row) => texts[row] !== null).sort((left, right) => compare(texts[left]!, texts[right]!));
    for (let index = 1; index < rows.length; index += 1) {
      const [left, right] = [rows[index - 1]!, rows[index]!];
      assert.equal(Math.sign(ranks[left]! - ranks[right]!), Math.sign(compare(texts[left]!, texts[right]!)), `${locale}: "${texts[left]}" and "${texts[right]}"`);
    }
    // Whole numbers below the number of texts.
    assert.ok(ranks.every((rank, row) => texts[row] === null ? Number.isNaN(rank) : Number.isInteger(rank) && rank >= 0 && rank < count));
  }
}

// Long texts can share their start.
{
  const start = 'x'.repeat(30_000);
  const texts = Array.from({ length: 501 }, (_, row) => row % 20 === 0 ? start + (500 - row) : `${row}`);
  const { compare } = new Intl.Collator('en', { numeric: true });
  const ranks = runNow(rankTexts((row) => texts[row]!, texts.length, 'en'))!;
  assert.deepEqual([...ranks.keys()].sort((left, right) => ranks[left]! - ranks[right]!), [...texts.keys()].sort((left, right) => compare(texts[left]!, texts[right]!)));
}

// A column with many different texts keeps their places. Equal texts keep the order of their rows, and missing ones come last.
{
  const count = 60_000;
  const { compare } = new Intl.Collator('de', { numeric: true });
  const values = Array.from({ length: count }, (_, row) => row % 17 === 0 ? null : `${['Öl', 'Straße', 'strasse', 'Zug'][pick(4)]!} ${pick(30_000)}`);
  const numbers = Float32Array.from({ length: count }, () => pick(3));
  const expected = (isDescending: boolean, length = count) => Uint32Array.from({ length }, (_, row) => row).sort((left, right) => {
    const [a, b] = [values[left]!, values[right]!];
    return a === null || b === null ? Number(a === null) - Number(b === null) || left - right : (isDescending ? -1 : 1) * compare(a, b) || left - right;
  });
  const source = createColumnSource(values, count, undefined, 'categorical');
  assert.equal(getOrderedNumbers(source, 'de'), null);
  for (const isDescending of [false, true]) assert.deepEqual(runNow(sortRows([{ isDescending, source }], count, 'de')), expected(isDescending));
  const known = getOrderedNumbers(source, 'de')!.values;
  runNow(sortRows([{ isDescending: false, source }], count, 'de'));
  assert.equal(getOrderedNumbers(source, 'de')!.values, known, 'The texts are compared once');
  assert.equal(getOrderedNumbers(source, 'sv'), null, 'Another language has another order');

  const byText = expected(false);
  const both = runNow(sortRows([{ isDescending: true, source: createColumnSource(numbers, count) }, { isDescending: false, source }], count, 'de'))!;
  assert.deepEqual(both, byText.slice().sort((left, right) => numbers[right]! - numbers[left]!));

  // Rows of a stream find their place among the known ones.
  const first = count - 500;
  const start = runNow(sortRows([{ isDescending: false, source: createColumnSource(values, first, undefined, 'categorical') }], first, 'de'));
  assert.deepEqual(start, expected(false, first));
  assert.deepEqual(runNow(insertRows([{ isDescending: false, source }], start, first, count, 'de')), byText);
}

console.log('Text order tests passed');
