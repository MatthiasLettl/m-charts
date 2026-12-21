import type { FastScatterWebgpuPackedStyles } from './types.js';

interface StyleColumns {
  color: Uint32Array;
  colorFormat: 'rgba32';
  opacity: Float32Array;
  rotation: Float32Array;
  shape: Uint8Array;
  size: Float32Array;
}

/** 6-bit rotation code that encoders write for 0 radians; it draws exactly upright. */
export const FAST_SCATTER_WEBGPU_UPRIGHT_ROTATION_CODE = 32;

export function allocateStyleColumns(count: number): StyleColumns {
  return {
    color: new Uint32Array(count),
    colorFormat: 'rgba32',
    opacity: new Float32Array(count),
    rotation: new Float32Array(count),
    shape: new Uint8Array(count),
    size: new Float32Array(count),
  };
}

/** Decode the packed words directly into the destination, also for paged and live sources. */
export function decodeStyleWords(
  packedStyles: Extract<FastScatterWebgpuPackedStyles, { readonly data: Uint32Array }>,
  pointCount: number,
  { color, opacity, rotation, shape, size }: StyleColumns,
  start = 0,
) {
  const strideBytes = packedStyles.styleStrideBytes ?? (
    packedStyles.data.length === pointCount * 3 ? 12
      : packedStyles.data.length === pointCount * 2 ? 8 : 4
  );
  const wordsPerPoint = strideBytes / Uint32Array.BYTES_PER_ELEMENT;
  if (packedStyles.data.length !== pointCount * wordsPerPoint) {
    throw new TypeError(
      `Packed WebGPU styles contain ${packedStyles.data.length} words; expected ${pointCount * wordsPerPoint}.`,
    );
  }
  const legacyFloats = strideBytes === 12
    ? new Float32Array(
        packedStyles.data.buffer,
        packedStyles.data.byteOffset,
        packedStyles.data.byteLength / Float32Array.BYTES_PER_ELEMENT,
      )
    : null;
  for (let point = 0; point < pointCount; point += 1) {
    const offset = point * wordsPerPoint;
    const index = start + point;
    if (strideBytes === 4) {
      const packed = packedStyles.data[offset] ?? 0;
      const red = Math.round(((packed & 0x1f) / 31) * 255);
      const green = Math.round((((packed >>> 5) & 0x3f) / 63) * 255);
      const blue = Math.round((((packed >>> 11) & 0x1f) / 31) * 255);
      color[index] = ((red << 24) | (green << 16) | (blue << 8) | 0xff) >>> 0;
      opacity[index] = ((packed >>> 16) & 0xf) / 15;
      shape[index] = (packed >>> 20) & 0x7;
      const rotationCode = (packed >>> 23) & 0x3f;
      rotation[index] = rotationCode === FAST_SCATTER_WEBGPU_UPRIGHT_ROTATION_CODE
        ? 0
        : (rotationCode / 63) * Math.PI * 2 - Math.PI;
      size[index] = 1 + ((packed >>> 29) & 0x7);
      continue;
    }
    const packedColor = packedStyles.data[offset] ?? 0;
    color[index] = (
      ((packedColor & 0xff) << 24) |
      (((packedColor >>> 8) & 0xff) << 16) |
      (((packedColor >>> 16) & 0xff) << 8) |
      ((packedColor >>> 24) & 0xff)
    ) >>> 0;
    const meta = packedStyles.data[offset + 1] ?? 0;
    opacity[index] = (meta & 0xff) / 255;
    shape[index] = (meta >>> 8) & 0x7;
    if (strideBytes === 8) {
      rotation[index] = (((meta >>> 11) & 0x3ff) / 1023) * Math.PI * 2 - Math.PI;
      size[index] = ((meta >>> 21) & 0x7ff) / 4;
    } else {
      rotation[index] = (((meta >>> 16) & 0xffff) / 65535) * Math.PI * 2 - Math.PI;
      size[index] = Math.max(0, legacyFloats?.[offset + 2] ?? 0);
    }
  }
}
