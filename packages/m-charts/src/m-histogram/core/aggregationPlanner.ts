import { createPreparedNumbers, HistogramRows, type NumberColumnRows } from './histogramRows.js';
import type {
  HistogramColumns,
  HistogramParameterKey,
  HistogramParameterSpec,
  HistogramPlotSpec,
  HistogramRange,
  HistogramViewport,
} from './types.js';

export interface HistogramCalculatedDomain {
  readonly excludedValueCount: number;
  readonly invalidValueCount: number;
  readonly missingValueCount: number;
  readonly outOfDomainValueCount: number;
  readonly range: HistogramRange;
}

export interface HistogramAggregationPreparedState {
  readonly parameterPlanByKey: ReadonlyMap<
    HistogramParameterKey,
    HistogramPreparedParameterPlan
  >;
}

export type HistogramPreparedParameterPlan =
  | HistogramPreparedCategoryPlan
  | HistogramPreparedContinuousPlan;

export interface HistogramPreparedContinuousPlan {
  readonly domain: HistogramCalculatedDomain;
  readonly kind: 'continuous';
  readonly parameter: HistogramParameterSpec;
  readonly rowIndicesBySortedValue: Uint32Array;
  readonly sortedValues: Float64Array;
}

export interface HistogramPreparedCategoryPlan {
  readonly domain: HistogramCalculatedDomain;
  readonly kind: 'category';
  readonly parameter: HistogramParameterSpec;
}

export interface HistogramContinuousVisibleWindow {
  readonly candidateEnd: number;
  readonly candidateStart: number;
  readonly visibleRange: HistogramRange;
}

const numbersByPlan = new WeakMap<HistogramPreparedContinuousPlan, NumberColumnRows>();

export function prepareHistogramAggregationState(
  columns: HistogramColumns,
  plotSpec: Pick<HistogramPlotSpec, 'parameters'>,
): HistogramAggregationPreparedState {
  // A plan stays as it is when the caller writes to the columns afterwards, so it has its own numbers and reads everything now.
  const values = { ...columns.valuesByParameter };
  for (const parameter of plotSpec.parameters) {
    const column = columns.valuesByParameter[parameter.key];
    if (column === undefined) continue;
    // A `Buffer` of Node.js shares its memory with its own `slice`.
    const isCopied = !isCategoryParameter(parameter) && ArrayBuffer.isView(column);
    values[parameter.key] = isCopied ? Uint8Array.prototype.slice.call(column) : column;
  }
  const rows = new HistogramRows(values, columns.ids.length);
  const state = prepareHistogramRows(rows, plotSpec);
  for (const [key, plan] of state.parameterPlanByKey) {
    Object.values(plan);
    const numbers = plan.kind === 'continuous' ? rows.getNumbers(key) : null;
    if (numbers !== null) numbersByPlan.set(plan as HistogramPreparedContinuousPlan, numbers);
  }
  return state;
}

/** @internal A state only finds out what a build asks for. */
export function prepareHistogramRows(
  rows: HistogramRows,
  plotSpec: Pick<HistogramPlotSpec, 'parameters'>,
): HistogramAggregationPreparedState {
  return {
    parameterPlanByKey: new Map(plotSpec.parameters.map((parameter) => [parameter.key, createParameterPlan(rows, parameter)])),
  };
}

/** @internal The numbers of a state count, whatever the columns contain by now. Categories always come from the columns. */
export function getPreparedNumbers(state: HistogramAggregationPreparedState | undefined): Map<HistogramParameterKey, NumberColumnRows> {
  const result = new Map<HistogramParameterKey, NumberColumnRows>();
  for (const [key, plan] of state?.parameterPlanByKey ?? []) {
    if (plan.kind !== 'continuous') continue;
    let numbers = numbersByPlan.get(plan);
    if (numbers === undefined) {
      numbers = createPreparedNumbers(plan.rowIndicesBySortedValue, plan.sortedValues);
      numbersByPlan.set(plan, numbers);
    }
    result.set(key, numbers);
  }
  return result;
}

