import { createLinePlot, createMapPlot } from '@matthiaslettl/m-charts';
import { WebglRecords } from '../../packages/m-charts/src/plot-engine/core/webglRecords.ts';
import { createHost, createIds, frame } from './dataCore.browser';

/** Texels in a row of the texture. */
const COLUMNS = 2048;

/** Writes lists that end before, at and after the end of a texel and of a row, and reads them again. Returns the lengths that fail. */
export function writeLengths(): string[] {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  gl.getExtension('EXT_color_buffer_float');
  const failed: string[] = [];
  const framebuffer = gl.createFramebuffer();
  for (const isWhole of [true, false]) {
    const records = new WebglRecords(gl, 'The records', isWhole);
    let first = 1;
    for (const row of [0, 1, 3, 2]) for (let shift = -9; shift <= 9; shift += 1) {
      const length = row * COLUMNS * 4 + shift;
      if (length < 0) continue;
      const values = new (isWhole ? Uint32Array : Float32Array)(length).map(() => first++);
      records.write(values);
      records.bind(0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
      const rowCount = Math.max(1, Math.ceil(length / 4 / COLUMNS));
      const found = new (isWhole ? Uint32Array : Float32Array)(rowCount * COLUMNS * 4);
      gl.readPixels(0, 0, COLUMNS, rowCount, isWhole ? gl.RGBA_INTEGER : gl.RGBA, isWhole ? gl.UNSIGNED_INT : gl.FLOAT, found);
      const error = gl.getError();
      if (error !== 0 || values.some((value, index) => value !== found[index])) failed.push(`${isWhole ? 'whole' : 'float'} ${length} error ${error}`);
    }
    records.dispose();
  }
  return failed;
}

/** Row counts whose points end around the first and the third row of the texture. Lines have 5 words per point and paths 6. */
const getCounts = (words: number) => [1, 3].flatMap((row) => {
  const end = Math.ceil(row * COLUMNS * 4 / words);
  return Array.from({ length: 14 }, (_, index) => end - 9 + index);
});

/** Draws charts with these numbers of rows. Returns those with an error of WebGL. */
export async function drawCounts(chart: 'line' | 'map'): Promise<{ readonly failed: number[]; readonly isSoftware: boolean }> {
  const createColumns = (count: number) => ({
    ids: createIds(count), x: Float64Array.from({ length: count }, (_, row) => row / count * 10), y: { value: Float64Array.from({ length: count }, (_, row) => 5 + 4 * Math.sin(row)) },
  });
  const host = createHost(800, 400);
  const [firstCount, ...counts] = getCounts(chart === 'line' ? 5 : 6);
  const options = { columns: createColumns(firstCount!), renderer: 'webgl2' as const };
  const plot = chart === 'line' ? await createLinePlot(host, {
    ...options, axisMode: 'xy', mode: 'pan', spec: { plots: [{ id: 'y', label: 'Y', lines: [{ yKey: 'value' }] }], xLabel: 'X' },
    viewport: { x: { max: 10, min: 0 }, yByPlot: { y: { max: 10, min: 0 } } },
  }) : await createMapPlot(host, { ...options, spec: { layers: [{ type: 'line', yKey: 'value' }] } });
  const gl = host.querySelector('canvas')!.getContext('webgl2')!;
  const failed: number[] = [];
  let last = firstCount!;
  const check = async () => {
    for (let index = 0; index < 3; index += 1) await frame();
    if (gl.getError() !== 0) failed.push(last);
  };
  await check();
  for (const count of counts) {
    last = count;
    plot.update({ columns: createColumns(count) });
    await check();
  }
  const isSoftware = plot.getDiagnostics().software === true;
  plot.dispose();
  host.remove();
  return { failed, isSoftware };
}
