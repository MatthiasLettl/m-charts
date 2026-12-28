import { continues, getLine, markAppended } from '../../plot-engine/core/appendedRows.js';
import { BLOCK_ROWS, createAllTest, runBlocks } from './columnScan.js';
import { shareColumnCache } from './encoding.js';
import { createEvaluation } from './evaluation.js';
import { compileDataExpression, datetimeBigInt } from './expressions.js';
import { createColumnCache, followColumn, forgetColumns, isRelabeled, LargestCode, type ColumnCache } from './fieldAccess.js';
import { getFieldLength } from './fieldDecoding.js';
import { createMaskTest, findFilteredRows, type FilterPart, type KnownRows } from './filterRows.js';
import { getFieldIdentity, hasFormulaRow, isFormulaField } from './formulaColumn.js';
import { compileBlockTest, compilePredicate, requireField, toBoolean } from './predicates.js';
import { countRowMask, createFullRowMask, extendRowMask, getRowMaskCount, setRowMaskCount, type RowMask } from './rowMask.js';
import { evaluateStyles, hasSameFields, parseColor, STYLE_CHANNELS } from './styles.js';
import { evaluateTransformation, findFields, type KnownFormulas } from './transformations.js';
import type {
  ClientDataField,
  ClientDataPredicate,
  ClientDataSet,
  ClientDataValue,
  ClientDataViewEvaluation,
  ClientDataViewState,
  ClientStyleChannel,
  ClientStyleExpression,
  ClientStyleValue,
} from './types.js';

interface EvaluationCache {
  /** The mask without a filter, so that charts know it again. */
  allRows: RowMask | null;
  filters: string;
  /** The rows of the last filters, of those that read the source and of all of them. */
  knownRows: Record<'all' | 'source', KnownRows>;
  transformations: string;
  /** What the formulas of the state calculate, with or without a filter. */
  formulas: KnownFormulas;
  postFilters: string;
  sourceMask: RowMask;
  styles: string;
  evaluation: ClientDataViewEvaluation;
  /** What each transformation returned, also when a later one replaced it. */
  outputs: readonly (ClientDataField | undefined)[];
  /** The fields that it read. An application can have replaced some of them since. */
  sourceFields: ClientDataSet['fields'];
  /** The same by the definitions of the transformations. */
  steps: ReadonlyMap<string, TransformationStep>;
}

interface TransformationStep {
  readonly field: ClientDataField;
  /** The columns that it follows from, and the rows. */
  readonly inputs: readonly object[];
  readonly mask: RowMask;
}

/** Internal controller evaluator: retain only the last successfully evaluated stages. */
export function createCachedClientDataViewEvaluator(source: ClientDataSet, knownColumns = createColumnCache(), last?: EvaluationCache) {
  let columnCache = knownColumns;
  const largestCodes = new Map<string, LargestCode>();
  shareColumnCache(Object.values(source.fields), columnCache);
  let dataset = source;
  let previous = last;
  return {
    evaluate(state: ClientDataViewState): ClientDataViewEvaluation {
      previous = evaluateStages(dataset, state, columnCache, previous);
      return previous.evaluation;
    },
    /** Takes back what is evaluated from here on, for a state that nobody shows. */
    remember() {
      const known = previous;
      return () => { previous = known; };
    },
    /** The rows so far are the first ones of `next`. Only the others are evaluated, unless a step needs all of them. */
    append(next: ClientDataSet, state: ClientDataViewState): ClientDataViewEvaluation {
      const { fields } = dataset;
      dataset = next;
      const hasOtherLabels = Object.entries(next.fields).some(([key, field]) => {
        if (!fields[key]) return false;
        if (!largestCodes.has(key)) largestCodes.set(key, new LargestCode());
        return isRelabeled(field, fields[key], largestCodes.get(key)!);
      });
      if (hasOtherLabels) [columnCache, previous] = [createColumnCache(), undefined];
      shareColumnCache(Object.values(next.fields), columnCache);
      columnCache.derived.length = 0;
      if (previous !== undefined) for (const [key, field] of Object.entries(next.fields)) if (fields[key]) followColumn(field, fields[key], columnCache);
      previous = evaluateStages(dataset, state, columnCache, previous, true);
      return previous.evaluation;
    },
    /** An evaluator for a dataset with other columns in some fields. What does not follow from them stays as it is. */
    replace: (next: ClientDataSet) => createCachedClientDataViewEvaluator(next, columnCache, previous),
  };
}

