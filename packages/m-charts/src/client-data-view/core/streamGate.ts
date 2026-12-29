import { appendClientViewRows, createClientDataView } from './controller.js';
import type { ClientDataFields } from './growingFields.js';
import type { RowMask } from './rowMask.js';
import type { ClientDataView } from './types.js';

/** The rows that a chart shows from now on. Without a `mask`, its view keeps the one that it has. */
export interface AdmittedRows {
  readonly mask?: RowMask | null;
  readonly rowCount: number;
}

/** @internal What a plot link does for the stream of one of its charts. */
export interface StreamHost {
  admit(): AdmittedRows;
  /** More rows are there, or the last one is. */
  grow(): void;
}

interface StreamGateOptions<Rows> {
  /** Shows the rows that `take` returns. */
  flush(): Promise<void> | void;
  getReceivedCount(): number;
  getShownCount(): number;
  isDisposed(): boolean;
  /** The first rows as the view of the chart has them, also those that still wait. Only charts whose selections go on in new rows need it. */
  readRows?(rowCount: number): Rows;
}

const gates = new WeakMap<object, StreamGate<unknown>>();

/** @internal Undefined for a chart without a stream, or without a client view. */
export function getStreamGate<Rows>(plot: object): StreamGate<Rows> | undefined {
  return gates.get(plot) as StreamGate<Rows> | undefined;
}

/**
 * @internal Holds back the rows of a stream until its plot link knows which of
 * them the selections of the other charts show. Without a link, no row waits.
 */
export class StreamGate<Rows = never> {
  /** False after the last row. */
  isOpen = true;
  private failure: { readonly error: unknown } | null = null;
  private host: StreamHost | null = null;
  private running: Promise<void> | null = null;
  private wake: () => void = () => {};

  constructor(private readonly options: StreamGateOptions<Rows>) {}

  register(plot: object): void {
    gates.set(plot, this);
  }

  get isLinked(): boolean {
    return this.host !== null;
  }

  get receivedCount(): number {
    return this.options.getReceivedCount();
  }

  /** Null for a link that is gone. */
  setHost(host: StreamHost | null): void {
    this.host = host;
    if (host === null) void this.showLater();
  }

  take(): AdmittedRows {
    return this.host?.admit() ?? { rowCount: this.receivedCount };
  }

  readRows(rowCount: number): Rows {
    return this.options.readRows!(rowCount);
  }

  /** For new rows of the stream. */
  flush(): Promise<void> | void {
    this.host?.grow();
    return this.show();
  }

  /** For rows that the link lets through later. Nobody waits for them but the end of the stream. */
  async showLater(): Promise<void> {
    try { await this.show(); } catch (error) { this.failure ??= { error }; }
    this.wake();
  }

  /** Settles when the chart shows the last row, or after an abort. */
  async finish(signal: AbortSignal): Promise<void> {
    this.close();
    const { getShownCount, isDisposed } = this.options;
    const wake = () => { this.wake(); };
    signal.addEventListener('abort', wake);
    try {
      while (this.isLinked && this.failure === null && !signal.aborted && !isDisposed() && getShownCount() < this.receivedCount) {
        await new Promise<void>((resolve) => { this.wake = resolve; });
      }
    } finally { signal.removeEventListener('abort', wake); }
    if (this.failure !== null) throw this.failure.error;
    signal.throwIfAborted();
  }

  /** No more rows arrive, so that the other charts do not wait for this one. */
  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.host?.grow();
  }

  /** One after the other. */
  private show(): Promise<void> | void {
    if (this.running !== null) return this.running.then(() => this.show());
    const work = this.options.flush();
    if (work === undefined) return;
    this.running = work.finally(() => { this.running = null; });
    return this.running;
  }
}

/**
 * @internal A second view for a chart of a stream, with the same filters and formulas but without a row mask. It can have
 * rows that the chart does not show yet. The result stays the same object until the filters or formulas change.
 */
export function createUnmaskedBinding<T extends { readonly view: ClientDataView }>(binding: T): (fields: ClientDataFields, rowCount: number) => T {
  let known: { readonly binding: T; readonly key: string } | null = null;
  return (fields, rowCount) => {
    const { filters, transformations } = binding.view.getState();
    const key = JSON.stringify([filters, transformations]);
    if (known?.key !== key) {
      known = { binding: { ...binding, view: createClientDataView({ dataset: { fields, rowCount }, state: { filters, transformations } }) }, key };
    } else if (known.binding.view.dataset.rowCount < rowCount) appendClientViewRows(known.binding.view, fields, rowCount);
    return known.binding;
  };
}
