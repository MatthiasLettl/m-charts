import { projectClientField } from '../../client-data-view/core/encoding.js';
import { shareEpochs } from '../../client-data-view/core/fieldAccess.js';
import { createListField } from '../../client-data-view/core/growingFields.js';
import type { ClientDataField } from '../../client-data-view/core/types.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import type { ParallelFastAxisMetadata, ParallelFastDatetimeNsAxisMetadata } from './types.js';

/** Marks a row without a time. */
const NO_TIME = -(2n ** 63n);

/** The exact times of an axis. Kernels read them, and a text for each of them would take ten times the memory. */
export interface AxisTimes {
  readonly epochs: BigInt64Array;
  /** Whether every row has one. */
  readonly isWhole: boolean;
}

type TimeAxis = Omit<ParallelFastDatetimeNsAxisMetadata, 'epochNsValues'>;

const knownTimes = new WeakMap<ParallelFastAxisMetadata, { readonly axis: TimeAxis; readonly times: AxisTimes }>();

/** Null when one of them does not fit into 64 bits. */
export function readAxisTimes(values: ArrayLike<unknown>, readTime: (row: number) => bigint | null): AxisTimes | null {
  const epochs = createSharedArray(BigInt64Array, values.length);
  if (values instanceof BigInt64Array && !values.includes(NO_TIME)) {
    // A copy, because an application can use its array again.
    epochs.set(values);
    return { epochs, isWhole: true };
  }
  if (values instanceof Float64Array) {
    // The lower and the upper half of each time take a tenth of the time of a bigint.
    const words = new Int32Array(epochs.buffer);
    for (let row = 0; row < values.length; row += 1) {
      const time = Math.trunc(values[row]!);
      if (!(Math.abs(time) < 2 ** 63)) {
        // Throws for a number that is no time.
        readTime(row);
        return null;
      }
      const high = Math.floor(time / 2 ** 32);
      words[row * 2] = time - high * 2 ** 32;
      words[row * 2 + 1] = high;
    }
    return { epochs, isWhole: true };
  }
  let isWhole = true;
  for (let row = 0; row < values.length; row += 1) {
    const time = readTime(row);
    if (time === null) isWhole = false;
    else if (time === NO_TIME || BigInt.asIntN(64, time) !== time) return null;
    epochs[row] = time ?? NO_TIME;
  }
  return { epochs, isWhole };
}

export function createTimeField({ epochs, isWhole }: AxisTimes): ClientDataField {
  return isWhole ? { kind: 'datetime-ns', values: epochs }
    : shareEpochs(createListField('datetime-ns', epochs.length, (row) => epochs[row] === NO_TIME ? null : epochs[row]), epochs);
}

/** Milliseconds since `origin`, or since the first time, which comes back as well. */
export function encodeAxisTimes(times: AxisTimes, origin: bigint | null): { readonly origin: bigint; readonly values: Float64Array } {
  const { encoding, values } = projectClientField(createTimeField(times), [], { kind: 'datetime-ns', ...(origin !== null && { datetimeOriginNs: String(origin) }) });
  return { origin: BigInt(encoding.datetimeOriginNs!), values: values as Float64Array };
}

/** Writes the text of every time when somebody asks for the list of them. */
export function createTimeMetadata(axis: TimeAxis, times: AxisTimes): ParallelFastDatetimeNsAxisMetadata {
  let texts: (string | undefined)[] | undefined;
  const result = Object.defineProperty({ ...axis }, 'epochNsValues', {
    configurable: true, enumerable: true, get: () => texts ??= Array.from(times.epochs, (epoch) => epoch === NO_TIME ? undefined : String(epoch)),
  }) as ParallelFastDatetimeNsAxisMetadata;
  knownTimes.set(result, { axis, times });
  return result;
}

/** A changed copy. A plain one would write the texts of all times. */
export function changeAxisMetadata(
  metadata: ParallelFastAxisMetadata | undefined, changes: Partial<ParallelFastAxisMetadata>, times = getAxisTimes(metadata),
): ParallelFastAxisMetadata {
  const { axis } = metadata && knownTimes.get(metadata) || {};
  if (axis === undefined || times === undefined || 'epochNsValues' in changes) return { ...axis ?? metadata, ...changes } as ParallelFastAxisMetadata;
  return createTimeMetadata({ ...axis, ...changes } as TimeAxis, times);
}

export const getAxisTimes = (metadata: ParallelFastAxisMetadata | undefined): AxisTimes | undefined => metadata && knownTimes.get(metadata)?.times;

/** Undefined when a row has no exact time. */
export function readAxisTime(metadata: ParallelFastDatetimeNsAxisMetadata, row: number): bigint | undefined {
  const epochs = getAxisTimes(metadata)?.epochs;
  const time = epochs === undefined ? metadata.epochNsValues[row] : epochs[row];
  return time === undefined || time === NO_TIME ? undefined : BigInt(time);
}