export function evaluateClientDataView(
  dataset: ClientDataSet,
  state: ClientDataViewState,
): ClientDataViewEvaluation {
  return evaluateStages(dataset, state, createColumnCache()).evaluation;
}

function evaluateStages(
  dataset: ClientDataSet,
  state: ClientDataViewState,
  columnCache: ColumnCache,
  previous?: EvaluationCache,
  /** Whether `previous` is about the first rows, and the others are new. */
  isLonger = false,
): EvaluationCache {
  const startedAt = performance.now();
  validateClientDataSet(dataset);
  validateClientDataViewState(dataset, state);
  const { rowCount } = dataset;
  const sourceFilters = state.filters.filter((filter) => filter.stage !== 'transformed');
  const transformedFilters = state.filters.filter((filter) => filter.stage === 'transformed');
  const predicateKeys = new Map(state.filters.map(({ predicate }) => [predicate, JSON.stringify(predicate)]));
  const getFiltersKey = (filters: ClientDataViewState['filters']) =>
    filters.map(({ predicate, ...rest }) => `${JSON.stringify(rest)} ${predicateKeys.get(predicate)!}`).join('\n');
  const filtersKey = getFiltersKey(sourceFilters);
  const transformationsKey = JSON.stringify(state.transformations);
  const stylesKey = JSON.stringify(state.styles);
  const hasSameFilters = previous !== undefined && previous.filters === filtersKey;
  const hasTransforms = state.transformations.some((t) => t.enabled !== false);
  const hasSameTransformations = previous !== undefined && (hasSameFilters || !hasTransforms) && previous.transformations === transformationsKey;
  const postFiltersKey = getFiltersKey(transformedFilters);
  const hasSamePostFilters = hasSameFilters && hasSameTransformations && previous.postFilters === postFiltersKey;
  const hasSameStyles = hasSamePostFilters && previous.styles === stylesKey;
  const isReplaced = !isLonger && previous !== undefined && previous.sourceFields !== dataset.fields;
  const [reuseFilters, reuseTransformations, reusePostFilters, reuseStyles] =
    [hasSameFilters, hasSameTransformations, hasSamePostFilters, hasSameStyles].map((isSame) => isSame && !isLonger && !isReplaced);
  const firstRows = isLonger && previous !== undefined ? previous.evaluation.metrics.rowCount : 0;
  const knownRows = { ...previous?.knownRows ?? { all: [], source: [] } };
  /** The rows that match, or null without a filter. `known` has the first ones. `within` limits them. */
  const filter = (
    stage: 'all' | 'source', filters: ClientDataViewState['filters'], fields: ClientDataSet['fields'], known: RowMask | undefined, within?: RowMask,
  ): RowMask | null => {
    const parts = filters.filter(({ enabled }) => enabled !== false).map(({ predicate }): FilterPart => ({
      compile: () => compileBlockTest(predicate, fields, validatedPredicate, columnCache),
      inputs: findFields(predicate).map((name) => getLine(getFieldIdentity(requireField(fields, name)))),
      key: predicateKeys.get(predicate)!,
    }));
    if (parts.length === 0) return null;
    if (within !== undefined) parts.unshift({ compile: () => createMaskTest(within), inputs: [getLine(within)], key: '', mask: within });
    if (known === undefined) {
      const found = findFilteredRows(parts, rowCount, knownRows[stage]);
      knownRows[stage] = found.known;
      return found.mask;
    }
    const from = firstRows - firstRows % BLOCK_ROWS;
    const before = getRowMaskCount(known) - countRowMask(known.subarray(from >>> 5));
    const mask = extendRowMask(known, firstRows, rowCount, from >>> 5);
    return setRowMaskCount(mask, before + runBlocks(createAllTest(parts.map(({ compile }) => compile())), from, rowCount, mask));
  };

  const filterStartedAt = performance.now();
  let allRows = isLonger ? null : previous?.allRows ?? null;
  const knownMask = isLonger && hasSameFilters ? previous.sourceMask : undefined;
  const sourceMask = reuseFilters ? previous!.sourceMask
    : filter('source', sourceFilters, dataset.fields, knownMask) ?? (allRows ??= createFullRowMask(rowCount, knownMask, firstRows));
  let filterMs = reuseFilters ? 0 : performance.now() - filterStartedAt;

  const transformationStartedAt = performance.now();
  const outputs: (ClientDataField | undefined)[] = reuseTransformations ? [...previous!.outputs] : [];
  const fields: Record<string, ClientDataField> = reuseTransformations
    ? previous!.evaluation.fields
    : hasTransforms ? { ...dataset.fields } : dataset.fields;
  const formulas: KnownFormulas = reuseTransformations ? previous!.formulas : new Map();
  const steps = new Map(reuseTransformations ? previous!.steps : []);
  /** Whether nothing changed in the fields of the rows that were there before. */
  let keepsFirstRows = isLonger && hasSameTransformations;
  if (!reuseTransformations) {
    for (const [index, transformation] of state.transformations.entries()) {
      if (transformation.enabled === false) continue;
      const known = keepsFirstRows ? previous!.outputs[index] : undefined;
      const key = JSON.stringify(transformation);
      const inputs = findFields(transformation).map((name) => getFieldIdentity(requireField(fields, name)));
      const step = isLonger ? undefined : previous?.steps.get(key);
      if (step?.mask === sourceMask && step.inputs.length === inputs.length && step.inputs.every((input, at) => input === inputs[at])) {
        const formula = previous!.formulas.get(key);
        if (formula !== undefined) formulas.set(key, formula);
        steps.set(key, step);
        outputs[index] = fields[transformation.output] = step.field;
        continue;
      }
      const field = evaluateTransformation(
        transformation, {
          activeMask: sourceMask, cache: columnCache, compileNested: validatedPredicate, fields,
          formulas: { known: previous?.formulas ?? new Map(), used: formulas }, rowCount,
        }, known,
      );
      outputs[index] = fields[transformation.output] = field;
      steps.set(key, { field, inputs, mask: sourceMask });
      if (known === undefined) continue;
      // A new row can change the difference of an earlier one, and with it all that follows from it.
      if (transformation.op === 'difference' && !continues(field.values, known.values)) keepsFirstRows = false;
      else if (isFormulaField(field) === isFormulaField(known)) followColumn(field, known, columnCache);
    }
  }
  const transformationMs = reuseTransformations ? 0 : performance.now() - transformationStartedAt;

  const isAppended = keepsFirstRows && hasSameStyles;
  const postStartedAt = performance.now();
  const activeMask = reusePostFilters ? previous!.evaluation.activeMask : filter(
    'all', transformedFilters, fields, isAppended ? previous!.evaluation.activeMask : undefined, sourceMask === allRows ? undefined : sourceMask,
  ) ?? sourceMask;
  if (!reusePostFilters) filterMs += performance.now() - postStartedAt;

  const styleStartedAt = performance.now();
  const keepsStyles = reuseStyles || !isLonger && previous?.styles === stylesKey && previous.evaluation.activeMask === activeMask &&
    hasSameFields(findFields(state.styles), previous.evaluation.fields, fields);
  const styles = keepsStyles
    ? previous!.evaluation.styles
    : evaluateStyles(
      state.styles, fields, activeMask, rowCount, validatedPredicate, columnCache,
      previous?.styles === stylesKey ? previous.evaluation : undefined, isAppended ? previous!.evaluation.styles : undefined,
    );
  const styleMs = keepsStyles ? 0 : performance.now() - styleStartedAt;
  const evaluation = createEvaluation({
    activeMask,
    fields,
    metrics: {
      activeRowCount: getRowMaskCount(activeMask),
      backend: 'typescript' as const,
      durationMs: performance.now() - startedAt,
      filterMs,
      rowCount,
      styleMs,
      transformationMs,
    },
    revision: state.revision,
    styles,
  });
  if (isAppended) markAppended(evaluation, previous!.evaluation);
  if (isReplaced) forgetColumns(columnCache, [...Object.values(fields), ...outputs.flatMap((field) => field ?? [])]);
  return {
    allRows, evaluation, filters: filtersKey, formulas, knownRows, outputs, postFilters: postFiltersKey, sourceFields: dataset.fields, sourceMask,
    steps, styles: stylesKey, transformations: transformationsKey,
  };
}

