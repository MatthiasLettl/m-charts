import { packValues } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.js';
import type { ClientStyleExpression } from '../../packages/m-charts/src/client-data-view/index.js';
import { createParallelClientDataView, createParallelPlot, createParallelPlotBuffers } from '../../packages/m-charts/src/plots/index.js';
import type { ParallelAxisViewports } from '../../packages/m-charts/src/plots/index.js';

interface Case {
  axes?: number;
  brush?: { max: number; min: number };
  /** Columns of whole numbers up to 60,000, and up to 250 on the last axis, instead of floats up to 100. */
  compact?: boolean;
  /** Colors with this opacity from 0 to 255 instead of the two usual ones. */
  faint?: number;
  /** Hides the plot while it still counts. */
  hides?: boolean;
  renderer: 'webgl2' | 'webgpu';
  rows: number;
  styled?: boolean;
  viewports?: ParallelAxisViewports;
}

const LINE_COLOR = [25, 95, 170];
const SELECTED_COLOR = [250, 184, 20];
const DENSITY_ALPHA = 0.1;
const FIRST_ALPHA = 0.22;
const SELECTED_ALPHA = 0.92 * 0.95;

/** Compares the picture of a plot with one that adds up every line on its own. */
export async function compareWithReference({ axes = 3, brush, compact = false, faint, hides = false, renderer, rows, styled = false, viewports = {} }: Case) {
  let seed = 11;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const names = Array.from({ length: axes }, (_, axis) => `v${axis}`);
  const tops = Object.fromEntries(names.map((name, axis) => [name, !compact ? 100 : axis === axes - 1 ? 250 : 60_000]));
  const valuesByAxis = Object.fromEntries(names.map((name, axis) => [name, new (!compact ? Float32Array : axis === axes - 1 ? Uint8Array : Uint16Array)(Array.from({ length: rows }, (_, row) =>
    (row === 0 ? 0 : row === 1 ? 100 : axis === 1 && row % 50 === 0 ? Number.NaN : axis === 2 && !compact ? row % 9 * 12.5 : (random() + random() + random()) * 100 / 3) * tops[name]! / 100))]));
  const color = new Uint8Array(rows * 4);
  for (let row = 0; row < rows; row++) color.set(valuesByAxis.v0![row]! > 0.6 * tops.v0! ? [230, 60, 20, faint ?? 255] : [20, 140, 60, faint ?? 90], row * 4);
  const host = document.querySelector<HTMLElement>('#host')!;
  const plot = await createParallelPlot(host, {
    buffers: createParallelPlotBuffers({
      axisOrder: names, ids: { length: rows } as unknown as string[], valuesByAxis,
      ...(styled ? { color, colorFormat: 'rgba8' as const } : {}),
    }),
    renderMode: 'density', renderer,
  });
  try {
    plot.commands.setAxisViewports(viewports);
    if (brush) plot.commands.commitBrushIntervals({ v0: brush });
    if (hides) {
      host.style.display = 'none';
      plot.commands.resize();
      await new Promise((resolve) => setTimeout(resolve, 400));
      host.style.display = '';
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    const canvas = host.querySelector('canvas')!;
    const { height, width } = canvas;
    const copy = new OffscreenCanvas(width, height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    const drawn = copy.getImageData(0, 0, width, height).data;
    const expected = drawReference();
    return measure(drawn, expected, width, height);

    function drawReference(): Float32Array {
      // A value belongs to one row of pixels, and values between two rows to the upper one.
      const place = (value: number, name: string) => {
        const { max, min } = viewports[name] ?? { max: tops[name]!, min: 0 };
        const edge = value >= min && value <= max ? 1 / 32 : 0;
        const at = Number.isNaN(value) ? 0.04 : value < min ? 0.06 : value > max ? 0.99 : 0.08 + (value - min) / (max - min) * 0.88;
        return Math.floor(at * height + edge) + 0.5;
      };
      const layers = [new Float32Array(width * height), new Float32Array(width * height)];
      const shares = new Float32Array(width * height * 4);
      const column = (axis: number) => Math.ceil(axis * width / (axes - 1) - 0.5);
      for (let row = 0; row < rows; row++) {
        const start = valuesByAxis.v0![row]!;
        const selected = brush !== undefined && start >= brush.min && start <= brush.max;
        const alpha = styled ? color[row * 4 + 3]! / 255 : 1;
        for (let pair = 0; pair + 1 < axes; pair++) {
          const a = place(valuesByAxis[names[pair]!]![row]!, names[pair]!);
          const b = place(valuesByAxis[names[pair + 1]!]![row]!, names[pair + 1]!);
          const left = column(pair);
          const spacing = column(pair + 1) - left;
          const add = (x: number, y: number) => {
            const at = (height - 1 - y) * width + x;
            layers[0]![at]! += alpha;
            if (selected) layers[1]![at]!++;
          };
          // The color of a line goes to all pixels it touches, by the share that lies in each.
          const steps = styled ? Math.ceil(Math.max(1, Math.abs(b - a) / spacing)) : 0;
          for (let step = 0; step < spacing * steps; step++) {
            const t = (step + 0.5) / (spacing * steps);
            const size = Math.max(t, 1 - t);
            const low = a + (b - a) * t - size / 2;
            for (let y = Math.floor(low); y < low + size; y++) {
              const at = ((height - 1 - y) * width + left + Math.floor(step / steps)) * 4;
              const share = alpha * (Math.min(low + size, y + 1) - Math.max(low, y)) / size;
              for (let channel = 0; channel < 3; channel++) shares[at + channel]! += share * color[row * 4 + channel]!;
              shares[at + 3]! += share;
            }
          }
          // One pixel per column, or per row for steep lines, as GPUs draw them.
          if (Math.abs(b - a) <= spacing) {
            for (let x = left; x < left + spacing; x++) {
              add(x, Math.floor(a + (b - a) * (x + 0.5 - left) / spacing));
            }
          } else {
            for (let y = Math.floor(Math.min(a, b)); y <= Math.floor(Math.max(a, b)); y++) {
              add(Math.min(width - 1, Math.floor(left + (y + 0.5 - a) / (b - a) * spacing)), y);
            }
          }
        }
      }
      const picture = new Float32Array(width * height * 4);
      const cover = (lines: number, first: number, next: number) => 1 - (1 - first) ** Math.min(lines, 1) * (1 - next) ** Math.max(lines - 1, 0);
      for (let at = 0; at < picture.length; at += 4) {
        const lines = layers[0]![at / 4]!;
        const mean = [0, 1, 2].map((channel) => !styled ? LINE_COLOR[channel]! : lines > 0 ? shares[at + channel]! / shares[at + 3]! : 0);
        const gray = mean[0]! * 0.2126 + mean[1]! * 0.7152 + mean[2]! * 0.0722;
        const over = cover(lines, FIRST_ALPHA, DENSITY_ALPHA) * (brush ? 0.62 : 1);
        const selected = cover(layers[1]![at / 4]!, SELECTED_ALPHA, SELECTED_ALPHA);
        for (let channel = 0; channel < 3; channel++) {
          const line = brush ? mean[channel]! + (gray - mean[channel]!) * 0.22 : mean[channel]!;
          const below = 255 + (line - 255) * over;
          picture[at + channel] = below + (SELECTED_COLOR[channel]! - below) * selected;
        }
      }
      return picture;
    }
  } finally {
    plot.dispose();
  }
}

/**
 * Two colored fans of lines cross. `far` is the share of pixels whose color
 * is far from the mean of all rows at their exact places.
 */
export async function compareCrossingColors({ renderer, rows }: { renderer: 'webgl2' | 'webgpu'; rows: number }) {
  let seed = 11;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const colors = [[230, 60, 20], [20, 140, 200]] as const;
  const start = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : row % 2 === 0 ? 25 : 75);
  const end = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : row % 2 === 0 ? 30 + random() * 70 : random() * 80);
  const color = new Uint8Array(rows * 4);
  for (let row = 0; row < rows; row++) color.set([...colors[row % 2]!, 255], row * 4);
  const host = document.querySelector<HTMLElement>('#host')!;
  const plot = await createParallelPlot(host, {
    buffers: createParallelPlotBuffers({
      axisOrder: ['start', 'end'], color, colorFormat: 'rgba8', ids: { length: rows } as unknown as string[], valuesByAxis: { end, start },
    }),
    renderMode: 'density', renderer,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const canvas = host.querySelector('canvas')!;
    const { height, width } = canvas;
    const copy = new OffscreenCanvas(width, height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    const drawn = copy.getImageData(0, 0, width, height).data;
    const counts = [new Float32Array(width * height), new Float32Array(width * height)];
    for (let row = 0; row < rows; row++) {
      const a = (0.08 + start[row]! * 0.0088) * height;
      const step = (end[row]! - start[row]!) * 0.0088 * height / width;
      for (let x = 0; x < width; x++) counts[row % 2]![(height - 1 - Math.floor(a + step * (x + 0.5))) * width + x]!++;
    }
    let far = 0;
    let mixed = 0;
    for (let at = 0; at < counts[0]!.length; at++) {
      const [first, second] = [counts[0]![at]!, counts[1]![at]!];
      if (Math.min(first, second) < 30) continue;
      mixed++;
      const mean = [0, 1, 2].map((channel) => (first * colors[0][channel]! + second * colors[1][channel]!) / (first + second));
      if (mean.some((value, channel) => Math.abs(value - drawn[at * 4 + channel]!) > 14)) far++;
    }
    return { far: far / mixed, mixed: mixed / counts[0]!.length };
  } finally {
    plot.dispose();
  }
}

/** Pixels where many lines are missing, or that are painted without any, next to a slanted edge of a crowd of lines. */
export async function countRaggedPixels({ height: cssHeight, renderer }: { height: number; renderer: 'webgl2' | 'webgpu' }) {
  const rows = 600_000;
  let seed = 17;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const start = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : random() * 100);
  const end = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : 5.5 + random() * 94.5);
  const host = document.querySelector<HTMLElement>('#host')!;
  host.style.height = `${cssHeight}px`;
  const plot = await createParallelPlot(host, {
    buffers: createParallelPlotBuffers({ axisOrder: ['start', 'end'], ids: { length: rows } as unknown as string[], valuesByAxis: { end, start } }),
    renderMode: 'density', renderer,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const canvas = host.querySelector('canvas')!;
    const { height, width } = canvas;
    const copy = new OffscreenCanvas(width, height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    const drawn = copy.getImageData(0, 0, width, height).data;
    const place = (value: number) => Math.floor((0.08 + value * 0.0088) * height + 1 / 32);
    const cells = new Map<number, number>();
    for (let row = 2; row < rows; row++) {
      const cell = place(start[row]!) * height + place(end[row]!);
      cells.set(cell, (cells.get(cell) ?? 0) + 1);
    }
    const lines = new Uint32Array(width * height);
    for (const [cell, count] of cells) {
      const a = Math.floor(cell / height) + 0.5;
      const step = (cell % height + 0.5 - a) / width;
      for (let x = 0; x < width; x++) lines[(height - 1 - Math.floor(a + step * (x + 0.5))) * width + x]! += count;
    }
    let ragged = 0;
    for (let at = 0; at < lines.length; at++) {
      const red = drawn[at * 4]!;
      if (lines[at]! >= 10 ? red > 240 : lines[at] === 0 && red < 160) ragged++;
    }
    return { cells: cells.size, ragged };
  } finally {
    plot.dispose();
    host.style.height = '';
  }
}

/** Highlighted lines that are missing in places, and highlighted pixels next to no line, both as shares and more than a pixel off. */
export async function compareHoveredLines({ renderer }: { renderer: 'webgl2' | 'webgpu' }) {
  const rows = 60_000;
  let seed = 29;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const names = ['a', 'b', 'c', 'd'];
  const special = [Number.NaN, Infinity, -Infinity, 130, -20];
  const valuesByAxis = Object.fromEntries(names.map((name) => [name, Float32Array.from({ length: rows }, (_, row) =>
    row < 2 ? row * 100 : random() < 0.05 ? special[row % special.length]! : random() * 100)]));
  const viewports: ParallelAxisViewports = { b: { max: 60, min: 20 } };
  const host = document.querySelector<HTMLElement>('#host')!;
  const plot = await createParallelPlot(host, {
    buffers: createParallelPlotBuffers({
      axisOrder: names, ids: { length: rows } as unknown as string[], valuesByAxis,
    }, { preparedDomainsByAxis: Object.fromEntries(names.map((name) => [name, { max: 100, min: 0, span: 100 }])) }),
    renderer,
  });
  try {
    plot.commands.setAxisViewports(viewports);
    const { height: plotHeightPx, width: plotWidthPx } = host.getBoundingClientRect();
    const found = await plot.commands.resolveInspectionAtPoint({ axisPosition: 1.5, maxDistancePx: 4, normalizedValue: 0.5, plotHeightPx, plotWidthPx });
    const hovered = Uint32Array.from({ length: 40 }, (_, index) => 2 + index * 1_499);
    const pictures = [];
    for (const sourceIndices of [found!.sourceIndices!, hovered]) {
      plot.commands.setInspection({ ...found!, source: 'local-nearest-segment', sourceIndices });
      await new Promise((resolve) => setTimeout(resolve, 100));
      plot.commands.render();
      const canvas = host.querySelectorAll('canvas')[1]!;
      const { height, width } = canvas;
      const copy = new OffscreenCanvas(width, height).getContext('2d')!;
      copy.drawImage(canvas, 0, 0);
      const { data } = copy.getImageData(0, 0, width, height);
      const place = (value: number, name: string) => {
        const { max, min } = viewports[name] ?? { max: 100, min: 0 };
        const share = (value - min) / (max - min);
        const outside = viewports[name] ? [0.06, 0.99] : [0.04 + Math.max(0, share + 0.0625) / 0.0625 * 0.04, 0.96 + Math.min(1, (share - 1) / 0.0625) * 0.03];
        return (1 - (!Number.isFinite(value) ? 0.04 : share < 0 ? outside[0]! : share > 1 ? outside[1]! : 0.08 + share * 0.88)) * height;
      };
      const near = new Uint8Array(width * height);
      let missing = 0, steps = 0;
      const isPainted = (x: number, y: number) => {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (data[((y + dy) * width + x + dx) * 4 + 3]! > 0) return true;
        return false;
      };
      for (const row of sourceIndices) {
        for (let pair = 0; pair + 1 < names.length; pair++) {
          const [a, b] = [names[pair]!, names[pair + 1]!].map((name) => place(valuesByAxis[name]![row]!, name)) as [number, number];
          const spacing = width / (names.length - 1);
          const count = Math.ceil(Math.max(spacing, Math.abs(b - a)));
          for (let step = 0; step <= count; step++) {
            const x = Math.min(width - 2, Math.max(1, Math.floor((pair + step / count) * spacing)));
            const y = Math.min(height - 2, Math.max(1, Math.floor(a + (b - a) * step / count)));
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) near[Math.max(0, (y + dy) * width + x + dx)] = 1;
            steps++;
            if (!isPainted(x, y)) missing++;
          }
        }
      }
      let extra = 0, painted = 0;
      for (let at = 0; at < near.length; at++) {
        if (data[at * 4 + 3]! === 0) continue;
        painted++;
        if (!near[at]) extra++;
      }
      pictures.push({ extra: extra / painted, missing: missing / steps, painted: painted / near.length, rows: sourceIndices.length });
    }
    return pictures;
  } finally {
    plot.dispose();
  }
}

/** How far the lines stand out from the background: at first, with a brush but no selected rows, and with both set at once. */
export async function compareBrushWithoutRows({ renderer }: { renderer: 'webgl2' | 'webgpu' }) {
  const rows = 5_000;
  const column = (step: number) => Float32Array.from({ length: rows }, (_, row) => row * step % 101);
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b'], ids: { length: rows } as unknown as string[], valuesByAxis: { a: column(37), b: column(53) },
  });
  const host = document.querySelector<HTMLElement>('#host')!;
  const measureStrength = async (steps: readonly ('brush' | 'rows' | 'wait')[]) => {
    const plot = await createParallelPlot(host, { buffers, renderMode: 'density', renderer });
    try {
      for (const step of steps) {
        if (step === 'brush') plot.commands.commitBrushIntervals({ a: { max: 40, min: 20 } });
        else if (step === 'rows') plot.commands.setSelectedSourceIndices(new Uint32Array(0));
        else await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const canvas = host.querySelector('canvas')!;
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
      plot.commands.render();
      copy.drawImage(canvas, 0, 0);
      const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
      let strength = 0;
      for (let at = 0; at < data.length; at += 4) strength += Math.abs(data[at]! - data[0]!);
      return strength / (data.length / 4);
    } finally {
      plot.dispose();
    }
  };
  return {
    apart: await measureStrength(['brush', 'wait', 'rows', 'wait']),
    none: await measureStrength(['wait']),
    together: await measureStrength(['brush', 'rows', 'wait']),
  };
}

