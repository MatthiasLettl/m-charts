import type { ClientDataFilter, ClientDataTransformation, ClientDataViewState, ClientStyleRule } from '@matthiaslettl/m-charts';

import { canBeName, FormulaError, listFields, parseNumber, parseTest, type FormulaScope } from './parse.ts';

export const CHANNELS = ['color', 'size', 'shape', 'rotation', 'opacity'] as const;
export type Channel = (typeof CHANNELS)[number];
export const SLIDERS = ['a', 'b', 'c'] as const;
export type SliderName = (typeof SLIDERS)[number];

/** Three colors that keep their contrast on light and dark charts. */
export const PALETTES = {
  dusk: ['#5b3fd6', '#d9468f', '#f5a524'],
  sea: ['#1d4ed8', '#0fa596', '#eab308'],
  signal: ['#0f8a7e', '#9aa3b2', '#dd5a1f'],
} as const;
export type Palette = keyof typeof PALETTES;

/** Something that a visitor typed. An empty text does nothing. */
export interface FormulaLine { readonly id: string; readonly text: string }
export interface FormulaColumn extends FormulaLine { readonly name: string }
export interface Formulas {
  readonly channels: Readonly<Partial<Record<Channel, string>>>;
  /** Later ones can use earlier ones. A column with the name of an existing one replaces it. */
  readonly columns: readonly FormulaColumn[];
  readonly filters: readonly FormulaLine[];
  readonly palette: Palette;
  readonly sliders: Readonly<Record<SliderName, number>>;
}

/** A column that formulas know by a short name. Texts have no range. */
export interface FormulaField { readonly key: string; readonly name: string; readonly range?: { readonly max: number; readonly min: number } }

export type FormulaRules = Pick<ClientDataViewState, 'filters' | 'styles' | 'transformations'>;
export type FormulaProblems = Readonly<Record<string, FormulaError>>;

const PREFIX = 'formula-';
/** What a channel shows, whatever the formula says. */
const RANGES = { opacity: [0, 1], rotation: [0, 360], shape: [0, 4], size: [0, 40] } as const satisfies Record<Exclude<Channel, 'color'>, readonly [number, number]>;

export const createScope = (fields: readonly FormulaField[], { sliders }: Pick<Formulas, 'sliders'>, columns: readonly FormulaColumn[] = []): FormulaScope => ({
  constants: new Map(Object.entries(sliders)),
  fields: new Map([...fields.map(({ key, name }) => [name, key] as const), ...columns.map(({ name }) => [name.toLowerCase(), getColumnKey(fields, name)] as const)]),
  ranges: new Map(fields.flatMap(({ key, range }) => (range === undefined ? [] : [[key, range] as const]))),
});

const getColumnKey = (fields: readonly FormulaField[], name: string) => fields.find((field) => field.name === name.toLowerCase())?.key ?? name.toLowerCase();