export function evaluateClientDataPredicate(
  predicate: ClientDataPredicate,
  fields: Readonly<Record<string, ClientDataField>>,
  rowIndex: number,
): boolean {
  // Formulas calculate hidden rows as well, but their fields have no values there.
  const hidden = findFields(predicate).filter((name) => fields[name] && !hasFormulaRow(fields[name], rowIndex));
  const own = hidden.length === 0 ? fields : { ...fields, ...Object.fromEntries(hidden.map((name) => [name, createEmptyField(fields[name]!, rowIndex)])) };
  return validatedPredicate(predicate, own)(rowIndex);
}

const createEmptyField = (field: ClientDataField, row: number): ClientDataField =>
  ({ kind: field.kind, values: { length: getFieldLength(field), [row]: field.kind === 'numeric' ? NaN : null } });

function validateClientDataSet(dataset: ClientDataSet): void {
  if (!Number.isSafeInteger(dataset.rowCount) || dataset.rowCount < 0 || dataset.rowCount > 0xffff_ffff) {
    throw new TypeError('Client dataset rowCount must be an unsigned 32-bit integer.');
  }
  for (const [key, field] of Object.entries(dataset.fields)) {
    if (!['numeric', 'datetime-ns', 'categorical', 'boolean'].includes(field.kind)) {
      throw new TypeError(`Client data field "${key}" has unsupported kind "${String(field.kind)}".`);
    }
    const length = getFieldLength(field);
    if (length !== dataset.rowCount) {
      throw new TypeError(
        `Client data field "${key}" has ${length} values for ${dataset.rowCount} rows.`,
      );
    }
  }
}