/** Whether numbers that an app writes into the same array again look like those of a new chart, and whether they changed the picture. */
export async function compareRefilledArrays({ renderer, rows }: { renderer: 'webgl2' | 'webgpu'; rows: number }) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const a = Float32Array.from({ length: rows }, (_, row) => row / rows);
  const activeMask = new Uint32Array(Math.ceil(rows / 32));
  const own = { ...createParallelPlotBuffers({
    axisOrder: ['a', 'b'], ids: { length: rows } as unknown as string[], valuesByAxis: { a, b: Float32Array.from({ length: rows }, (_, row) => row * 53 % 101) },
  }), activeMask };
  const list = new Uint32Array(rows / 10);
  const show = (isShown: (row: number) => boolean) => {
    activeMask.fill(0);
    for (let row = 0; row < rows; row++) if (isShown(row)) activeMask[row >>> 5]! |= 1 << (row & 31);
  };
  const fill = (isOther: boolean) => {
    list.forEach((_, index) => { list[index] = index * 5 + (isOther ? rows / 2 : 0); });
    return list;
  };
  type Plot = Awaited<ReturnType<typeof createParallelPlot>>;
  const changes: Record<string, (plot: Plot, isOther: boolean) => void> = {
    preselected: (plot, isOther) => plot.commands.setPreselectedSourceIndices(fill(isOther)),
    selected: (plot, isOther) => plot.commands.setSelectedSourceIndices(fill(isOther)),
    values: (plot, isOther) => {
      a.forEach((_, row) => { a[row] = (row / rows) ** (isOther ? 2 : 1); });
      plot.update({ buffers: { ...own, rawValuesByAxis: { ...own.rawValuesByAxis } } });
    },
    visible: (plot, isOther) => {
      show((row) => row < rows / 2 === isOther);
      plot.update({ buffers: { ...own } });
    },
  };
  const takePictures = async (change: typeof changes[string], steps: readonly boolean[]) => {
    const plot = await createParallelPlot(host, { buffers: own, renderMode: 'density', renderer });
    try {
      const pictures: string[] = [];
      for (const isOther of steps) {
        change(plot, isOther);
        await new Promise((resolve) => setTimeout(resolve, 300));
        plot.commands.render();
        pictures.push(host.querySelector('canvas')!.toDataURL());
      }
      return pictures;
    } finally {
      plot.dispose();
    }
  };
  const results: Record<string, { changes: boolean; isRight: boolean }> = {};
  for (const [name, change] of Object.entries(changes)) {
    show(() => true);
    const [first, second] = await takePictures(change, [false, true]);
    const [fresh] = await takePictures(change, [true]);
    results[name] = { changes: first !== second, isRight: second === fresh };
  }
  return results;
}

