import { benchmarkRowMaker } from './benchmarkRows.ts';
import { flightRowMaker } from './flights.ts';
import { rideRowMaker } from './rideTable.ts';
import { rowFieldMaker } from './rowFields.ts';
import { createColumns, type RowColumns, type RowMaker, sliceColumns } from './rowMaker.ts';
import { taxiRowMaker } from './taxiRides.ts';
import { turbineRowMaker } from './windTurbines.ts';

const MAKERS = [benchmarkRowMaker, flightRowMaker, rideRowMaker, rowFieldMaker, taxiRowMaker, turbineRowMaker] as readonly unknown[] as readonly RowMaker<unknown>[];

export interface RowTask {
  /** Without `shared`, the chunk to make and send back. */
  readonly chunk: number;
  readonly job: number;
  readonly kind: string;
  readonly request: unknown;
  /** Columns that all workers write to, and the number of the next chunk that nobody has started. */
  readonly shared?: { readonly columns: RowColumns; readonly next: Int32Array };
}
/** No columns after the last chunk. */
export interface RowAnswer {
  readonly chunk: number;
  readonly columns?: RowColumns;
  readonly job: number;
}

const scope = self as unknown as {
  onmessage: (event: MessageEvent<RowTask>) => void;
  postMessage(answer: RowAnswer, transfer?: Transferable[]): void;
};
let current: (ReturnType<RowMaker<unknown>['start']> & { readonly job: number }) | null = null;

scope.onmessage = ({ data: { chunk, job, kind, request, shared } }) => {
  const maker = MAKERS.find((candidate) => candidate.kind === kind)!;
  if (current?.job !== job) current = { ...maker.start(request), job };
  const { fill, starts } = current;
  const chunks = starts.length - 1;
  if (shared !== undefined) {
    for (let next = Atomics.add(shared.next, 0, 1); next < chunks; next = Atomics.add(shared.next, 0, 1)) {
      fill(next, sliceColumns(shared.columns, starts[next]!, starts[next + 1]!));
    }
    scope.postMessage({ chunk, job });
    return;
  }
  if (chunk >= chunks) {
    scope.postMessage({ chunk, job });
    return;
  }
  const columns = createColumns(maker.getColumns(request), starts[chunk + 1]! - starts[chunk]!, (bytes) => new ArrayBuffer(bytes));
  fill(chunk, columns);
  scope.postMessage({ chunk, columns, job }, Object.values(columns).map(({ buffer }) => buffer as ArrayBuffer));
};
