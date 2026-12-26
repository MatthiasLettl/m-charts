export interface WebgpuTimestampFrame {
  readonly timestampWrites: GPURenderPassTimestampWrites;
  /** For a frame that is not submitted. */
  cancel?(): void;
  resolve(encoder: GPUCommandEncoder): void;
  submitted(): void;
}

interface TimestampSlot {
  busy: boolean;
  readonly first: number;
  readonly readBuffer: GPUBuffer;
}

interface TimestampQueries {
  readonly querySet: GPUQuerySet;
  readonly resolveBuffer: GPUBuffer;
  readonly slots: readonly TimestampSlot[];
}

const SLOT_COUNT = 6;
/** The smallest distance between two results in a buffer. */
const RESOLVE_BYTES = 256;

// All plots on a device share its queries, as some systems only have about a
// hundred query sets for all pages. Null while they are not there.
const queriesByDevice = new WeakMap<GPUDevice, { queries: TimestampQueries | null }>();

export class WebgpuTimestampProfiler {
  private readonly entry: { readonly queries: TimestampQueries | null } | null;
  private disposed = false;
  lastDurationMs: number | undefined;

  /** All profilers of a device share their queries, so the number of slots has no effect anymore. */
  constructor(device: GPUDevice, supported: boolean, slotCount?: number);
  constructor(device: GPUDevice, supported: boolean) {
    this.entry = supported ? getQueries(device) : null;
  }

  get supported(): boolean {
    return this.entry !== null;
  }

  beginFrame(onComplete?: (durationMs: number) => void): WebgpuTimestampFrame | null {
    const queries = this.disposed ? null : this.entry?.queries;
    const slot = queries?.slots.find((candidate) => !candidate.busy);
    if (!queries || slot === undefined) return null;
    const { querySet, resolveBuffer } = queries;
    const { first, readBuffer } = slot;
    slot.busy = true;

    return {
      cancel: () => {
        slot.busy = false;
      },
      resolve: (encoder) => {
        const offset = first / 2 * RESOLVE_BYTES;
        encoder.resolveQuerySet(querySet, first, 2, resolveBuffer, offset);
        encoder.copyBufferToBuffer(resolveBuffer, offset, readBuffer, 0, 16);
      },
      submitted: () => {
        void readBuffer.mapAsync(GPUMapMode.READ).then(() => {
          const [start, end] = new BigUint64Array(readBuffer.getMappedRange());
          readBuffer.unmap();
          slot.busy = false;
          if (this.disposed || end! < start!) return;
          this.lastDurationMs = Number(end! - start!) / 1_000_000;
          onComplete?.(this.lastDurationMs);
        }).catch(() => {
          slot.busy = false;
        });
      },
      timestampWrites: {
        beginningOfPassWriteIndex: first,
        endOfPassWriteIndex: first + 1,
        querySet,
      },
    };
  }

  /** The queries belong to the device. */
  dispose(): void {
    this.disposed = true;
  }
}

function getQueries(device: GPUDevice): { readonly queries: TimestampQueries | null } {
  const known = queriesByDevice.get(device);
  if (known !== undefined) return known;
  const entry: { queries: TimestampQueries | null } = { queries: null };
  queriesByDevice.set(device, entry);
  // A system without a free query set still draws, only without these times.
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('internal');
  const queries = createQueries(device);
  void Promise.all([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()]).then((errors) => {
    if (errors.every((error) => error === null)) entry.queries = queries;
  }, () => undefined);
  return entry;
}

function createQueries(device: GPUDevice): TimestampQueries {
  return {
    querySet: device.createQuerySet({ count: 2 * SLOT_COUNT, label: 'plot-engine-webgpu/timestamps', type: 'timestamp' }),
    resolveBuffer: device.createBuffer({
      label: 'plot-engine-webgpu/timestamp-resolve',
      size: SLOT_COUNT * RESOLVE_BYTES,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.QUERY_RESOLVE,
    }),
    slots: Array.from({ length: SLOT_COUNT }, (_, index) => ({
      busy: false,
      first: 2 * index,
      readBuffer: device.createBuffer({
        label: `plot-engine-webgpu/timestamp-read/${index}`,
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    })),
  };
}