/** Takes the first graphics card away `delay` milliseconds after a chart got it. Nothing may go on there, and the picture comes from the next one. */
export async function loseDevice({ delay, rows }: { delay: number; rows: number }) {
  const { requestDevice } = GPUAdapter.prototype;
  const devices: { isDestroyed: boolean; late: number }[] = [];
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args);
    const known = { isDestroyed: false, late: 0 };
    const isFirst = devices.push(known) === 1;
    const info = { message: 'test', reason: 'unknown' };
    Object.defineProperty(device, 'lost', {
      value: !isFirst ? new Promise(() => {}) : delay === 0 ? Promise.resolve(info) : new Promise((resolve) => { setTimeout(resolve, delay, info); }),
    });
    const { createBuffer, destroy } = device;
    device.createBuffer = (options) => {
      if (known.isDestroyed) known.late++;
      return createBuffer.call(device, options);
    };
    device.destroy = () => {
      known.isDestroyed = true;
      return destroy.call(device);
    };
    return device;
  };
  const column = (step: number) => Float32Array.from({ length: rows }, (_, row) => row * step % 101);
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b'], ids: { length: rows } as unknown as string[], valuesByAxis: { a: column(37), b: column(53) },
  });
  const host = document.querySelector<HTMLElement>('#host')!;
  const takePicture = async () => {
    const plot = await createParallelPlot(host, { buffers, renderMode: 'density', renderer: 'webgpu' });
    await new Promise((resolve) => setTimeout(resolve, 400 + delay));
    plot.commands.render();
    const picture = host.querySelector('canvas')!.toDataURL();
    plot.dispose();
    return picture;
  };
  try {
    const picture = await takePicture();
    const used = devices.length;
    return { devices: devices.slice(0, used), isSame: await takePicture() === picture, used };
  } finally {
    GPUAdapter.prototype.requestDevice = requestDevice;
  }
}

