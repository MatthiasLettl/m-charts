import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { prepareRowKernels } from '../../plot-engine/core/rowKernels.js';
import { getSourceColumn } from './fieldDecoding.js';
import { createClientDataFingerprint } from './fingerprint.js';
import { createEvaluation, extendEvaluation } from './evaluation.js';
import { createCachedClientDataViewEvaluator } from './evaluator.js';
import { createFieldRenewal } from './renewedValues.js';
import { assertRowMask, combineRowMasks, getRowMaskCount, GrowingRowMask, isLinkedRowMask, isPreviewRowMask, markLinkedRowMask, rowMaskLength, type RowMask } from './rowMask.js';
import type {
  ClientDataSet,
  ClientDataView,
  ClientDataViewChangeEvent,
  ClientDataViewChangeOperation,
  ClientDataViewChangeTarget,
  ClientDataViewEvaluation,
  ClientDataViewListener,
  ClientDataViewState,
  CreateClientDataViewOptions,
} from './types.js';

type EventName = 'change' | 'filterchange' | 'stylechange' | 'transformationchange';

const viewAccess = new WeakMap<ClientDataView, {
  checkRowMask(mask: RowMask | null): void;
  getFilterMask(): RowMask;
  releaseRowMask(mask: RowMask | null): void;
  startStream(): void;
  /** Adds the rows of a stream. */
  append(fields: ClientDataSet['fields'], rowCount: number, mask?: RowMask | null): ClientDataViewEvaluation;
}>();

/**
 * @internal The fields have new rows behind the ones that the view has already. Only these are evaluated, unless a
 * transformation needs all of them. Nobody gets an event, as the state stays the same. A row mask hides new rows, unless
 * `mask` replaces it with one that only differs in them.
 */
export function appendClientViewRows(
  view: ClientDataView, fields: ClientDataSet['fields'], rowCount: number, mask?: RowMask | null,
): ClientDataViewEvaluation {
  return viewAccess.get(view)!.append(fields, rowCount, mask);
}

/** @internal The view of a stream. Its rows only come from `appendClientViewRows`, so nothing can replace their values. */
export function createStreamedClientView(options: CreateClientDataViewOptions): ClientDataView {
  const view = createClientDataView(options);
  viewAccess.get(view)!.startStream();
  return view;
}

/** @internal Rows that pass the view's own filters, without its row mask. */
export function getClientViewFilterMask(view: ClientDataView): RowMask | undefined {
  return viewAccess.get(view)?.getFilterMask();
}

/** @internal Throws when the view would refuse this row mask. Nothing changes. */
export function checkClientViewRowMask(view: ClientDataView, mask: RowMask | null): void {
  viewAccess.get(view)?.checkRowMask(mask);
}

/** @internal Remove a row mask, unless the view is disposed or has another mask by now. */
export function releaseClientViewRowMask(view: ClientDataView, mask: RowMask | null): void {
  viewAccess.get(view)?.releaseRowMask(mask);
}