function validateClientDataViewState(dataset: ClientDataSet, state: ClientDataViewState): void {
  if (state.version !== 1 && state.version !== 2) {
    throw new TypeError(`Unsupported client data-view state version "${String(state.version)}".`);
  }
  if ((state.datasetKey !== undefined && typeof state.datasetKey !== 'string') ||
      (state.datasetVersion !== undefined && typeof state.datasetVersion !== 'string')) {
    throw new TypeError('Client data-view datasetKey and datasetVersion must be strings.');
  }
  if (state.sourceStyleMode !== undefined &&
      state.sourceStyleMode !== 'preserve' && state.sourceStyleMode !== 'ignore') {
    throw new TypeError(`Unknown client data-view sourceStyleMode "${String(state.sourceStyleMode)}".`);
  }
  if (!Array.isArray(state.filters) || !Array.isArray(state.transformations) || !Array.isArray(state.styles)) {
    throw new TypeError('Client data-view filters, transformations, and styles must be arrays.');
  }
  const ids = new Set<string>();
  for (const item of [...state.filters, ...state.transformations, ...state.styles]) {
    if (typeof item?.id !== 'string' || item.id.trim().length === 0 || ids.has(item.id)) {
      throw new TypeError(`Client data-view IDs must be non-empty and unique; received "${item.id}".`);
    }
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
      throw new TypeError(`Client data-view item "${item.id}" has a non-boolean enabled value.`);
    }
    ids.add(item.id);
  }
  for (const filter of state.filters) {
    if (filter.stage !== undefined && filter.stage !== 'source' && filter.stage !== 'transformed') throw new TypeError('Unknown client filter stage.');
    if (filter.stage !== 'transformed') validatePredicateDefinition(filter.predicate, dataset.fields);
  }
  const availableFields: Record<string, ClientDataField> = { ...dataset.fields };
  for (const transformation of state.transformations) {
    if (typeof transformation.output !== 'string' || !transformation.output || ['__proto__', 'constructor', 'prototype'].includes(transformation.output)) throw new TypeError('Client transformations require a valid output field.');
    if (transformation.op === 'calculate') {
      const expression = compileDataExpression(transformation.expression, availableFields, validatedPredicate);
      if (transformation.enabled !== false) availableFields[transformation.output] = { kind: expression.kind, values: [] };
      continue;
    }
    if (transformation.op !== 'affine' && transformation.op !== 'difference') {
      throw new TypeError(
        `Client transformation "${transformation.id}" has unsupported op "${String(transformation.op)}".`,
      );
    }
    if (typeof transformation.input !== 'string' || typeof transformation.output !== 'string' ||
        transformation.input.length === 0 || transformation.output.length === 0) {
      throw new TypeError(`Client transformation "${transformation.id}" requires input and output fields.`);
    }
    if (transformation.op === 'affine' &&
        (!Number.isFinite(transformation.factor) || !Number.isFinite(transformation.offset))) {
      throw new TypeError(`Client transformation "${transformation.id}" has a non-finite factor or offset.`);
    }
    const input = requireField(availableFields, transformation.input);
    if (input.kind !== 'numeric' && input.kind !== 'datetime-ns') {
      throw new TypeError(
        `Client transformation "${transformation.id}" requires a numeric or datetime input.`,
      );
    }
    if (transformation.op === 'difference') {
      if (transformation.direction !== 'backward' && transformation.direction !== 'forward') {
        throw new TypeError(`Client transformation "${transformation.id}" has an invalid direction.`);
      }
      if (transformation.missingValue !== undefined &&
          transformation.missingValue !== 'null' && transformation.missingValue !== 'zero') {
        throw new TypeError(`Client transformation "${transformation.id}" has an invalid missingValue.`);
      }
      if (transformation.partitionBy !== undefined && !Array.isArray(transformation.partitionBy)) {
        throw new TypeError(`Client transformation "${transformation.id}" partitionBy must be an array.`);
      }
      if (transformation.orderBy !== undefined) requireField(availableFields, transformation.orderBy);
      for (const key of transformation.partitionBy ?? []) requireField(availableFields, key);
    }
    if (transformation.enabled !== false) {
      availableFields[transformation.output] = { kind: 'numeric', values: [] };
    }
  }
  for (const filter of state.filters) if (filter.stage === 'transformed') validatePredicateDefinition(filter.predicate, availableFields);
  for (const style of state.styles) {
    if (style.channels === null || typeof style.channels !== 'object' || Array.isArray(style.channels)) {
      throw new TypeError(`Client style "${style.id}" channels must be an object.`);
    }
    for (const channel of Object.keys(style.channels)) {
      if (!STYLE_CHANNELS.includes(channel as ClientStyleChannel)) {
        throw new TypeError(`Client style "${style.id}" has unknown channel "${channel}".`);
      }
    }
    if (style.when !== undefined) validatePredicateDefinition(style.when, availableFields);
    for (const channel of STYLE_CHANNELS) {
      const expression = style.channels[channel];
      if (expression !== undefined) validateStyleExpression(expression, channel, availableFields);
    }
  }
  if (
    state.datasetKey !== undefined && dataset.datasetKey !== undefined &&
    state.datasetKey !== dataset.datasetKey
  ) {
    throw new TypeError('Client data-view datasetKey does not match the resident dataset.');
  }
  if (
    state.datasetVersion !== undefined && dataset.datasetVersion !== undefined &&
    state.datasetVersion !== dataset.datasetVersion
  ) {
    throw new TypeError('Client data-view datasetVersion does not match the resident dataset.');
  }
}

