import { waitForGpuWork } from './gpuWork.js';

/** Chromium takes three times as long for all bytes with larger parts. */
const PART_BYTES = 2 ** 20;
/** With much more on its way, the page has to wait for the GPU inside of a call. */
const OPEN_BYTES = 2 ** 25;
/** The answer whether there was room takes a moment, so smaller buffers do without it. */
const LARGE_BYTES = 2 ** 26;

export class GpuMemoryError extends Error {}

/** Without this, a graphics card without room would show nothing and not tell why. */
export async function createLargeBuffer(device: GPUDevice, descriptor: GPUBufferDescriptor): Promise<GPUBuffer> {
  if (descriptor.size < LARGE_BYTES) return device.createBuffer(descriptor);
  device.pushErrorScope('out-of-memory');
  const buffer = device.createBuffer(descriptor);
  if (await device.popErrorScope() === null) return buffer;
  buffer.destroy();
  throw new GpuMemoryError('The memory of the graphics card is not enough for this chart.');
}

/** Writes words from the start of a buffer on. */
export function writeWords(queue: GPUQueue, buffer: GPUBuffer, words: Uint32Array, first = 0): void {
  const { byteLength, byteOffset } = words;
  for (let at = 0; at < byteLength; at += PART_BYTES) {
    queue.writeBuffer(buffer, first + at, words.buffer, byteOffset + at, Math.min(PART_BYTES, byteLength - at));
  }
}

/** Sets all bits of a buffer. */
export function markAll(queue: GPUQueue, buffer: GPUBuffer): void {
  const ones = new Uint32Array(Math.min(PART_BYTES, buffer.size) / 4).fill(0xffff_ffff);
  for (let at = 0; at < buffer.size; at += ones.byteLength) {
    queue.writeBuffer(buffer, at, ones, 0, Math.min(ones.length, (buffer.size - at) / 4));
  }
}

interface Uploads {
  /** Since the last look at the GPU. */
  bytes: number;
  done: Promise<void>;
}

const uploads = new WeakMap<GPUQueue, Uploads>();

/** Call it after each part of a long upload. Waits when two shares of the bytes are still on their way. */
export function paceUploads(queue: GPUQueue, bytes: number): Promise<void> | undefined {
  let open = uploads.get(queue);
  if (open === undefined) uploads.set(queue, open = { bytes: 0, done: Promise.resolve() });
  open.bytes += bytes;
  if (open.bytes < OPEN_BYTES) return undefined;
  open.bytes = 0;
  const before = open.done;
  open.done = waitForGpuWork(queue);
  return before;
}