/** Share of pixels that differ between a plot whose rows arrive in thousands of small pages and one that packs them itself. */
export async function compareSmallPages() {
  const pageRows = 64;
  const rows = 4_200 * pageRows;
  const start = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : Math.floor(row / pageRows) % 2 * 60 + 20);
  const end = Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : Math.floor(row / pageRows) % 3 * 30 + 15);
  const color = new Uint8Array(rows * 4);
  // Only the first row of each page is visible, and hardly so.
  for (let row = 0; row < rows; row += pageRows) color.set([128, 0, 0, 1], row * 4);
  const buffers = createParallelPlotBuffers({
    axisOrder: ['start', 'end'], color, colorFormat: 'rgba8', ids: { length: rows } as unknown as string[], valuesByAxis: { end, start },
  });
  const webgpuPackedData = {
    async *createPages() {
      for (let first = 0; first < rows; first += pageRows) {
        const values = new Uint32Array(pageRows);
        packValues(buffers, first, pageRows, new Uint16Array(values.buffer));
        yield { count: pageRows, densityStyles: new Uint32Array(pageRows / 2), start: first, values };
      }
    },
  };
  const host = document.querySelector<HTMLElement>('#host')!;
  const draw = async (source: typeof buffers) => {
    const plot = await createParallelPlot(host, { buffers: source, renderMode: 'density', renderer: 'webgpu' });
    try {
      let previous = '';
      for (let same = 0; same < 4;) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        plot.commands.render();
        const picture = host.querySelector('canvas')!.toDataURL();
        same = picture === previous ? same + 1 : 0;
        previous = picture;
      }
      const image = new Image();
      image.src = previous;
      await image.decode();
      const copy = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      copy.drawImage(image, 0, 0);
      return copy.getImageData(0, 0, image.width, image.height).data;
    } finally {
      plot.dispose();
    }
  };
  const expected = await draw(buffers);
  const drawn = await draw({ ...buffers, webgpuPackedData });
  let differs = 0;
  let painted = 0;
  for (let at = 0; at < expected.length; at += 4) {
    if (expected[at]! - expected[at + 1]! > 30) painted++;
    if (Math.max(Math.abs(expected[at]! - drawn[at]!), Math.abs(expected[at + 1]! - drawn[at + 1]!)) > 2) differs++;
  }
  return { differs: differs / (expected.length / 4), painted: painted / (expected.length / 4) };
}

