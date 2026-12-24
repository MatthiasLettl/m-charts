import type { LineColor, LinePlotSpec, LineViewport } from '@matthiaslettl/m-charts';
import type { LineTexts } from '../intl/texts/line.ts';
import { categoryDomain, type ChartColumns, type ExplorerTable, type TableColumn } from './explorerTable.ts';

export const FLEET_SIZE = 50;
const DAYS = 30;
const SPAN_MS = DAYS * 86_400_000;
const START_MS = Date.UTC(2026, 9, 1);
const RATED_KW = 3000;
/** Shares of the month. */
const NO_DATA = [0.36, 0.4] as const;
const STANDSTILL = [0.62, 0.7] as const;
/** Single readings that only a chart of all rows shows. */
const PEAKS = [0.12, 0.47, 0.83] as const;

export interface TurbineRequest {
  /** Measurements in total. */
  readonly rows: number;
  /** One turbine, or `FLEET_SIZE` in the same columns. */
  readonly turbines: number;
}

export interface TurbineRows {
  /** Turbine of each row, only for a fleet. */
  readonly series?: Uint8Array;
  readonly time: Float64Array;
  readonly y: Readonly<Record<'expected' | 'gearbox' | 'outside' | 'power' | 'wind', Float32Array>>;
}

/** What a turbine should yield at this wind speed. */
function expectPower(wind: number): number {
  if (wind < 3 || wind > 25) return 0;
  const share = Math.min(1, (wind - 3) / 9);
  return RATED_KW * share * share * (3 - 2 * share);
}

const within = (at: number, [from, to]: readonly [number, number]) => at >= from && at < to;

/** Made-up measurements of a month in order of time. The same request always gives the same rows. */
export function createTurbineGenerator({ rows, turbines }: TurbineRequest): (count: number) => TurbineRows | null {
  let seed = 20_251;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4_294_967_296;
  };
  // Close to a normal distribution, and much faster.
  const normal = () => (random() + random() + random() - 1.5) * 2;
  const steps = Math.ceil(rows / turbines);
  const stepMs = SPAN_MS / steps;
  const stepHours = stepMs / 3_600_000;
  // What is left after one step of something that changes within so many hours.
  const keep = (hours: number) => Math.exp(-stepHours / hours);
  const keepWeather = keep(20);
  const pushWeather = Math.sqrt(1 - keepWeather * keepWeather);
  const keepGust = keep(0.3);
  const pushGust = Math.sqrt(1 - keepGust * keepGust);
  // The heavy rotor evens out gusts, and the oil warms up slowly.
  const keepPower = keep(0.4);
  const keepHeat = keep(2);
  const peakSteps = new Set(PEAKS.map((share) => Math.floor(share * steps)));
  let weather = 0;
  const gusts = new Float64Array(turbines);
  const powers = new Float64Array(turbines);
  const heats = new Float64Array(turbines);
  const places = Float64Array.from({ length: turbines }, () => normal() * 0.7);
  let row = 0;

  return (count) => {
    const length = Math.min(count, rows - row);
    if (length <= 0) return null;
    const time = new Float64Array(length);
    const wind = new Float32Array(length);
    const power = new Float32Array(length);
    const expected = new Float32Array(length);
    const gearbox = new Float32Array(length);
    const outside = new Float32Array(length);
    const series = turbines > 1 ? new Uint8Array(length) : undefined;
    for (let index = 0; index < length; index += 1, row += 1) {
      const step = Math.floor(row / turbines);
      const turbine = row - step * turbines;
      if (turbine === 0) weather = weather * keepWeather + pushWeather * normal();
      const share = step / steps;
      const hour = (share * DAYS % 1) * 24;
      const daytime = Math.sin((hour - 8) / 12 * Math.PI);
      const gust = gusts[turbine]! = gusts[turbine]! * keepGust + pushGust * normal();
      const speed = Math.min(29, Math.max(0, 9 + weather * 3.6 + daytime * 0.8 + places[turbine]! + gust * 0.55));
      const target = powers[turbine]! = powers[turbine]! * keepPower + (1 - keepPower) * expectPower(speed);
      // The last three turbines of a fleet have something to find.
      const last = turbines === 1 ? 0 : turbines - turbine;
      const stands = turbines === 1 ? within(share, STANDSTILL) : last === 1 && share > 0.55 && share < 0.72;
      const yields = stands ? 0 : Math.max(0, target * (last === 2 ? 0.68 : 0.95) + normal() * 12);
      const heat = heats[turbine]! = heats[turbine]! * keepHeat + (1 - keepHeat) * yields / RATED_KW;
      const air = 11 - share * 7 + daytime * 3.5 - weather * 1.2;
      const wear = last === 3 ? Math.max(0, share - 0.4) * 60 : 0;
      time[index] = START_MS + step * stepMs;
      if (series !== undefined) series[index] = turbine;
      if (turbines === 1 && within(share, NO_DATA)) {
        // A row without values is a gap in the lines.
        wind[index] = power[index] = expected[index] = gearbox[index] = outside[index] = Number.NaN;
        continue;
      }
      wind[index] = speed;
      expected[index] = target;
      power[index] = yields;
      gearbox[index] = turbines === 1 && peakSteps.has(step) ? 118 + normal() * 4
        : 26 + air * 0.4 + heat * 38 + wear + normal() * 0.4;
      outside[index] = air + normal() * 0.15;
    }
    return { ...(series === undefined ? {} : { series }), time, y: { expected, gearbox, outside, power, wind } };
  };
}