export function createClientDataView(options: CreateClientDataViewOptions): ClientDataView {
  let state = freezeState(createInitialState(options));
  let dataset = options.dataset;
  /** With the arrays of the application, also when they came again with other values. */
  let givenDataset = dataset;
  const renewal = createFieldRenewal(dataset.fields);
  let evaluator = createCachedClientDataViewEvaluator(dataset);
  let rowMask: RowMask | null = null;
  /** The same rows, with room for the ones that a stream has added since. */
  let longRowMask: RowMask | null = null;
  let shownMask = new GrowingRowMask('intersect');
  /** Masked evaluations and the results of the view's own state behind them. */
  const unmasked = new WeakMap<ClientDataViewEvaluation, ClientDataViewEvaluation>();
  let mutationSequence = 0;
  let staging = false;
  let disposed = false;
  let isStream = false;
  const validators = new Set<Parameters<ClientDataView['validateWith']>[0]>();
  const listeners = new Map<EventName, Set<ClientDataViewListener>>();
  let cachedEvaluation: ClientDataViewEvaluation | null = null;
  // The first filter should already find all cores at work.
  void prepareRowKernels(Object.values(dataset.fields).map(getSourceColumn));

  function evaluate(nextState: ClientDataViewState): ClientDataViewEvaluation {
    return withRowMask(evaluator.evaluate(nextState));
  }

  // The mask comes last, so linked charts never change transformed values or
  // styles, and a new mask costs no filter pass.
  function withRowMask(evaluation: ClientDataViewEvaluation): ClientDataViewEvaluation {
    if (longRowMask === null) return evaluation;
    const { fields, metrics, revision, styles } = evaluation;
    // Without own filters, linked views have one mask and share what changes in it.
    const activeMask = isLinkedRowMask(longRowMask) && metrics.activeRowCount === dataset.rowCount
      ? longRowMask
      : isStream ? shownMask.combine([evaluation.activeMask, longRowMask], dataset.rowCount) : combineRowMasks(evaluation.activeMask, longRowMask, 'intersect');
    if (isPreviewRowMask(longRowMask)) markLinkedRowMask(activeMask, true);
    const masked = createEvaluation({
      activeMask, fields, metrics: { ...metrics, activeRowCount: getRowMaskCount(activeMask) }, revision, styles,
    });
    unmasked.set(masked, evaluation);
    return masked;
  }

  function commit(
    next: Omit<ClientDataViewState, 'revision'>,
    target: ClientDataViewChangeTarget,
    operation: ClientDataViewChangeOperation,
    targetId?: string,
    origin: 'import' | 'local' = 'local',
    stateChanged = true,
  ): void {
    if (disposed) throw new Error('Client data view is disposed.');
    const previousState = state;
    const nextState: ClientDataViewState = freezeState(cloneState({
      ...next,
      revision: previousState.revision + 1,
    }));
    // Validate and materialize once before publishing the state. The renderer's
    // change listener can then consume the same cached result without a second
    // full scan of a multi-million-row dataset.
    if (staging) { state = nextState; return; }
    // A row mask reuses the rows, transformations and styles of the state, also those of a worker.
    const current = stateChanged ? null : cachedEvaluation;
    const goBack = evaluator.remember();
    const nextEvaluation = current === null
      ? evaluate(nextState)
      : withRowMask(extendEvaluation(unmasked.get(current) ?? current, { revision: nextState.revision }));
    try { for (const validator of validators) validator(nextEvaluation, nextState); }
    catch (error) { goBack(); throw error; }
    // A row mask leaves the state as it is, so a running replaceStateAsync stays valid.
    if (stateChanged) mutationSequence += 1;
    state = nextState;
    cachedEvaluation = nextEvaluation;
    const event: ClientDataViewChangeEvent = {
      operation,
      origin,
      previousState,
      state,
      target,
      ...(targetId === undefined ? {} : { targetId }),
    };
    publish(event);
  }

  async function replaceStateAsync(next: ClientDataViewState): Promise<boolean> {
    if (disposed) throw new Error('Client data view is disposed.');
    if (staging) throw new Error('replaceStateAsync cannot run inside batchAsync.');
    if (options.asyncEvaluator === undefined) {
      commit(next, 'state', 'replace', undefined, 'import');
      return true;
    }
    const token = ++mutationSequence;
    let nextState = freezeState(cloneState({ ...next, revision: state.revision + 1 }));
    let nextEvaluation: Awaited<ReturnType<NonNullable<CreateClientDataViewOptions['asyncEvaluator']>['evaluate']>>;
    try { nextEvaluation = await options.asyncEvaluator.evaluate(dataset, nextState); }
    catch (error) { if (disposed || token !== mutationSequence) return false; throw error; }
    if (disposed || token !== mutationSequence) return false;
    if (nextState.revision !== state.revision + 1) {
      // Row masks changed meanwhile.
      nextState = freezeState({ ...nextState, revision: state.revision + 1 });
      nextEvaluation = extendEvaluation(nextEvaluation, { revision: nextState.revision });
    }
    nextEvaluation = withRowMask(nextEvaluation);
    for (const validator of validators) validator(nextEvaluation, nextState);
    const previousState = state;
    state = nextState;
    cachedEvaluation = nextEvaluation;
    publish({ previousState, state, target: 'state', operation: 'replace', origin: 'import' });
    return true;
  }

  function updateById<T extends { readonly id: string }>(
    values: readonly T[],
    id: string,
    replacement: T,
    label: string,
  ): readonly T[] {
    const index = values.findIndex((value) => value.id === id);
    if (index < 0) throw new TypeError(`Unknown client ${label} "${id}".`);
    const next = [...values];
    next[index] = { ...replacement, id };
    return next;
  }

  function removeById<T extends { readonly id: string }>(
    values: readonly T[],
    id: string,
    label: string,
  ): readonly T[] {
    if (!values.some((value) => value.id === id)) {
      throw new TypeError(`Unknown client ${label} "${id}".`);
    }
    return values.filter((value) => value.id !== id);
  }

  const pendingEvents: ClientDataViewChangeEvent[] = [];
  let publishing = false;
  function publish(event: ClientDataViewChangeEvent): void {
    pendingEvents.push(event);
    if (publishing) return;
    publishing = true;
    try {
      while (pendingEvents.length > 0) {
        const payload = pendingEvents.shift()!;
        const names: EventName[] = ['change'];
        if (payload.target !== 'state') names.push(`${payload.target}change`);
        // Snapshot subscriptions before notifying. Reentrant mutations are
        // delivered after every subscriber has seen the current revision.
        const subscribers = names.flatMap((name) => [...(listeners.get(name) ?? [])]);
        for (const listener of subscribers) {
          try {
            listener(payload);
          } catch (error) {
            try {
              if (options.onListenerError !== undefined) options.onListenerError(error, payload);
              else console.error('Client data-view listener failed after state committed.', error);
            } catch (reportingError) {
              console.error('Client data-view error handler failed.', reportingError);
            }
          }
        }
      }
    } finally {
      publishing = false;
    }
  }

  function reorderById<T extends { readonly id: string }>(
    values: readonly T[],
    ids: readonly string[],
    label: string,
  ): readonly T[] {
    if (ids.length !== values.length || new Set(ids).size !== ids.length) {
      throw new TypeError(`Client ${label} reorder must contain every ID exactly once.`);
    }
    const byId = new Map(values.map((value) => [value.id, value]));
    return ids.map((id) => {
      const value = byId.get(id);
      if (value === undefined) {
        throw new TypeError(`Unknown client ${label} "${id}" in reorder.`);
      }
      return value;
    });
  }

  const view: ClientDataView = {
    get dataset() { return givenDataset; },
    dispose() { disposed = true; mutationSequence += 1; options.asyncEvaluator?.dispose?.(); listeners.clear(); validators.clear(); },
    updateFields(fields, datasetVersion) {
      if (staging) throw new Error('updateFields cannot run inside batchAsync.');
      if (isStream) throw new Error('The fields of a stream come with its batches.');
      const oldDataset = dataset; const oldGivenDataset = givenDataset; const oldEvaluator = evaluator;
      // Without a field, any array can have other values.
      const isAnything = Object.keys(fields).length === 0;
      dataset = { ...dataset, fields: renewal.merge(dataset.fields, isAnything ? givenDataset.fields : fields), datasetVersion: datasetVersion ?? dataset.datasetVersion };
      if (datasetVersion === undefined && dataset.datasetVersion?.startsWith('content-v1-')) {
        const originalIdentity = dataset.datasetVersion.split(':fields-')[0]!;
        dataset = { ...dataset, datasetVersion: `${originalIdentity}:fields-${createClientDataFingerprint(dataset)}` };
      }
      givenDataset = { ...dataset, fields: { ...givenDataset.fields, ...fields } };
      evaluator = !isAnything && renewal.canTell(fields) ? evaluator.replace(dataset) : createCachedClientDataViewEvaluator(dataset);
      // A listener may call this again.
      renewal.remember(fields);
      try { commit({ ...state, datasetVersion: dataset.datasetVersion }, 'state', 'replace'); }
      catch (error) { dataset = oldDataset; givenDataset = oldGivenDataset; evaluator = oldEvaluator; throw error; }
    },
    replaceStateAsync,
    async batchAsync(action) {
      if (staging) throw new Error('Nested async batches are unavailable.');
      const original = state;
      let next: ClientDataViewState;
      staging = true;
      try {
        const result = action() as unknown;
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new TypeError('batchAsync action must be synchronous.');
        next = state;
      } finally { state = original; staging = false; }
      return replaceStateAsync(next!);
    },
    validateWith(validator) {
      validator(cachedEvaluation ??= evaluate(state), state);
      validators.add(validator);
      return () => validators.delete(validator);
    },
    addFilter(filter) {
      commit({ ...state, filters: [...state.filters, filter] }, 'filter', 'add', filter.id);
    },
    addStyle(style) {
      commit({ ...state, styles: [...state.styles, style] }, 'style', 'add', style.id);
    },
    addTransformation(transformation) {
      commit(
        { ...state, transformations: [...state.transformations, transformation] },
        'transformation',
        'add',
        transformation.id,
      );
    },
    evaluate() {
      cachedEvaluation ??= evaluate(state);
      return cachedEvaluation;
    },
    exportState: () => cloneState(state),
    getFilters: () => state.filters,
    getState: () => state,
    getStyles: () => state.styles,
    getTransformations: () => state.transformations,
    on(event, listener) {
      const eventListeners = listeners.get(event) ?? new Set<ClientDataViewListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
      return () => eventListeners.delete(listener);
    },
    removeFilter(id) {
      commit(
        { ...state, filters: removeById(state.filters, id, 'filter') },
        'filter',
        'remove',
        id,
      );
    },
    removeStyle(id) {
      commit(
        { ...state, styles: removeById(state.styles, id, 'style') },
        'style',
        'remove',
        id,
      );
    },
    removeTransformation(id) {
      commit(
        {
          ...state,
          transformations: removeById(state.transformations, id, 'transformation'),
        },
        'transformation',
        'remove',
        id,
      );
    },
    reorderFilters(ids) {
      commit(
        { ...state, filters: reorderById(state.filters, ids, 'filter') },
        'filter',
        'reorder',
      );
    },
    reorderStyles(ids) {
      commit(
        { ...state, styles: reorderById(state.styles, ids, 'style') },
        'style',
        'reorder',
      );
    },
    reorderTransformations(ids) {
      commit(
        {
          ...state,
          transformations: reorderById(state.transformations, ids, 'transformation'),
        },
        'transformation',
        'reorder',
      );
    },
    replaceState(nextState) {
      const { revision: _revision, ...replacement } = cloneState(nextState);
      void _revision;
      commit(replacement, 'state', 'replace', undefined, 'import');
    },
    setRowMask(mask) {
      if (staging) throw new Error('setRowMask cannot run inside batchAsync.');
      if (mask === rowMask) return;
      if (mask !== null) assertRowMask(mask, dataset.rowCount);
      const known = [rowMask, longRowMask] as const;
      rowMask = longRowMask = mask;
      shownMask = new GrowingRowMask('intersect');
      try { commit(state, 'filter', 'replace', undefined, 'local', false); }
      catch (error) { [rowMask, longRowMask] = known; throw error; }
    },
    updateFilter(id, filter) {
      commit(
        { ...state, filters: updateById(state.filters, id, filter, 'filter') },
        'filter',
        'update',
        id,
      );
    },
    updateStyle(id, style) {
      commit(
        { ...state, styles: updateById(state.styles, id, style, 'style') },
        'style',
        'update',
        id,
      );
    },
    updateTransformation(id, transformation) {
      commit(
        {
          ...state,
          transformations: updateById(
            state.transformations,
            id,
            transformation,
            'transformation',
          ),
        },
        'transformation',
        'update',
        id,
      );
    },
  };
  viewAccess.set(view, {
    append(fields, rowCount, mask) {
      if (disposed) throw new Error('Client data view is disposed.');
      isStream = true;
      dataset = givenDataset = { ...dataset, fields, rowCount };
      if (mask !== undefined) rowMask = longRowMask = mask;
      else if (longRowMask !== null) longRowMask = extendColumn(longRowMask, rowMaskLength(rowCount));
      const previous = cachedEvaluation;
      const evaluation = evaluator.append(dataset, state);
      cachedEvaluation = withRowMask(evaluation);
      if (previous !== null && cachedEvaluation !== evaluation && continues(evaluation, unmasked.get(previous) ?? null)) markAppended(cachedEvaluation, previous);
      return cachedEvaluation;
    },
    checkRowMask(mask) {
      if (disposed) throw new Error('Client data view is disposed.');
      if (staging) throw new Error('setRowMask cannot run inside batchAsync.');
      const evaluation = view.evaluate();
      const previousMask = longRowMask;
      longRowMask = mask;
      try {
        const revision = state.revision + 1;
        const next = withRowMask(extendEvaluation(unmasked.get(evaluation) ?? evaluation, { revision }));
        for (const validator of validators) validator(next, freezeState({ ...state, revision }));
      } finally { longRowMask = previousMask; }
    },
    getFilterMask() {
      const evaluation = view.evaluate();
      return (unmasked.get(evaluation) ?? evaluation).activeMask;
    },
    releaseRowMask(mask) {
      if (!disposed && mask !== null && rowMask === mask) view.setRowMask(null);
    },
    startStream() { isStream = true; },
  });
  return view;
}

