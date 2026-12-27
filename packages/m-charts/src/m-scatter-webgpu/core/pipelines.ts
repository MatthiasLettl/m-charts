import { FAST_SCATTER_WEBGPU_AGGREGATE_SHADER, FAST_SCATTER_WEBGPU_COMPOSITE_SHADER, FAST_SCATTER_WEBGPU_SHADER } from './shaders.js';

/** What charts with the same graphics card share, whatever their rows are. */
export interface ScatterPipelines {
  readonly aggregateBindGroupLayout: GPUBindGroupLayout;
  readonly aggregatePipeline: GPURenderPipeline;
  readonly backgroundPipeline: GPURenderPipeline;
  readonly bindGroupLayout: GPUBindGroupLayout;
  readonly compositeBindGroupLayout: GPUBindGroupLayout;
  readonly compositePipeline: GPURenderPipeline;
  readonly compositeSampler: GPUSampler;
  /** Puts a layer on top of the cached frame. */
  readonly layerPipeline: GPURenderPipeline;
  readonly pointPipeline: GPURenderPipeline;
  readonly shaderModule: GPUShaderModule;
}

const pipelines = new WeakMap<GPUDevice, Promise<ScatterPipelines>>();

/** Every canvas of a browser has the same preferred format. */
export function getScatterPipelines(device: GPUDevice, format: GPUTextureFormat): Promise<ScatterPipelines> {
  const known = pipelines.get(device) ?? createScatterPipelines(device, format);
  pipelines.set(device, known);
  return known;
}

async function checkShader(module: GPUShaderModule): Promise<void> {
  const errors = (await module.getCompilationInfo()).messages.filter(({ type }) => type === 'error');
  if (errors.length === 0) return;
  throw new Error(`${module.label} compilation failed: ${errors.map(({ lineNum, linePos, message }) => `${lineNum}:${linePos} ${message}`).join('; ')}`);
}

async function createScatterPipelines(device: GPUDevice, format: GPUTextureFormat): Promise<ScatterPipelines> {
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, buffer: { type: 'uniform' }, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX },
      { binding: 1, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 2, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 3, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 4, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 5, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 6, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
      { binding: 7, buffer: { type: 'read-only-storage' }, visibility: GPUShaderStage.VERTEX },
    ],
    label: 'm-scatter-webgpu/point-bindings',
  });
  const shaderModule = device.createShaderModule({
    code: FAST_SCATTER_WEBGPU_SHADER,
    label: 'm-scatter-webgpu/point-shader',
  });
  await checkShader(shaderModule);
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
  const pointPipeline = await device.createRenderPipelineAsync({
      fragment: {
        entryPoint: 'pointFragment',
        module: shaderModule,
        targets: [{
          blend: {
            alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
            color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
          },
          format: format,
        }],
      },
      label: 'm-scatter-webgpu/point-pipeline',
      layout: pipelineLayout,
      primitive: { topology: 'triangle-strip' },
      vertex: {
        entryPoint: 'pointVertex',
        module: shaderModule,
      },
    });
  const backgroundPipeline = device.createRenderPipeline({
    fragment: {
      entryPoint: 'backgroundFragment',
      module: shaderModule,
      targets: [{ format: format }],
    },
    label: 'm-scatter-webgpu/background-pipeline',
    layout: pipelineLayout,
    primitive: { topology: 'triangle-list' },
    vertex: { entryPoint: 'backgroundVertex', module: shaderModule },
  });
  const aggregateBindGroupLayout = device.createBindGroupLayout({
    label: 'm-scatter-webgpu/aggregate-bindings',
    entries: [
      {
        binding: 0,
        buffer: { type: 'uniform' },
        visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
      },
      {
        binding: 1,
        buffer: { type: 'read-only-storage' },
        visibility: GPUShaderStage.VERTEX,
      },
    ],
  });
  const aggregateModule = device.createShaderModule({
    code: FAST_SCATTER_WEBGPU_AGGREGATE_SHADER,
    label: 'm-scatter-webgpu/aggregate-shader',
  });
  await checkShader(aggregateModule);
  const aggregatePipeline = await device.createRenderPipelineAsync({
    fragment: {
      entryPoint: 'aggregateFragment',
      module: aggregateModule,
      targets: [{
        blend: {
          alpha: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'one' },
          color: { dstFactor: 'one-minus-src-alpha', operation: 'add', srcFactor: 'src-alpha' },
        },
        format: format,
      }],
    },
    label: 'm-scatter-webgpu/aggregate-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [aggregateBindGroupLayout] }),
    primitive: { topology: 'triangle-strip' },
    vertex: { entryPoint: 'aggregateVertex', module: aggregateModule },
  });
  const compositeBindGroupLayout = device.createBindGroupLayout({
    label: 'm-scatter-webgpu/composite-bindings',
    entries: [
      { binding: 0, sampler: { type: 'filtering' }, visibility: GPUShaderStage.FRAGMENT },
      { binding: 1, texture: { sampleType: 'float' }, visibility: GPUShaderStage.FRAGMENT },
      {
        binding: 2,
        buffer: { type: 'uniform' },
        visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
      },
    ],
  });
  const compositeModule = device.createShaderModule({
    code: FAST_SCATTER_WEBGPU_COMPOSITE_SHADER,
    label: 'm-scatter-webgpu/composite-shader',
  });
  const [compositePipeline, layerPipeline] = [undefined, {
    alpha: { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' }, color: { dstFactor: 'one-minus-src-alpha', srcFactor: 'one' },
  } satisfies GPUBlendState].map((blend) => device.createRenderPipeline({
    fragment: {
      entryPoint: 'compositeFragment',
      module: compositeModule,
      targets: [{ blend, format }],
    },
    label: 'm-scatter-webgpu/composite-pipeline',
    layout: device.createPipelineLayout({ bindGroupLayouts: [compositeBindGroupLayout] }),
    primitive: { topology: 'triangle-strip' },
    vertex: { entryPoint: 'compositeVertex', module: compositeModule },
  })) as [GPURenderPipeline, GPURenderPipeline];
  const compositeSampler = device.createSampler({
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });
  return {
    aggregateBindGroupLayout,
    aggregatePipeline,
    backgroundPipeline,
    bindGroupLayout,
    compositeBindGroupLayout,
    compositePipeline,
    compositeSampler,
    layerPipeline,
    pointPipeline,
    shaderModule,
  };
}
