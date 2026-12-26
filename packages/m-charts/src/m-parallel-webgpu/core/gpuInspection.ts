import type { ParallelInspectionQuery } from '../../m-parallel/core/inspection.js';
import { promptGpuSignal } from '../../plot-engine-webgpu/core/gpuWork.js';
import { ParallelGpuHoverOverlay } from './gpuHoverOverlay.js';
import type { ParallelGpuPage } from './gpuPages.js';
import { PARALLEL_WEBGPU_HOVER_SHADER } from './shaders.js';

const HOVER_UNIFORM_BYTES = 64;
/** Fewer rows are drawn on the overlay canvas without the GPU. */
const OVERLAY_ROWS = 4_096;

interface HoverScratch {
  bindings: {
    bindGroup: GPUBindGroup; mask: GPUBuffer | null; overlayKeys?: GPUBuffer; pipeline: GPUComputePipeline;
    sourceBindGroup?: GPUBindGroup; values: GPUBuffer;
  }[];
  groups: GPUBuffer;
  read: GPUBuffer;
  result: GPUBuffer;
  uniformData: ArrayBuffer;
  uniforms: GPUBuffer;
}

export interface ParallelGpuHit {
  distancePx: number;
  /** Version of the overlay that already shows these rows, if any. */
  preparedVersion?: number;
  sourceIndex: number;
  sourceIndices: Uint32Array;
}

/** Finds rows under the pointer among the rows in graphics memory. */
export class ParallelGpuInspection {
  private readonly distancePipeline: GPUComputePipeline;
  private readonly sourcePipeline: GPUComputePipeline;
  private readonly hoverLayout: GPUBindGroupLayout;
  private overlay: ParallelGpuHoverOverlay | null = null;
  private scratch: HoverScratch | undefined;
  private disposed = false;

