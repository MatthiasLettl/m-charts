import assert from 'node:assert/strict';
import test from 'node:test';

import { WorkSpeed } from '../../packages/m-charts/src/m-scatter-webgpu/core/workSpeed.js';

const ROWS = { row: 1_000_000 };

test('a GPU speed learns the same from two parts that end at once as from one with the work of both', () => {
  const [apart, together] = [new WorkSpeed(), new WorkSpeed()];
  apart.learn(40, ROWS);
  // The page was busy when both ended.
  apart.learn(0, ROWS);
  together.learn(40, { row: 2 * ROWS.row });
  assert.ok(Math.abs(apart.getMs(ROWS) - together.getMs(ROWS)) < 1e-9);
  assert.ok(apart.getMs(ROWS) > new WorkSpeed().getMs(ROWS));
});

test('a GPU speed gets faster when all parts take almost no time', () => {
  const speed = new WorkSpeed();
  for (let part = 0; part < 20; part += 1) speed.learn(0.5, ROWS);
  assert.ok(speed.getMs(ROWS) < 1);
});

test('a GPU speed learns from small parts together', () => {
  const speed = new WorkSpeed();
  const part = { row: 100_000 };
  for (let index = 0; index < 9; index += 1) speed.learn(5, part);
  assert.equal(speed.getMs(ROWS), new WorkSpeed().getMs(ROWS));
  for (let index = 0; index < 100; index += 1) speed.learn(5, part);
  assert.ok(speed.getMs(ROWS) > 45);
});

test('a GPU speed of a plot starts with the usual one and learns on its own', () => {
  const usual = new WorkSpeed();
  usual.learn(10, ROWS);
  const plot = new WorkSpeed(usual);
  assert.equal(plot.getMs(ROWS), usual.getMs(ROWS));
  for (let part = 0; part < 10; part += 1) plot.learn(50, ROWS);
  assert.ok(plot.getMs(ROWS) > 5 * usual.getMs(ROWS));
  assert.ok(plot.getMaxRows(5) < usual.getMaxRows(5));
});
