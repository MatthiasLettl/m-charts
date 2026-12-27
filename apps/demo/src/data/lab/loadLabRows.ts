import { deriveRows, loadRows } from '../loadRows.ts';
import { KELVIN, starColorMaker, starMaker, type Stars } from './galaxy.ts';
import { countSeeds, type Swarm, swarmMaker } from './swarm.ts';

export type Progress = (share: number) => void;

export const loadStars = (rows: number, signal: AbortSignal, onProgress?: Progress): Promise<Stars> => loadRows(starMaker, { rows }, signal, { onProgress });

export const colorStars = async (kelvin: Uint16Array, isDark: boolean, signal: AbortSignal): Promise<Uint32Array> =>
  (await deriveRows(starColorMaker, { isDark, kelvin }, signal)).color;

export async function loadSwarm(rows: number, signal: AbortSignal): Promise<Swarm> {
  const { kelvin, x, y } = await loadStars(countSeeds(rows), signal);
  const lights = new Uint8Array(65_536);
  for (const [index, value] of KELVIN.entries()) lights[value] = index >> 1;
  const light = new Uint8Array(kelvin.length);
  for (let row = 0; row < light.length; row += 1) light[row] = lights[kelvin[row]!]!;
  return loadRows(swarmMaker, { rows, seeds: { light, x, y } }, signal);
}
