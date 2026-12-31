import { createTexts } from '../createTexts.ts';

/** What every page shows, and the titles of the tabs. */
export const getCommonTexts = createTexts({
  'Page not found — m-charts': 'Seite nicht gefunden — m-charts',
  'm-charts — WebGPU & WebGL2 charts': 'm-charts — Diagramme mit WebGPU und WebGL2',
  'Lab (WebGPU & WebGL2) — m-charts': 'Lab (WebGPU und WebGL2) — m-charts',
  'Explorer (WebGPU & WebGL2) — m-charts': 'Explorer (WebGPU und WebGL2) — m-charts',
  'Histogram (WebGPU & WebGL2) — m-charts': 'Histogramm (WebGPU und WebGL2) — m-charts',
  'Line chart (WebGPU & WebGL2) — m-charts': 'Liniendiagramm (WebGPU und WebGL2) — m-charts',
  'Map (WebGPU & WebGL2) — m-charts': 'Karte (WebGPU und WebGL2) — m-charts',
  'Table — m-charts': 'Tabelle — m-charts',
  'Parallel coordinates (WebGPU & WebGL2) — m-charts': 'Parallele Koordinaten (WebGPU und WebGL2) — m-charts',
  'Scatter plot (WebGPU & WebGL2) — m-charts': 'Streudiagramm (WebGPU und WebGL2) — m-charts',

  'Histogram fixture — m-charts': 'Testseite Histogramm — m-charts',
  'Parallel coordinates fixture — m-charts': 'Testseite parallele Koordinaten — m-charts',
  'Scatter plot fixture — m-charts': 'Testseite Streudiagramm — m-charts',

  'Page not found': 'Seite nicht gefunden',
  'There is no page at this address.': 'Unter dieser Adresse gibt es keine Seite.',
  'Go to the overview': 'Zur Übersicht',

  'Language': 'Sprache',
  'Language: {$name}': 'Sprache: {$name}',
  'Theme': 'Darstellung',
  'Theme: {$name}': 'Darstellung: {$name}',
  'System': 'System',
  'Light': 'Hell',
  'Dark': 'Dunkel',

  'Overview': 'Übersicht',
  'Docs': 'Doku',
  'Site': 'Website',
  'Plot navigation': 'Navigation',
  'm-charts home': 'm-charts, zur Startseite',
  'm-charts on GitHub': 'm-charts auf GitHub',

  'Renderer': 'Renderer',
  'The table needs neither WebGPU nor WebGL2': 'Die Tabelle braucht weder WebGPU noch WebGL2',
  'starting': 'startet',
  'using {$name}': 'nutzt {$name}',
  'Auto, {$detail}': 'Auto, {$detail}',
  'Auto: {$detail}': 'Auto: {$detail}',
  'WebGPU is not available in this browser': 'WebGPU ist in diesem Browser nicht verfügbar',
  'Software rendering': 'Ohne Grafikkarte',
  'Software rendering, slower than with a GPU': 'Zeichnet ohne Grafikkarte, langsamer als mit',
  'This browser draws on the CPU. Charts are slower than with a GPU.':
    'Dieser Browser zeichnet mit dem Prozessor. Diagramme sind langsamer als mit einer Grafikkarte.',
  'This browser draws on the CPU ({$name}). Charts are slower than with a GPU.':
    'Dieser Browser zeichnet mit dem Prozessor ({$name}). Diagramme sind langsamer als mit einer Grafikkarte.',

  'Live numbers': 'Messwerte',
  'Rows': 'Zeilen',
  'Drawn with': 'Gezeichnet mit',
  'Cores': 'Kerne',
  '{$count :number}, shared memory': '{$count :number}, gemeinsamer Speicher',
  '1, no shared memory': '1, ohne gemeinsamen Speicher',
  'Last step': 'Letzter Schritt',
  'Page blocked': 'Seite blockiert',
  'Pictures/s': 'Bilder/s',
  'under {$count :number} ms': 'unter {$count :number} ms',

  'How to interact': 'So geht’s',
  'Advanced gestures': 'Alle Gesten',
});
export type CommonTexts = ReturnType<typeof getCommonTexts>;
