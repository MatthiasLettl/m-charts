import assert from 'node:assert/strict';
import { WebglSteps, type LineDrawSetup } from '../../packages/m-charts/src/m-line/core/webglSteps.ts';
import type { DrawnFrame } from '../../packages/m-charts/src/m-line/core/lineRenderer.ts';
import type { LinePoints } from '../../packages/m-charts/src/m-line/core/linePoints.ts';

/** What the context was asked to draw into its framebuffers. */
const calls: { readonly first?: number; readonly framebuffer: unknown; readonly name: 'clear' | 'draw' }[] = [];
let framebuffer: unknown = null;
let first = 0;
const known: Record<string, unknown> = {
  bindFramebuffer: (_: number, next: unknown) => { framebuffer = next; },
  clear: () => { calls.push({ framebuffer, name: 'clear' }); },
  drawElements: () => {
    calls.push({ first, framebuffer, name: 'draw' });
    // There are more lines than a step has time for.
    for (const end = performance.now() + 2; performance.now() < end;);
  },
  drawingBufferHeight: 200, drawingBufferWidth: 300,
  getParameter: () => 4096, getProgramParameter: () => true, getShaderParameter: () => true,
  getUniformLocation: (_: unknown, name: string) => name,
  uniform1i: (name: string, value: number) => { if (name === 'u_first') first = value; },
};
const gl = new Proxy(known, {
  get: (target, name: string) => target[name] ??= /^[A-Z]/.test(name) ? name.length : name.startsWith('create') ? () => ({}) : () => undefined,
}) as unknown as WebGL2RenderingContext & { drawingBufferWidth: number };

const points = {
  count: 0, getUpload: () => ({ buffer: new ArrayBuffer(0), byteOffset: 0 }), hasDashes: false, isFinal: false, isReleased: false, maxWidthPx: 1, version: 1,
} as unknown as LinePoints;
const createFrame = (width: number, contents: object): DrawnFrame => {
  const area = { bottom: 200, left: 0, right: width, top: 0, xMin: 0, xScale: 1, yMax: 1, yScale: 1 };
  return {
    background: [1, 1, 1], draws: [{ count: 2_000_000, first: 0, kind: 'line', points, scissor: { height: 200, left: 0, top: 0, width } }], hoverDraws: [],
    size: { height: 200, width }, views: [{ area, background: [1, 1, 1], contents: [contents], id: 'a' }],
  } as unknown as DrawnFrame;
};
const setUp: LineDrawSetup = () => ({ corners: 6, uniform: (name) => name as unknown as WebGLUniformLocation });
const steps = new WebglSteps(gl, setUp);

// A picture that is not ready yet starts again on a canvas of another size, whose framebuffer has none of its lines.
{
  const contents = {};
  steps.draw(createFrame(300, contents), { isAll: false, isCoarse: false, isMoving: true });
  const old = calls.at(-1)!.framebuffer;
  assert.ok(steps.isWorking && calls.some(({ name }) => name === 'draw'));
  calls.length = 0;
  gl.drawingBufferWidth = 400;
  steps.draw(createFrame(400, contents), { isAll: false, isCoarse: false, isMoving: true });
  const own = calls.filter((call) => call.framebuffer !== null);
  assert.notEqual(own[0]!.framebuffer, old);
  assert.equal(own[0]!.name, 'clear');
  assert.equal(own.find(({ name }) => name === 'draw')!.first, 0);
}