/** Filters, calculated columns and styles for a view. What has a problem is left out and named. */
export function createFormulaRules(formulas: Formulas, fields: readonly FormulaField[]): { readonly problems: FormulaProblems; readonly rules: FormulaRules } {
  const { channels, columns, filters, palette } = formulas;
  const problems: Record<string, FormulaError> = {};
  const attempt = <Result>(id: string, run: () => Result): Result | null => {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      problems[id] = error;
      return null;
    }
  };

  const transformations: ClientDataTransformation[] = [];
  const known: FormulaColumn[] = [];
  for (const column of columns) {
    if (column.text.trim() === '') continue;
    const expression = attempt(column.id, () => {
      const scope = createScope(fields, formulas, known);
      if (!canBeName(column.name, scope)) throw new FormulaError('taken', column.name);
      return parseNumber(column.text, scope);
    });
    if (expression === null) continue;
    transformations.push({ expression, id: `${PREFIX}${column.id}`, op: 'calculate', output: getColumnKey(fields, column.name) });
    known.push(column);
  }

  const scope = createScope(fields, formulas, known);
  const outputs = new Set(transformations.map(({ output }) => output));
  const rules = filters.flatMap(({ id, text }): ClientDataFilter[] => {
    if (text.trim() === '') return [];
    const predicate = attempt(id, () => parseTest(text, scope));
    if (predicate === null) return [];
    const isCalculated = [...listFields(predicate)].some((field) => outputs.has(field));
    return [{ id: `${PREFIX}${id}`, predicate, stage: isCalculated ? 'transformed' : 'source' }];
  });

  /** The column with the values of a channel. */
  const addChannel = (channel: Channel) => {
    const text = channels[channel];
    if (text === undefined || text.trim() === '') return null;
    const expression = attempt(channel, () => parseNumber(text, scope));
    if (expression === null) return null;
    if (expression.op === 'field') return expression.field;
    const output = `${PREFIX}${channel}`;
    transformations.push({ expression, id: output, op: 'calculate', output });
    return output;
  };
  const [first, middle, last] = PALETTES[palette];
  const color = addChannel('color');
  const others = Object.entries(RANGES).flatMap(([channel, range]) => {
    const field = addChannel(channel as Channel);
    return field === null ? [] : [[channel, { clamp: true, domain: range, field, op: 'continuous', range }] as const];
  });
  const styles: ClientStyleRule[] = [];
  if (color !== null || others.length > 0) {
    styles.push({
      channels: { ...(color === null ? {} : { color: { clamp: true, domain: [0, 0.5], field: color, op: 'continuous', range: [first, middle] } }), ...Object.fromEntries(others) },
      id: `${PREFIX}style`,
    });
  }
  if (color !== null) {
    styles.push({
      channels: { color: { clamp: true, domain: [0.5, 1], field: color, op: 'continuous', range: [middle, last] } }, id: `${PREFIX}style-2`, when: { field: color, op: 'gt', value: 0.5 },
    });
  }
  return { problems, rules: { filters: rules, styles, transformations } };
}

/** Like `createFormulaRules`, but a line that somebody is still typing keeps what it said in `before`. */
export function settleFormulas(formulas: Formulas, before: Formulas, fields: readonly FormulaField[]): {
  readonly problems: FormulaProblems; readonly rules: FormulaRules; readonly valid: Formulas;
} {
  const { problems, rules } = createFormulaRules(formulas, fields);
  if (Object.keys(problems).length === 0) return { problems, rules, valid: formulas };
  const keep = <Line extends FormulaLine>(lines: readonly Line[], old: readonly Line[]) =>
    lines.flatMap((line) => (problems[line.id] === undefined ? [line] : old.filter(({ id }) => id === line.id)));
  const valid = {
    ...formulas,
    channels: Object.fromEntries(CHANNELS.map((channel) => [channel, (problems[channel] === undefined ? formulas : before).channels[channel] ?? ''])),
    columns: keep(formulas.columns, before.columns), filters: keep(formulas.filters, before.filters),
  };
  return { problems, rules: createFormulaRules(valid, fields).rules, valid };
}

const isOther = ({ id }: { readonly id: string }) => !id.startsWith(PREFIX);
export const hasFormulaRules = ({ filters, styles, transformations }: FormulaRules) => [...filters, ...styles, ...transformations].some((rule) => !isOther(rule));

/** Whether nothing of the look of the dataset is left. Charts then need no time to mix the two. */
const replacesLook = (styles: readonly ClientStyleRule[]) => styles.some((style) => !isOther(style) && CHANNELS.every((channel) => channel in style.channels));

/** Puts the rules after all others, in place of the ones of before. */
export const replaceFormulaRules = (state: ClientDataViewState, { filters, styles, transformations }: FormulaRules): ClientDataViewState => ({
  ...state,
  ...(replacesLook(styles) ? { sourceStyleMode: 'ignore' } : replacesLook(state.styles) && { sourceStyleMode: 'preserve' }),
  filters: [...state.filters.filter(isOther), ...filters],
  styles: [...state.styles.filter(isOther), ...styles],
  transformations: [...state.transformations.filter(isOther), ...transformations],
});

/** Whether calculated columns move the rows of a chart, as they replace one of its axes. */
export const movesRows = ({ transformations }: Pick<ClientDataViewState, 'transformations'>, keys: readonly string[]) =>
  transformations.some(({ enabled, output }) => enabled !== false && keys.includes(output));
