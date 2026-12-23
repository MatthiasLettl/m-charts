import assert from 'node:assert/strict';

import type { NormalizedKeyEvent } from '../../packages/m-charts/src/plot-engine/core/events.ts';
import { createGestureResolver, moveAxisRange } from '../../packages/m-charts/src/plot-engine/core/gestures.ts';

const held = (...keys: string[]) => ({
  altKey: keys.includes('alt'), ctrlKey: keys.includes('ctrl'), metaKey: keys.includes('meta'), shiftKey: keys.includes('shift'),
});
const key = (value: string, code: string, ...modifiers: string[]) => ({
  code, key: value, modifiers: held(...modifiers),
}) as NormalizedKeyEvent;

const resolve = createGestureResolver({
  'ctrl+drag': 'pan', drag: 'zoom', 'key:0': 'reset', 'key:q': 'undo', 'shift+alt+drag': { action: 'zoom', axisMode: 'x' },
  'shift+drag': false, wheel: 'adjust',
}, { drag: 'event', 'key:Q': false, 'key:ß': 'undo', 'meta+key:k': 'clear', wheel: undefined });

// The application only replaces what it names. The most specific entry wins.
assert.deepEqual(resolve('drag', held()), { action: 'event' });
assert.deepEqual(resolve('drag', held('meta')), { action: 'event' });
assert.deepEqual(resolve('drag', held('ctrl')), { action: 'pan' });
assert.equal(resolve('drag', held('shift')), null);
assert.deepEqual(resolve('drag', held('alt', 'shift')), { action: 'zoom', axisMode: 'x' });
assert.deepEqual(resolve('wheel', held('alt')), { action: 'adjust' });
// With as many held keys, Ctrl comes before Shift.
assert.deepEqual(resolve('drag', held('ctrl', 'shift')), { action: 'pan' });
assert.equal(resolve('touch-tap', held()), null);

// Keys follow their label and then their position.
assert.equal(resolve.key(key('q', 'KeyQ')), null);
assert.equal(resolve.key(key('a', 'KeyQ')), null);
assert.deepEqual(resolve.key(key('à', 'Digit0')), { action: { action: 'reset' }, gesture: 'key:0', own: false });
assert.deepEqual(resolve.key(key('ß', 'Minus')), { action: { action: 'undo' }, gesture: 'key:ß', own: true });
assert.deepEqual(resolve.key(key('K', 'KeyK', 'meta', 'shift'), true), { action: { action: 'clear' }, gesture: 'key:k', own: true });
assert.notEqual(resolve.key(key('0', 'Digit0', 'ctrl')), null);
// The position only counts for the defaults.
assert.equal(createGestureResolver({ 'key:+': 'increase' }).key(key('=', 'Equal'))?.gesture, 'key:+');
assert.equal(createGestureResolver({ 'key:+': 'increase' }, { 'key:+': 'event' }).key(key('=', 'Equal')), null);
// Text fields keep what users type, also with an own key that has a default.
const typed = (label: string, code: string) =>
  ({ ...key(label, code), originalEvent: { target: { parentElement: null, tagName: 'INPUT' } } }) as unknown as NormalizedKeyEvent;
assert.equal(createGestureResolver({ 'key:q': 'undo' }, { 'key:f': 'event', 'key:q': 'event' }).key(typed('f', 'KeyF')), null);
assert.equal(createGestureResolver({ 'key:q': 'undo' }, { 'key:q': 'event' }).key(typed('q', 'KeyQ')), null);
assert.notEqual(createGestureResolver({ 'key:q': 'undo' }).key(typed('q', 'KeyQ')), null);
// Shortcuts of the browser stay with it, unless the application names the held keys.
assert.equal(resolve.key(key('ß', 'Minus', 'ctrl')), null);
assert.notEqual(resolve.key(key('ß', 'Minus', 'shift')), null);
assert.equal(resolve.key(key('0', 'Digit0', 'ctrl'), true), null);

assert.throws(() => createGestureResolver({ 'left-drag': 'zoom' }), /Unknown gesture "left-drag"/);
assert.throws(() => createGestureResolver({ 'shift+': 'zoom' }), TypeError);

const near = (actual: { max: number; min: number }, min: number, max: number) => {
  assert.ok(Math.abs(actual.min - min) < 1e-9 && Math.abs(actual.max - max) < 1e-9, JSON.stringify(actual));
};
const range = { max: 10, min: 0 };
near(moveAxisRange(range, { current: 50, from: 0, scale: 2, start: 50, to: 100 }), 2.5, 7.5);
near(moveAxisRange(range, { current: 70, from: 0, scale: 1, start: 50, to: 100 }), -2, 8);
// Screen y grows downwards.
near(moveAxisRange(range, { current: 70, from: 100, scale: 1, start: 50, to: 0 }), 2, 12);
assert.deepEqual(moveAxisRange(range, { current: 1, from: 5, scale: 1, start: 1, to: 5 }), range);

console.log('gesture resolver tests passed');