function createParameterPlan(rows: HistogramRows, parameter: HistogramParameterSpec): HistogramPreparedParameterPlan {
  let domain: HistogramCalculatedDomain | undefined;
  const getDomain = () => domain ??= measureHistogramDomain(rows, parameter);
  if (isCategoryParameter(parameter)) return { get domain() { return getDomain(); }, kind: 'category', parameter };

  let sorted: Pick<HistogramPreparedContinuousPlan, 'rowIndicesBySortedValue' | 'sortedValues'> | undefined;
  const getSorted = () => {
    if (sorted !== undefined) return sorted;
    const numbers = rows.getNumbers(parameter.key)?.rows;
    const rowIndicesBySortedValue = numbers?.readInOrder(getDomain().range) ?? new Uint32Array(0);
    const sortedValues = Float64Array.from(rowIndicesBySortedValue, (row) => numbers!.values[row]!);
    return sorted = { rowIndicesBySortedValue, sortedValues };
  };
  return {
    get domain() { return getDomain(); },
    kind: 'continuous',
    parameter,
    get rowIndicesBySortedValue() { return getSorted().rowIndicesBySortedValue; },
    get sortedValues() { return getSorted().sortedValues; },
  };
}

export const isCategoryParameter = ({ kind }: HistogramParameterSpec): boolean => kind === 'categorical' || kind === 'boolean';

/** @internal */
export function measureHistogramDomain(rows: HistogramRows, parameter: HistogramParameterSpec): HistogramCalculatedDomain {
  const given = parameter.domain && normalizeRange(parameter.domain);
  if (given === undefined && isCategoryParameter(parameter)) {
    const encoded = (parameter.categories ?? []).map((category, index) => category.encoded ?? index);
    return createDomain(encoded.length === 0 ? { max: 1, min: 0 } : {
      max: encoded.reduce((max, value) => Math.max(max, value), -Infinity),
      min: encoded.reduce((min, value) => Math.min(min, value), Infinity),
    });
  }
  const numbers = rows.getNumbers(parameter.key);
  if (numbers === null) return createDomain(given ?? { max: 1, min: 0 });
  const extent = numbers.rows.measure(given ?? { max: Number.MAX_VALUE, min: -Number.MAX_VALUE });
  return createDomain(
    given ?? { max: Number.isFinite(extent.max) ? extent.max : 1, min: Number.isFinite(extent.min) ? extent.min : 0 },
    extent.invalidCount - numbers.missingCount, numbers.missingCount, extent.outsideCount,
  );
}

function createDomain(
  range: HistogramRange, invalidValueCount = 0, missingValueCount = 0, outOfDomainValueCount = 0,
): HistogramCalculatedDomain {
  return {
    excludedValueCount: invalidValueCount + missingValueCount + outOfDomainValueCount,
    invalidValueCount, missingValueCount, outOfDomainValueCount,
    range: normalizeRange(range),
  };
}

export function resolveContinuousVisibleWindow(
  plan: HistogramPreparedContinuousPlan,
  viewport: HistogramViewport | undefined,
  subplotId: string,
): HistogramContinuousVisibleWindow {
  const visible = clipToDomain(plan.domain.range, viewport?.subplotById[subplotId]?.x);
  return visible === null ? { candidateEnd: 0, candidateStart: 0, visibleRange: plan.domain.range } : {
    candidateEnd: upperBound(plan.sortedValues, visible.max),
    candidateStart: lowerBound(plan.sortedValues, visible.min),
    visibleRange: visible,
  };
}

/** @internal The part of the domain that is in view, or null. */
export function clipToDomain(domain: HistogramRange, view: HistogramRange | undefined): HistogramRange | null {
  const first = view?.min ?? domain.min;
  const last = view?.max ?? domain.max;
  const min = Math.max(domain.min, Math.min(first, last));
  const max = Math.min(domain.max, Math.max(first, last));
  return max > min ? { max, min } : null;
}

function lowerBound(values: Float64Array, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + ((high - low) >> 1);
    if ((values[middle] ?? Number.POSITIVE_INFINITY) < target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function upperBound(values: Float64Array, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + ((high - low) >> 1);
    if ((values[middle] ?? Number.NEGATIVE_INFINITY) <= target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

export function normalizeRange(range: HistogramRange): HistogramRange {
  const min = Number.isFinite(range.min) ? range.min : 0;
  const max = Number.isFinite(range.max) ? range.max : min + 1;
  return max > min ? { max, min } : { max: min + 1, min };
}
