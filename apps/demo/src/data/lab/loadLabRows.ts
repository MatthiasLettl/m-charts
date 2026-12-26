import { deriveRows, loadRows } from '../loadRows.ts';
import { starColorMaker, starMaker, type Stars } from './galaxy.ts';
import { SEED_STARS, type Swarm, swarmMaker } from './swarm.ts';

export type Progress = (share: number) => void;

export const loadStars = (rows: number, signal: AbortSignal, onProgress?: Progress): Promise<Stars> => loadRows(starMaker, { rows }, signal, { onProgress });

export const colorStars = async (kelvin: Uint16Array, isDark: boolean, signal: AbortSignal): Promise<Uint32Array> =>
  (await deriveRows(starColorMaker, { isDark, kelvin }, signal)).color;

export async function loadSwarm(rows: number, isDark: boolean, signal: AbortSignal): Promise<Swarm> {
  const { kelvin, x, y } = await loadStars(Math.min(SEED_STARS, rows), signal);
  const seeds = { color: await colorStars(kelvin, isDark, signal), x, y };
  return loadRows(swarmMaker, { rows, seeds }, signal);
}
