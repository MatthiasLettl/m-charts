import type { Place } from '../camera.ts';
import { CHUNK_GROUPS, CHUNK_STARS, COUNT, FIXED_ORIGIN, FIXED_PER_UNIT, SELECT, SHOW } from './shaders.ts';
import { bind, compute, createStarField, read, type StarField } from './starField.ts';

/** A place in the sky on a canvas of this many pixels. */
interface View extends Place { readonly height: number; readonly width: number }
interface Picture { readonly pixels: GPUBuffer; view: View }
/** A picture on its way. Every frame adds some chunks. */
interface Counting { readonly picture: Picture; readonly runs: readonly { readonly count: number; readonly first: number; readonly part: number }[]; done: number; readonly stars: number; readonly startedAt: number; readonly total: number }

/** How many stars were read, and how long that took. */
export interface Counted { readonly milliseconds: number; readonly stars: number }

export interface Corner { readonly x: number; readonly y: number }

export interface StarPicture {
  readonly dispose: () => void;
  /** Counts the stars inside of a closed line. */
  readonly select: (corners: readonly Corner[]) => Promise<Counted>;
  readonly setLight: (isLight: boolean) => void;
  /** Draws at once: the last picture moves, and the next one follows as soon as all its stars are counted. */
  readonly show: (place: Place) => void;
  readonly starCount: number;
}

/** Milliseconds of the graphics card for each frame, so that a gesture stays fluid while it counts. */
const FRAME_MS = 5;
/** While nothing moves, the next picture may take all the time it needs. */
const REST_FRAME_MS = 14;
const REST_MS = 60;
/** Stars per unit of the sky that give a medium light, as a share of all. */
const MEDIUM = 0.55;
const UNIFORM_STEP = 256;
/** Chunks that a shape tests together first, as neighbors in memory are neighbors in the sky. */
const GROUP = 32;
const toFixed = (value: number) => Math.round((value + FIXED_ORIGIN) * FIXED_PER_UNIT) >>> 0;

