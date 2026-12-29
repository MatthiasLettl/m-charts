import type { LineColor, LinePlotSpec, LineViewport } from '@matthiaslettl/m-charts';
import type { LineTexts } from '../intl/texts/line.ts';
import { categoryDomain, type TableColumn } from './explorerTable.ts';
import { CHUNK_ROWS, type COLUMN_TYPES, type ColumnType, createNormal, createRandomFrom, type RowMaker, sine, splitRows } from './rowMaker.ts';
import type { SampleTable } from './sampleTables.ts';

export const FLEET_SIZE = 50;
const DAYS = 30;
const SPAN_MS = DAYS * 86_400_000;
const START_MS = Date.UTC(2026, 9, 1);
const RATED_KW = 3000;
/** Shares of the month. */
const NO_DATA = [0.36, 0.4] as const;
const STANDSTILL = [0.62, 0.7] as const;
const COARSE_STEP_MS = SPAN_MS / 65_535;
/** Browsers allow about 2 GB for one shared array, so more rows have two bytes for the time. */
export const hasCoarseTime = (rows: number) => rows * 4 >= 2 ** 31;
/** Single readings that only a chart of all rows shows. */
const PEAKS = [0.12, 0.47, 0.83] as const;

/** One step of the columns with two bytes per row. */
export const TURBINE_STEPS = { gearbox: 0.005, power: 0.1, wind: 0.001 } as const;
const TURBINE_COLUMN_TYPES = {
  /** Since the first row, in steps of `COARSE_STEP_MS`. */
  coarseTime: 'u16',
  expected: 'f32',
  gearbox: 'f32',
  gearboxSteps: 'u16',
  outside: 'f32',
  power: 'f32',
  powerSteps: 'u16',
  /** Turbine of each row. */
  series: 'u8',
  time: 'f64',
  /** Milliseconds since the first row, which take half the memory. */
  timeSteps: 'u32',
  wind: 'f32',
  windSteps: 'u16',
} as const satisfies Record<string, ColumnType>;
type TurbineColumn = keyof typeof TURBINE_COLUMN_TYPES;

export interface TurbineRequest {
  readonly columns: readonly TurbineColumn[];
  /** Measurements in total. */
  readonly rows: number;
  /** One turbine, or `FLEET_SIZE` in the same columns. */
  readonly turbines: number;
}
export type TurbineRows = { readonly [Key in TurbineColumn]?: InstanceType<(typeof COLUMN_TYPES)[(typeof TURBINE_COLUMN_TYPES)[Key]]> };

/** What a turbine should yield at this wind speed. */
function expectPower(wind: number): number {
  if (wind < 3 || wind > 25) return 0;
  const share = Math.min(1, (wind - 3) / 9);
  return RATED_KW * share * share * (3 - 2 * share);
}

const within = (at: number, [from, to]: readonly [number, number]) => at >= from && at < to;

const SEED = 20_251;
/** The weather and the turbines change from one of these moments to the next. Rows between two of them lie on a line. */
const MOMENTS = DAYS * 24 * 10;
const MOMENT_HOURS = 0.1;
/** What is left after one moment of something that changes within so many hours. */
const keep = (hours: number) => 1 / (1 + MOMENT_HOURS / hours);
/** How far single readings lie from that line. */
const NOISE = { expected: 0, gearbox: 0.4, outside: 0.15, power: 12, wind: 0.12 } as const;
const MEASUREMENTS = ['expected', 'gearbox', 'outside', 'power', 'wind'] as const;

