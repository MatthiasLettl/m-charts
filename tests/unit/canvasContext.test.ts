import assert from 'node:assert/strict';

import { acquireWebgl2, releaseCanvasContext } from '../../packages/m-charts/src/plot-engine/core/canvasContext.ts';

/** Contexts of a browser that, like Safari, keeps four of them, counts freed ones, and drops the one that has not drawn for the longest time. */
let turn = 0;
let kept: FakeContext[] = [];

class FakeContext {
  readonly COLOR_ATTACHMENT0 = 1;
  readonly COLOR_BUFFER_BIT = 2;
  readonly DRAW_FRAMEBUFFER = 3;
  readonly DRAW_FRAMEBUFFER_BINDING = 4;
  readonly RENDERBUFFER = 5;
  readonly RENDERBUFFER_BINDING = 6;
  readonly RGBA8 = 7;
  readonly bound = new Map<number, object | null>([[4, null], [6, null]]);
  drawnAt = turn++;
  isLost = false;
  objects = 0;
  picture = 'own';
  isContextLost() { return this.isLost; }
  getExtension() { return { loseContext: () => { this.isLost = true; } }; }
  getParameter(name: number) { return this.bound.get(name); }
  createFramebuffer() { this.objects++; return {}; }
  createRenderbuffer() { this.objects++; return {}; }
  deleteFramebuffer() { this.objects--; }
  deleteRenderbuffer() { this.objects--; }
  bindFramebuffer(_target: number, value: object | null) { this.bound.set(4, value); }
  bindRenderbuffer(_target: number, value: object | null) { this.bound.set(6, value); }
  renderbufferStorage() {}
  framebufferRenderbuffer() {}
  clear() {
    if (this.bound.get(4) === null) this.picture = 'gone';
    this.drawnAt = turn++;
  }
}

function createCanvas() {
  let context: FakeContext | undefined;
  return {
    getContext() {
      if (context !== undefined) return context;
      if (kept.length === 4) {
        const oldest = kept.reduce((first, other) => other.drawnAt < first.drawnAt ? other : first);
        oldest.isLost = true;
        kept = kept.filter((other) => other !== oldest);
      }
      kept.push(context = new FakeContext());
      return context;
    },
  } as unknown as HTMLCanvasElement;
}

const visible = [createCanvas(), createCanvas()].map((canvas) => acquireWebgl2(canvas, {}) as unknown as FakeContext);
const frame = {};
visible[1]!.bound.set(4, frame);
for (let index = 0; index < 20; index++) {
  const canvas = createCanvas();
  const own = acquireWebgl2(canvas, {}) as unknown as FakeContext;
  assert.equal(acquireWebgl2(canvas, {}), own);
  releaseCanvasContext(canvas);
  releaseCanvasContext(canvas);
  assert.equal(own.isLost, true);
}
assert.deepEqual(visible.map(({ isLost, objects, picture }) => ({ isLost, objects, picture })), [0, 1].map(() => ({ isLost: false, objects: 0, picture: 'own' })));
assert.deepEqual(visible.map(({ bound }) => bound.get(4)), [null, frame]);
