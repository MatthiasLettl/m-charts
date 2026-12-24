import { selectWebgpuFeatures } from './context.js';
export interface SharedGpuDiagnostics {
  /** Bytes of column data on the shared device. */
  readonly columnBytes: number;
  /** Column buffers on the shared device. */
  readonly columnCount: number;
  /** Plots that currently use the shared device. */
  readonly plotCount: number;
  /** Bytes that the plots would hold in addition without sharing. */
  readonly savedBytes: number;
}

/** Lets several WebGPU plots use one device and one copy of equal columns. */
export interface SharedGpu {
  /** Graphics card, memory in use and connected charts. */
  getDiagnostics(): SharedGpuDiagnostics;
}

/** @internal */
export interface SharedGpuLease {
  readonly adapter: GPUAdapter;
  readonly device: GPUDevice;
  /** Reuse a buffer made from the same source array with the same layout. */
  shareColumn<T extends SharedGpuColumn>(
    source: object,
    layout: string,
    create: () => Promise<T>,
  ): Promise<{ readonly column: T; readonly created: boolean; release(): void }>;
  /** Also returns the columns that the plot still has. */
  release(): void;
}

interface SharedGpuColumn {
  readonly buffer: GPUBuffer;
}

interface ColumnEntry {
  bytes: number;
  readonly column: Promise<SharedGpuColumn>;
  references: number;
}

interface DeviceEntry {
  readonly columns: Map<object, Map<string, ColumnEntry>>;
  readonly ready: Promise<{ adapter: GPUAdapter; device: GPUDevice }>;
  references: number;
}

class SharedGpuDevice implements SharedGpu {
  private entry: DeviceEntry | null = null;

  getDiagnostics(): SharedGpuDiagnostics {
    const columns = [...this.entry?.columns.values() ?? []].flatMap((layouts) => [...layouts.values()]);
    return {
      columnBytes: columns.reduce((total, column) => total + column.bytes, 0),
      columnCount: columns.length,
      plotCount: this.entry?.references ?? 0,
      savedBytes: columns.reduce((total, column) => total + column.bytes * (column.references - 1), 0),
    };
  }

  async acquire(gpu: GPU, powerPreference: GPUPowerPreference): Promise<SharedGpuLease> {
    const entry = this.entry ??= this.open(gpu, powerPreference);
    entry.references += 1;
    // A plot that fails to start cannot return its columns itself.
    const columns = new Set<() => void>();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      for (const releaseColumn of columns) releaseColumn();
      entry.references -= 1;
      if (entry.references > 0) return;
      if (this.entry === entry) this.entry = null;
      void entry.ready.then(({ device }) => device.destroy(), () => undefined);
    };
    try {
      const { adapter, device } = await entry.ready;
      return {
        adapter,
        device,
        release,
        shareColumn: (source, layout, create) => shareColumn(entry, columns, source, layout, create),
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  private open(gpu: GPU, powerPreference: GPUPowerPreference): DeviceEntry {
    const forget = () => {
      // A lost device cannot be reused. The next plot opens a new one.
      if (this.entry === entry) this.entry = null;
    };
    const ready = (async () => {
      const adapter = await gpu.requestAdapter({ powerPreference });
      if (adapter === null) throw new Error('No GPU adapter was returned.');
      const device = await adapter.requestDevice({
        requiredFeatures: selectWebgpuFeatures(adapter, true),
        // Later plots may hold more rows than the first one.
        requiredLimits: {
          maxBufferSize: adapter.limits.maxBufferSize,
          maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        },
      });
      void device.lost.then(forget);
      return { adapter, device };
    })();
    const entry: DeviceEntry = { columns: new Map(), ready, references: 0 };
    ready.catch(forget);
    return entry;
  }
}

async function shareColumn<T extends SharedGpuColumn>(
  device: DeviceEntry,
  leased: Set<() => void>,
  source: object,
  layout: string,
  create: () => Promise<T>,
) {
  const layouts = device.columns.get(source) ?? new Map<string, ColumnEntry>();
  device.columns.set(source, layouts);
  const existing = layouts.get(layout);
  const entry: ColumnEntry = existing ?? { bytes: 0, column: create(), references: 0 };
  layouts.set(layout, entry);
  entry.references += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    leased.delete(release);
    entry.references -= 1;
    if (entry.references > 0) return;
    layouts.delete(layout);
    if (layouts.size === 0 && device.columns.get(source) === layouts) device.columns.delete(source);
    void entry.column.then(({ buffer }) => buffer.destroy(), () => undefined);
  };
  leased.add(release);
  try {
    const column = await entry.column as T;
    entry.bytes = column.buffer.size;
    return { column, created: existing === undefined, release };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * Pass the result as `sharedGpu` to every plot of a page that should share a
 * device. The device closes when the last plot is disposed and opens again on
 * demand. Do not change a typed array in place while a plot shows it.
 */
export function createSharedGpu(): SharedGpu {
  return new SharedGpuDevice();
}

/** @internal */
export function acquireSharedGpu(
  shared: SharedGpu,
  gpu: GPU,
  powerPreference: GPUPowerPreference,
): Promise<SharedGpuLease> {
  if (!(shared instanceof SharedGpuDevice)) {
    throw new TypeError('sharedGpu must come from createSharedGpu().');
  }
  return shared.acquire(gpu, powerPreference);
}