const from = [59, 130, 246, 255];
const to = [225, 29, 72, 96];
const toHex = (color: readonly number[]) => `#${color.map((part) => part.toString(16).padStart(2, '0')).join('')}`;

/**
 * Compares a plot whose client view colors and filters the rows, step by step, with one that gets the colors of the
 * visible rows as an array. Returns the largest difference of a pixel, and the share of pixels that are off by more than 3.
 */
export async function compareClientView({ colorBy, renderer }: { colorBy: 'axis' | 'codes' | 'column' | 'some rows'; renderer: 'webgl2' | 'webgpu' }) {
  const rows = 300_000;
  let seed = 23;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const column = () => Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : (random() + random()) * 50);
  const valuesByAxis = { a: column(), b: column(), c: column() };
  const other = Float32Array.from({ length: rows }, () => random() * 8 - 4);
  const codes = Array.from({ length: rows }, () => ['x', 'y', 'z'][Math.floor(random() * 3)]!);
  const palette = { x: from, y: to, z: [20, 160, 90, 255] };
  const mix = (share: number) => from.map((part, index) => Math.floor(part + (to[index]! - part) * share + 0.5));
  const colorOf = (row: number): readonly number[] => {
    if (colorBy === 'codes') return palette[codes[row] as 'x'];
    if (colorBy === 'column') return mix((other[row]! + 4) / 8);
    return colorBy === 'some rows' && valuesByAxis.b[row]! >= 50 ? [20, 160, 90, 255] : mix(valuesByAxis.a[row]! / 100);
  };
  const ids = { length: rows } as unknown as string[];
  const buffers = createParallelPlotBuffers({ axisOrder: ['a', 'b', 'c'], ids, valuesByAxis });
  const view = createParallelClientDataView({ buffers, fields: { codes: { kind: 'categorical', values: codes }, other: { kind: 'numeric', values: other } } });
  const range = [toHex(from), toHex(to)] as const;
  const color: ClientStyleExpression = colorBy === 'codes'
    ? { field: 'codes', op: 'categorical', values: Object.fromEntries(Object.entries(palette).map(([key, value]) => [key, toHex(value)])) }
    : colorBy === 'column' ? { domain: [-4, 4], field: 'other', op: 'continuous', range } : { domain: [0, 100], field: 'a', op: 'continuous', range };
  const filter = (max: number) => ({ id: 'c', predicate: { field: 'c', max, min: 20, op: 'between' as const } });
  const host = document.querySelector<HTMLElement>('#host')!;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 400));
  const read = (plot: Awaited<ReturnType<typeof createParallelPlot>>) => {
    const canvas = host.querySelector('canvas')!;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    return copy.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const stepwise = await createParallelPlot(host, { buffers, clientView: { view }, renderMode: 'density', renderer });
  let drawn: Uint8ClampedArray;
  try {
    // Other colors first, and rows that come and go.
    view.addStyle({ channels: { color: colorBy === 'column' ? { ...color, range: ['#000000', '#ffffff'] } as ClientStyleExpression : { op: 'constant', value: '#ff00ff' } }, id: 'color' });
    view.addFilter(filter(90));
    await wait();
    view.updateStyle('color', { channels: { color }, id: 'color' });
    if (colorBy === 'some rows') view.addStyle({ channels: { color: { op: 'constant', value: toHex([20, 160, 90, 255]) } }, id: 'some', when: { field: 'b', op: 'gte', value: 50 } });
    await wait();
    for (const max of [88, 80, 82]) {
      view.updateFilter('c', filter(max));
      await wait();
    }
    drawn = read(stepwise);
  } finally {
    stepwise.dispose();
  }
  const colors = new Uint8Array(rows * 4);
  for (let row = 0; row < rows; row++) if (valuesByAxis.c[row]! >= 20 && valuesByAxis.c[row]! <= 82) colors.set(colorOf(row), row * 4);
  const plain = await createParallelPlot(host, {
    buffers: createParallelPlotBuffers({ axisOrder: ['a', 'b', 'c'], color: colors, colorFormat: 'rgba8', ids, valuesByAxis }), renderMode: 'density', renderer,
  });
  try {
    await wait();
    const expected = read(plain);
    let far = 0;
    let most = 0;
    let painted = 0;
    for (let at = 0; at < expected.length; at += 4) {
      const difference = Math.max(...[0, 1, 2].map((channel) => Math.abs(expected[at + channel]! - drawn[at + channel]!)));
      most = Math.max(most, difference);
      if (difference > 3) far++;
      if (expected[at]! < 250) painted++;
    }
    return { far: far / (expected.length / 4), most, painted: painted / (expected.length / 4) };
  } finally {
    plain.dispose();
  }
}