function validatePredicateDefinition(
  predicate: ClientDataPredicate,
  fields: Readonly<Record<string, ClientDataField>>,
): void {
  if (predicate === null || typeof predicate !== 'object') {
    throw new TypeError('Client data predicates must be objects.');
  }
  if (predicate.op === 'compare') {
    if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte'].includes(predicate.comparison)) throw new TypeError('Unknown client comparison.');
    const left = compileDataExpression(predicate.left, fields, validatedPredicate);
    const right = compileDataExpression(predicate.right, fields, validatedPredicate);
    if (left.kind !== right.kind && !(left.kind === 'datetime-ns' && predicate.right.op === 'literal') && !(right.kind === 'datetime-ns' && predicate.left.op === 'literal')) throw new TypeError('Client comparison operands must have compatible types.');
    if (left.kind === 'datetime-ns' && predicate.right.op === 'literal') validatePredicateValue(predicate.right.value, { kind: left.kind, values: [] }, 'compare');
    if (right.kind === 'datetime-ns' && predicate.left.op === 'literal') validatePredicateValue(predicate.left.value, { kind: right.kind, values: [] }, 'compare');
    return;
  }
  if (predicate.op === 'contains' || predicate.op === 'startsWith' || predicate.op === 'endsWith') {
    if (requireField(fields, predicate.field).kind !== 'categorical' || typeof predicate.value !== 'string') throw new TypeError('Client string predicates require a categorical field and string operand.');
    if (predicate.caseSensitive !== undefined && typeof predicate.caseSensitive !== 'boolean') throw new TypeError('caseSensitive must be boolean.');
    return;
  }
  if (predicate.op === 'and' || predicate.op === 'or') {
    if (!Array.isArray(predicate.args)) {
      throw new TypeError(`Client predicate "${predicate.op}" requires an args array.`);
    }
    for (const argument of predicate.args) validatePredicateDefinition(argument, fields);
    return;
  }
  if (predicate.op === 'not') {
    validatePredicateDefinition(predicate.arg, fields);
    return;
  }
  if (predicate.op === 'pointInPolygon') {
    const x = requireField(fields, predicate.xField);
    const y = requireField(fields, predicate.yField);
    if ((x.kind !== 'numeric' && x.kind !== 'datetime-ns') ||
        (y.kind !== 'numeric' && y.kind !== 'datetime-ns')) {
      throw new TypeError('pointInPolygon requires numeric or datetime coordinate fields.');
    }
    if (predicate.points.length < 3 || predicate.points.some(
      (point) => !Number.isFinite(point.x) || !Number.isFinite(point.y),
    )) {
      throw new TypeError('pointInPolygon requires at least three finite points.');
    }
    return;
  }
  if (predicate.op === 'isNull' || predicate.op === 'isValid') {
    requireField(fields, predicate.field);
    return;
  }
  if (predicate.op === 'in' || predicate.op === 'notIn') {
    const field = requireField(fields, predicate.field);
    if (!Array.isArray(predicate.values)) {
      throw new TypeError(`Client predicate "${predicate.op}" requires a values array.`);
    }
    for (const value of predicate.values) validatePredicateValue(value, field, predicate.op);
    return;
  }
  if (predicate.op === 'between') {
    const field = requireField(fields, predicate.field);
    validatePredicateValue(predicate.min, field, predicate.op);
    validatePredicateValue(predicate.max, field, predicate.op);
    if (predicate.inclusive !== undefined && typeof predicate.inclusive !== 'boolean') {
      throw new TypeError('Client between predicate inclusive must be boolean.');
    }
    return;
  }
  if (predicate.op === 'eq' || predicate.op === 'ne' || predicate.op === 'gt' ||
      predicate.op === 'gte' || predicate.op === 'lt' || predicate.op === 'lte') {
    const field = requireField(fields, predicate.field);
    validatePredicateValue(predicate.value, field, predicate.op);
    return;
  }
  throw new TypeError(`Unsupported client predicate op "${String((predicate as { op?: unknown }).op)}".`);
}

