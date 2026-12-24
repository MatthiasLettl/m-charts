import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';

import { createTexts } from '../../apps/demo/src/intl/createTexts.ts';
import { localizeNumber } from '../../apps/demo/src/intl/formats.ts';
import { parseLanguage, writeLanguage } from '../../apps/demo/src/intl/language.ts';
import { createThemeAwareTo } from '../../apps/demo/src/state/themeMode.ts';

// English is the default and stays out of the address.
assert.equal(parseLanguage(new URLSearchParams('')), 'en');
assert.equal(parseLanguage(new URLSearchParams('lang=fr')), 'en');
assert.equal(parseLanguage(new URLSearchParams('lang=de')), 'de');
assert.equal(writeLanguage(new URLSearchParams('points=1000'), 'de').toString(), 'points=1000&lang=de');
assert.equal(writeLanguage(new URLSearchParams('lang=de&points=1000'), 'en').toString(), 'points=1000');
assert.equal(createThemeAwareTo('/m-line', 'lang=de&mode=hover', 'system'), '/m-line?lang=de');

// Numbers that a chart formats in English.
for (const [english, german] of [
  ['1,250.5', '1.250,5'], ['1.25M', '1,25 Mio.'], ['60K', '60 Tsd.'], ['2.5 kW', '2,5 kW'], ['1.25x', '1,25x'],
  ['-0.500 to 3.500', '-0,500 bis 3,500'], ['5e+29', '5e+29'],
  ['0.2 normalized', '0,2 normiert'],
  ['2024-06-01 08:30', '2024-06-01 08:30'], ['2024-06-01 08:30 to 2024-06-02 09:15', '2024-06-01 08:30 bis 2024-06-02 09:15'], ['Zone 1.5', 'Zone 1.5'],
]) {
  assert.equal(localizeNumber(english!, 'de-DE'), german);
  assert.equal(localizeNumber(english!, 'en-US'), english);
}

const getTexts = createTexts({ 'Distance': 'Strecke', '{$count :number} rows': '{$count :number} Zeilen' });
assert.equal(getTexts('de')('{$count :number} rows', { count: 1234.5 }), '1.234,5 Zeilen');
assert.equal(getTexts('en')('{$count :number} rows', { count: 1234.5 }), '1,234.5 rows');
assert.deepEqual(['Distance', '# Distance (km)', 'Speed (km)', '1.5'].map(getTexts('de').known), ['Strecke', '# Strecke (km)', 'Speed (km)', '1,5']);
assert.equal(getTexts('de'), getTexts('de'));

// Every text of every page works in both languages. A broken one would show its key with a cross.
const folder = new URL('../../apps/demo/src/intl/texts/', import.meta.url);
for (const file of readdirSync(folder)) {
  const source = await import(new URL(file, folder).href) as Record<string, unknown>;
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'function') continue;
    const texts = value as unknown as ReturnType<typeof createTexts>;
    assert.ok(texts.english.length > 0, name);
    for (const key of texts.english) {
      const values = Object.fromEntries([
        ...[...key.matchAll(/\{\$(\w+)( :number)?/gu)].map(([, parameter, number]) => [parameter, number === undefined ? 'x' : 2]),
        ...[...key.matchAll(/\{#(\w+)\}/gu)].map(([, tag]) => [tag, (children: unknown) => children]),
      ]);
      for (const language of ['en', 'de'] as const) {
        const shown = String((texts(language) as unknown as (key: string, values: object) => unknown)(key, values));
        assert.ok(shown !== '' && !/[❌{}�]/u.test(shown), `${name}, ${language}: ${key} → ${shown}`);
      }
    }
  }
}
console.log('demo language tests passed');