/**
 * Changes the colors and rows of a client view over columns in shared memory, where other threads count the lines, and compares
 * the picture with the one of columns that are not. The threads can fail while they count.
 */
export async function compareSharedColumns({ fails, renderer }: { fails: boolean; renderer: 'webgl2' | 'webgpu' }) {
  const rows = 2_500_000;
  const axisOrder = ['a', 'b', 'c', 'd'];
  let countedTables = 0;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: { stages?: { tables: unknown[] }[] }) {
    post.call(this, message);
    if (message.stages === undefined) return;
    countedTables += message.stages[0]!.tables.length;
    if (fails) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { cancelable: true })));
  } as Worker['postMessage'];
  const host = document.querySelector<HTMLElement>('#host')!;
  const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
  const draw = async (Memory: typeof ArrayBuffer | typeof SharedArrayBuffer) => {
    let seed = 47;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const valuesByAxis = Object.fromEntries(axisOrder.map((axis) => {
      const values = new Float32Array(new Memory(rows * 4) as ArrayBuffer);
      for (let row = 0; row < rows; row++) values[row] = row < 2 ? row * 100 : row % 50 === 0 ? Number.NaN : (random() + random()) * 50;
      return [axis, values];
    }));
    const buffers = createParallelPlotBuffers({ axisOrder, ids: { length: rows } as unknown as string[], valuesByAxis });
    const view = createParallelClientDataView({ buffers });
    const style = (field: string, end: string) => ({
      channels: { color: { domain: [0, 100], field, op: 'continuous', range: [toHex(from), end] } as ClientStyleExpression }, id: 'color',
    });
    const plot = await createParallelPlot(host, { buffers, clientView: { view }, renderMode: 'density', renderer });
    try {
      await wait(1000);
      view.addStyle(style('b', '#ff00ff'));
      // The next change comes while the threads still count.
      await wait(40);
      view.updateStyle('color', style('d', toHex(to)));
      view.addFilter({ id: 'c', predicate: { field: 'c', max: 90, min: 10, op: 'between' } });
      await wait(2500);
      const canvas = host.querySelector('canvas')!;
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
      plot.commands.render();
      copy.drawImage(canvas, 0, 0);
      return copy.getImageData(0, 0, canvas.width, canvas.height).data;
    } finally {
      plot.dispose();
    }
  };
  try {
    const drawn = await draw(SharedArrayBuffer);
    const tables = countedTables;
    const expected = await draw(ArrayBuffer);
    let different = 0;
    let most = 0;
    let painted = 0;
    for (let at = 0; at < expected.length; at++) {
      if (drawn[at] !== expected[at]) different++;
      most = Math.max(most, Math.abs(drawn[at]! - expected[at]!));
    }
    for (let at = 0; at < expected.length; at += 4) if (expected[at]! < 250) painted++;
    return { different, most, painted: painted / (expected.length / 4), tables, unsharedTables: countedTables - tables };
  } finally {
    Worker.prototype.postMessage = post;
  }
}