  constructor(
    private readonly device: GPUDevice, private readonly format: GPUTextureFormat, private readonly axes: GPUBuffer,
  ) {
    const entry = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry =>
      ({ binding, buffer: { type }, visibility: GPUShaderStage.COMPUTE });
    this.hoverLayout = device.createBindGroupLayout({
      entries: [
        entry(0, 'read-only-storage'), entry(1, 'read-only-storage'), entry(2, 'uniform'), entry(3, 'storage'), entry(4, 'storage'),
        entry(8, 'read-only-storage'),
      ],
      label: 'parallel hover bindings',
    });
    const module = device.createShaderModule({ code: PARALLEL_WEBGPU_HOVER_SHADER, label: 'parallel hover shader' });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [this.hoverLayout] });
    this.distancePipeline = device.createComputePipeline({ compute: { entryPoint: 'findDistance', module }, label: 'parallel hover distance', layout });
    this.sourcePipeline = device.createComputePipeline({ compute: { entryPoint: 'findSource', module }, label: 'parallel hover source', layout });
  }

  /** The nearest row and all rows within the radius of the query. `mask` has a bit for each visible row, or is null if all are. */
  async find(
    pages: readonly ParallelGpuPage[], mask: GPUBuffer | null, recordCount: number, axisCount: number, query: ParallelInspectionQuery,
    pairRange: { count: number; start: number }, canvas: { height: number; width: number },
  ): Promise<ParallelGpuHit | null> {
    if (pairRange.count === 0 || pages.length === 0) return null;
    const { device } = this;
    const groupCount = pages.reduce((count, page) => count + Math.ceil(page.count / 256), 0);
    // One bit per row: bounded readback with no cap on matched rows.
    const resultBytes = 16 + Math.ceil(recordCount / 32) * 4;
    const uniformStride = Math.max(HOVER_UNIFORM_BYTES, device.limits.minUniformBufferOffsetAlignment);
    const uniformBytes = pages.length * uniformStride;
    const scratch = this.takeScratch(groupCount * 16, resultBytes, uniformBytes);
    const { bindings, groups, read, result, uniformData, uniforms } = scratch;
    try {
      const encoder = device.createCommandEncoder({ label: 'parallel hover lookup and projection' });
      const overlay = recordCount >= OVERLAY_ROWS ? this.overlay ??= new ParallelGpuHoverOverlay(device, this.format) : null;
      const prepared = overlay?.prepare(encoder, canvas.width, canvas.height, axisCount);
      const pipeline = overlay?.pickingPipeline ?? this.distancePipeline;
      const overlayKeys = (prepared?.entries[1]?.resource as GPUBufferBinding | undefined)?.buffer;
      let groupOffset = 0;
      pages.forEach((page, index) => {
        const offset = index * uniformStride;
        const integers = new Uint32Array(uniformData, offset, HOVER_UNIFORM_BYTES / 4);
        const floats = new Float32Array(uniformData, offset, HOVER_UNIFORM_BYTES / 4);
        integers.set([page.count, page.start, axisCount, pairRange.start]);
        floats.set([query.axisPosition, query.normalizedValue, query.plotWidthPx, query.plotHeightPx], 4);
        integers.set([pairRange.count, groupOffset, groupCount], 8);
        floats[11] = query.maxDistancePx * query.maxDistancePx;
        integers.set([prepared?.resolution ?? 0, page.rowStep, page.columnStep, mask === null ? 0 : 1], 12);
        groupOffset += Math.ceil(page.count / 256);
        const cached = bindings[index];
        if (cached?.values === page.values && cached.mask === mask && cached.pipeline === pipeline && cached.overlayKeys === overlayKeys) return;
        const entries: GPUBindGroupEntry[] = [
          { binding: 0, resource: { buffer: page.values } },
          { binding: 1, resource: { buffer: this.axes } },
          { binding: 2, resource: { buffer: uniforms, offset, size: HOVER_UNIFORM_BYTES } },
          { binding: 3, resource: { buffer: result } },
          { binding: 4, resource: { buffer: groups } },
          { binding: 8, resource: { buffer: mask ?? this.axes } },
        ];
        bindings[index] = {
          bindGroup: device.createBindGroup({
            entries: [...entries, ...(prepared?.entries ?? [])],
            layout: overlay?.pickingPipeline.getBindGroupLayout(0) ?? this.hoverLayout,
          }),
          mask, overlayKeys, pipeline, values: page.values,
          ...(index === 0 ? { sourceBindGroup: device.createBindGroup({ entries, layout: this.hoverLayout }) } : {}),
        };
      });
      device.queue.writeBuffer(uniforms, 0, uniformData, 0, uniformBytes);
      encoder.clearBuffer(result);
      let pass = encoder.beginComputePass({ label: 'parallel hover distance pass' });
      pass.setPipeline(pipeline);
      pages.forEach((page, index) => {
        pass.setBindGroup(0, bindings[index]!.bindGroup);
        pass.dispatchWorkgroups(Math.ceil(page.count / 256));
      });
      pass.end();
      pass = encoder.beginComputePass({ label: 'parallel hover source pass' });
      pass.setPipeline(this.sourcePipeline);
      pass.setBindGroup(0, bindings[0]!.sourceBindGroup!);
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(result, 0, read, 0, resultBytes);
      device.queue.submit([encoder.finish()]);
      await promptGpuSignal(device.queue, read.mapAsync(GPUMapMode.READ, 0, resultBytes));
      // Submitted work cannot be revoked. Skip reading the rows when the
      // pointer or the view has moved on.
      if (this.disposed || query.isCurrent?.() === false) return null;
      const mapped = read.getMappedRange(0, resultBytes);
      const words = new Uint32Array(mapped);
      const distancePx = Math.sqrt(new Float32Array(mapped, 0, 1)[0]!);
      const sourceIndex = words[1]!;
      if (sourceIndex >= recordCount || distancePx > query.maxDistancePx) return null;
      const sourceIndices = new Uint32Array(words[2]!);
      expandHoverMask(words, sourceIndices);
      return { distancePx, preparedVersion: prepared?.version, sourceIndex, sourceIndices };
    } finally {
      read.unmap();
      if (this.disposed || this.scratch !== undefined) destroyScratch(scratch);
      else this.scratch = scratch;
    }
  }

  /** Draws rows that `find` has returned on another canvas. */
  drawGroup(
    canvas: HTMLCanvasElement, pages: readonly ParallelGpuPage[], mask: GPUBuffer | null, recordCount: number, axisCount: number,
    sourceIndices: Uint32Array, preparedVersion: number | undefined, color: readonly number[],
  ): void {
    this.overlay ??= new ParallelGpuHoverOverlay(this.device, this.format);
    if (preparedVersion !== undefined && this.overlay.drawPrepared(canvas, preparedVersion, axisCount, color)) return;
    const membership = new Uint32Array(4 + Math.ceil(recordCount / 32));
    for (let index = 0; index < sourceIndices.length; index++) {
      const row = sourceIndices[index]!;
      membership[4 + (row >>> 5)]! |= 1 << (row & 31);
    }
    this.overlay.draw(canvas, { axisBuffer: this.axes, axisCount, color, mask, membership, pages });
  }

  dispose(): void {
    this.disposed = true;
    this.overlay?.dispose();
    if (this.scratch !== undefined) destroyScratch(this.scratch);
    this.scratch = undefined;
  }

  /** Leases buffers, because overlapping lookups cannot share mapped ones. */
  private takeScratch(groupBytes: number, resultBytes: number, uniformBytes: number): HoverScratch {
    const { scratch } = this;
    this.scratch = undefined;
    if (scratch !== undefined) {
      if (scratch.groups.size >= groupBytes && scratch.result.size >= resultBytes && scratch.uniforms.size >= uniformBytes) return scratch;
      destroyScratch(scratch);
    }
    const buffer = (label: string, size: number, usage: number) =>
      this.device.createBuffer({ label: `parallel hover ${label}`, size: Math.max(16, size), usage });
    return {
      bindings: [],
      groups: buffer('groups', groupBytes, GPUBufferUsage.STORAGE),
      read: buffer('readback', resultBytes, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ),
      result: buffer('result', resultBytes, GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE),
      uniformData: new ArrayBuffer(uniformBytes),
      uniforms: buffer('uniforms', uniformBytes, GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM),
    };
  }
}

function destroyScratch({ groups, read, result, uniforms }: HoverScratch): void {
  for (const buffer of [groups, read, result, uniforms]) buffer.destroy();
}

/** Lists the rows behind a header of four words, in order. */
function expandHoverMask(result: Uint32Array, matches: Uint32Array): void {
  let matchIndex = 0;
  for (let word = 4; word < result.length; word++) {
    let bits = result[word]!;
    while (bits !== 0) {
      matches[matchIndex++] = (word - 4) * 32 + 31 - Math.clz32(bits & -bits);
      bits = (bits & (bits - 1)) >>> 0;
    }
  }
}
