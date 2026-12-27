import { getCoverageLevels, type CoveragePhasePart } from '../../plot-engine/core/coverage.js';
import { WebgpuCoverage } from '../../plot-engine-webgpu/core/coverage.js';
import type { MarkCuts } from '../../m-scatter/core/markCuts.js';
import { WebgpuMarkCuts } from './markCuts.js';
import type { ScatterPointStyles } from './pointStyles.js';
import { FAST_SCATTER_WEBGPU_CULL_SHADER } from './shaders.js';

export interface ScatterPointBuffers {
  /** How to read them, for `getPointConstants`. */
  readonly modes: { readonly x: number; readonly y: number };
  readonly selected: GPUBuffer;
  readonly styles: ScatterPointStyles;
  readonly visible: GPUBuffer;
  readonly x: GPUBuffer;
  readonly y: GPUBuffer;
}

/** The points of one plot, or its selected points. */
export interface ScatterPointPass {
  readonly buffers: ScatterPointBuffers;
  /** Cuts the marks of the parts that go above each other. */
  readonly cuts?: {
    readonly end: number;
    readonly marks: MarkCuts;
    /** Rows of the image that a step can have. */
    readonly maxSampledRows: number;
    readonly sortedStep: number;
    readonly start: number;
  };
  readonly height: number;
  readonly maxRadiusPx: number;
  readonly parts: readonly CoveragePhasePart[];
  readonly uniforms: GPUBuffer;
  readonly width: number;
}

export interface ScatterPointStep {
  readonly encode: (encoder: GPUCommandEncoder) => void;
  /** Null for what cuts need before the first part. */
  readonly part: CoveragePhasePart | null;
  readonly sampledRows?: number;
}

/** Buffers of the points that compute shaders read. */
export const CULL_BINDINGS = [1, 2, 3, 5, 6, 7] as const;

/** Tells a shader that goes through all rows how to read them. */
export const getPointConstants = ({ modes, styles }: ScatterPointBuffers): Record<string, number> =>
  ({ STYLE_FLAGS: styles.uniform[0], X_MODE: modes.x, Y_MODE: modes.y });

/** Keeps the pipelines for each combination of constants. */
export class ScatterRowPipelines {
  private readonly pipelines = new Map<string, GPUComputePipeline>();

  private module: GPUShaderModule | null = null;

  constructor(
    private readonly device: GPUDevice, private readonly code: string, private readonly entryPoint: string,
    private readonly bindGroupLayouts: GPUBindGroupLayout[],
  ) {}

  get(constants: Record<string, number>): GPUComputePipeline {
    const { bindGroupLayouts, code, device, entryPoint } = this;
    const label = `m-scatter-webgpu/${entryPoint}`;
    const key = Object.values(constants).join();
    let pipeline = this.pipelines.get(key);
    if (pipeline === undefined) {
      this.module ??= device.createShaderModule({ code, label });
      pipeline = device.createComputePipeline({
        compute: { constants, entryPoint, module: this.module }, label, layout: device.createPipelineLayout({ bindGroupLayouts }),
      });
      this.pipelines.set(key, pipeline);
    }
    return pipeline;
  }
}

