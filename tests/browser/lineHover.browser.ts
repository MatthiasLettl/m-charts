import { createDefaultLineBindings, createLinePlot, type LinePlotOptions, type ResolvedPlotRenderer } from '@matthiaslettl/m-charts';
import { createHost, createIds, frame } from './dataCore.browser';

const COUNT = 3_000_000;

/** A large line in the wrong order. Its first picture shows only some of the rows. */
async function createPlot(renderer: ResolvedPlotRenderer) {
  const host = createHost(800, 400);
  const options: LinePlotOptions = {
    columns: {
      ids: createIds(COUNT), x: Float64Array.from({ length: COUNT }, (_, row) => COUNT - row), y: { value: Float64Array.from({ length: COUNT }, (_, row) => 5 + 4 * Math.sin(row * 1e-5)) },
    },
    axisMode: 'xy', mode: 'pan', navigatorCssPx: 0, spec: { plots: [{ id: 'y', label: 'Y', lines: [{ yKey: 'value' }] }], xLabel: 'X' },
    viewport: { x: { max: COUNT, min: 0 }, yByPlot: { y: { max: 10, min: 0 } } },
  };
  let isCoarse: boolean | null = null;
  const plot = await createLinePlot(host, {
    ...options, renderer, onMetrics: ({ detail, phase }) => { if (phase === 'render') ({ coarse: isCoarse } = JSON.parse(detail!) as { coarse: boolean }); },
  });
  plot.use(createDefaultLineBindings());
  const rows: (number | null)[] = [];
  plot.on('hoverchange', (hover) => { rows.push(hover?.point.sourceIndex ?? null); });
  const waitFor = async (expected: boolean) => { while (isCoarse !== expected) await frame(); };
  await waitFor(true);
  return { dispose() { plot.dispose(); host.remove(); }, host, plot, rows, waitFor };
}

/** Rows that a hover reports before all rows are in order, and later. */
export async function hoverEarly(renderer: ResolvedPlotRenderer) {
  const move = (host: HTMLElement, x: number) => {
    const { left, top } = host.getBoundingClientRect();
    host.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: left + x, clientY: top + 200, pointerId: 1, pointerType: 'mouse', shiftKey: true }));
  };
  const settle = async () => { for (let index = 0; index < 5; index += 1) await frame(); };

  // The pointer rests.
  const resting = await createPlot(renderer);
  move(resting.host, 300);
  await resting.waitFor(false);
  await settle();
  const rested = [...resting.rows];
  move(resting.host, 301);
  await settle();
  move(resting.host, 300);
  await settle();
  const expected = resting.rows.at(-1);
  resting.dispose();

  // Whoever lets go of the key before no longer wants to see it.
  const released = await createPlot(renderer);
  move(released.host, 300);
  await frame();
  await frame();
  const wasReady = released.rows.length > 0;
  window.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Shift' }));
  await released.waitFor(false);
  await settle();
  released.dispose();

  const asked = await createPlot(renderer);
  const hover = asked.plot.commands.hoverAtPoint({ pointerCssX: 300, pointerCssY: 200, source: 'measure' });
  await asked.waitFor(false);
  asked.dispose();
  return { asked: hover?.point.sourceIndex, expected, released: wasReady ? 'too late' : released.rows, rested };
}