/**
 * Drags brushes and compares the pictures: while the drag goes on with the ones of the same brushes set at once, after a
 * cancel with the ones before it, and after the end again. Returns the shares of pixels that are off by more than 3.
 */
export async function compareDraggedBrushes(
  { compact = false, filters, renderer, rows }: { compact?: boolean; filters: boolean; renderer: 'webgl2' | 'webgpu'; rows: number },
) {
  let seed = 31;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const column = () => new (compact ? Uint16Array : Float32Array)(Array.from(
    { length: rows }, (_, row) => row < 2 ? row * 100 : row % 40 === 0 ? Number.NaN : (random() + random()) * 50));
  const buffers = createParallelPlotBuffers({
    axisOrder: ['a', 'b', 'c'], ids: { length: rows } as unknown as string[],
    valuesByAxis: { a: column(), b: column(), c: Uint8Array.from({ length: rows }, () => random() * 101) },
  });
  const host = document.querySelector<HTMLElement>('#host')!;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 500));
  const create = async () => {
    if (!filters) return createParallelPlot(host, { buffers, renderMode: 'density', renderer });
    const view = createParallelClientDataView({ buffers });
    view.addFilter({ id: 'c', predicate: { field: 'c', max: 70, min: 0, op: 'between' } });
    return createParallelPlot(host, { buffers, clientView: { view }, renderMode: 'density', renderer });
  };
  const read = (plot: Awaited<ReturnType<typeof create>>) => {
    const canvas = host.querySelector('canvas')!;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    return copy.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const farPixels = (left: Uint8ClampedArray, right: Uint8ClampedArray) => {
    let far = 0;
    for (let at = 0; at < left.length; at++) if (Math.abs(left[at]! - right[at]!) > 3) far++;
    return far / left.length;
  };
  const first = { a: { max: 45, min: 20 } };
  const events: { count: number; rows: number }[] = [];
  const last = { a: [{ max: 40, min: 10 }, { max: 90, min: 70 }], b: { max: 60, min: 30.5 }, c: [{ max: 20, min: 3 }, { max: 66, min: 40 }] };
  let expected: Uint8ClampedArray;
  let selectedCount: number;
  const plain = await create();
  try {
    plain.commands.commitBrushIntervals(last);
    await wait();
    expected = read(plain);
    selectedCount = plain.commands.getStateSnapshot().selection.selectedCount;
  } finally {
    plain.dispose();
  }
  const plot = await create();
  try {
    await wait();
    const without = read(plot);
    for (let max = 30; max <= 45; max++) {
      plot.commands.previewBrushIntervals({ a: { max, min: 20 } });
      await new Promise(requestAnimationFrame);
    }
    await wait();
    const dragged = read(plot);
    plot.commands.cancelBrushPreview();
    await wait();
    const cancelled = read(plot);
    plot.commands.commitBrushIntervals(first);
    await wait();
    const committed = read(plot);
    // A preview without a brush shows what committing it would, and only until it is cancelled.
    plot.commands.previewBrushIntervals({});
    await wait();
    const none = read(plot);
    plot.commands.cancelBrushPreview();
    await wait();
    const kept = read(plot);
    plot.commands.previewBrushIntervals(last);
    await wait();
    const other = read(plot);
    plot.on('selectionchange', ({ selectedCount: count, sourceIndices }) => { events.push({ count, rows: sourceIndices.length }); });
    plot.commands.commitBrushIntervals(last);
    await wait();
    return {
      events,
      cancelled: farPixels(cancelled, without), changed: farPixels(dragged, without), committed: farPixels(read(plot), expected),
      dragged: farPixels(dragged, committed), kept: farPixels(kept, committed), none: farPixels(none, without), other: farPixels(other, expected),
      selected: plot.commands.getStateSnapshot().selection.selectedCount, selectedCount,
    };
  } finally {
    plot.dispose();
  }
}

/**
 * Steps of a slanted line may sit one pixel further. So `missing` and `extra`
 * are shares of pixels that differ from all pixels around them in the other
 * picture, and `tone` is the largest difference between averages of 16 by 16.
 */
function measure(drawn: ArrayLike<number>, expected: ArrayLike<number>, width: number, height: number) {
  const outside = (from: ArrayLike<number>, to: ArrayLike<number>) => {
    let count = 0;
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const at = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          let low = 255;
          let high = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const near = to[at + (dy * width + dx) * 4 + channel]!;
              low = Math.min(low, near);
              high = Math.max(high, near);
            }
          }
          const value = from[at + channel]!;
          if (value < low - 12 || value > high + 12) {
            count++;
            break;
          }
        }
      }
    }
    return count / (width * height);
  };
  let painted = 0;
  for (let at = 0; at < expected.length; at += 4) if (expected[at]! < 250) painted++;
  let tone = 0;
  for (let y = 0; y + 16 <= height; y += 16) {
    for (let x = 0; x + 16 <= width; x += 16) {
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0;
        for (let row = y; row < y + 16; row++) {
          for (let column = x; column < x + 16; column++) {
            const at = (row * width + column) * 4 + channel;
            sum += drawn[at]! - expected[at]!;
          }
        }
        tone = Math.max(tone, Math.abs(sum) / 256);
      }
    }
  }
  return { extra: outside(drawn, expected), missing: outside(expected, drawn), painted: painted / (width * height), tone };
}

