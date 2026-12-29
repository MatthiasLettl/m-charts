import assert from 'node:assert/strict';

import { createLineClientDataView, createLineViewSource } from '../../packages/m-charts/src/m-line/core/clientView.ts';
import { evaluateXyLineView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';
import { LineScene } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import type { LineColumns } from '../../packages/m-charts/src/m-line/core/types.ts';
import { createRowStyles } from '../../packages/m-charts/src/xy-plot/core/rowStyles.ts';
import { getStylePainting } from '../../packages/m-charts/src/xy-plot/core/styleColumns.ts';

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

const count = 160_000;
const seriesCount = 5;
const ids = Array.from({ length: count }, (_, row) => String(row));
const x = Float64Array.from({ length: count }, (_, row) => Math.floor(row / 3));
const a = Float32Array.from({ length: count }, (_, row) => row % 1_013 === 0 ? Number.NaN : Math.sin(row / 9_000) * 40 + random() * 20);
const z = Float32Array.from({ length: count }, (_, row) => row % 733 === 0 ? Number.NaN : random() * 100 - 10);
const series = Uint8Array.from({ length: count }, () => Math.floor(random() * seriesCount));
const kinds = Array.from({ length: count }, (_, row) => ['red', 'green', 'blue'][Math.floor(row / 40_000) % 3]!);

const spec = resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ dash: 'dashed', yKey: 'a' }] }], xLabel: 'X' });
const view = { x: { max: count / 3, min: 0 }, yByPlot: { p: { max: 70, min: -50 } } };
const viewports = [view, { ...view, x: { max: 21_000, min: 20_500 } }];

/** The points of every draw call. */
function draw(columns: LineColumns, selectedSourceIndices?: Uint32Array) {
  const scene = new LineScene({ columns, selectedSourceIndices, spec, viewport: view, visualizationMode: 'area' });
  scene.resize(900, 300, 1_800);
  // A larger range of widths looks the same, but takes other steps to find what is hidden.
  Object.assign(scene, { widthRange: [1, 40] });
  return viewports.map((viewport) => {
    scene.update({ viewport });
    return scene.getFrame().draws.map(({ count: length, first, kind, points }) => ({ kind, words: points.words.slice(first * 5, (first + length) * 5) }));
  });
}

const channel = (field: string, domain: [number, number], range: [number, number] | [string, string], clamp?: boolean) =>
  ({ clamp, domain, field, op: 'continuous' as const, range });
const styles = [
  { channels: { color: channel('z', [0, 80], ['#0044ff', '#ff440080']) }, id: 'color' },
  { channels: { opacity: channel('z', [0, 90], [0.1, 1]), size: channel('z', [0, 90], [0, 9]) }, id: 'numbers' },
  { channels: { size: channel('z', [0, 10], [1, 2], false) }, id: 'open', when: { field: 'z', max: 50, min: 20, op: 'between' as const } },
  { channels: { color: { field: 'kind', op: 'categorical' as const, values: { blue: '#0000ff', red: '#ff0000' } } }, id: 'kind', when: { field: 'z', max: 100, min: 60, op: 'between' as const } },
];

// The rows that a chart draws have the looks that writing all of them gives.
for (const own of [{}, { color: Uint32Array.from({ length: count }, (_, row) => row % 7 === 0 ? 0 : 0x20c0_40ff + row * 256 >>> 0), width: z }] as Partial<LineColumns>[]) {
  for (const withSeries of [false, true]) {
    for (const rules of [styles.slice(0, 1), styles.slice(1, 2), styles.slice(1, 3), styles]) {
      const columns = { ids, x, y: { a }, ...(withSeries && { series }), ...own } as LineColumns;
      const binding = {
        view: createLineClientDataView({
          columns, fields: { kind: { kind: 'categorical', values: kinds }, z: { kind: 'numeric', values: z } },
          state: { filters: [{ id: 'f', predicate: { field: 'z', max: 95, min: 0, op: 'between' } }], styles: rules },
        }),
      };
      const evaluate = () => evaluateXyLineView(binding, createLineViewSource(columns)).interactionColumns as LineColumns;
      const styled = evaluate();
      assert.ok((['color', 'opacity', 'width'] as const).some((key) => getStylePainting(styled, key) !== undefined));
      const { activeMask, color, colorFormat, opacity, width } = evaluate();
      const written = { ...columns, activeMask, color, colorFormat, opacity, width } as LineColumns;
      const selected = Uint32Array.from({ length: 3_000 }, (_, index) => 60_000 + index * 2);
      assert.deepEqual(draw(evaluate()), draw(written));
      assert.deepEqual(draw(evaluate(), selected), draw(written, selected));
      // The range of the widths can be larger, but never smaller.
      const range = createRowStyles(evaluate(), 'width')?.getPositiveRange();
      if (range !== undefined) for (const value of width!) if (value > 0 && !(value >= range[0] && value <= range[1])) assert.fail(`${value} is not in ${range.join(' to ')}`);
    }
  }
}

console.log('line row style tests passed');