function validatePredicateValue(
  value: ClientDataValue,
  field: ClientDataField,
  operation: string,
): void {
  if (field.kind === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`Client ${operation} predicate on a numeric field requires finite numbers.`);
    }
    return;
  }
  if (field.kind === 'datetime-ns') {
    if ((typeof value !== 'number' && typeof value !== 'string') || datetimeBigInt(value) === null) {
      throw new TypeError(
        `Client ${operation} predicate on a datetime-ns field requires an integer or decimal string.`,
      );
    }
    return;
  }
  if (field.kind === 'boolean') {
    if (toBoolean(value) === null) {
      throw new TypeError(`Client ${operation} predicate on a boolean field requires boolean or 0/1.`);
    }
    return;
  }
  if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') {
    throw new TypeError(`Client ${operation} predicate requires a JSON scalar.`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError(`Client ${operation} predicate requires a finite numeric scalar.`);
  }
}

function validateStyleExpression(
  expression: ClientStyleExpression,
  channel: ClientStyleChannel,
  fields: Readonly<Record<string, ClientDataField>>,
): void {
  if (expression === null || typeof expression !== 'object') {
    throw new TypeError(`Client style channel "${channel}" requires an expression object.`);
  }
  if (expression.op === 'field') {
    const field = requireField(fields, expression.field);
    if (channel !== 'color' && field.kind !== 'numeric') throw new TypeError('Numeric style channels require numeric fields.');
    return;
  }
  if (expression.op === 'constant') {
    validateStyleLiteral(channel, expression.value);
    return;
  }
  if (expression.op === 'hashedColor') {
    if (channel !== 'color') throw new TypeError('hashedColor is valid only for the color channel.');
    requireField(fields, expression.field);
    return;
  }
  if (expression.op === 'categorical') {
    requireField(fields, expression.field);
    if (expression.values !== undefined &&
        (expression.values === null || typeof expression.values !== 'object' ||
          Array.isArray(expression.values))) {
      throw new TypeError('Categorical client style values must be an object map.');
    }
    for (const value of Object.values(expression.values ?? {})) validateStyleLiteral(channel, value);
    if (expression.fallback !== undefined) {
      validateStyleExpression(expression.fallback, channel, fields);
    }
    return;
  }
  if (expression.op === 'continuous') {
    const field = requireField(fields, expression.field);
    if (field.kind !== 'numeric' && field.kind !== 'datetime-ns') {
      throw new TypeError('Continuous client styles require a numeric or datetime field.');
    }
    if (!Array.isArray(expression.domain) || expression.domain.length !== 2 ||
        !expression.domain.every(Number.isFinite)) {
      throw new TypeError('Continuous client style domains require two finite values.');
    }
    if (!Array.isArray(expression.range) || expression.range.length !== 2) {
      throw new TypeError('Continuous client style ranges require two endpoints.');
    }
    if (typeof expression.range[0] !== typeof expression.range[1]) {
      throw new TypeError('Continuous client style range endpoints must have the same type.');
    }
    if (channel === 'color' && typeof expression.range[0] !== 'string') {
      throw new TypeError('Continuous color styles require #RRGGBB range endpoints.');
    }
    if (channel !== 'color' && typeof expression.range[0] !== 'number') {
      throw new TypeError(`Continuous client style channel "${channel}" requires numeric endpoints.`);
    }
    validateStyleLiteral(channel, expression.range[0]);
    validateStyleLiteral(channel, expression.range[1]);
    return;
  }
  if (expression.op === 'case') {
    if (!Array.isArray(expression.branches)) {
      throw new TypeError('Client case style expressions require a branches array.');
    }
    for (const branch of expression.branches) {
      validatePredicateDefinition(branch.when, fields);
      validateStyleExpression(branch.value, channel, fields);
    }
    if (expression.fallback !== undefined) {
      validateStyleExpression(expression.fallback, channel, fields);
    }
    return;
  }
  throw new TypeError(
    `Unsupported client style expression op "${String((expression as { op?: unknown }).op)}".`,
  );
}

function validateStyleLiteral(channel: ClientStyleChannel, value: ClientStyleValue): void {
  if (channel === 'color') {
    if (typeof value === 'string') parseColor(value);
    else if (!Number.isFinite(value)) throw new TypeError('Client style colors must be finite.');
    return;
  }
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    throw new TypeError(`Client style channel "${channel}" requires a numeric value.`);
  }
}

function validatedPredicate(predicate: ClientDataPredicate, fields: Readonly<Record<string, ClientDataField>>): (row: number) => boolean {
  validatePredicateDefinition(predicate, fields);
  return compilePredicate(predicate, fields, validatedPredicate);
}