/**
 * Moves the axes of a client view with a filter, colors, a formula, a zoomed axis and a brush. Compares the picture and the rows
 * under the pointer with those of a plot that starts in this order, and the picture after the way back with the first one.
 */
export async function compareMovedAxes({ renderer, rows }: { renderer: 'webgl2' | 'webgpu'; rows: number }) {
  let seed = 61;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const column = () => Float32Array.from({ length: rows }, (_, row) => row < 2 ? row * 100 : row % 40 === 0 ? Number.NaN : (random() + random()) * 50);
  const valuesByAxis = { a: column(), b: column(), c: Uint8Array.from({ length: rows }, () => random() * 101), d: column() };
  // The last one keeps two axes next to each other and comes with another brush.
  const orders = { first: ['a', 'b', 'c', 'd'], next: ['c', 'a', 'd', 'b'], last: ['c', 'a', 'b', 'd'] };
  const brushes = { first: { a: { max: 60, min: 30 } }, last: { a: { max: 75, min: 50 } } };
  const host = document.querySelector<HTMLElement>('#host')!;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 700));
  const field = (name: string) => ({ field: name, op: 'field' as const });
  const create = async (axisOrder: string[], brushIntervals = brushes.first) => {
    const buffers = createParallelPlotBuffers({ axisOrder, ids: { length: rows } as unknown as string[], valuesByAxis });
    const view = createParallelClientDataView({ buffers, state: {
      filters: [{ id: 'c', predicate: { field: 'c', max: 90, min: 5, op: 'between' } }],
      styles: [{ channels: { color: { domain: [0, 100], field: 'a', op: 'continuous', range: [toHex(from), toHex(to)] } }, id: 'color' }],
      transformations: [{ expression: { left: field('a'), op: 'add', right: field('d') }, id: 'sum', op: 'calculate', output: 'sum' }],
    } });
    const plot = await createParallelPlot(host, { buffers, clientView: { fieldByAxis: { d: 'sum' }, view }, renderMode: 'density', renderer });
    plot.commands.setAxisViewports({ b: { max: 80, min: 20 } });
    plot.commands.commitBrushIntervals(brushIntervals);
    await wait();
    return { buffers, plot };
  };
  type Plot = Awaited<ReturnType<typeof create>>['plot'];
  const read = async (plot: Plot) => {
    const canvas = host.querySelector('canvas')!;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    plot.commands.render();
    copy.drawImage(canvas, 0, 0);
    const hit = await plot.commands.resolveInspectionAtPoint({ axisPosition: 1.4, maxDistancePx: 4, normalizedValue: 0.5, plotHeightPx: 400, plotWidthPx: 800 });
    const { brush, selection } = plot.commands.getStateSnapshot();
    return {
      axes: plot.commands.getLayout().axisOrder.join(''), brushes: JSON.stringify(brush.brushIntervals), pixels: copy.getImageData(0, 0, canvas.width, canvas.height).data,
      rows: [...hit?.sourceIndices ?? []], selected: selection.selectedCount,
    };
  };
  const compare = (left: Uint8ClampedArray, right: Uint8ClampedArray) => {
    let far = 0;
    for (let at = 0; at < left.length; at++) if (Math.abs(left[at]! - right[at]!) > 3) far++;
    return far / left.length;
  };
  const { buffers, plot } = await create(orders.first);
  const layouts: string[] = [];
  let events = 0;
  let refused = '';
  let shots: Awaited<ReturnType<typeof read>>[];
  try {
    plot.on('layoutchange', ({ layout }) => { layouts.push(layout.axisOrder.join('')); });
    plot.on('axisviewportchange', () => { events += 1; });
    const before = await read(plot);
    plot.update({ buffers: { ...buffers, axisOrder: orders.next } });
    // The labels do not wait for the picture.
    const soon = layouts.at(-1);
    await wait();
    const moved = await read(plot);
    try { plot.update({ buffers: { ...buffers, rawValuesByAxis: { ...buffers.rawValuesByAxis } } }); } catch (error) { refused = (error as Error).name; }
    plot.update({ buffers });
    await wait();
    const back = await read(plot);
    plot.update({ brushIntervals: brushes.last, buffers: { ...buffers, axisOrder: orders.last } });
    await wait();
    shots = [before, moved, back, await read(plot)];
    layouts.unshift(soon!);
  } finally {
    plot.dispose();
  }
  const other = await create(orders.last, brushes.last);
  const last = await read(other.plot);
  other.plot.dispose();
  const direct = await create(orders.next);
  try {
    const expected = await read(direct.plot);
    const [before, moved, back, both] = shots as [typeof expected, typeof expected, typeof expected, typeof expected];
    const facts = ({ axes, brushes, rows, selected }: typeof expected) => ({ axes, brushes, rows, selected });
    return {
      back: facts(back), before: facts(before), changed: compare(before.pixels, moved.pixels), direct: facts(expected), events,
      far: compare(moved.pixels, expected.pixels), farBack: compare(back.pixels, before.pixels), farBoth: compare(both.pixels, last.pixels),
      both: facts(both), last: facts(last), moved: facts(moved), refused, layouts,
    };
  } finally {
    direct.plot.dispose();
  }
}
