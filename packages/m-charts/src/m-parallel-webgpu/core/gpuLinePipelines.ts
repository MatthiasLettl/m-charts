import {
  LINE_CELLS_SHADER, LINE_COMPOSITE_SHADER, LINE_COPY_SHADER, LINE_COUNT_SHADER, LINE_DRAW_SHADER, LINE_FILLED_CELLS_SHADER, LINE_FIRST_SUMS_SHADER, LINE_HEAVY_CELLS_SHADER,
  LINE_HEAVY_LINES_SHADER, LINE_HEAVY_SHARES_SHADER, LINE_MEANS_SHADER, LINE_PICTURE_SHADER, LINE_SECOND_SUMS_SHADER, LINE_SHARES_SHADER, LINE_SUM_SHADER, LINE_UNPACK_SHADER,
} from './lineShaders.js';

type Channels = 1 | 4;

interface RenderStep {
  code: string;
  /** Lines, or strips with one instance per line, that add up. */
  lines?: 'line-list' | 'triangle-strip';
  /** Stage that needs to know the number of channels. */
  stage?: 'fragment' | 'vertex';
  vertices?: readonly GPUVertexFormat[];
}

const RENDER_STEPS = {
  cells: { code: LINE_CELLS_SHADER, stage: 'fragment' },
  composite: { code: LINE_COMPOSITE_SHADER },
  copy: { code: LINE_COPY_SHADER },
  first: { code: LINE_FIRST_SUMS_SHADER },
  heavyLines: { code: LINE_HEAVY_LINES_SHADER, lines: 'line-list', stage: 'vertex' },
  heavyShares: { code: LINE_HEAVY_SHARES_SHADER, lines: 'triangle-strip' },
  lines: { code: LINE_DRAW_SHADER, lines: 'line-list', vertices: ['float32', 'unorm8x4'] },
  means: { code: LINE_MEANS_SHADER },
  picture: { code: LINE_PICTURE_SHADER },
  second: { code: LINE_SECOND_SUMS_SHADER },
  shares: { code: LINE_SHARES_SHADER, lines: 'triangle-strip', vertices: ['float32x2', 'unorm8x4'] },
} satisfies Record<string, RenderStep>;

const COMPUTE_STEPS = {
  change: LINE_COUNT_SHADER, columns: LINE_SUM_SHADER, count: LINE_COUNT_SHADER, filledCells: LINE_FILLED_CELLS_SHADER, heavyCells: LINE_HEAVY_CELLS_SHADER,
  rows: LINE_SUM_SHADER, rowsInside: LINE_COUNT_SHADER, unpack: LINE_UNPACK_SHADER,
};
type ComputeStep = keyof typeof COMPUTE_STEPS;
/** Counted colors can share a word, which takes five words per cell. */
export type CountChannels = Channels | 5;

/** Creates the pipelines of the line pictures when they are needed, or ahead of time without blocking. */
export class GpuLinePipelines {
  private readonly pipelines = new Map<string, GPUComputePipeline | GPURenderPipeline>();
  private prepared = '';

  constructor(private readonly device: GPUDevice) {}

  compute(name: ComputeStep, channels: CountChannels, isCrowded = false): GPUComputePipeline {
    const key = `${name} ${channels}${isCrowded ? ' crowded' : ''}`;
    let pipeline = this.pipelines.get(key) as GPUComputePipeline | undefined;
    if (pipeline === undefined) this.pipelines.set(key, pipeline = this.device.createComputePipeline(this.computeDescriptor(name, channels, isCrowded)));
    return pipeline;
  }

  render(name: keyof typeof RENDER_STEPS, channels: Channels, format: GPUTextureFormat): GPURenderPipeline {
    const key = `${name} ${channels} ${format}`;
    let pipeline = this.pipelines.get(key) as GPURenderPipeline | undefined;
    if (pipeline === undefined) this.pipelines.set(key, pipeline = this.device.createRenderPipeline(this.renderDescriptor(name, channels, format)));
    return pipeline;
  }