export async function createStarPicture(canvas: HTMLCanvasElement, device: GPUDevice, starCount: number, { isLight, onCounted, onFrame, onProgress, signal }: {
  isLight: boolean; onCounted: (counted: Counted) => void; onFrame: () => void; onProgress: (share: number) => void; signal: AbortSignal;
}): Promise<StarPicture> {
  const field: StarField = await createStarField(device, starCount, signal, onProgress);
  const { boxes, parts } = field;
  const chunkCount = boxes.length / 4;
  const { COPY_DST, STORAGE, UNIFORM } = GPUBufferUsage;
  const context = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ alphaMode: 'opaque', device, format });
  const [count, select] = [compute(device, COUNT), compute(device, SELECT)];
  const showModule = device.createShaderModule({ code: SHOW });
  const show = device.createRenderPipeline({ fragment: { module: showModule, targets: [{ format }] }, layout: 'auto', vertex: { module: showModule } });
  const visible = device.createBuffer({ size: chunkCount * 4, usage: STORAGE | COPY_DST });
  const passes = device.createBuffer({ size: UNIFORM_STEP * 64, usage: UNIFORM | COPY_DST });
  const viewUniform = device.createBuffer({ size: 80, usage: UNIFORM | COPY_DST });
  const smooth = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  let paper = isLight;
  let place: Place | null = null;
  let current: Picture | null = null;
  let spare: Picture | null = null;
  let counting: Counting | null = null;
  let frame = 0;
  let isDirty = false;
  let movedAt = -Infinity;
  let isDisposed = false;
  /** Learned from every picture. It starts low, as a slow graphics card would stop the page. */
  let chunksPerMs = 40;
  const chosen = new Uint32Array(chunkCount);
  /** The boxes around some chunks each. */
  const groups = Float64Array.from({ length: Math.ceil(chunkCount / GROUP) * 4 }, (_, at) => {
    const [first, side] = [(at >> 2) * GROUP, at & 3];
    let edge = side < 2 ? Infinity : -Infinity;
    for (let chunk = first; chunk < Math.min(chunkCount, first + GROUP); chunk += 1) edge = side < 2 ? Math.min(edge, boxes[chunk * 4 + side]!) : Math.max(edge, boxes[chunk * 4 + side]!);
    return edge;
  });

  const getSize = () => {
    const scale = Math.min(2, devicePixelRatio);
    return { height: Math.max(1, Math.round(canvas.clientHeight * scale)), width: Math.max(1, Math.round(canvas.clientWidth * scale)) };
  };
  const findChunks = (left: number, bottom: number, right: number, top: number, decide: (chunk: number) => boolean = () => true) => {
    const runs: { count: number; first: number; part: number }[] = [];
    let found = 0;
    for (const [part, { chunkCount: size, firstChunk }] of parts.entries()) {
      const first = found;
      for (let chunk = firstChunk; chunk < firstChunk + size; chunk += 1) {
        const at = chunk * 4;
        if (boxes[at]! <= right && boxes[at + 2]! >= left && boxes[at + 1]! <= top && boxes[at + 3]! >= bottom && decide(chunk)) chosen[found++] = chunk;
      }
      if (found > first) runs.push({ count: found - first, first, part });
    }
    return { found, runs };
  };
  /** The settings of a pass over some chunks. */
  const writePass = (slot: number, view: View, first: number, firstChunk: number, cornerCount = 0) => {
    const values = new DataView(new ArrayBuffer(48));
    const scale = view.height / view.span / FIXED_PER_UNIT;
    values.setUint32(0, toFixed(view.x), true);
    values.setUint32(4, toFixed(view.y), true);
    values.setFloat32(8, scale, true);
    values.setFloat32(12, -scale, true);
    values.setFloat32(16, view.width, true);
    values.setFloat32(20, view.height, true);
    values.setUint32(24, first, true);
    values.setUint32(28, firstChunk, true);
    values.setUint32(32, starCount, true);
    values.setUint32(36, cornerCount, true);
    device.queue.writeBuffer(passes, slot * UNIFORM_STEP, values);
  };
  const passAt = (slot: number) => ({ buffer: passes, offset: slot * UNIFORM_STEP, size: 48 });

  const createPicture = (view: View): Picture => ({ pixels: device.createBuffer({ size: view.width * view.height * 4, usage: STORAGE | COPY_DST }), view });
  const begin = (view: View): Counting => {
    if (spare !== null && (spare.view.width !== view.width || spare.view.height !== view.height)) {
      spare.pixels.destroy();
      spare = null;
    }
    const picture = spare ?? createPicture(view);
    spare = null;
    picture.view = view;
    const [halfWidth, halfHeight] = [view.span * view.width / view.height / 2, view.span / 2];
    const { found, runs } = findChunks(view.x - halfWidth, view.y - halfHeight, view.x + halfWidth, view.y + halfHeight);
    device.queue.writeBuffer(visible, 0, chosen, 0, Math.max(1, found));
    // The last chunk has the rest of the stars.
    const missing = chosen[found - 1] === chunkCount - 1 ? chunkCount * CHUNK_STARS - starCount : 0;
    return { done: 0, picture, runs, stars: found * CHUNK_STARS - missing, startedAt: performance.now(), total: found };
  };
  /** Counts for some milliseconds. */
  const work = (encoder: GPUCommandEncoder, job: Counting, frameMs: number) => {
    let budget = Math.max(16, Math.round(chunksPerMs * frameMs));
    if (job.done === 0) encoder.clearBuffer(job.picture.pixels);
    const pass = encoder.beginComputePass();
    pass.setPipeline(count);
    let slot = 0;
    for (const run of job.runs) {
      const { buffer, firstChunk } = parts[run.part]!;
      const from = Math.max(run.first, job.done);
      const amount = Math.min(budget, run.first + run.count - from);
      if (amount <= 0) continue;
      writePass(slot, job.picture.view, from, firstChunk);
      pass.setBindGroup(0, bind(device, count, [buffer, field.bounds, visible, passAt(slot), job.picture.pixels]));
      pass.dispatchWorkgroups(CHUNK_GROUPS, amount);
      job.done += amount;
      budget -= amount;
      slot += 1;
    }
    pass.end();
  };
  const draw = (encoder: GPUCommandEncoder, view: View, picture: Picture) => {
    const { view: counted } = picture;
    // From a pixel here to a pixel of the counted picture.
    const factor = view.span / view.height * counted.height / counted.span;
    const offsetX = ((view.x - counted.x) * counted.height / counted.span) + counted.width / 2 - view.width / 2 * factor;
    const offsetY = ((counted.y - view.y) * counted.height / counted.span) + counted.height / 2 - view.height / 2 * factor;
    const unit = view.span / view.height / 4;
    const pixelArea = (counted.span / counted.height) ** 2;
    const light = 1 / (starCount * pixelArea * MEDIUM);
    // Few stars per pixel: each one becomes a small disk, up to 4 CSS pixels wide.
    const glow = Math.max(0, Math.min(2.2, Math.log2(light / 1.5) * 0.28)) * Math.min(2, devicePixelRatio);
    device.queue.writeBuffer(viewUniform, 0, new Float32Array([
      factor, factor, offsetX, offsetY,
      unit, -unit, view.x / 4 + 0.5 - view.width / 2 * unit, view.y / 4 + 0.5 + view.height / 2 * unit,
      view.width, view.height, Math.min(light, glow > 0 ? 1.6 : Infinity), 1 / (starCount * (4 / 1024) ** 2 * MEDIUM), glow, paper ? 1 : 0, counted.width, counted.height, Math.min(1, glow / 3), 0,
    ]));
    const pass = encoder.beginRenderPass({ colorAttachments: [{ loadOp: 'clear', storeOp: 'store', view: context.getCurrentTexture().createView() }] });
    pass.setPipeline(show);
    pass.setBindGroup(0, bind(device, show, [picture.pixels, viewUniform, field.coarse, field.colors.createView(), smooth]));
    pass.draw(3);
    pass.end();
  };
  const isSame = (left: View, right: View) => left.x === right.x && left.y === right.y && left.span === right.span && left.width === right.width && left.height === right.height;
  const step = () => {
    frame = 0;
    if (isDisposed || place === null) return;
    const view: View = { ...getSize(), span: place.span, x: place.x, y: place.y };
    if (canvas.width !== view.width || canvas.height !== view.height) [canvas.width, canvas.height] = [view.width, view.height];
    const encoder = device.createCommandEncoder();
    if (counting === null && (current === null || !isSame(current.view, view))) counting = begin(view);
    const job = counting;
    let isDone = false;
    const frameMs = performance.now() - movedAt < REST_MS ? FRAME_MS : REST_FRAME_MS;
    if (job !== null) {
      work(encoder, job, frameMs);
      isDone = job.done >= job.total;
      if (isDone) {
        spare = current;
        current = job.picture;
        counting = null;
      }
    }
    if (current !== null) draw(encoder, view, current);
    const submittedAt = performance.now();
    device.queue.submit([encoder.finish()]);
    if (current !== null && isDirty) onFrame();
    isDirty = false;
    if (job !== null) {
      const { stars, startedAt } = job;
      void device.queue.onSubmittedWorkDone().then(() => {
        const now = performance.now();
        // Only frames with enough to do say something about the speed.
        if (!isDone && now - submittedAt > 1) chunksPerMs = Math.max(4, chunksPerMs * Math.min(3, Math.max(0.5, frameMs / (now - submittedAt))));
        if (isDone) onCounted({ milliseconds: now - startedAt, stars });
      });
    }
    if (counting !== null || current === null || !isSame(current.view, view)) schedule();
  };
  const schedule = () => { if (frame === 0 && !isDisposed) frame = requestAnimationFrame(step); };
  const resizing = new ResizeObserver(schedule);
  resizing.observe(canvas);

  return {
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      cancelAnimationFrame(frame);
      resizing.disconnect();
      context.unconfigure();
      device.destroy();
    },
    async select(corners) {
      const startedAt = performance.now();
      if (corners.length < 3) return { milliseconds: 0, stars: 0 };
      const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
      const [left, right, bottom, top] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      let whole = 0;
      const place = (list: Float64Array, index: number) => placeBox(corners, list[index * 4]!, list[index * 4 + 1]!, list[index * 4 + 2]!, list[index * 4 + 3]!);
      let [group, groupPlace] = [-1, 'edge'];
      const { found, runs } = findChunks(left, bottom, right, top, (chunk) => {
        if (Math.floor(chunk / GROUP) !== group) {
          group = Math.floor(chunk / GROUP);
          groupPlace = place(groups, group);
        }
        const where = groupPlace === 'edge' ? place(boxes, chunk) : groupPlace;
        if (where === 'inside') whole += Math.min(CHUNK_STARS, starCount - chunk * CHUNK_STARS);
        return where === 'edge';
      });
      if (found === 0) return { milliseconds: performance.now() - startedAt, stars: whole };
      const middle = { span: 1, x: (left + right) / 2, y: (bottom + top) / 2 };
      const own: GPUBuffer[] = [];
      const create = (values: Float32Array | Uint32Array, usage: number) => {
        const buffer = device.createBuffer({ mappedAtCreation: true, size: values.byteLength, usage: STORAGE | usage });
        own.push(buffer);
        new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
        buffer.unmap();
        return buffer;
      };
      try {
        const list = create(chosen.subarray(0, found), 0);
        const edge = create(Float32Array.from(corners.flatMap(({ x, y }) => [(x - middle.x) * FIXED_PER_UNIT, (y - middle.y) * FIXED_PER_UNIT])), 0);
        const sum = create(new Uint32Array(1), GPUBufferUsage.COPY_SRC);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(select);
        for (const [index, run] of runs.entries()) {
          const { buffer, firstChunk } = parts[run.part]!;
          // The first slots belong to the picture.
          writePass(32 + index, { ...middle, height: 1, width: 1 }, run.first, firstChunk, corners.length);
          pass.setBindGroup(0, bind(device, select, [buffer, field.bounds, list, passAt(32 + index), edge, sum]));
          pass.dispatchWorkgroups(CHUNK_GROUPS, run.count);
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
        const [partial] = new Uint32Array(await read(device, sum, 0, 4));
        return { milliseconds: performance.now() - startedAt, stars: whole + partial! };
      } finally {
        for (const buffer of own) buffer.destroy();
      }
    },
    setLight(next) {
      paper = next;
      isDirty = true;
      if (frame === 0 && current !== null) redraw();
    },
    show(next) {
      if (place !== null) movedAt = performance.now();
      place = next;
      isDirty = true;
      schedule();
    },
    starCount,
  };

  function redraw() {
    const encoder = device.createCommandEncoder();
    draw(encoder, current!.view, current!);
    device.queue.submit([encoder.finish()]);
  }
}

/** Where a box lies: outside of a closed line, inside of it, or across it. */
export function placeBox(corners: readonly Corner[], left: number, bottom: number, right: number, top: number): 'edge' | 'inside' | 'outside' {
  let isInside = false;
  let last = corners.at(-1)!;
  for (const next of corners) {
    if (crossesBox(last, next, left, bottom, right, top)) return 'edge';
    if ((next.y > bottom) !== (last.y > bottom) && left < (last.x - next.x) * (bottom - next.y) / (last.y - next.y) + next.x) isInside = !isInside;
    last = next;
  }
  return isInside ? 'inside' : 'outside';
}

function crossesBox(from: Corner, to: Corner, left: number, bottom: number, right: number, top: number): boolean {
  if (Math.max(from.x, to.x) < left || Math.min(from.x, to.x) > right || Math.max(from.y, to.y) < bottom || Math.min(from.y, to.y) > top) return false;
  // All corners on one side of the line mean that it passes by.
  const side = (x: number, y: number) => (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x);
  const sides = [side(left, bottom), side(left, top), side(right, bottom), side(right, top)];
  return !(sides.every((value) => value > 0) || sides.every((value) => value < 0));
}
