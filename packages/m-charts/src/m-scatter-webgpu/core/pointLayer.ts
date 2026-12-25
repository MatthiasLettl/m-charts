import { getCoverageLevels, type CoveragePhase } from '../../plot-engine/core/coverage.js';
import { WebgpuCoverage } from '../../plot-engine-webgpu/core/coverage.js';
import { FAST_SCATTER_WEBGPU_CULL_SHADER } from './shaders.js';

export interface ScatterPointBuffers {
  readonly rotations: GPUBuffer;
  readonly selected: GPUBuffer;
  readonly sizes: GPUBuffer | null;
  readonly styleBytes: number;
  readonly styles: GPUBuffer;
  readonly stylesHigh: GPUBuffer;
  /** Bytes in `styles` when the styles need two buffers, otherwise 0. */
  readonly styleSplitBytes: number;
  readonly visible: GPUBuffer;
  readonly x: GPUBuffer;
  readonly y: GPUBuffer;
}

/** The points of one plot, or its selected points. */
export interface ScatterPointPass {
  readonly buffers: ScatterPointBuffers;
  readonly height: number;
  readonly maxRadiusPx: number;
  readonly phases: readonly CoveragePhase[];
  readonly uniforms: GPUBuffer;
  readonly width: number;
}

const CULL_BINDINGS = [1, 2, 3, 6, 7, 8] as const;

export function createScatterPointGroup(
  device: GPUDevice, layout: GPUBindGroupLayout, uniforms: GPUBuffer, buffers: ScatterPointBuffers,
  bindings: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8], rows = buffers.selected,
): GPUBindGroup {
  const { rotations, selected, sizes, styleBytes, styles, stylesHigh, styleSplitBytes, visible, x, y } = buffers;
  const resources: Record<number, GPUBufferBinding> = {
    1: { buffer: x },
    2: { buffer: y },
    3: { buffer: styles, size: styleSplitBytes === 0 ? styleBytes : styleSplitBytes },
    4: { buffer: rows },
    5: { buffer: rotations },
    // Unsplit styles leave this binding free for exact sizes of points.
    6: styleSplitBytes !== 0 ? { buffer: stylesHigh, size: styleBytes - styleSplitBytes }
      : sizes !== null ? { buffer: sizes } : { buffer: styles, size: styleBytes },
    7: { buffer: selected },
    8: { buffer: visible },
  };
  return device.createBindGroup({
    entries: [{ binding: 0, resource: { buffer: uniforms } }, ...bindings.map((binding) => ({ binding, resource: resources[binding]! }))],
    layout,
  });
}

/** Draws all points of a plot, except those that later points cover completely. */
export class ScatterPointLayer {
  private readonly coverage: WebgpuCoverage;
  private readonly cullLayout: GPUBindGroupLayout;
  private readonly cullPipeline: GPUComputePipeline;
  private readonly drawPipeline: GPURenderPipeline;

  constructor(private readonly device: GPUDevice, private readonly pointLayout: GPUBindGroupLayout, { constants, module }: {
    readonly constants: Record<string, number>;
    readonly module: GPUShaderModule;
  }) {
    this.coverage = new WebgpuCoverage(device);
    this.cullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: {}, visibility: GPUShaderStage.COMPUTE },
        ...CULL_BINDINGS.map((binding) => ({ binding, buffer: { type: 'read-only-storage' as const }, visibility: GPUShaderStage.COMPUTE })),
      ],
      label: 'm-scatter-webgpu/cull-bindings',
    });
    this.cullPipeline = device.createComputePipeline({
      compute: {
        constants, entryPoint: 'cullMarks',
        module: device.createShaderModule({ code: FAST_SCATTER_WEBGPU_CULL_SHADER, label: 'm-scatter-webgpu/cull-shader' }),
      },
      label: 'm-scatter-webgpu/cull-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.cullLayout, this.coverage.cullLayout] }),
    });
    this.drawPipeline = device.createRenderPipeline({
      fragment: {
        entryPoint: 'pointFragment', module,
        targets: [{
          blend: {
            alpha: { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' },
            color: { dstFactor: 'one-minus-src-alpha', srcFactor: 'src-alpha' },
          },
          format: WebgpuCoverage.format,
        }],
      },
      label: 'm-scatter-webgpu/covered-point-pipeline',
      layout: device.createPipelineLayout({ bindGroupLayouts: [pointLayout] }),
      primitive: { topology: 'triangle-strip' },
      vertex: { constants, entryPoint: 'pointVertex', module },
    });
  }

  get byteLength(): number {
    return this.coverage.byteLength;
  }

  /** Returns one function per phase that adds its commands. All of them have to run before the next `prepare`. */
  prepare({ buffers, height, maxRadiusPx, phases, uniforms, width }: ScatterPointPass): ((encoder: GPUCommandEncoder) => void)[] {
    const { coverage, cullPipeline, device } = this;
    // Turned marks reach further than their size.
    const levelCount = getCoverageLevels(maxRadiusPx * 2 * Math.SQRT2 + 2);
    coverage.prepare(width, height, levelCount, phases);
    const cull = createScatterPointGroup(device, this.cullLayout, uniforms, buffers, CULL_BINDINGS);
    const marks = createScatterPointGroup(device, this.pointLayout, uniforms, buffers, undefined, coverage.rows);
    const draw = (pass: GPURenderPassEncoder) => {
      pass.setPipeline(this.drawPipeline);
      pass.setBindGroup(0, marks);
    };
    return phases.map((phase, index) => (encoder) => coverage.encodePhase(encoder, index, phase, { cull, cullPipeline, draw, levelCount }));
  }

  draw(pass: GPURenderPassEncoder, format: GPUTextureFormat, x: number, y: number): void {
    this.coverage.draw(pass, format, x, y);
  }

  release(): void {
    this.coverage.release();
  }

  destroy(): void {
    this.coverage.destroy();
  }
}
