export type ClientDataFieldKind =
  | 'numeric'
  | 'datetime-ns'
  | 'categorical'
  | 'boolean';

/** JSON-serializable scalar used by exported filter and style state. */
export type ClientDataScalar = boolean | number | string;
/** Resident columns may additionally use bigint for lossless datetime-ns values. */
export type ClientDataValue = ClientDataScalar | bigint | null | undefined;
export type ClientDataFieldValues = ArrayLike<ClientDataValue>;

export interface ClientDataField {
  /** How the values are read: as numbers, categories, booleans or times. */
  readonly kind: ClientDataFieldKind;
  /** One value per source row. After you write other values into the same array, call `updateFields` of the view, which remembers its results. */
  readonly values: ClientDataFieldValues;
}

export interface ClientDataSet {
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  readonly fields: Readonly<Record<string, ClientDataField>>;
  readonly rowCount: number;
}

/** A serializable expression; invalid arithmetic produces null, never infinity. */
export type ClientDataExpression =
  | { readonly op: 'field'; readonly field: string }
  | { readonly op: 'literal'; readonly value: ClientDataScalar | null }
  | { readonly op: 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo' | 'power' | 'min' | 'max'; readonly left: ClientDataExpression; readonly right: ClientDataExpression }
  | { readonly op: 'abs' | 'negate' | 'log' | 'log10' | 'sqrt' | 'exp' | 'round' | 'floor' | 'ceil' | 'lower' | 'upper' | 'trim'; readonly input: ClientDataExpression }
  | { readonly op: 'coalesce' | 'concat'; readonly args: readonly ClientDataExpression[] }
  | { readonly op: 'case'; readonly branches: readonly { readonly when: ClientDataPredicate; readonly value: ClientDataExpression }[]; readonly fallback: ClientDataExpression };

export type ClientDataPredicate =
  | { readonly op: 'compare'; readonly left: ClientDataExpression; readonly right: ClientDataExpression; readonly comparison: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' }
  | { readonly op: 'contains' | 'startsWith' | 'endsWith'; readonly field: string; readonly value: string; readonly caseSensitive?: boolean }
  | { readonly op: 'and'; readonly args: readonly ClientDataPredicate[] }
  | { readonly op: 'or'; readonly args: readonly ClientDataPredicate[] }
  | { readonly op: 'not'; readonly arg: ClientDataPredicate }
  | {
      readonly op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte';
      readonly field: string;
      readonly value: ClientDataScalar;
    }
  | {
      readonly op: 'between';
      readonly field: string;
      readonly min: ClientDataScalar;
      readonly max: ClientDataScalar;
      readonly inclusive?: boolean;
    }
  | {
      readonly op: 'in' | 'notIn';
      readonly field: string;
      readonly values: readonly ClientDataScalar[];
    }
  | {
      readonly op: 'pointInPolygon';
      readonly points: readonly { readonly x: number; readonly y: number }[];
      readonly xField: string;
      readonly yField: string;
    }
  | { readonly op: 'isNull' | 'isValid'; readonly field: string };

export interface ClientDataFilter {
  /** Defaults to source. Transformed filters do not feed back into differences. */
  readonly stage?: 'source' | 'transformed';
  /** `false` keeps it in the list without using it. */
  readonly enabled?: boolean;
  /** Unique id among all filters, transformations and styles. */
  readonly id: string;
  /** Rows that match stay visible. */
  readonly predicate: ClientDataPredicate;
}

export interface ClientDataAffineTransformation {
  readonly enabled?: boolean;
  readonly factor: number;
  /** Unique id among all filters, transformations and styles. */
  readonly id: string;
  readonly input: string;
  readonly offset: number;
  readonly op: 'affine';
  readonly output: string;
}

export interface ClientDataDifferenceTransformation {
  readonly direction: 'backward' | 'forward';
  readonly enabled?: boolean;
  /** Unique id among all filters, transformations and styles. */
  readonly id: string;
  readonly input: string;
  readonly missingValue?: 'null' | 'zero';
  readonly op: 'difference';
  readonly orderBy?: string;
  readonly output: string;
  readonly partitionBy?: readonly string[];
}

export type ClientDataTransformation =
  | { readonly op: 'calculate'; readonly id: string; readonly enabled?: boolean; readonly output: string; readonly expression: ClientDataExpression }
  | ClientDataAffineTransformation
  | ClientDataDifferenceTransformation;

export type ClientStyleChannel = 'color' | 'opacity' | 'rotation' | 'shape' | 'size';
export type ClientStyleValue = number | string;

export type ClientStyleExpression =
  | { readonly op: 'field'; readonly field: string }
  | { readonly op: 'constant'; readonly value: ClientStyleValue }
  | {
      readonly op: 'categorical';
      readonly field: string;
      /** Keys use the canonical `${type}:${value}` form or the plain string form. */
      readonly values?: Readonly<Record<string, ClientStyleValue>>;
      readonly fallback?: ClientStyleExpression;
    }
  | { readonly op: 'hashedColor'; readonly field: string }
  | {
      readonly clamp?: boolean;
      readonly domain: readonly [number, number];
      readonly field: string;
      readonly op: 'continuous';
      readonly range: readonly [ClientStyleValue, ClientStyleValue];
    }
  | {
      readonly branches: readonly {
        readonly value: ClientStyleExpression;
        readonly when: ClientDataPredicate;
      }[];
      readonly fallback?: ClientStyleExpression;
      readonly op: 'case';
    };

export interface ClientStyleRule {
  /** Color, opacity, size, shape or rotation to set. */
  readonly channels: Partial<Readonly<Record<ClientStyleChannel, ClientStyleExpression>>>;
  /** `false` keeps it in the list without using it. */
  readonly enabled?: boolean;
  /** Unique id among all filters, transformations and styles. */
  readonly id: string;
  /** Only styles rows that match. Styles all rows without it. */
  readonly when?: ClientDataPredicate;
}

export interface ClientDataViewState {
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  readonly filters: readonly ClientDataFilter[];
  readonly revision: number;
  readonly sourceStyleMode?: 'ignore' | 'preserve';
  readonly styles: readonly ClientStyleRule[];
  readonly transformations: readonly ClientDataTransformation[];
  readonly version: 1 | 2;
}

export type ClientDataViewChangeTarget = 'filter' | 'state' | 'style' | 'transformation';
export type ClientDataViewChangeOperation =
  | 'add'
  | 'remove'
  | 'reorder'
  | 'replace'
  | 'update';

export interface ClientDataViewChangeEvent {
  readonly operation: ClientDataViewChangeOperation;
  readonly origin: 'import' | 'local';
  readonly previousState: ClientDataViewState;
  readonly state: ClientDataViewState;
  readonly target: ClientDataViewChangeTarget;
  readonly targetId?: string;
}

export interface ClientDataViewEvaluationMetrics {
  readonly activeRowCount: number;
  /** Evaluator used for this materialized local projection. */
  readonly backend: 'typescript';
  readonly durationMs: number;
  readonly filterMs: number;
  readonly rowCount: number;
  readonly styleMs: number;
  readonly transformationMs: number;
}

export interface ClientComputedStyleChannel<TArray extends ArrayBufferView> {
  /** Present when one unconditional rule assigns this value to every resident row. */
  readonly constant?: number;
  readonly assigned: Uint8Array;
  readonly values: TArray;
}

export interface ClientComputedStyles {
  readonly color?: ClientComputedStyleChannel<Uint32Array>;
  readonly opacity?: ClientComputedStyleChannel<Float32Array>;
  readonly rotation?: ClientComputedStyleChannel<Float32Array>;
  readonly shape?: ClientComputedStyleChannel<Uint8Array>;
  readonly size?: ClientComputedStyleChannel<Float32Array>;
}

export interface ClientDataViewEvaluation {
  readonly activeMask: Uint32Array;
  readonly activeSourceIndices: Uint32Array;
  readonly fields: Readonly<Record<string, ClientDataField>>;
  readonly metrics: ClientDataViewEvaluationMetrics;
  readonly revision: number;
  readonly styles: ClientComputedStyles;
}

export type ClientDataViewListener = (event: ClientDataViewChangeEvent) => void;
export type ClientDataViewUnsubscribe = () => void;

export interface ClientDataAsyncEvaluator {
  evaluate(dataset: ClientDataSet, state: ClientDataViewState): Promise<ClientDataViewEvaluation>;
  dispose?(): void;
}

export interface ClientDataView {
  /** The columns this view reads. They are never changed. */
  readonly dataset: ClientDataSet;
  /** Adds a filter at the end of the list. Throws when the id is taken. */
  addFilter(filter: ClientDataFilter): void;
  /** Adds a style rule at the end of the list. Later rules win. */
  addStyle(style: ClientStyleRule): void;
  /** Adds a calculated field at the end of the list. Later steps can read it. */
  addTransformation(transformation: ClientDataTransformation): void;
  /**
   * Runs the current filters, calculations and styles and returns the result. On a cross-origin isolated page, results with a million
   * rows and more can be in shared memory.
   */
  evaluate(): ClientDataViewEvaluation;
  /** Reject a mutation before it becomes visible to any subscriber. */
  validateWith(validator: (evaluation: ClientDataViewEvaluation, state: ClientDataViewState) => void): ClientDataViewUnsubscribe;
  /** A detached copy of the state that can be stored as JSON. */
  exportState(): ClientDataViewState;
  /** The current filters, in order, as a frozen snapshot. */
  getFilters(): readonly ClientDataFilter[];
  /** The current state as a frozen snapshot. */
  getState(): Readonly<ClientDataViewState>;
  /** The current style rules, in order, as a frozen snapshot. */
  getStyles(): readonly ClientStyleRule[];
  /** The current transformations, in order, as a frozen snapshot. */
  getTransformations(): readonly ClientDataTransformation[];
  /** Calls the listener after a change. Returns a function that stops listening. */
  on(
    event: 'change' | 'filterchange' | 'stylechange' | 'transformationchange',
    listener: ClientDataViewListener,
  ): ClientDataViewUnsubscribe;
  /** Removes the filter with this id. */
  removeFilter(id: string): void;
  /** Removes the style rule with this id. */
  removeStyle(id: string): void;
  /** Removes the transformation with this id. */
  removeTransformation(id: string): void;
  /** Puts the filters in this order. Pass every id once. */
  reorderFilters(ids: readonly string[]): void;
  /** Puts the style rules in this order. Pass every id once. */
  reorderStyles(ids: readonly string[]): void;
  /** Puts the transformations in this order. Pass every id once. */
  reorderTransformations(ids: readonly string[]): void;
  /** Replaces the whole state in one step, for example with a stored one. */
  replaceState(state: ClientDataViewState): void;
  /** Atomic worker evaluation. Resolves false if superseded by another mutation. */
  replaceStateAsync(state: ClientDataViewState): Promise<boolean>;
  /** Stage ordinary mutations synchronously, evaluate once in the configured worker. */
  batchAsync(action: () => void): Promise<boolean>;
  /**
   * Replace same-row metadata columns; attached plots validate their mappings first. Pass the same arrays again after you wrote
   * other values into them. Only what follows from these columns is worked out again. An empty object
   * works everything out again.
   */
  updateFields(fields: Readonly<Record<string, ClientDataField>>, datasetVersion?: string): void;
  /** Releases the optional evaluator and all subscriptions. Dispose plots first. */
  dispose(): void;
  /**
   * Show only the marked rows, in addition to the view's own filters. One bit
   * per source row, least significant bit first; `null` removes the mask. The
   * view keeps the array, so pass a new one for each change. Transformations
   * and styles keep the values they have without the mask, and `exportState()`
   * does not contain it. Emits `change` and `filterchange` with the operation
   * `replace` and no `targetId`.
   */
  setRowMask(mask: Uint32Array | null): void;
  /** Replaces the filter with this id and keeps its position. */
  updateFilter(id: string, filter: ClientDataFilter): void;
  /** Replaces the style rule with this id and keeps its position. */
  updateStyle(id: string, style: ClientStyleRule): void;
  /** Replaces the transformation with this id and keeps its position. */
  updateTransformation(id: string, transformation: ClientDataTransformation): void;
}

/**
 * Same type as `ClientDataView`. The package root also exports a
 * `ClientDataView` namespace, which hides the interface there.
 */
export type ClientDataViewInstance = ClientDataView;

export interface CreateClientDataViewOptions {
  /** Evaluates in a worker instead of on the main thread. */
  readonly asyncEvaluator?: ClientDataAsyncEvaluator;
  /** Receives subscriber errors after commit; other subscribers still run. Defaults to console.error. */
  readonly onListenerError?: (error: unknown, event: ClientDataViewChangeEvent) => void;
  /** The columns the view reads. */
  readonly dataset: ClientDataSet;
  /** Filters, transformations and styles to start with. */
  readonly state?: Partial<Omit<ClientDataViewState, 'revision' | 'version'>>;
}