/** The measurements at each moment, for all turbines one after the other. */
function createMonth(turbines: number): Readonly<Record<(typeof MEASUREMENTS)[number], Float32Array>> {
  const normal = createNormal(createRandomFrom(SEED, 0));
  const createTable = () => new Float32Array((MOMENTS + 1) * turbines);
  const month = { expected: createTable(), gearbox: createTable(), outside: createTable(), power: createTable(), wind: createTable() };
  const [keepWeather, keepGust] = [keep(20), keep(0.3)];
  // The heavy rotor evens out gusts, and the oil warms up slowly.
  const [keepPower, keepHeat] = [keep(0.4), keep(2)];
  const pushWeather = Math.sqrt(1 - keepWeather * keepWeather);
  const pushGust = Math.sqrt(1 - keepGust * keepGust);
  const places = Float64Array.from({ length: turbines }, () => normal() * 0.7);
  const gusts = new Float64Array(turbines);
  const targets = new Float64Array(turbines);
  const heats = new Float64Array(turbines);
  let weather = 0;
  for (let moment = 0, index = 0; moment <= MOMENTS; moment += 1) {
    weather = weather * keepWeather + pushWeather * normal();
    const share = moment / MOMENTS;
    const daytime = sine((share * DAYS * 24 - 8) / 12 * Math.PI);
    const air = 11 - share * 7 + daytime * 3.5 - weather * 1.2;
    for (let turbine = 0; turbine < turbines; turbine += 1, index += 1) {
      gusts[turbine] = gusts[turbine]! * keepGust + pushGust * normal();
      const wind = Math.min(29, Math.max(0, 9 + weather * 3.6 + daytime * 0.8 + places[turbine]! + gusts[turbine]! * 0.55));
      const target = targets[turbine] = targets[turbine]! * keepPower + (1 - keepPower) * expectPower(wind);
      // The last three turbines of a fleet have something to find.
      const last = turbines === 1 ? 0 : turbines - turbine;
      const stands = turbines === 1 ? within(share, STANDSTILL) : last === 1 && share > 0.55 && share < 0.72;
      const power = stands ? 0 : target * (last === 2 ? 0.68 : 0.95);
      const heat = heats[turbine] = heats[turbine]! * keepHeat + (1 - keepHeat) * power / RATED_KW;
      month.wind[index] = wind;
      month.expected[index] = target;
      month.power[index] = power;
      month.outside[index] = air;
      month.gearbox[index] = 26 + air * 0.4 + heat * 38 + (last === 3 ? Math.max(0, share - 0.4) * 60 : 0);
    }
  }
  return month;
}

/** Made-up measurements of a month in order of time. */
export const turbineRowMaker: RowMaker<TurbineRequest, TurbineRows> = {
  countRows: ({ rows }) => rows,
  getColumns: ({ columns }) => Object.fromEntries(columns.map((key) => [key, TURBINE_COLUMN_TYPES[key]])),
  kind: 'turbines',
  start({ rows, turbines }) {
    const starts = splitRows(rows);
    const month = createMonth(turbines);
    const steps = Math.ceil(rows / turbines);
    const stepMs = SPAN_MS / steps;
    const normal = createNormal(createRandomFrom(SEED, 10_000_000));
    const noise = Float32Array.from({ length: 256 }, normal);
    // For each row its place in the tables of the month, how far it is from there to the next moment, and random bits.
    const places = new Uint32Array(CHUNK_ROWS);
    const parts = new Float32Array(CHUNK_ROWS);
    const bits = new Uint32Array(CHUNK_ROWS);
    const exact = new Float32Array(CHUNK_ROWS);

    /** `shift` picks the byte of the random bits, so that the measurements do not go up and down together. */
    const measure = (target: Float32Array, table: Float32Array, reach: number, shift: number) => {
      for (let index = 0; index < target.length; index += 1) {
        const place = places[index]!;
        const value = table[place]! + (table[place + turbines]! - table[place]!) * parts[index]!;
        // Small values get less of it, so that nothing falls below zero.
        target[index] = value + noise[bits[index]! >>> shift & 255]! * (value < reach * 3 ? value / 3 : reach);
      }
    };

    return {
      starts,
      fill(chunk, columns) {
        const first = starts[chunk]!;
        const count = starts[chunk + 1]! - first;
        const random = createRandomFrom(SEED, 20_000_000 + first);
        const { coarseTime, series, time, timeSteps } = columns;
        for (let index = 0, step = Math.floor(first / turbines), turbine = first - step * turbines; index < count; index += 1) {
          const at = step / steps * MOMENTS;
          const moment = Math.floor(at);
          places[index] = moment * turbines + turbine;
          parts[index] = at - moment;
          bits[index] = random() * 4_294_967_296;
          if (time !== undefined) time[index] = START_MS + step * stepMs;
          if (timeSteps !== undefined) timeSteps[index] = step * stepMs;
          if (coarseTime !== undefined) coarseTime[index] = step * stepMs / COARSE_STEP_MS;
          if (series !== undefined) series[index] = turbine;
          if (turbine === turbines - 1) {
            turbine = 0;
            step += 1;
          } else turbine += 1;
        }
        MEASUREMENTS.forEach((key, place) => {
          const steps = key === 'expected' || key === 'outside' ? undefined : columns[`${key}Steps`];
          if (columns[key] === undefined && steps === undefined) return;
          const target = columns[key] ?? exact.subarray(0, count);
          measure(target, month[key], NOISE[key], Math.max(0, place - 1) * 8);
          if (turbines === 1 && key === 'gearbox') {
            PEAKS.forEach((share, peak) => {
              const index = Math.floor(share * rows) - first;
              if (index >= 0 && index < count) target[index] = 116 + peak * 4;
            });
          }
          if (steps !== undefined) {
            const step = TURBINE_STEPS[key as keyof typeof TURBINE_STEPS];
            for (let index = 0; index < count; index += 1) steps[index] = Math.max(0, target[index]! / step + 0.5);
          }
          if (turbines > 1) return;
          // Rows without values are a gap in the lines. Compact columns have no room for it.
          const [from, to] = NO_DATA.map((share) => Math.min(count, Math.max(0, Math.ceil(share * rows) - first)));
          target.fill(Number.NaN, from, to);
        });
      },
    };
  },
};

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

