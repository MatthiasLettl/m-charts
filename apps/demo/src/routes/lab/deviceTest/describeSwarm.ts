import { createScatterClientDataView } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../../../data/identity.ts';
import { createStarPalette } from '../../../data/lab/galaxy.ts';
import { SWARM_GRID, type Swarm } from '../../../data/lab/swarm.ts';

/** What a chart needs to draw them. The graphics card looks up the colors, so they take no memory per row. */
export function describeSwarm({ light, x, y }: Swarm, isDark: boolean) {
  const columns = { ids: createLazyIndexedArray(x.length, String), x, y: { y } };
  const values = Object.fromEntries(createStarPalette(isDark).filter((_, index) => index % 2 === 0).entries());
  const view = createScatterClientDataView({
    columns, fields: { light: { kind: 'numeric', values: light } },
    state: { styles: [{ channels: { color: { field: 'light', op: 'categorical', values } }, id: 'light' }] },
  });
  return { clientView: { view }, columns, grid: SWARM_GRID };
}
