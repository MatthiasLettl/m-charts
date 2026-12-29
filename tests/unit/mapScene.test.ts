import assert from 'node:assert/strict';

import { createRowMask, rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.ts';
import { STROKE_WORDS, WIDTH_STEPS_PER_PX, type MapRowValues } from '../../packages/m-charts/src/m-map/core/buffers.ts';
import { MapCamera, type MapCameraState } from '../../packages/m-charts/src/m-map/core/camera.ts';
import { describeMapRow, lookupMapRow } from '../../packages/m-charts/src/m-map/core/lookup.ts';
import { latToRowUnits, lonToUnits, unitsToLat, unitsToLon } from '../../packages/m-charts/src/m-map/core/mercator.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import { findOutOfRangeRows } from '../../packages/m-charts/src/m-map/core/outOfRange.ts';
import { PathDetail } from '../../packages/m-charts/src/m-map/core/pathDetail.ts';
import { PathLevels, STROKE_START } from '../../packages/m-charts/src/m-map/core/pathLevels.ts';
import { PathTable } from '../../packages/m-charts/src/m-map/core/pathTable.ts';
import { PointOrder } from '../../packages/m-charts/src/m-map/core/pointOrder.ts';
import type { RowFlags } from '../../packages/m-charts/src/m-map/core/rowFlags.ts';
import { MapScene, type MapPointPart, type MapStrokePart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { selectMapRows, selectMapRowsAsync } from '../../packages/m-charts/src/m-map/core/selection.ts';
import { countSeries, resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { calculateMapDomain } from '../../packages/m-charts/src/m-map/core/viewport.ts';
import type { MapColumns, MapPlotSpec } from '../../packages/m-charts/src/m-map/core/types.ts';
import { boundColumns } from '../../packages/m-charts/src/xy-plot/core/columnCache.ts';
import { isPointInPolygon } from '../../packages/m-charts/src/xy-plot/core/selection.ts';
import type { XyColumns } from '../../packages/m-charts/src/xy-plot/core/types.ts';

const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not close to ${expected}`);

let state = 11;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;

const getFlag = (flags: RowFlags, position: number) => flags.readBlock(Math.floor(position / 64))[position >>> 5 & 1]! >>> (position & 31) & 1;

// Enough rows for an order by position.
const count = 120_000;
const longitude = Float64Array.from({ length: count }, (_, row) => row % 101 === 0 ? Number.NaN : 11.5 + (random() - 0.5));
const latitude = Float64Array.from({ length: count }, () => 48.1 + (random() - 0.5) * 0.5);
const mask = Uint32Array.from({ length: Math.ceil(count / 32) }, () => Math.floor(random() * 0xffff_ffff));
const columns: MapColumns = {
  ids: Array.from({ length: count }, (_, row) => `row-${row}`),
  x: longitude,
  y: {
    endLat: latitude.map((value) => value + 0.002), endLon: longitude.map((value) => value + 0.004),
    heading: Float32Array.from({ length: count }, () => random() * 360), lat: latitude,
  },
};
const isActive = (row: number, bits?: Uint32Array) => bits === undefined || (bits[row >>> 5]! >>> (row & 31) & 1) === 1;
const createScene = (spec: MapPlotSpec, camera: MapCameraState, data = columns) => {
  const scene = new MapScene({ columns: data, spec: resolveMapSpec(spec) }, camera);
  scene.resize(800, 600, 2);
  // The number of strokes must not depend on the speed of this computer.
  const getStrokeRoom = Reflect.get(scene, 'getStrokeRoom') as (state: object, visible: unknown) => unknown;
  Reflect.set(scene, 'getStrokeRoom', (state: object, visible: unknown) => {
    Reflect.set(scene, 'strokePointMs', 1.5e-5);
    return getStrokeRoom.call(scene, { ...state, looks: { pointMs: 0 } }, visible);
  });
  return scene;
};
const cameras: Record<string, MapCameraState> = {
  flat: { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 12 } },
  globe: { projection: 'globe', viewport: { center: { x: 11.5, y: 48.1 }, zoom: 9.5 } },
  tilted: { viewport: { bearing: 40, center: { x: 11.5, y: 48.1 }, pitch: 50, zoom: 12 } },
};
const points: MapPlotSpec = { layers: [{ type: 'point', yKey: 'lat' }] };
const lasso = [{ x: 200, y: 150 }, { x: 600, y: 200 }, { x: 400, y: 330 }, { x: 560, y: 500 }, { x: 180, y: 420 }];

const isInside = (x: number, y: number, outline = lasso) => outline.reduce((inside, point, index) => {
  const last = outline[(index + outline.length - 1) % outline.length]!;
  return (point.y > y) !== (last.y > y) && x < (last.x - point.x) * (y - point.y) / (last.y - point.y) + point.x ? !inside : inside;
}, false);

for (const [name, camera] of Object.entries(cameras)) {
  // Selections and hovers find the same rows as looking at every single one.
  const scene = createScene(points, camera);
  const screen = Array.from({ length: count }, (_, row) => scene.camera.projectPosition({ x: longitude[row]!, y: latitude[row]! }));
  const expected = screen.flatMap(({ visible, x, y }, row) => visible && isInside(x, y) ? [row] : []);
  assert.ok(expected.length > 100, `${name} has rows in the lasso`);
  const shape = { kind: 'screen', points: lasso } as const;
  assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, columns, shape))], expected, `${name} selection`);
  assert.deepEqual([...rowMaskToIndices((await selectMapRowsAsync(scene, columns, shape, () => true))!)], expected);
  for (let round = 0; round < 20; round += 1) {
    const x = random() * 800;
    const y = random() * 600;
    const distances = screen.map((point) => Math.hypot(point.x - x, point.y - y));
    const nearest = distances.reduce((best, distance, row) => distance < (distances[best] ?? Infinity) ? row : best, 1);
    const hover = lookupMapRow(scene, columns, { source: 'shift-hover', x, y });
    if (distances[nearest]! > 18 + 4) assert.equal(hover, null, `${name} finds nothing`);
    else assert.equal(hover?.sourcePointIndex, nearest, `${name} hover`);
  }

  // A stroke belongs to the row where it starts, and touching it is enough.
  const segments = createScene({ layers: [{ endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] }, camera);
  const touched = rowMaskToIndices(selectMapRows(segments, columns, shape));
  for (const row of touched) {
    const { x, y } = screen[row]!;
    const end = segments.camera.projectPosition({ x: columns.y.endLon![row]!, y: columns.y.endLat![row]! });
    const steps = Array.from({ length: 2001 }, (_, step) => step / 2000);
    assert.ok(steps.some((share) => isInside(x + (end.x - x) * share, y + (end.y - y) * share)), `${name} row ${row} touches`);
  }
  assert.ok(touched.length > expected.length, `${name} finds more strokes than starts`);
}

// Many points are tested at once, also on both sides of the antimeridian.
{
  const total = 200_003;
  const [x, lat] = [new Float64Array(total), new Float32Array(total)];
  const spread = (value: number) => value - Math.floor(value);
  for (let row = 0; row < total; row += 1) [x[row], lat[row]] = [spread(row * 0.6180339) * 360 - 180, spread(row * 0.7548776) * 120 - 60];
  const data = { ids: [], x, y: { lat } };
  const scene = createScene(points, { viewport: { center: { x: 180, y: 0 }, zoom: 1 } }, data);
  scene.finishOrders();
  const positions = encodePositions(x, lat);
  for (const [middle, reach] of [[10, 60], [170, 100], [-179, 30], [0, 190]] as const) {
    const outline = Array.from({ length: 180 }, (_, corner) => {
      const angle = corner / 90 * Math.PI;
      const radius = 1 + 0.4 * Math.sin(7 * angle);
      return { x: middle + reach * radius * Math.cos(angle), y: 40 * radius * Math.sin(angle) };
    });
    const longitudes = outline.map((point) => point.x);
    const [originX, originY] = [Math.floor(lonToUnits((Math.min(...longitudes) + Math.max(...longitudes)) / 2)), Math.floor(latToRowUnits(outline[0]!.y))];
    const corners = outline.map((point) => ({ x: Math.floor(lonToUnits(point.x)) - originX, y: Math.floor(latToRowUnits(point.y)) - originY }));
    const expected = Array.from({ length: total }, (_, row) => row).filter((row) => [-1, 0, 1].some((copy) =>
      isPointInPolygon({ x: ((positions.x[row]! - originX) | 0) + copy * 2 ** 32, y: positions.y[row]! - originY }, corners)));
    assert.ok(expected.length > 5_000);
    const selected = createRowMask(Uint32Array.from(expected), total);
    assert.deepEqual(selectMapRows(scene, data, { kind: 'ground', points: outline }), selected);
    // Highlights only look for rows where the shape was, unless there are others.
    const { order } = scene.getLayers()[0]!;
    for (const rows of [selected.map((word, index) => (index % 3 === 0 ? 0 : word)), selected.map((word, index) => (index === 7 ? 0xffff_ffff : word))]) {
      const { flags } = order.getDrawn([null], 0, 0, Infinity, { isAtRest: true, mask: rows });
      const wrong = order.order.findIndex((row, position) => getFlag(flags!, position) !== (rows[row >>> 5]! >>> (row & 31) & 1));
      assert.equal(wrong, -1);
    }
  }
}

// Filters hide rows, but a selection still finds the hidden ones for a linked view.
{
  const scene = createScene(points, cameras.flat!, { ...columns, activeMask: mask });
  const all = createScene(points, cameras.flat!);
  const shape = { kind: 'screen', points: lasso } as const;
  assert.deepEqual(selectMapRows(scene, columns, shape), selectMapRows(all, columns, shape));
  for (let round = 0; round < 20; round += 1) {
    const hover = lookupMapRow(scene, columns, { source: 'shift-hover', x: random() * 800, y: random() * 600 });
    if (hover !== null) assert.ok(isActive(hover.sourcePointIndex, mask));
  }
  assert.equal(describeMapRow(scene, columns, 101), null);
}

// Every beginning of the drawing order is an even sample.
{
  const scene = createScene(points, { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 9 } });
  const { order } = scene.getLayers()[0]!;
  assert.equal(new Set(order.order.subarray(0, order.length)).size, order.length);
  const countRows = (runs: readonly number[]) => runs.reduce((sum, value, index) => index % 2 === 1 ? sum + value : sum, 0);
  const { runs: [runs], weight } = order.getDrawn([null], 0, 0, count / 4);
  assert.equal(weight, 4);
  assert.equal(runs!.at(-2), 0);
  assert.ok(Math.abs(countRows(runs!) - order.length / 4) <= 1);
  const small = order.getDrawn([{ maxX: 1000, maxY: 1000, minX: -1000, minY: -1000 }], scene.camera.originX, scene.camera.originY, count);
  assert.ok(countRows(small.runs[0]!) < 4000);
  // A small table draws later rows above earlier ones.
  const few = createScene(points, cameras.flat!, { ids: [], x: longitude.subarray(0, 500), y: { lat: latitude.subarray(0, 500) } }).getLayers()[0]!.order;
  assert.ok(few.order.subarray(0, few.length).every((row, index, rows) => index === 0 || rows[index - 1]! < row));
}

const readPoints = (part: MapStrokePart) => Array.from({ length: part.count }, (_, index) => {
  const words = part.points.data;
  return { style: words[index * 6 + 3]!, width: (words[index * 6 + 3]! & 0x1fff) / WIDTH_STEPS_PER_PX, x: words[index * 6]!, y: words[index * 6 + 1]! };
});

// Paths: one per series, with gaps, dots and without points closer than a pixel.
{
  const data: MapColumns = {
    ids: [], series: Uint8Array.of(0, 1, 0, 1, 0, 0, 0, 2),
    x: Float64Array.of(11.4, 11.45, 11.5, 11.55, Number.NaN, 11.52, 11.6, 11.48),
    y: { lat: Float64Array.of(48.1, 48.1, 48.12, 48.12, 48, 48.13, 48.1, 48.09) },
  };
  const spec: MapPlotSpec = { layers: [{ type: 'line', width: 3, yKey: 'lat' }] };
  const [part] = createScene(spec, cameras.flat!, data).getFrame(false).parts as readonly MapStrokePart[];
  assert.deepEqual(readPoints(part!).map(({ style, width }) => width === 0 ? 'end' : style >>> 16), [0, 'end', 0, 'end', 1, 'end', 2, 'end']);
  const [connected] = createScene({ layers: [{ ...spec.layers[0]!, connectGaps: true }] as MapPlotSpec['layers'] }, cameras.flat!, data)
    .getFrame(false).parts as readonly MapStrokePart[];
  assert.deepEqual(readPoints(connected!).map(({ width }) => width), [3, 3, 3, 0, 3, 0, 3, 0]);

  const track: MapColumns = {
    ids: [], x: Float64Array.from({ length: 50_000 }, (_, row) => 11.4 + row * 4e-6), y: { lat: new Float64Array(50_000).fill(48.1) },
  };
  const far = createScene(spec, { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 11 } }, track).getFrame(false).parts[0] as MapStrokePart;
  assert.ok(far.count > 200 && far.count < 5000, `${far.count} points for a track of a few hundred pixels`);
  const close = createScene(spec, { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 18 } }, track).getFrame(false).parts[0] as MapStrokePart;
  assert.ok(close.count > 1000 && close.count < 10_000, `${close.count} points around the view`);
}

// New rows of a stream draw like the same rows from the start.
{
  const styled: MapColumns = { ...columns, size: Float32Array.from({ length: count }, (_, row) => row % 9) };
  const slice = (end: number): MapColumns => ({
    ids: columns.ids.slice(0, end), size: styled.size!.subarray(0, end), x: longitude.subarray(0, end), y: { lat: latitude.subarray(0, end) },
  });
  const scene = createScene(points, cameras.flat!, slice(1000));
  scene.getFrame(false);
  scene.append(slice(2500));
  scene.getFrame(true);
  scene.append(slice(count));
  const readValues = (values: MapRowValues) => {
    const words = new Uint32Array(values.length * values.size);
    values.write(0, values.length, words);
    return words;
  };
  const read = ({ looks, positions }: MapPointPart) => {
    const [places, styles] = [readValues(positions), readValues(looks as MapRowValues)];
    return Array.from({ length: positions.length }, (_, index) =>
      [places[index * 2], places[index * 2 + 1], styles[index * 2], styles[index * 2 + 1]].join()).sort();
  };
  const all = createScene(points, cameras.flat!, slice(count));
  assert.deepEqual(read(scene.getFrame(false).parts[0] as MapPointPart), read(all.getFrame(false).parts[0] as MapPointPart));

  // Every batch makes all paths longer.
  const paths: MapPlotSpec = { layers: [{ type: 'line', yKey: 'lat' }] };
  const track = (end: number): MapColumns => ({
    ids: [], series: Uint8Array.from({ length: end }, (_, row) => row % 3), x: Float64Array.from({ length: end }, (_, row) => 11.4 + row * 1e-3),
    y: { lat: Float64Array.from({ length: end }, (_, row) => 48.1 + row % 3 * 0.01) },
  });
  const grown = createScene(paths, cameras.flat!, track(30));
  grown.getFrame(false);
  grown.append(track(60));
  const readPath = (from: MapScene) => readPoints(from.getFrame(false).parts[0] as MapStrokePart);
  assert.deepEqual(readPath(grown), readPath(createScene(paths, cameras.flat!, track(60))));

  // Directions and direct routes only look at the new rows, also while no row has an end yet or some have none.
  const strokes = (end: number): MapColumns => ({
    ids: [], x: longitude.subarray(0, end),
    y: {
      endLat: columns.y.endLat!.map((value, row) => (row > 40_000 && row % 3 === 0 ? Number.NaN : value)).subarray(0, end),
      endLon: columns.y.endLon!.subarray(0, end), heading: columns.y.heading!.subarray(0, end), lat: latitude.subarray(0, end),
    },
  });
  for (const layer of [
    { angleKey: 'heading', length: 900, type: 'ray', yKey: 'lat' }, { endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' },
  ] as const) {
    const readStrokes = (from: MapScene) => {
      const found = (from.getFrame(false).parts as readonly MapStrokePart[]).flatMap(({ count: total, points: { data } }) =>
        Array.from({ length: total / 2 }, (_, index) => data.slice(index * 12, index * 12 + 12).join()));
      assert.ok(found.length > 1000);
      return found.sort();
    };
    // Every row is in view, since the rows around a view depend on their order.
    const far: MapCameraState = { viewport: { center: { x: 11.5, y: 48.1 }, zoom: 9 } };
    const live = createScene({ layers: [layer] }, far, strokes(30_000));
    for (const end of [30_010, 60_000, 60_001, 100_000, count]) {
      live.getFrame(false);
      live.append(strokes(end));
    }
    const fresh = createScene({ layers: [layer] }, far, strokes(count));
    const [actual, expected] = [readStrokes(live), readStrokes(fresh)];
    assert.equal(actual.length, expected.length);
    // To compare the arrays would describe every difference.
    assert.ok(actual.every((stroke, index) => stroke === expected[index]));
    const hover = { source: 'shift-hover', x: 400, y: 300 } as const;
    assert.equal(lookupMapRow(live, strokes(count), hover)?.sourcePointIndex, lookupMapRow(fresh, strokes(count), hover)?.sourcePointIndex);
  }
}

// Long routes on a globe have many points. A frame has a sample of them, and the steps of an image have all.
{
  const total = 400_000;
  const data: MapColumns = {
    ids: [], x: new Float64Array(total).fill(-60),
    y: { endLat: new Float64Array(total), endLon: new Float64Array(total).fill(60), lat: Float64Array.from({ length: total }, (_, row) => row / total) },
  };
  const camera: MapCameraState = { projection: 'globe', viewport: { center: { x: 0, y: 0 }, zoom: 3 } };
  const scene = createScene({ layers: [{ endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] }, camera, data);
  scene.finishOrders();
  const { all, count: used, weight } = scene.getFrame(false).parts[0] as MapStrokePart;
  assert.ok(used > 10_000 && used <= 1_000_000 && weight > 1, `${used} ${weight}`);
  const starts = new Set<number>();
  let [largest, strokes] = [0, 0];
  for (const { count: size, points: { data } } of all!(() => 200_000)) {
    largest = Math.max(largest, size);
    for (let index = 0; index < size; index += 1) {
      if (index > 0 && data[index * 6 - 3] !== 0) continue;
      starts.add(data[index * 6 + 1]!);
      strokes += 1;
    }
  }
  assert.ok(largest > 200_000 && largest < 201_000, `${largest}`);
  assert.deepEqual([strokes, starts.size], [total, total]);
  // Also the outlines of selected ones.
  scene.update({ selectedRows: Uint32Array.from({ length: 240_000 }, (_, row) => row) });
  const sizes = scene.getFrame(false).parts.map((part) => (part as MapStrokePart).count);
  assert.ok(sizes.length === 3 && sizes.slice(1).every((size) => size > 1_000_000 && size <= 4_000_000), sizes.join());
}

// The image with all strokes has the colors that the frame before it has.
{
  const total = 1_200_000;
  const series = Uint16Array.from({ length: total }, (_, row) => row % 40);
  const data = {
    ids: [], series, x: Float64Array.from({ length: total }, (_, row) => (row % 40) * 4 - 80 + Math.sin(row / 900)),
    y: { lat: Float64Array.from({ length: total }, (_, row) => row / total * 120 - 60) },
  };
  const paint = (color: number): MapColumns => {
    const columns: MapColumns = { ...data, color: new Uint32Array(total).fill(color), colorFormat: 'rgba32' };
    boundColumns.add(columns as unknown as XyColumns);
    return columns;
  };
  for (const layer of [{ type: 'line', yKey: 'lat' }, { endXKey: 'lat', endYKey: 'lat', type: 'segment', yKey: 'lat' }] as const) {
    const scene = createScene({ layers: [layer] }, { viewport: { center: { x: 0, y: 0 }, zoom: 4 } }, paint(0x1122_33ff));
    scene.useSoftware();
    scene.finishOrders();
    scene.getFrame(false);
    scene.update({ columns: paint(0x4455_66ff) });
    const [{ all, count: size, points: { data: words } }] = scene.getFrame(false).parts as readonly [MapStrokePart];
    assert.ok(size > 0 && size < 100_000, `${size}`);
    assert.equal(words[2]! & 0xff_ffff, 0x66_5544);
    let steps = 0;
    for (const { points } of all!(() => 50_000)) {
      steps += 1;
      for (let at = 2; at < points.length; at += 6) if ((points.data[at]! & 0xff_ffff) !== 0x66_5544) assert.fail(`${layer.type} ${at}`);
    }
    assert.ok(steps > 3);
  }
}

// Paths that no scale makes short enough only lose hidden ways, wherever they are in the table.
{
  const total = 8_500_000;
  const data: MapColumns = {
    ids: [], x: Float64Array.from({ length: total }, (_, row) => (row < 8_300_000 ? row % 2 * 2 - 1 : 20 + row % 2)),
    y: { lat: new Float64Array(total).fill(0.5) },
  };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 0, y: 0 }, zoom: 9 } }, data);
  scene.setCamera({ viewport: { center: { x: 10, y: 0 }, zoom: 5 } });
  scene.finishOrders();
  const part = scene.getFrame(false).parts[0] as MapStrokePart;
  const places = new Set(Array.from({ length: part.count }, (_, index) => Math.round(unitsToLon(part.points.data[index * 6]!))));
  assert.ok(part.count < 1000, `${part.count}`);
  assert.deepEqual([...places].sort((left, right) => left - right), [-1, 1, 20, 21]);
}

// A selection keeps the view that it started with. A rectangle around a globe has no outline on the ground.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(10, 170), y: { lat: Float64Array.of(20, 0) } };
  const scene = createScene(points, { projection: 'globe', viewport: { center: { x: 0, y: 0 }, zoom: 0 } }, data);
  const { camera } = scene;
  const shape = { kind: 'screen', points: [{ x: 1, y: 1 }, { x: 799, y: 1 }, { x: 799, y: 599 }, { x: 1, y: 599 }] } as const;
  scene.setCamera({ projection: 'globe', viewport: { center: { x: 180, y: 0 }, zoom: 0 } });
  assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, data, shape, camera))], [0]);
  assert.deepEqual([...rowMaskToIndices((await selectMapRowsAsync(scene, data, shape, () => true, camera))!)], [0]);
  assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, data, shape))], [1]);
}


// A sample does not follow patterns of the table: a filter of every second row, and a path that goes back and forth.
{
  const total = 7_000_000;
  const places = { x: new Float64Array(total), y: { lat: new Float64Array(total) } };
  for (let row = 0; row < total; row += 1) {
    const place = row >>> 1;
    places.x[row] = place % 2000 / 10 - 100;
    places.y.lat[row] = Math.floor(place / 2000) / 20 - 45;
  }
  const activeMask = new Uint32Array(Math.ceil(total / 32)).fill(0xaaaa_aaaa);
  const scene = createScene(points, { viewport: { center: { x: 0, y: 0 }, zoom: 0 } }, { ...places, activeMask, ids: [] });
  // The first image is a sample of the table, until there is one of all rows. The order follows in small steps.
  const draft = scene.getFrame(false).parts[0] as MapPointPart;
  assert.ok(draft.flags === null && draft.weight === 4 && draft.runs[1] === total / 8, `${draft.runs}`);
  assert.ok(!scene.isCoarse && draft.allRuns !== null && draft.source!.table!.mask === activeMask);
  while (!scene.prepareOrders(5));
  // The copies of the world next to this one only show a part of the rows.
  const { allRuns, flags, runs, weight } = (scene.getFrame(false).parts as readonly MapPointPart[]).find(({ copy }) => copy === 0)!;
  assert.ok(!scene.isCoarse);
  const countVisible = (positions: readonly number[]) => {
    let visible = 0;
    for (let index = 0; index < positions.length; index += 2) {
      for (let at = positions[index]!; at < positions[index]! + positions[index + 1]!; at += 1) visible += getFlag(flags!, at);
    }
    return visible;
  };
  const visible = countVisible(runs);
  assert.ok(weight === 4 && Math.abs(visible * weight / (total / 2) - 1) < 0.05, `${visible} ${weight}`);
  // An image of all rows takes its place.
  assert.equal(countVisible(allRuns!), total / 2);
}
// Millions of strokes on top of each other: the ones that others hide are missing, also in the outlines of selected rows.
for (const pitch of [0, 80]) {
  const total = 5_000_000;
  const data: MapColumns = {
    ids: [], x: Float64Array.from({ length: total }, (_, row) => ((row + 1) % 4 < 2 ? -1 : 1)),
    y: { lat: Float64Array.from({ length: total }, (_, row) => (row % 4 < 2 ? -1 : 1)) },
  };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 0, y: 0 }, pitch, zoom: 4 } }, data);
  scene.update({ selectedRows: Uint32Array.from({ length: total }, (_, row) => row) });
  scene.finishOrders();
  const { parts } = scene.getFrame(false);
  assert.ok(!scene.isCoarse && parts.length % 3 === 0);
  // The renderer repeats the same parts for other copies of the world.
  for (const { count, points: { data: words } } of parts.slice(0, 2).concat(parts.slice(-1)) as readonly MapStrokePart[]) {
    const ways = new Map<string, number>();
    for (let at = 6; at < count * 6; at += 6) {
      if ((words[at - 3]! & 0x1fff) === 0) continue;
      const way = [words[at - 6], words[at - 5], words[at], words[at + 1]].join();
      ways.set(way, (ways.get(way) ?? 0) + 1);
    }
    // The four sides of a square, each of them more than once.
    assert.equal(ways.size, 4);
    assert.ok([...ways.values()].every((times) => times > 1 && times < 100), `${pitch} ${[...ways.values()].join()}`);
  }
}

// A gesture has fewer strokes, chosen for the size of a pixel at its start. The view after it is the same as one without a gesture.
for (const rowCount of [600_000, 1_500_000]) {
  const x = Float64Array.from({ length: rowCount }, (_, row) => row / rowCount * 100);
  const y = Float64Array.from(x, (value) => 50 + 25 * Math.sin(value / 9) + random() * 15);
  const table: MapColumns = { ids: [], x, y: { y } };
  const at = (zoom: number, longitude = 50): MapCameraState => ({ viewport: { center: { x: longitude, y: 50 }, zoom } });
  const spec: MapPlotSpec = { layers: [{ type: 'line', yKey: 'y' }] };
  const rest = (scene: MapScene) => {
    scene.getFrame(false);
    scene.finishOrders();
    const parts = scene.getFrame(false).parts as readonly MapStrokePart[];
    assert.ok(!scene.isCoarse);
    const read = ({ count: length, points: { data } }: MapStrokePart) => (data as Uint32Array).slice(0, length * STROKE_WORDS);
    // The strokes in front stay until the image with all of them is ready.
    return parts.flatMap((part) => (part.all === null ? [read(part)] : Array.from(part.all(() => Infinity), read)));
  };
  const create = (zoom: number, longitude?: number) => {
    const scene = createScene(spec, at(zoom, longitude), table);
    scene.resize(800, 400, 1);
    return scene;
  };
  for (const [from, zoom, longitude] of [[0.8, 1.2, 50], [1.7, 1.3, 50], [1.3, 1.3, 45]] as const) {
    const scene = create(from);
    // A computer that has time for everything within a frame.
    const { now } = performance;
    performance.now = () => 0;
    for (let frame = 0; frame < 20; frame += 1) {
      scene.setCamera(at(from + (zoom - from) * frame / 19, longitude));
      scene.getFrame(true);
    }
    performance.now = now;
    const [own, expected] = [rest(scene), rest(create(zoom, longitude))];
    assert.ok(own.length === expected.length && own.every((words, part) => Buffer.from(words.buffer).equals(Buffer.from(expected[part]!.buffer))), `${rowCount} rows at zoom ${zoom}`);
  }
}

// Long ways follow a globe. Both ends of these are on its back.
{
  const total = 1_200_000;
  const data: MapColumns = { ids: [], x: Float64Array.from({ length: total }, (_, row) => (row % 2 === 0 ? -80 : 80)), y: { lat: new Float64Array(total) } };
  const scene = createScene(
    { layers: [{ type: 'line', yKey: 'lat' }] }, { projection: 'globe', viewport: { center: { x: 0, y: 0 }, zoom: 1.5 } }, data,
  );
  scene.finishOrders();
  const { count, points: { data: words } } = scene.getFrame(false).parts[0] as MapStrokePart;
  let middle = 0;
  for (let index = 0; index < count; index += 1) middle += Number(Math.abs(unitsToLon(words[index * 6]!)) < 40);
  assert.ok(count < 10_000 && middle > count / 4, `${count} ${middle}`);
}

// Paths in any order of the table: a small view has room for all of its ways.
{
  const total = 9_000_000;
  const x = new Float64Array(total).fill(NaN);
  const lat = new Float64Array(total);
  let expected = 0;
  for (let row = 0; row < total; row += 3) {
    x[row] = row * 0.618_033_988_7 % 340 - 170;
    x[row + 1] = x[row]! + 0.01;
    lat.fill(row * 0.414_213_562_4 % 120 - 60, row, row + 3);
    expected += Number(Math.abs(x[row]!) < 4 && Math.abs(lat[row]!) < 4);
  }
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 0, y: 0 }, zoom: 6 } }, { ids: [], x, y: { lat } });
  scene.finishOrders();
  const { count, points: { data: words } } = scene.getFrame(false).parts[0] as MapStrokePart;
  let ways = 0;
  for (let index = 0; index < count; index += 1) {
    ways += Number((words[index * 6 + 3]! & 0x1fff) !== 0 && Math.abs(unitsToLon(words[index * 6]!)) < 4 && Math.abs(unitsToLat(words[index * 6 + 1]!)) < 4);
  }
  assert.ok(Math.abs(ways - expected) <= 2 && count < expected * 8, `${ways} ${expected} ${count}`);
}

// A row that a filter leaves alone is a dot, and has an outline like one.
{
  const data: MapColumns = { activeMask: Uint32Array.of(0b101), ids: [], x: Float64Array.of(1, 2, 3), y: { lat: Float64Array.of(0, 0, 0) } };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 2, y: 0 }, zoom: 5 } }, data);
  scene.update({ hoverSourceIndex: 0, selectedRows: Uint32Array.of(2) });
  assert.equal(scene.getFrame(false).parts.length, 5);
}

// Many short paths stay strokes.
{
  const paths = 600_000;
  const x = new Float64Array(paths * 3).fill(NaN);
  const lat = new Float64Array(paths * 3);
  for (let path = 0; path < paths; path += 1) {
    x[path * 3] = path % 1000 / 1000 * 340 - 175;
    x[path * 3 + 1] = x[path * 3]! + 5;
    lat.fill(Math.floor(path / 1000) / 5 - 60, path * 3, path * 3 + 3);
  }
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 0, y: 0 }, zoom: 0 } }, { ids: [], x, y: { lat } });
  scene.finishOrders();
  const { count, points: { data: words } } = scene.getFrame(false).parts[0] as MapStrokePart;
  let ways = 0;
  for (let index = 1; index < count; index += 1) ways += Number((words[index * 6 - 3]! & 0x1fff) !== 0 && words[index * 6] !== words[index * 6 - 6]);
  assert.ok(ways > paths / 4 && ways >= count / 2, `${ways} of ${count}`);
}

// The outlines of a large selection follow a change to a globe.
{
  const total = 250_001;
  const data: MapColumns = {
    ids: [], x: new Float64Array(total).fill(-60),
    y: { endLat: new Float64Array(total), endLon: new Float64Array(total).fill(60), lat: Float64Array.from({ length: total }, (_, row) => row / total) },
  };
  const view = { center: { x: 0, y: 0 }, zoom: 3 };
  const scene = createScene({ layers: [{ endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] }, { viewport: view }, data);
  scene.update({ selectedRows: Uint32Array.from({ length: total }, (_, row) => row) });
  const before = (scene.getFrame(false).parts[1] as MapStrokePart).count;
  scene.setCamera({ projection: 'globe', viewport: view });
  assert.ok((scene.getFrame(false).parts[1] as MapStrokePart).count > before * 4);
}

// The outline of a hovered route follows a change to a globe.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(-60), y: { endLat: Float64Array.of(30), endLon: Float64Array.of(60), lat: Float64Array.of(30) } };
  const view = { center: { x: 0, y: 30 }, zoom: 2 };
  const scene = createScene({ layers: [{ endXKey: 'endLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] }, { viewport: view }, data);
  scene.update({ hoverSourceIndex: 0 });
  const countPoints = () => new Set(scene.getFrame(false).parts.map((part) => (part as MapStrokePart).count));
  assert.deepEqual([...countPoints()], [2]);
  scene.setCamera({ projection: 'globe', viewport: view });
  assert.ok(countPoints().size === 1 && !countPoints().has(2));
}

// Hover finds points next to a pole, also behind the edge of the longitudes.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(179, -178, 40), y: { lat: Float64Array.of(89, 87, 89.8) } };
  const scene = createScene(points, { projection: 'globe', viewport: { center: { x: 0, y: 85 }, zoom: 1 } }, data);
  for (const row of [0, 1, 2]) {
    const { visible, x, y } = scene.camera.projectPosition({ x: data.x[row]!, y: data.y.lat![row]! });
    assert.equal(visible, true);
    assert.equal(lookupMapRow(scene, data, { source: 'shift-hover', x, y })?.sourcePointIndex, row);
  }
}

// A path straight up stays visible in a tilted view.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(11.5, 11.5), y: { height: Float64Array.of(0, 5000), lat: Float64Array.of(48.1, 48.1) } };
  const spec: MapPlotSpec = { layers: [{ altitudeKey: 'height', type: 'line', yKey: 'lat' }] };
  const { count: total, points: { data: words } } =
    createScene(spec, { viewport: { center: { x: 11.5, y: 48.1 }, pitch: 55, zoom: 11 } }, data).getFrame(false).parts[0] as MapStrokePart;
  assert.equal(total, 2);
  // The last word is the height.
  assert.notEqual(words[5], words[11]);
}

// Two dots in one square, and the second one is the start of a long way.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(8.5, Number.NaN, 8.5, 16.4), y: { lat: Float64Array.of(47.4, 47.4, 47.4, 48.2) } };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { viewport: { center: { x: 12, y: 48 }, zoom: 5 } }, data);
  assert.ok((scene.getFrame(false).parts[0] as MapStrokePart).maxWay > 7 / 360 * 2 ** 32);
}

// The first frame of a filtered table has all of its rows.
{
  const only = new Uint32Array(mask.length);
  only[3] = 1 << 6;
  const order = new PointOrder(encodePositions(longitude, latitude));
  order.setMask(only);
  const { runs: [runs], weight } = order.getDrawn([null], 0, 0, 1000);
  assert.equal(weight, 1);
  assert.ok(runs[0]! <= order.order.indexOf(102) && runs[0]! + runs[1]! > order.order.indexOf(102));
}

// The area of all rows contains the ones on its edge.
for (const type of ['point', 'line'] as const) {
  const data: MapColumns = { ids: [], x: Float64Array.of(8.54, 7.45, 9.19, -0.13), y: { lat: Float64Array.of(47.37, 46.95, 45.46, 51.51) } };
  const spec: MapPlotSpec = { layers: [{ type, yKey: 'lat' }] };
  const { x, y } = calculateMapDomain(data, spec)!;
  const corners = [{ x: x.min, y: y.max }, { x: x.max, y: y.max }, { x: x.max, y: y.min }, { x: x.min, y: y.min }];
  const scene = createScene(spec, cameras.flat!, data);
  assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, data, { kind: 'ground', points: corners }))], [0, 1, 2, 3]);
}

// Next to the horizon a pixel shows several copies of the world, and every one of them can be hovered.
{
  const total = 20_000;
  const data: MapColumns = {
    ids: [], x: Float64Array.from({ length: total }, () => 8 + (random() - 0.5) * 160), y: { lat: Float64Array.from({ length: total }, () => random() * 80) },
  };
  for (const bearing of [0, 230, 300]) {
    const scene = createScene(points, { viewport: { bearing, center: { x: 8, y: 47 }, pitch: 76, zoom: 8 } }, data);
    let seen = 0;
    for (let row = 0; row < total; row += 1) {
      const { visible, x, y } = scene.camera.projectPosition({ x: data.x[row]!, y: data.y.lat![row]! });
      if (!visible || x < 0 || x > 800 || y < 0 || y > 600) continue;
      seen += 1;
      assert.ok(lookupMapRow(scene, data, { source: 'shift-hover', x, y })!.distancePx < 0.01, `row ${row} at ${x}, ${y}`);
    }
    assert.ok(seen > 200, `${seen} rows in view`);
  }
}

// Marks above the camera or behind the horizon of the ground can be found.
{
  const data: MapColumns = {
    ids: [], x: Float64Array.of(8.6, 8.6, 8.62, 8.6), y: { height: Float64Array.of(12_000, 1000, 2500, 0), lat: Float64Array.of(48.5, 47.31, 47.2, 47.6) },
  };
  const view: MapCameraState = { viewport: { center: { x: 8.6, y: 47.3 }, pitch: 80, zoom: 11 } };
  for (const type of ['point', 'line'] as const) {
    const scene = createScene({ layers: [{ altitudeKey: 'height', type, yKey: 'lat' }] }, view, data);
    for (let row = 0; row < 4; row += 1) {
      const { visible, x, y } = scene.camera.projectPosition({ x: data.x[row]!, y: data.y.lat![row]! }, data.y.height![row]);
      assert.ok(visible && x > 0 && x < 800 && y > 0 && y < 600, `row ${row} at ${x}, ${y}`);
      const hover = lookupMapRow(scene, data, { source: 'shift-hover', x, y });
      near(hover!.canvasPoint.canvasX, x, 0.1);
      near(hover!.canvasPoint.canvasY, y, 0.1);
    }
    assert.equal(lookupMapRow(scene, data, { source: 'shift-hover', x: 100, y: 5 }), null);
  }
}

// On a globe the line of sight to high marks goes over the horizon.
{
  const total = 3000;
  const data: MapColumns = {
    ids: [], x: Float64Array.from({ length: total }, () => 8 + (random() - 0.5) * 6),
    y: { height: Float64Array.from({ length: total }, () => random() * 12_000), lat: Float64Array.from({ length: total }, () => 44 + random() * 8) },
  };
  const view: MapCameraState = { projection: 'globe', viewport: { bearing: 20, center: { x: 8, y: 47 }, pitch: 85, zoom: 9 } };
  const scene = createScene({ layers: [{ altitudeKey: 'height', type: 'point', yKey: 'lat' }] }, view, data);
  let seen = 0;
  for (let row = 0; row < total; row += 1) {
    const { visible, x, y } = scene.camera.projectPosition({ x: data.x[row]!, y: data.y.lat![row]! }, data.y.height![row]);
    if (!visible || x < 0 || x > 800 || y < 0 || y > 600) continue;
    seen += 1;
    assert.ok(lookupMapRow(scene, data, { source: 'shift-hover', x, y })!.distancePx < 0.01, `row ${row} at ${x}, ${y}`);
  }
  assert.ok(seen > 200, `${seen} rows in view`);
}

// Marks across the antimeridian belong together.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(179.9, -179.9), y: { lat: Float64Array.of(10, 10) } };
  const camera: MapCameraState = { viewport: { center: { x: 180, y: 10 }, zoom: 9 } };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, camera, data);
  assert.equal(lookupMapRow(scene, data, { source: 'shift-hover', x: 400, y: 303 })?.sourcePointIndex, 0);
  const shape = { kind: 'ground', points: [{ x: 179.95, y: 9 }, { x: 180.05, y: 9 }, { x: 180.05, y: 11 }, { x: 179.95, y: 11 }] } as const;
  assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, data, shape))], [0]);
}

function createPathTable(x: Uint32Array, y: Uint32Array, series?: Uint8Array, seriesCount = 1, altitude?: Float64Array): PathTable {
  const table = new PathTable({ altitude, points: new PointOrder({ count: x.length, valid: null, x, y }), series, seriesCount });
  table.finish();
  return table;
}

// A scale of the paths has the rows that a plain loop finds.
{
  const rowCount = 40_000;
  const paths = 37;
  const x = new Uint32Array(rowCount);
  const y = new Uint32Array(rowCount);
  const series = Uint8Array.from({ length: rowCount }, () => Math.floor(random() * paths));
  const places = Array.from({ length: paths }, () => ({ x: random() * 2 ** 32, y: 2 ** 31 }));
  for (let row = 0; row < rowCount; row += 1) {
    const place = places[series[row]!]!;
    x[row] = place.x += (random() - 0.4) * 2 ** 22;
    y[row] = place.y += (random() - 0.5) * 2 ** 22;
  }
  const hidden = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => ~(1 << Math.floor(random() * 32)));
  for (const mask of [undefined, hidden]) for (const connectGaps of [false, true]) {
    const table = createPathTable(x, y, series, paths);
    const levels = new PathLevels(table, mask, connectGaps);
    const sizes = levels.getSizes();
    for (const shift of [0, 20, 22, 24]) {
      const expected: number[] = [];
      for (let path = 0; path < paths; path += 1) {
        let last = -1;
        let isStart = true;
        let isDot = false;
        for (let row = 0; row < rowCount; row += 1) {
          if (series[row] !== path) continue;
          if (!isActive(row, mask)) {
            if (!connectGaps) isStart = true;
            continue;
          }
          const isSame = last >= 0 && shift > 0 && x[row]! >>> shift === x[last]! >>> shift && y[row]! >>> shift === y[last]! >>> shift;
          if (isSame && (!isStart || isDot)) {
            isStart = false;
            continue;
          }
          expected.push(isStart ? row + STROKE_START : row);
          isDot = isStart;
          isStart = false;
          last = row;
        }
      }
      const whole = new PathLevels(table, mask, connectGaps).get(shift);
      assert.deepEqual([...whole.rows], expected);
      // A coarser scale can come from a finer one.
      assert.deepEqual(levels.get(shift), whole);
      for (let index = 0; index < whole.count; index += 1) {
        const row = whole.rows[index]! % STROKE_START;
        assert.ok(whole.x[index] === x[row] && whole.y[index] === y[row]);
        const at = (index >>> 6) * 4;
        assert.ok(whole.blocks[at]! <= x[row]! && whole.blocks[at + 1]! >= x[row]! && whole.blocks[at + 2]! <= y[row]! && whole.blocks[at + 3]! >= y[row]!);
      }
      assert.ok(Math.abs(sizes[shift / 2]! / whole.count - 1) < 0.1, `${sizes[shift / 2]} instead of ${whole.count} rows`);
    }
  }
}

// A view up to the horizon has fine paths near the camera and coarser ones far away, without holes.
{
  const rowCount = 60_000;
  const random2 = () => random() - 0.5;
  const x = new Uint32Array(rowCount);
  const y = new Uint32Array(rowCount);
  let [px, py] = [2 ** 31, 2 ** 31];
  for (let row = 0; row < rowCount; row += 1) {
    x[row] = px += random2() * 2 ** 18 + 2 ** 13;
    y[row] = py += random2() * 2 ** 18 - 2 ** 13;
  }
  const table = createPathTable(x, y);
  const levels = [24, 22, 20, 18, 16, 0].map((shift) => new PathLevels(table, undefined, false).get(shift));
  const camera = new MapCamera({ viewport: { bearing: 45, center: { x: unitsToLon(x[0]!), y: unitsToLat(y[0]!) }, pitch: 80, zoom: 11 } }, 800, 600);
  const detail = new PathDetail(camera, 1);
  const drawn: number[] = [];
  const [coarsest] = levels as [PathLevel];
  // In pieces, a row at the end of one also starts the next one.
  for (let from = 0; from < coarsest.count; from += 10) {
    let isWay = false;
    detail.visit(levels, from, Math.min(coarsest.count, from + 10), (row, _x, _y, hasNext) => {
      drawn.push(row);
      isWay = hasNext;
    });
    assert.equal(isWay, false);
  }
  const rows = [...new Set(drawn)];
  assert.deepEqual(rows, [...rows].sort((left, right) => left - right));
  assert.deepEqual(rows.slice(0, 50), Array.from({ length: 50 }, (_, row) => row));
  // The last rows are in the same large square.
  assert.ok(rows.at(-1)! > rowCount * 0.9);
  assert.ok(rows.length < rowCount * 0.85, `${rows.length} rows`);
  // To the east, the west of the world is only in view on its next copy.
  const toEast = new PathDetail(new MapCamera({ viewport: { bearing: 70, center: { x: 8, y: 48 }, pitch: 75, zoom: 4 } }, 1074, 817), 1);
  const getSquare = (degrees: number) => toEast.getSquare(degrees / 360 * 2 ** 32, -(2 ** 28), 0);
  assert.ok(getSquare(10) > 0 && getSquare(-150) > getSquare(170));
  const toNorth = new PathDetail(new MapCamera({ viewport: { center: { x: 8, y: 48 }, pitch: 60, zoom: 8 } }, 400, 800), 1);
  assert.equal(toNorth.getSquare(-(2 ** 31), 0, 0), -1);
}

// A wide map shows several copies of the world, and a mark on each of them is as good as on the others.
{
  const x = Float64Array.of(-170, -120, 0, 120, 140, 170, 175);
  const wide = { viewport: { center: { x: 0, y: 0 }, zoom: 0 } };
  const base = { ids: [], x, y: { high: new Float32Array(7).fill(1000), lat: new Float64Array(7) } };
  for (const altitudeKey of [undefined, 'high']) {
    const layer = { ...(altitudeKey !== undefined && { altitudeKey }), type: 'point' as const, yKey: 'lat' };
    const scene = createScene({ layers: [layer] }, wide, base);
    const toX = (degrees: number) => 400 + degrees / 360 * 512;
    const select = (from: number, to: number) => [...rowMaskToIndices(selectMapRows(scene, base, {
      kind: 'screen', points: [{ x: toX(from), y: 250 }, { x: toX(to), y: 250 }, { x: toX(to), y: 350 }, { x: toX(from), y: 350 }],
    }))].map((row) => x[row]);
    assert.deepEqual(select(100, 200), [-170, 120, 140, 170, 175]);
    assert.deepEqual(select(130, 250), [-170, -120, 140, 170, 175]);
    assert.deepEqual(select(200, 250), [-120]);
    assert.deepEqual(select(-250, -181), [120, 140, 170, 175]);
    for (const degrees of [190, 175, -185]) {
      const hover = lookupMapRow(scene, base, { source: 'shift-hover', x: toX(degrees) + 1, y: 300 });
      near(hover!.canvasPoint.canvasX, toX(degrees), 0.1);
    }
  }
}

// A stroke over the antimeridian shows on both edges of the world, and can be found on both of them.
{
  const data: MapColumns = { ids: [], x: Float64Array.of(170), y: { lat: Float64Array.of(0), toLat: Float64Array.of(0), toLon: Float64Array.of(-100) } };
  for (const zoom of [0, 0.45]) {
    const scene = createScene({ layers: [{ endXKey: 'toLon', endYKey: 'toLat', type: 'segment', yKey: 'lat' }] }, { viewport: { center: { x: 0, y: 0 }, zoom } }, data);
    const size = 512 * 2 ** zoom;
    const copies = scene.getFrame(false).parts.map(({ copy }) => copy);
    assert.ok(copies.includes(0) && copies.includes(1), `copies ${copies.join()}`);
    for (const degrees of [172, -110]) {
      const x = 400 + degrees / 360 * size;
      assert.equal(lookupMapRow(scene, data, { source: 'shift-hover', x, y: 300 })?.sourcePointIndex, 0, `hover at ${degrees}`);
      const points = [{ x: x - 3, y: 290 }, { x: x + 3, y: 290 }, { x: x + 3, y: 310 }, { x: x - 3, y: 310 }];
      assert.deepEqual([...rowMaskToIndices(selectMapRows(scene, data, { kind: 'screen', points }))], [0]);
    }
  }
}

// Rows without an end leave the room of a frame to the others.
{
  const toLon = new Float64Array(count).fill(Number.NaN);
  for (let row = 1; row < count; row += 60) toLon[row] = 11.5;
  const data: MapColumns = { ...columns, y: { ...columns.y, toLon } };
  const [layer] = createScene({ layers: [{ endXKey: 'toLon', endYKey: 'endLat', type: 'segment', yKey: 'lat' }] }, cameras.flat!, data).getLayers();
  assert.equal(layer!.order.length, toLon.filter((value, row) => value === 11.5 && !Number.isNaN(longitude[row]!)).length);
}

// A client view replaces a column when it transforms one, and the marks follow.
{
  const mark = <T extends MapColumns>(data: T) => {
    boundColumns.add(data as unknown as XyColumns);
    return data;
  };
  const spec: MapPlotSpec = { layers: [
    { altitudeKey: 'high', angleKey: 'heading', type: 'point', yKey: 'lat' }, { angleKey: 'heading', id: 'ray', length: 5000, type: 'ray', yKey: 'lat' },
  ] };
  const few = { ids: [], x: longitude.slice(1, 100), y: { heading: columns.y.heading!.slice(1, 100), high: new Float32Array(99).fill(100), lat: latitude.slice(1, 100) } };
  const next = { ...few, y: { ...few.y, heading: few.y.heading.map((value) => value + 90), high: new Float32Array(99).fill(1000) } };
  const scene = createScene(spec, cameras.flat!, mark(few));
  scene.getFrame(false);
  scene.update({ columns: mark(next) });
  const read = (from: MapScene) => (from.getFrame(false).parts as readonly (MapPointPart & MapStrokePart)[])
    .map(({ altitudes, looks, points: strokes }) => [altitudes?.data, looks?.data, strokes?.data.slice(0, 99 * 12)]);
  assert.deepEqual(read(scene), read(createScene(spec, cameras.flat!, next)));
}

// A path over the pole of a globe goes straight across instead of around it.
{
  const share = Float64Array.from({ length: 401 }, (_, row) => (row - 200) / 20);
  const data: MapColumns = { ids: [], x: share.map((degrees) => degrees < 0 ? 20 : -160), y: { lat: share.map((degrees) => 90 - Math.abs(degrees)) } };
  const scene = createScene({ layers: [{ type: 'line', yKey: 'lat' }] }, { projection: 'globe', viewport: { center: { x: 110, y: 80 }, zoom: 1 } }, data);
  const [part] = scene.getFrame(false).parts as readonly MapStrokePart[];
  const { camera } = scene;
  const places = readPoints(part!).map(({ x, y }) => (camera.project(x, y), { x: camera.x, y: camera.y }));
  const length = places.slice(1).reduce((sum, { x, y }, index) => sum + Math.hypot(x - places[index]!.x, y - places[index]!.y), 0);
  near(length, Math.hypot(places.at(-1)!.x - places[0]!.x, places.at(-1)!.y - places[0]!.y), 1);
}

// A mark that only another copy of the world shows needs no arrow, and a globe has every mark once.
{
  const read = (x: number, y: number, camera: MapCameraState) => {
    const data: MapColumns = { ids: [], x: Float64Array.of(x), y: { lat: Float64Array.of(y) } };
    const scene = createScene({ layers: [{ type: 'point', yKey: 'lat' }] }, camera, data);
    return { data, scene };
  };
  const tilted = { viewport: { bearing: 90, center: { x: 0, y: 0 }, pitch: 65, zoom: 1 } };
  assert.equal(findOutOfRangeRows(read(-170, 0, tilted).scene, [0], 20, (row) => row).length, 0);
  assert.equal(findOutOfRangeRows(read(-60, 60, { viewport: { center: { x: 60, y: 0 }, zoom: 5 } }).scene, [0], 20, (row) => row).length, 1);

  // The horizon ends after some copies. A mark on the next one cannot be seen, so it has an arrow and no hover.
  const far = read(-170, -80, { viewport: { bearing: 105, center: { x: 0, y: 80 }, pitch: 85, zoom: 3 } });
  far.scene.resize(390, 750, 1);
  assert.equal(findOutOfRangeRows(far.scene, [0], 20, (row) => row).length, 1);
  const { camera, camera: { originX, originY } } = far.scene;
  const { x: [x3], y: [y3] } = encodePositions([-170], [-80]);
  assert.ok([-3, 3].some((copy) => camera.projectDelta(((x3! - originX) | 0) + copy * 2 ** 32, y3! - originY) &&
    camera.x > 0 && camera.x < 390 && camera.y > 0 && camera.y < 750));
  assert.equal(lookupMapRow(far.scene, far.data, { source: 'shift-hover', x: camera.x, y: camera.y }), null);

  const { data, scene } = read(180, 60, { projection: 'globe', viewport: { center: { x: 0, y: 50 }, zoom: 1 } });
  const { x, y } = scene.camera.projectPosition({ x: 180, y: 60 });
  const hover = lookupMapRow(scene, data, { source: 'shift-hover', x, y })!;
  assert.deepEqual([hover.sourcePointIndex, hover.stackCount, hover.candidateCount], [0, 1, 1]);
}

// The series of a table are counted once, and columns that an app fills again every time.
{
  const codes = [Uint8Array, Uint16Array, Uint32Array].map((Type) => Type.from({ length: count }, (_, row) => row === 99_999 ? 200 : row % 7));
  for (const series of [...codes, Array.from(codes[0]!)]) {
    assert.equal(countSeries({ ...columns, series }), 201);
    assert.equal(countSeries({ ...columns, series }, 5, 100_000), 7);
    assert.equal(countSeries({ ...columns, series }, 9, 100_000), 9);
  }
  const series = Uint32Array.from({ length: count }, (_, row) => row % 7);
  const bound: MapColumns = { ...columns, series };
  boundColumns.add(bound as unknown as XyColumns);
  assert.equal(countSeries(bound), 7);
  series[5] = 11;
  assert.equal(countSeries({ ...columns, series }), 12);
  assert.equal(countSeries(bound), 7);
  assert.throws(() => countSeries({ ...columns, series: Uint32Array.from(series, (code, row) => row === 9 ? 65_536 : code) }), /below 65536, found 65536/);
}
