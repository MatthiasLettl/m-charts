import type { CoverageWordPhase } from '../../plot-engine/core/coverage.js';
import { WebgpuCoverage } from '../../plot-engine-webgpu/core/coverage.js';
import { STRIP_CELLS, type MarkCuts } from '../../m-scatter/core/markCuts.js';
import { FAST_SCATTER_WEBGPU_CUT_SHADER } from './shaders.js';

const IMAGE_FORMAT = 'rgba16float';
const PART_BYTES = 256;
/** What shaders read of them. */
const PART_SIZE = 48;

interface Pipelines {
  readonly band: GPURenderPipeline;
  readonly cutLayout: GPUBindGroupLayout;
  readonly table: GPUComputePipeline;
  readonly tableLayout: GPUBindGroupLayout;
  readonly image: GPURenderPipeline;
}

/** Plots of a device share them. Null while they are built beside the page. */
const pipelines = new WeakMap<GPUDevice, Pipelines | null>();

async function createPipelines(device: GPUDevice, pointLayout: GPUBindGroupLayout): Promise<Pipelines> {
  const { COMPUTE, FRAGMENT, VERTEX } = GPUShaderStage;
  const label = 'm-scatter-webgpu/cuts';
  const module = device.createShaderModule({ code: FAST_SCATTER_WEBGPU_CUT_SHADER, label });
  const cutLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, buffer: { hasDynamicOffset: true }, visibility: COMPUTE | FRAGMENT | VERTEX },
      { binding: 1, texture: { sampleType: 'uint' }, visibility: VERTEX },
    ],
    label,
  });
  const partLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, buffer: { hasDynamicOffset: true }, visibility: COMPUTE | FRAGMENT | VERTEX }], label,
  });
  const tableLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, texture: { sampleType: 'unfilterable-float' }, visibility: COMPUTE },
      { binding: 1, storageTexture: { format: 'r32uint' }, visibility: COMPUTE },
    ],
    label,
  });
  const primitive = { topology: 'triangle-strip' } as const;
  const [band, image, table] = await Promise.all([
    device.createRenderPipelineAsync({
      fragment: {
        entryPoint: 'pointFragment', module,
        targets: [{
          blend: {
            alpha: { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' }, color: { dstFactor: 'one-minus-src-alpha', srcFactor: 'src-alpha' },
          },
          format: WebgpuCoverage.format,
        }],
      },
      label, layout: device.createPipelineLayout({ bindGroupLayouts: [pointLayout, cutLayout] }), primitive, vertex: { entryPoint: 'bandVertex', module },
    }),
    device.createRenderPipelineAsync({
      fragment: {
        entryPoint: 'sampleFragment', module,
        targets: [{ blend: { alpha: { dstFactor: 'one', srcFactor: 'one' }, color: { dstFactor: 'one', srcFactor: 'one' } }, format: IMAGE_FORMAT }],
      },
      label, layout: device.createPipelineLayout({ bindGroupLayouts: [pointLayout, partLayout] }), primitive, vertex: { entryPoint: 'sampleVertex', module },
    }),
    device.createComputePipelineAsync({
      compute: { entryPoint: 'findCuts', module }, label,
      layout: device.createPipelineLayout({ bindGroupLayouts: [pointLayout, partLayout, tableLayout] }),
    }),
  ]);
  return { band, cutLayout, image, table, tableLayout };
}

interface Targets {
  readonly image: GPUTexture;
  readonly parts: GPUBuffer;
  readonly table: GPUTexture;
}

/** The image and the table of `markCuts.ts` for one plot at a time. */
export class WebgpuMarkCuts {
  private targets: Targets | null = null;

  constructor(private readonly device: GPUDevice, private readonly pointLayout: GPUBindGroupLayout) {}

  /** Whether marks can be cut. The first call builds what that takes beside the page. */
  get isReady(): boolean {
    const { device } = this;
    if (!pipelines.has(device)) {
      pipelines.set(device, null);
      createPipelines(device, this.pointLayout).then((built) => pipelines.set(device, built), () => undefined);
    }
    return (pipelines.get(device) ?? null) !== null;
  }

  get byteLength(): number {
    const { targets } = this;
    return targets === null ? 0 : targets.image.width * targets.image.height * 8 + targets.table.width * targets.table.height * 4 + targets.parts.size;
  }

