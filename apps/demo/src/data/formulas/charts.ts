import { SIGNAL_COUNTS, SIGNAL_RANGE } from '../benchmarkRows.ts';
import { MAX_FLIGHTS } from '../flights.ts';
import { MAX_ROWS_WITH_DRIVERS } from '../rideTable.ts';
import { getCompactTimeFormat } from '../windTurbines.ts';
import { CHANNELS, type Channel, type FormulaField, type Formulas } from './rules.ts';

export type FormulaChart = 'histogram' | 'line' | 'map' | 'parallel' | 'scatter' | 'table';

interface FormulaSetup {
  /** What a row of the chart can look like. */
  readonly channels: readonly Channel[];
  /** Tables with compact columns have other ones. */
  readonly getFields: (rows: number, isLarge: boolean) => readonly FormulaField[];
  /** Everything that the chart can do, for every row. */
  readonly preset: Formulas;
}

const field = (name: string, max: number, min = 0, key = name): FormulaField => ({ key, name, range: { max, min } });
/** The rows are in the order of their time, a quarter of a second apart. */
const getProcessFields = (rows: number, isLarge: boolean, { max, min }: { readonly max: number; readonly min: number }) => [
  field('signal', max, min, 'signalValue'),
  ...(isLarge ? [field('time', 65_535, 0, 'coarseTime'), field('look', 7)] : [field('time', Math.max(1, rows - 1), 0, 'sourceRow'), field('phase', 3)]),
];
/** Their large tables have the signal in counts. */
const getCountedFields = (rows: number, isLarge: boolean) => getProcessFields(rows, isLarge, isLarge ? SIGNAL_COUNTS : SIGNAL_RANGE);
const AREAS = ['color', 'opacity'] as const;
const PROCESS_COLUMNS = [{ id: 'column-1', name: 'heat', text: 'share(signal)' }, { id: 'column-2', name: 'pulse', text: 'wave(share(time) * 30 + a)' }];
const SLIDERS = { a: 0, b: 0.3, c: 0.5 };

export const FORMULA_CHARTS: Readonly<Record<FormulaChart, FormulaSetup>> = {
  histogram: {
    channels: AREAS,
    getFields: getCountedFields,
    preset: {
      channels: { color: 'wave(heat * (1 + 3 * b) + pulse / 4)', opacity: '1 - c * pulse' },
      columns: PROCESS_COLUMNS,
      filters: [{ id: 'filter-1', text: 'signal > 30 + 40 * wave(a)' }, { id: 'filter-2', text: 'pulse > 0.05' }],
      palette: 'dusk', sliders: SLIDERS,
    },
  },
  line: {
    channels: ['color', 'size', 'opacity'],
    getFields: (rows, isLarge) => [
      field('wind', 25), ...(isLarge ? [] : [field('power', 3000)]), field('gearbox', 120), ...(isLarge ? [] : [field('outside', 25)]),
      isLarge ? field('time', getCompactTimeFormat(rows).domain.max, 0, 'timeSteps') : field('time', Math.max(1, rows - 1), 0, 'sourceRow'),
    ],
    preset: {
      channels: { color: 'wave(heat * (1 + 2 * b) + pulse / 3)', opacity: '0.4 + 0.6 * pulse', size: '1 + 6 * c * pulse' },
      columns: [{ id: 'column-1', name: 'heat', text: 'share(gearbox)' }, { id: 'column-2', name: 'pulse', text: 'wave(share(time) * 30 + a)' }],
      filters: [{ id: 'filter-1', text: 'gearbox > 20' }, { id: 'filter-2', text: 'wind < 24 or gearbox > 60' }],
      palette: 'sea', sliders: SLIDERS,
    },
  },
  map: {
    channels: AREAS,
    getFields: (_rows, isLarge) => [
      field('altitude', 12_000), field('latitude', 90, -90), field('longitude', 180, -180), field('flight', MAX_FLIGHTS - 1, 0, 'series'),
      ...(isLarge ? [] : [field('speed', 950), field('heading', 360), field('hour', 24)]),
    ],
    preset: {
      channels: { color: 'wave(height * (1 + 2 * b) + pulse / 4)', opacity: '0.15 + 0.85 * c * pulse' },
      columns: [{ id: 'column-1', name: 'height', text: 'share(altitude)' }, { id: 'column-2', name: 'pulse', text: 'wave(flight / 7 + a)' }],
      filters: [{ id: 'filter-1', text: 'altitude > 500' }, { id: 'filter-2', text: 'wave(flight / 24 + a) > 0.05' }],
      palette: 'dusk', sliders: SLIDERS,
    },
  },
  parallel: {
    channels: AREAS,
    getFields: getCountedFields,
    preset: {
      channels: { color: 'wave(heat * (1 + 2 * b) + pulse / 3)', opacity: '0.2 + 0.8 * c * pulse' },
      columns: PROCESS_COLUMNS,
      filters: [{ id: 'filter-1', text: 'signal > 30 + 40 * wave(a)' }, { id: 'filter-2', text: 'pulse > 0.05' }],
      palette: 'dusk', sliders: SLIDERS,
    },
  },
  scatter: {
    channels: CHANNELS,
    getFields: (rows, isLarge) => getProcessFields(rows, isLarge, SIGNAL_RANGE),
    preset: {
      channels: {
        color: 'wave(heat * (1 + 3 * b) + pulse / 3)', opacity: '0.35 + 0.65 * pulse', rotation: '360 * heat', shape: '4 * wave(heat * 3)', size: '1 + 6 * c * pulse',
      },
      columns: PROCESS_COLUMNS,
      filters: [{ id: 'filter-1', text: 'signal > 30' }, { id: 'filter-2', text: 'pulse > 0.05 or signal > 80' }],
      palette: 'dusk', sliders: SLIDERS,
    },
  },
  table: {
    channels: AREAS,
    getFields: (rows, isLarge) => [
      field('distance', 40), field('fare', 120), ...(rows <= MAX_ROWS_WITH_DRIVERS ? [{ key: 'driver', name: 'driver' }] : []), { key: 'zone', name: 'zone' },
      ...(isLarge ? [] : [field('duration', 100), field('tip', 30), field('ride', rows, 1)]),
    ],
    preset: {
      channels: { color: 'wave(perKm / 6 + a)', opacity: '0.4 + 0.6 * price' },
      columns: [{ id: 'column-1', name: 'perKm', text: 'fare / distance' }, { id: 'column-2', name: 'price', text: 'share(fare)' }],
      filters: [{ id: 'filter-1', text: 'perKm > 10 * b' }, { id: 'filter-2', text: 'fare > 8 or distance > 5' }],
      palette: 'sea', sliders: SLIDERS,
    },
  },
};

export const NO_FORMULAS: Formulas = { channels: {}, columns: [], filters: [], palette: 'dusk', sliders: SLIDERS };