  /** Builds what the next gestures need, so that their first frames do not wait for it. */
  prepare(styled: boolean, countsOnGpu: boolean): void {
    const wanted = `${styled} ${countsOnGpu}`;
    if (this.prepared === wanted) return;
    this.prepared = wanted;
    const add = (key: string, create: () => Promise<GPUComputePipeline | GPURenderPipeline>) => {
      if (this.pipelines.has(key)) return;
      // A pipeline that fails here is created again, with its error, when it is needed.
      create().then((pipeline) => { if (!this.pipelines.has(key)) this.pipelines.set(key, pipeline); }, () => undefined);
    };
    // Selected rows have one channel, also in plots with a color per row.
    for (const channels of styled ? [4, 1] as const : [1] as const) {
      const working = channels === 4 ? 'rgba16float' : 'r32float';
      const stored = channels === 4 ? 'rgba16float' : 'r16float';
      const steps: [keyof typeof RENDER_STEPS, GPUTextureFormat][] = [
        ['cells', working], ['first', working], ['second', working], ['picture', stored], ['heavyLines', stored], ['lines', stored],
      ];
      if (channels === 4 && this.device.features.has('float32-blendable')) {
        for (const name of ['picture', 'heavyLines', 'heavyShares', 'lines', 'shares'] as const) steps.push([name, 'rgba32float']);
        steps.push(['copy', stored], ['means', stored]);
      }
      for (const [name, format] of steps) {
        add(`${name} ${channels} ${format}`, () => this.device.createRenderPipelineAsync(this.renderDescriptor(name, channels, format)));
      }
      if (!countsOnGpu) continue;
      for (const name of Object.keys(COMPUTE_STEPS) as ComputeStep[]) {
        if (name === (channels === 4 ? 'rowsInside' : 'unpack')) continue;
        const isCount = name === 'change' || name === 'count';
        for (const own of channels === 4 && isCount ? [4, 5] as const : [channels]) {
          add(`${name} ${own}`, () => this.device.createComputePipelineAsync(this.computeDescriptor(name, own)));
        }
        if (name === 'change') {
          add(`${name} ${channels} crowded`, () => this.device.createComputePipelineAsync(this.computeDescriptor(name, channels, true)));
        }
      }
    }
  }

  private computeDescriptor(name: ComputeStep, channels: CountChannels, isCrowded = false): GPUComputePipelineDescriptor {
    const label = `parallel line ${name}`;
    return {
      compute: {
        // Safari makes no pipeline if a constant is set that the entry point does not use.
        constants: name === 'unpack' || name === 'rowsInside' ? {} : { CHANNELS: channels, ...(isCrowded && { CROWDED: 1 }) }, entryPoint: name,
        module: this.device.createShaderModule({ code: COMPUTE_STEPS[name], label }),
      },
      label, layout: 'auto',
    };
  }

  private renderDescriptor(name: keyof typeof RENDER_STEPS, channels: Channels, format: GPUTextureFormat): GPURenderPipelineDescriptor {
    const { code, lines, stage, vertices = [] }: RenderStep = RENDER_STEPS[name];
    const label = `parallel line ${name}`;
    const module = this.device.createShaderModule({ code, label });
    const constants = (own: RenderStep['stage']): Record<string, number> => stage === own ? { CHANNELS: channels } : {};
    const add: GPUBlendComponent = { dstFactor: 'one', operation: 'add', srcFactor: 'one' };
    return {
      fragment: {
        constants: constants('fragment'), entryPoint: 'fragmentMain', module, targets: [{ format, ...(lines !== undefined ? { blend: { alpha: add, color: add } } : {}) }],
      },
      label, layout: 'auto',
      primitive: { topology: lines ?? 'triangle-list' },
      vertex: {
        // Both ends of a line follow each other, and strips read them at once.
        buffers: vertices.map((vertex, shaderLocation): GPUVertexBufferLayout => ({
          arrayStride: lines === 'triangle-strip' ? 8 : 4, attributes: [{ format: vertex, offset: 0, shaderLocation }],
          stepMode: lines === 'triangle-strip' ? 'instance' : 'vertex',
        })),
        constants: constants('vertex'), entryPoint: 'vertexMain', module,
      },
    };
  }
}
