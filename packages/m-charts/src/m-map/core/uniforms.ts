import type { MapCamera } from './camera.js';
import type { MapFrame, MapPart } from './scene.js';

/** One block of values per draw call, the same for both renderers. */
export const MAP_UNIFORM_BYTES = 224;
const FLOATS = MAP_UNIFORM_BYTES / 4;

/** @internal Fields of the shaders, each a vector of four 32-bit values. */
export const MAP_UNIFORM_FIELDS = [
  // Rows for clip X, Y and W of the matrices, for pixels around the center.
  ['mercatorX', 'float'], ['mercatorY', 'float'], ['mercatorW', 'float'],
  ['globeX', 'float'], ['globeY', 'float'], ['globeW', 'float'],
  ['horizon', 'float'],
  // Center X and Y in steps, 1 when rows can be hidden, levels of covered pixels for WebGPU.
  ['origin', 'uint'],
  // Pixels per step, pixels per meter, radius of the globe in pixels, 1 for a globe and 0 for a flat map.
  ['scale', 'float'],
  // Mercator Y of the center in radians with its cosh and tanh, smallest W in front of the camera.
  ['center', 'float'],
  // Canvas in device pixels, device pixels per CSS pixel, scale of sizes and widths.
  ['view', 'float'],
  // Opacity, rows per drawn row, width of the halo in CSS pixels, shift of this copy of the world in pixels.
  ['look', 'float'],
  ['haloColor', 'float'],
  // Depth of the first path and the step to the next one, corners of round ends.
  ['stroke', 'float'],
] as const;

export function writeMapUniforms({ camera, ...frame }: MapFrame, part: MapPart, target: ArrayBuffer, byteOffset = 0, levelCount = 0): void {
  const floats = new Float32Array(target, byteOffset, FLOATS);
  const words = new Uint32Array(target, byteOffset, FLOATS);
  writeRows(floats, 0, camera.mercator);
  writeRows(floats, 12, camera.globe);
  floats.set(camera.plane, 24);
  words.set([camera.originX, camera.originY, part.kind === 'point' && part.flags !== null ? 1 : 0, levelCount], 28);
  floats.set([camera.pxPerUnit, camera.pxPerMeter, camera.radiusPx, camera.globeness], 32);
  floats.set([camera.originM, Math.cosh(camera.originM), Math.tanh(camera.originM), camera.near], 36);
  floats.set([frame.widthPx, frame.heightPx, frame.pixelRatio, frame.sizeScale], 40);
  floats.set([part.opacity, part.weight, part.haloPx, part.copy * camera.worldSize], 44);
  floats.set(part.haloColor ?? [0, 0, 0, 0], 48);
  if (part.kind === 'stroke') {
    // Later layers are in front of earlier ones, and later paths of a layer in front of the ones before.
    const layers = frame.parts.length;
    const index = frame.parts.indexOf(part);
    const size = 1 / (layers + 1);
    floats.set([1 - index * size, part.isPath ? size / 65_537 : 0, getStrokeEndSteps(part.maxWidth * frame.sizeScale * frame.pixelRatio), 0], 52);
  }
}

function writeRows(floats: Float32Array, at: number, m: MapCamera['mercator']): void {
  [0, 1, 3].forEach((row, index) => floats.set([m[row]!, m[row + 4]!, m[row + 8]!, m[row + 12]!], at + index * 4));
}

/** @internal Corners of a round end. Thin strokes show no difference to a square one. */
export const getStrokeEndSteps = (widthPx: number): number => widthPx <= 3 ? 0 : widthPx <= 10 ? 2 : 5;