type CompactKey = keyof typeof TURBINE_STEPS;
/** The same for compact columns, whose times and values count steps. */
export function getCompactTimeFormat(rows: number): TableColumn & { readonly origin: number; readonly scale: number } {
  const scale = hasCoarseTime(rows) ? COARSE_STEP_MS : 1;
  return { ...TIME_FORMAT, domain: { max: SPAN_MS / scale, min: 0 }, origin: START_MS, scale };
}
export const COMPACT_FORMATS: Readonly<Record<string, TableColumn>> =
  Object.fromEntries((Object.keys(TURBINE_STEPS) as CompactKey[]).map((key) => [key, { ...TURBINE_FORMATS[key]!, scale: TURBINE_STEPS[key] }]));
export function createCompactViewport(rows: number): LineViewport {
  const { yByPlot: { power, temperature, wind } } = createTurbineViewport();
  const toSteps = ({ max, min }: { readonly max: number; readonly min: number }, key: CompactKey) => ({ max: max / TURBINE_STEPS[key], min: min / TURBINE_STEPS[key] });
  return { x: getCompactTimeFormat(rows).domain, yByPlot: { power: toSteps(power!, 'power'), temperature: toSteps(temperature!, 'gearbox'), wind: toSteps(wind!, 'wind') } };
}

const FLEET_NOTES = ['gearbox runs hot', 'low output', 'long standstill'] as const;

/** Lines whose names are in `hidden` are left out. The others keep their colors. */
export function createTurbineSpec(
  t: LineTexts, turbines: number, colors: readonly LineColor[], neutral: LineColor, hidden: ReadonlySet<string> = new Set(),
  combined = false,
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
  const [wind, power, temperature] = [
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
  ] as const;
  const plots = combined ? [{
    id: 'power', label: t('Wind and power'),
    yAxes: [{ id: 'power', label: power.label }, { id: 'wind', label: wind.label, side: 'right' as const }],
    lines: [...power.lines, { ...wind.lines[0], yAxisId: 'wind' }],
  }, temperature] : [wind, power, temperature];
  return {
    plots: plots.map((plot) => ({ ...plot, lines: plot.lines.filter(({ yKey }) => !hidden.has(yKey)) })).filter(({ lines }) => lines.length > 0), xLabel,
  };
}

const TURBINE_NAMES = ['Turbine A', 'Turbine B', 'Turbine C'];

/** Three turbines for the explorer, one row for each at every moment. */
export const TURBINE_SAMPLE: SampleTable<TurbineRequest, TurbineRows> = {
  charts: {
    axes: ['time', 'wind', 'power', 'gearbox', 'outside'],
    color: 'turbine',
    histograms: ['wind', 'power', 'gearbox'],
    x: 'time',
    y: 'power',
  },
  describe({ gearbox, outside, power, series, timeSteps, wind }) {
    const number = (key: string, min: number, max: number, values: Float32Array): TableColumn => ({ ...TURBINE_FORMATS[key]!, domain: { max, min }, missing: 0, values });
    return {
      columns: [
        { ...TIME_FORMAT, domain: { max: SPAN_MS, min: 0 }, label: 'Time', missing: 0, origin: START_MS, values: timeSteps! },
        number('wind', 0, 25, wind!),
        number('power', 0, 3000, power!),
        number('gearbox', 0, 120, gearbox!),
        number('outside', -10, 30, outside!),
        { categories: TURBINE_NAMES, domain: categoryDomain(TURBINE_NAMES.length), key: 'turbine', kind: 'category', label: 'Turbine', values: series! },
      ],
      name: 'Wind turbines', rowCount: series!.length, rowsLabel: 'simulated readings',
    };
  },
  getRequest: (rows) => ({ columns: ['gearbox', 'outside', 'power', 'series', 'timeSteps', 'wind'], rows, turbines: TURBINE_NAMES.length }),
  maker: turbineRowMaker,
};
