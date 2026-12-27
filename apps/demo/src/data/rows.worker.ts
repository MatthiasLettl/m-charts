import { benchmarkRowMaker } from './benchmarkRows.ts';
import { flightRowMaker } from './flights.ts';
import { earthMaker } from './lab/earth.ts';
import { flyMaker, launchMaker, pointMaker } from './lab/flock.ts';
import { starColorMaker, starMaker } from './lab/galaxy.ts';
import { homeMaker } from './lab/homes.ts';
import { letterMaker } from './lab/letters.ts';
import { wallRideMaker } from './lab/rides.ts';
import { kelvinCounter } from './lab/rules.ts';
import { swarmMaker } from './lab/swarm.ts';
import { peopleRowMaker } from './people.ts';
import { rideRowMaker } from './rideTable.ts';
import { rowColorMaker } from './rowColors.ts';
import { rowFieldMaker } from './rowFields.ts';
import { createColumns, makeRows, type RowColumns, type RowMaker, sliceColumns } from './rowMaker.ts';
import { CELL_STARTS, groupRows, type OrderPart, sortPart } from './rowOrder.ts';
import { taxiRowMaker } from './taxiRides.ts';
import { turbineRowMaker } from './windTurbines.ts';

const MAKERS = [
  benchmarkRowMaker, earthMaker, flightRowMaker, flyMaker, homeMaker, kelvinCounter, launchMaker, letterMaker, peopleRowMaker, pointMaker, rideRowMaker, rowColorMaker, rowFieldMaker,
  starColorMaker, starMaker, swarmMaker, taxiRowMaker, turbineRowMaker, wallRideMaker,
] as readonly unknown[] as readonly RowMaker<unknown>[];

export interface RowTask {
  /** Without `shared`, the chunk to make and send back, or null for all rows in one piece. Infinity ends the job. */
  readonly chunk: number | null;
  readonly job: number;
  readonly kind: string;
  readonly request: unknown;
  /** Columns that all workers write to, and the number of the next chunk that nobody has started. */
  readonly shared?: SharedRows;
}
export interface SharedRows {
  /** For rows in an order: where their cells start in each chunk. */
  readonly cellStarts?: Uint32Array;
  readonly columns: RowColumns;
  readonly next: Int32Array;
  /** When all chunks are there: where the sorted rows go, and what is sorted together. */
  readonly sorting?: { readonly parts: readonly OrderPart[]; readonly sorted: RowColumns };
}
/** No columns after the last chunk. */
export interface RowAnswer {
  readonly chunk: number | null;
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
  const send = (columns: RowColumns) => scope.postMessage({ chunk, columns, job }, Object.values(columns).map(({ buffer }) => buffer as ArrayBuffer));
  if (chunk === null) {
    send(makeRows(maker, request));
    return;
  }
  if (chunk === Infinity) {
    // The next job may have begun.
    if (current?.job === job) current = null;
    return;
  }
  if (current?.job !== job) current = { ...maker.start(request), job };
  const { fill, starts } = current;
  const chunks = starts.length - 1;
  if (shared !== undefined) {
    const { cellStarts, columns, next, sorting } = shared;
    for (let step = Atomics.add(next, 0, 1); step < (sorting?.parts.length ?? chunks); step = Atomics.add(next, 0, 1)) {
      if (sorting !== undefined) {
        sortPart(columns, sorting.sorted, maker.order!, starts, cellStarts!, sorting.parts[step]!);
        continue;
      }
      const slice = sliceColumns(columns, starts[step]!, starts[step + 1]!);
      fill(step, slice);
      if (cellStarts !== undefined) groupRows(slice, maker.order!, cellStarts.subarray(step * CELL_STARTS, (step + 1) * CELL_STARTS));
    }
    // What the rows were made from may be large. Rows that still have to be sorted need it once more.
    if (cellStarts === undefined || sorting !== undefined) current = null;
    scope.postMessage({ chunk, job });
    return;
  }
  if (chunk >= chunks) {
    scope.postMessage({ chunk, job });
    return;
  }
  const columns = createColumns(maker.getColumns(request), starts[chunk + 1]! - starts[chunk]!, (bytes) => new ArrayBuffer(bytes));
  fill(chunk, columns);
  send(columns);
};