  /** Returns what adds the commands for rows of the image and for the table, and what draws the rows of each phase. */
  prepare(points: GPUBindGroup, cuts: MarkCuts, start: number, end: number, sortedStep: number, phases: readonly CoverageWordPhase[]): {
    readonly draw: (pass: GPURenderPassEncoder, index: number) => void;
    readonly encodeSample: (encoder: GPUCommandEncoder, first: number, count: number) => void;
    readonly encodeTable: (encoder: GPUCommandEncoder) => void;
    readonly sampledRows: number;
  } {
    const { device } = this;
    const { band, cutLayout, image, table, tableLayout } = pipelines.get(device)!;
    const { bands, cellPx, columns, margin, radiusPx, rows, rungsPx } = cuts;
    const [width, height] = [columns + margin, Math.ceil(rows / STRIP_CELLS)];
    const targets = this.targets = this.ensureTargets([columns, rows], [width, height], (phases.length + 1) * PART_BYTES);
    const step = sortedStep * cuts.sampleStep;
    const first = start - start % step;
    const words = new Uint32Array((phases.length + 1) * PART_BYTES / 4);
    const floats = new Float32Array(words.buffer);
    for (const [index, part] of [{ start: first, step }, ...phases].entries()) {
      const at = index * PART_BYTES / 4;
      floats.set(rungsPx, at);
      words.set([columns, rows, margin, bands], at + 4);
      floats.set([cellPx, radiusPx], at + 8);
      words.set([part.start, part.step], at + 10);
    }
    device.queue.writeBuffer(targets.parts, 0, words);
    const part = { binding: 0, resource: { buffer: targets.parts, size: PART_SIZE } };
    const imageView = targets.image.createView();
    const tableView = targets.table.createView();
    const cutGroup = device.createBindGroup({ entries: [part, { binding: 1, resource: tableView }], layout: cutLayout });
    const partGroup = device.createBindGroup({ entries: [part], layout: image.getBindGroupLayout(1) });
    const tableGroup = device.createBindGroup({ entries: [{ binding: 0, resource: imageView }, { binding: 1, resource: tableView }], layout: tableLayout });
    return {
      draw: (pass, index) => {
        pass.setPipeline(band);
        pass.setBindGroup(0, points);
        pass.setBindGroup(1, cutGroup, [(index + 1) * PART_BYTES]);
        // See `bandVertex`.
        pass.draw(bands * 6 - 2, phases[index]!.count);
      },
      encodeSample: (encoder, firstSample, count) => {
        const imagePass = encoder.beginRenderPass({
          colorAttachments: [{ clearValue: [0, 0, 0, 0], loadOp: firstSample === 0 ? 'clear' : 'load', storeOp: 'store', view: imageView }],
          label: 'm-scatter-webgpu/cut-image',
        });
        imagePass.setViewport(0, 0, columns, rows, 0, 1);
        imagePass.setPipeline(image);
        imagePass.setBindGroup(0, points);
        imagePass.setBindGroup(1, partGroup, [0]);
        imagePass.draw(4, count, 0, firstSample);
        imagePass.end();
      },
      encodeTable: (encoder) => {
        const tablePass = encoder.beginComputePass({ label: 'm-scatter-webgpu/cut-table' });
        tablePass.setPipeline(table);
        // The table does not read them, but the groups after them do not move.
        tablePass.setBindGroup(0, points);
        tablePass.setBindGroup(1, partGroup, [0]);
        tablePass.setBindGroup(2, tableGroup);
        tablePass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        tablePass.end();
      },
      sampledRows: Math.ceil((end - first) / step),
    };
  }

  /** Frees the textures. The next `prepare` creates them again. */
  release(): void {
    const { targets } = this;
    this.targets = null;
    for (const resource of [targets?.image, targets?.table, targets?.parts]) resource?.destroy();
  }

  private ensureTargets(image: readonly [number, number], table: readonly [number, number], size: number): Targets {
    const { device, targets } = this;
    if (targets !== null && targets.image.width >= image[0] && targets.image.height >= image[1] &&
      targets.table.width >= table[0] && targets.table.height >= table[1] && targets.parts.size >= size) return targets;
    this.release();
    const { COPY_DST, UNIFORM } = GPUBufferUsage;
    const { RENDER_ATTACHMENT, STORAGE_BINDING, TEXTURE_BINDING } = GPUTextureUsage;
    const create = (format: GPUTextureFormat, [width, height]: readonly [number, number], before: GPUTexture | undefined, usage: number) => device.createTexture({
      format, label: 'm-scatter-webgpu/cuts', size: [Math.max(width, before?.width ?? 0), Math.max(height, before?.height ?? 0)], usage: usage | TEXTURE_BINDING,
    });
    return {
      image: create(IMAGE_FORMAT, image, targets?.image, RENDER_ATTACHMENT),
      parts: device.createBuffer({ label: 'm-scatter-webgpu/cuts', size: Math.max(size * 2, targets?.parts.size ?? 0), usage: COPY_DST | UNIFORM }),
      table: create('r32uint', table, targets?.table, STORAGE_BINDING),
    };
  }
}