export function createScatterPointGroup(
  device: GPUDevice, layout: GPUBindGroupLayout, uniforms: GPUBuffer, buffers: ScatterPointBuffers,
  bindings: readonly number[] = [1, 2, 3, 4, 5, 6, 7], rows = buffers.selected,
): GPUBindGroup {
  const { selected, styles: { colors, forms }, visible, x, y } = buffers;
  // Styles that are not there are not read, but every binding needs a buffer.
  const resources: Record<number, GPUBufferBinding> = {
    1: { buffer: x },
    2: { buffer: y },
    3: { buffer: colors ?? visible },
    4: { buffer: rows },
    5: { buffer: forms ?? visible },
    6: { buffer: selected },
    7: { buffer: visible },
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
  private readonly cullPipelines: ScatterRowPipelines;
  private readonly cuts: WebgpuMarkCuts;
  private readonly drawPipeline: GPURenderPipeline;

  constructor(private readonly device: GPUDevice, private readonly pointLayout: GPUBindGroupLayout, module: GPUShaderModule) {
    this.coverage = new WebgpuCoverage(device);
    this.cuts = new WebgpuMarkCuts(device, pointLayout);
    this.cullLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, buffer: {}, visibility: GPUShaderStage.COMPUTE },
        ...CULL_BINDINGS.map((binding) => ({ binding, buffer: { type: 'read-only-storage' as const }, visibility: GPUShaderStage.COMPUTE })),
      ],
      label: 'm-scatter-webgpu/cull-bindings',
    });
    this.cullPipelines = new ScatterRowPipelines(device, FAST_SCATTER_WEBGPU_CULL_SHADER, 'cullMarks', [this.cullLayout, this.coverage.cullLayout]);
    this.drawPipeline = device.createRenderPipeline({
      depthStencil: WebgpuCoverage.depthStencil,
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
      vertex: { entryPoint: 'pointVertex', module },
    });
  }

  get byteLength(): number {
    return this.coverage.byteLength + this.cuts.byteLength;
  }

  /** See `WebgpuMarkCuts.isReady`. */
  get canCut(): boolean {
    return this.cuts.isReady;
  }

  /** Returns the steps that add the commands. All of them have to run before the next `prepare`. */
  prepare({ buffers, cuts, height, maxRadiusPx, parts, uniforms, width }: ScatterPointPass): ScatterPointStep[] {
    const { coverage, device } = this;
    const cullPipeline = this.cullPipelines.get(getPointConstants(buffers));
    // Turned marks reach further than their size.
    const reachPx = Math.max(1, maxRadiusPx) * 1.4143;
    // The tiles test a square that is larger than any mark.
    const levelCount = getCoverageLevels(reachPx * 2 + 12);
    coverage.prepare(width, height, levelCount, parts, reachPx);
    const cull = createScatterPointGroup(device, this.cullLayout, uniforms, buffers, CULL_BINDINGS);
    const marks = createScatterPointGroup(device, this.pointLayout, uniforms, buffers, undefined, coverage.rows);
    const draw = (pass: GPURenderPassEncoder) => {
      pass.setPipeline(this.drawPipeline);
      pass.setBindGroup(0, marks);
    };
    const cut = cuts && this.cuts.prepare(marks, cuts.marks, cuts.start, cuts.end, cuts.sortedStep, parts);
    const steps: ScatterPointStep[] = [];
    for (let first = 0; cut && first < cut.sampledRows; first += cuts.maxSampledRows) {
      const sampledRows = Math.min(cuts.maxSampledRows, cut.sampledRows - first);
      steps.push({
        encode: (encoder) => {
          cut.encodeSample(encoder, first, sampledRows);
          if (first + sampledRows === cut.sampledRows) cut.encodeTable(encoder);
        },
        part: null, sampledRows,
      });
    }
    const firstPhaseEnd = parts.findIndex(({ isLast }) => isLast);
    steps.push(...parts.map((part, index): ScatterPointStep => ({
      encode: (encoder) => {
        if (cut && part.isAbove) coverage.encodeMarks(encoder, { isAbove: true, isFirst: index === 0 }, (pass) => cut.draw(pass, index));
        else coverage.encodePhase(encoder, index, part, { cull, cullPipeline, draw, hidesPixels: true, isFirst: index <= firstPhaseEnd, levelCount });
      },
      part,
    })));
    return steps;
  }

  draw(pass: GPURenderPassEncoder, format: GPUTextureFormat, x: number, y: number): void {
    this.coverage.draw(pass, format, x, y);
  }

  release(): void {
    this.coverage.release();
    this.cuts.release();
  }

  destroy(): void {
    this.cuts.release();
    this.coverage.destroy();
  }
}