function createInitialState(options: CreateClientDataViewOptions): ClientDataViewState {
  return cloneState({
    datasetKey: options.state?.datasetKey ?? options.dataset.datasetKey,
    datasetVersion: options.state?.datasetVersion ?? options.dataset.datasetVersion,
    filters: options.state?.filters ?? [],
    revision: 0,
    sourceStyleMode: options.state?.sourceStyleMode ?? 'preserve',
    styles: options.state?.styles ?? [],
    transformations: options.state?.transformations ?? [],
    version: 1,
  });
}

function cloneState(state: ClientDataViewState): ClientDataViewState {
  const copy = typeof structuredClone === 'function' ? structuredClone(state) : JSON.parse(JSON.stringify(state)) as ClientDataViewState;
  return { ...copy, version: copy.version === 1 && requiresExtendedState(copy) ? 2 : copy.version };
}

// Configuration is small, detached JSON data; resident typed columns are never frozen.
function freezeState<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeState(child);
    Object.freeze(value);
  }
  return value;
}

function requiresExtendedState(state: ClientDataViewState): boolean {
  const extended = new Set(['calculate', 'compare', 'contains', 'startsWith', 'endsWith', 'field']);
  const visit = (value: unknown): boolean => {
    if (value === null || typeof value !== 'object') return false;
    if ('op' in value && extended.has(String(value.op))) return true;
    return Object.values(value).some(visit);
  };
  return state.filters.some((f) => f.stage === 'transformed') || visit(state.filters) || visit(state.transformations) || visit(state.styles);
}