const column = (key: string, label: string, unit?: string): TableColumn =>
  ({ decimals: 1, domain: { max: 1, min: 0 }, key, kind: 'number', label, unit, values: new Float32Array() });

/** How the page writes values and ticks. */
export const TURBINE_FORMATS: Readonly<Record<string, TableColumn>> = {
  expected: column('expected', 'Expected', 'kW'),
  gearbox: column('gearbox', 'Gearbox', '°C'),
  outside: column('outside', 'Outside', '°C'),
  power: column('power', 'Power', 'kW'),
  wind: column('wind', 'Wind speed', 'm/s'),
};
export const TIME_FORMAT: TableColumn = {
  domain: { max: START_MS + SPAN_MS, min: START_MS }, key: 'time', kind: 'time', label: 'Time (UTC)', values: new Float64Array(),
};

export const createTurbineViewport = (): LineViewport => ({
  x: { max: START_MS + SPAN_MS, min: START_MS },
  yByPlot: { power: { max: 4400, min: -400 }, temperature: { max: 160, min: -20 }, wind: { max: 30, min: 0 } },
});

const FLEET_NOTES = ['gearbox runs hot', 'low output', 'long standstill'] as const;

/** Lines whose names are in `hidden` are left out. The others keep their colors. */
export function createTurbineSpec(
  t: LineTexts, turbines: number, colors: readonly LineColor[], neutral: LineColor, hidden: ReadonlySet<string> = new Set(),
): LinePlotSpec {
  const xLabel = t('Time (UTC)');
  const lineColor = (index: number) => colors[index % colors.length]!;
  if (turbines > 1) {
    const first = turbines - FLEET_NOTES.length;
    return {
      plots: [
        { id: 'wind', label: t('Wind (m/s)'), yKey: 'wind' },
        { id: 'power', label: t('Power (kW)'), yKey: 'power' },
        { id: 'temperature', label: t('Gearbox (°C)'), yKey: 'gearbox' },
      ],
      // Many lines in one quiet color, so that the ones to look at stand out.
      series: Array.from({ length: turbines }, (_, index) => (index < first
        ? { color: neutral, label: t('Turbine {$number}', { number: String(index + 1) }), opacity: 0.3, width: 1 }
        : { color: lineColor([1, 0, 6][index - first]!), label: t('Turbine {$number}, {$note}', { note: t(FLEET_NOTES[index - first]!), number: String(index + 1) }), width: 1.75 })),
      xLabel,
    };
  }
  const plots = [
    { id: 'wind', label: t('Wind (m/s)'), lines: [{ color: lineColor(0), label: t('Wind speed'), yKey: 'wind' }] },
    {
      id: 'power', label: t('Power (kW)'),
      lines: [
        { color: lineColor(2), label: t('Power'), yKey: 'power' },
        { color: lineColor(6), dash: 'dashed' as const, label: t('Expected at this wind'), yKey: 'expected' },
      ],
    },
    {
      id: 'temperature', label: t('Temperature (°C)'),
      lines: [
        { color: lineColor(1), label: t('Gearbox'), yKey: 'gearbox' },
        { color: lineColor(3), label: t('Outside'), yKey: 'outside' },
      ],
    },
  ];
  return { plots: plots.map((plot) => ({ ...plot, lines: plot.lines.filter(({ yKey }) => !hidden.has(yKey)) })), xLabel };
}

export const TURBINE_CHARTS: ChartColumns = {
  axes: ['time', 'wind', 'power', 'gearbox', 'outside'],
  color: 'turbine',
  histograms: ['wind', 'power', 'gearbox'],
  x: 'time',
  y: 'power',
};

/** Three turbines for the explorer, one row for each at every moment. */
export function createTurbineTable(count: number): ExplorerTable {
  const names = ['Turbine A', 'Turbine B', 'Turbine C'];
  const rows = createTurbineGenerator({ rows: count, turbines: names.length })(count)
    ?? { series: new Uint8Array(), time: new Float64Array(), y: { gearbox: new Float32Array(), outside: new Float32Array(), power: new Float32Array(), wind: new Float32Array() } };
  const number = (key: 'gearbox' | 'outside' | 'power' | 'wind', min: number, max: number): TableColumn =>
    ({ ...TURBINE_FORMATS[key]!, domain: { max, min }, values: rows.y[key] });
  return {
    columns: [
      { ...TIME_FORMAT, domain: { max: SPAN_MS, min: 0 }, label: 'Time', origin: START_MS, values: rows.time.map((time) => time - START_MS) },
      number('wind', 0, 24),
      number('power', 0, 3000),
      number('gearbox', 0, 120),
      number('outside', -10, 30),
      { categories: names, domain: categoryDomain(names.length), key: 'turbine', kind: 'category', label: 'Turbine', values: rows.series! },
    ],
    name: 'Wind turbines', rowCount: count, rowsLabel: 'simulated readings',
  };
}
