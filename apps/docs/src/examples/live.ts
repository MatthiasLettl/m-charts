import {
  createDefaultLineAxes, createDefaultLineBindings, createLineStreamingPlot, type LineColumns,
} from '@matthiaslettl/m-charts';

// Stands in for a WebSocket: 200 new measurements, five times a second.
let row = 0;
let value = 50;
async function* receive(): AsyncGenerator<{ columns: LineColumns }> {
  while (row < 200_000) {
    const ids: string[] = [];
    const x = new Float64Array(200);
    const load = new Float32Array(200);
    for (let index = 0; index < 200; index += 1) {
      value += (Math.random() - 0.5) * 2 + (50 - value) * 0.002;
      ids.push(`${row}`);
      x[index] = row / 1000;
      load[index] = value;
      row += 1;
    }
    yield { columns: { ids, x, y: { load } } };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const plot = await createLineStreamingPlot(document.querySelector<HTMLElement>('#chart')!, {
  dataSource: {
    batches: receive(), expectedCount: 200_000,
    spec: { xLabel: 'Seconds', plots: [{ id: 'load', label: 'Load in %', yKey: 'load' }] },
  },
  mode: 'zoom', axisMode: 'xy', viewportPolicy: 'expand',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes());

// Following pauses as soon as someone zooms. The button continues.
const button = document.querySelector<HTMLButtonElement>('#follow')!;
const showStatus = (following: boolean) => {
  document.querySelector('#status')!.textContent = following ? 'Following' : 'Paused';
  button.disabled = following;
};
plot.streaming.on('followingchange', ({ following }) => showStatus(following));
button.addEventListener('click', () => plot.streaming.setViewportFollowing(true));
showStatus(plot.streaming.getViewportFollowing());
