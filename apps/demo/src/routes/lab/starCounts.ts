import { drawsOnCpu, isSmallDevice } from '../../data/loadTable.ts';
import { getDemoSizes } from '../../state/demoRows.ts';

// The first one is the default.
const LARGE = ['10000000', '1000000', '25000000', '100000000'];
const SMALL = ['1000000', '200000', '5000000', '10000000'];
/** Without a graphics card. */
const SMALLEST = ['200000', '1000000'];

/** How many stars this device can show. */
export function getStarCounts(): readonly string[] {
  const most = getDemoSizes().at(-1)!;
  return (drawsOnCpu() ? SMALLEST : isSmallDevice() ? SMALL : LARGE).filter((count) => Number(count) <= most);
}
