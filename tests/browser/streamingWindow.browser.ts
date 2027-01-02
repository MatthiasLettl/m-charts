import { createLineStreamingPlot, type PlotRenderer } from '@matthiaslettl/m-charts';

const WINDOW = 50_000;
const BATCH = 5_000;
const keys = Array.from({ length: 20 }, (_, line) => `line${line}`);

const create = (start: number, count: number) => {
  const x = Float32Array.from({ length: count }, (_, index) => start + index);
  // All lines together fill the height of the chart.
  const y = Object.fromEntries(keys.map((key, line) => [key, x.map((row) => line + 0.8 * Math.sin(row * 12.9898 + line))]));
  return { columns: { ids: Array.from({ length: count }, () => ''), x, y } };
};

/** Adds rows in each frame and shows the newest ones. Returns how many pictures there were, and how many had no lines at their right end. */
export async function moveWindow(renderer: PlotRenderer, batchCount: number) {
  const host = document.querySelector<HTMLElement>('#host')!;
  const batches = Array.from({ length: batchCount }, (_, index) => create(WINDOW + index * BATCH, BATCH));
  async function* receive() {
    yield create(0, WINDOW);
    await new Promise((resolve) => { setTimeout(resolve, 1_000); });
    for (const batch of batches) {
      await new Promise(requestAnimationFrame);
      yield batch;
    }
  }
  const copy = new OffscreenCanvas(40, 40).getContext('2d', { willReadFrequently: true })!;
  const result = { pictures: 0, withHole: 0 };
  let isMoving = false;
  const plot = await createLineStreamingPlot(host, {
    dataSource: { batches: receive(), spec: { plots: [{ id: 'p', label: 'P', lines: keys.map((yKey) => ({ yKey })) }], xLabel: 'X' } },
    onMetrics({ phase }) {
      if (phase !== 'render' || !isMoving) return;
      const canvas = [...host.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]!;
      const { heightCssPx, widthCssPx, xCssPx, yCssPx } = plot.commands.getLayout().plotRects![0]!;
      const scale = canvas.width / canvas.clientWidth;
      // The last 5 % of the view are half a batch.
      const width = widthCssPx * scale / 20;
      copy.clearRect(0, 0, 40, 40);
      copy.drawImage(canvas, (xCssPx + widthCssPx) * scale - width, (yCssPx + heightCssPx * 0.2) * scale, width, heightCssPx * 0.6 * scale, 0, 0, 40, 40);
      const { data } = copy.getImageData(0, 0, 40, 40);
      let lowest = 255;
      let highest = 0;
      for (let at = 0; at < data.length; at += 4) {
        lowest = Math.min(lowest, data[at]!);
        highest = Math.max(highest, data[at]!);
      }
      result.pictures += 1;
      if (highest - lowest < 20) result.withHole += 1;
    },
    axisMode: 'xy',
    mode: 'zoom',
    renderer,
    viewport: { x: { max: WINDOW, min: 0 }, yByPlot: { p: { max: 20, min: -1 } } },
    viewportPolicy: 'preserve',
  });
  plot.streaming.on('boundschange', () => {
    isMoving = true;
    const max = plot.streaming.getColumns().x.at(-1)!;
    plot.commands.setViewport({ ...plot.commands.getStateSnapshot().viewport, x: { max, min: max - WINDOW } });
  });
  await plot.streaming.done;
  plot.dispose();
  return result;
}
