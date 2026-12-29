import assert from 'node:assert/strict';

import { LineCover } from '../../packages/m-charts/src/m-line/core/lineCover.ts';
import { LineScene, type LineDraw, type LineFrame, type LineSceneOptions } from '../../packages/m-charts/src/m-line/core/lineScene.ts';
import { resolveLineSpec } from '../../packages/m-charts/src/m-line/core/spec.ts';
import type { LineColumns } from '../../packages/m-charts/src/m-line/core/types.ts';

let state = 3;
const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff) / 0x7fff_ffff;
const range = (min: number, size: number) => ({ max: min + size, min });

type Segment = readonly [x0: number, y0: number, x1: number, y1: number];

/** How far a point is outside of a strip with ends that reach `end` beyond the segment. Negative inside. */
function createStrip([x0, y0, x1, y1]: Segment, radius: number, end: number): (x: number, y: number) => number {
  const length = Math.hypot(x1 - x0, y1 - y0);
  const [unitX, unitY] = length === 0 ? [1, 0] : [(x1 - x0) / length, (y1 - y0) / length];
  return (x, y) => {
    const along = (x - x0) * unitX + (y - y0) * unitY;
    return Math.max(Math.abs((y - y0) * unitX - (x - x0) * unitY) - radius, -along - end, along - length - end);
  };
}

/** One line of a single segment. Null when it is hidden, or else the part that shows. */
function coverSegment(cover: LineCover, [x0, y0, x1, y1]: Segment, radius: number, alpha: number): Segment | null {
  const { found, looks, places } = cover.lists;
  places.set([x0, y0, 0, 0, x1, y1, 0, 0]);
  looks.set([Math.round(alpha * 255) * 2 ** 24, radius * 64, 0, 0]);
  cover.coverPoints(2);
  cover.finishLine();
  return cover.foundCount === 0 ? null : [found[0]!, found[1]!, found[5]!, found[6]!];
}

// A segment only counts as hidden where the ones before it let nothing through.
for (const alpha of [1, 0.8]) for (const hasKernels of [true, false]) {
  const [width, height, step] = [160, 90, 0.5];
  let hiddenCount = 0;
  let cutCount = 0;
  for (let round = 0; round < 12; round += 1) {
    const [minWidth, maxWidth] = [1 + random(), 3 + random() * 6];
    const cover = new LineCover(width, height, minWidth, maxWidth, 1, hasKernels);
    const columns = width / step;
    // Share of the light that still comes through at each place.
    const light = new Float64Array(columns * height / step).fill(1);
    const visit = (segment: Segment, radius: number, end: number, onPoint: (at: number, x: number, y: number) => void) => {
      const reach = radius + end;
      const [x0, y0, x1, y1] = segment;
      const getDistance = createStrip(segment, radius, end);
      for (let row = Math.max(0, Math.floor((Math.min(y0, y1) - reach) / step)); row < Math.min(height, Math.max(y0, y1) + reach) / step; row += 1) {
        for (let column = Math.max(0, Math.floor((Math.min(x0, x1) - reach) / step)); column < Math.min(width, Math.max(x0, x1) + reach) / step; column += 1) {
          const [x, y] = [(column + 0.37) * step, (row + 0.41) * step];
          if (getDistance(x, y) <= 0) onPoint(row * columns + column, x, y);
        }
      }
    };
    const maxLight = alpha === 1 ? 0 : 1 / 254;
    for (let line = 0; line < 900; line += 1) {
      const radius = Math.round((line % 3 === 0 ? minWidth : minWidth + random() * (maxWidth - minWidth)) * 32) / 64;
      const x = random() * width;
      const segment: Segment = line % 7 === 0 ? [x, random() * height, x + random() * 40, random() * height]
        : [x, 45 + (random() - 0.5) * 30, x + random() * 8, 45 + (random() - 0.5) * 30];
      const [x0, y0, x1, y1] = segment;
      const drawn = coverSegment(cover, segment, radius, alpha);
      if (drawn === null) hiddenCount += 1;
      else if (Math.hypot(drawn[2] - drawn[0], drawn[3] - drawn[1]) < Math.hypot(x1 - x0, y1 - y0) - 1) cutCount += 1;
      const getDrawnDistance = createStrip(drawn ?? segment, radius, radius);
      const own = new Set<number>();
      visit(segment, radius, radius, (at, px, py) => {
        own.add(at);
        if (drawn === null || getDrawnDistance(px, py) > 1e-3) assert.ok(light[at]! <= maxLight, `Something visible is missing at ${px}, ${py}.`);
      });
      for (const at of own) light[at]! *= 1 - alpha;
      if (line % 25 !== 0) continue;
      // All lines through a hidden part of a group are hidden.
      const group = Math.floor(random() * cover.groupCount);
      const top = 32 + random() * 20;
      cover.lists.tops.fill(1).fill(top, group, group + 1);
      cover.lists.bottoms.fill(0).fill(top + 6, group, group + 1);
      assert.equal(cover.testGroups(), cover.lists.isVisible[group]);
      if (cover.lists.isVisible[group] === 1) continue;
      const left = group * cover.groupPx;
      visit([left, top, left + cover.groupPx, top + 6], maxWidth / 2, 0, (at) => assert.ok(light[at]! <= maxLight));
    }
  }
  assert.ok(hiddenCount > (alpha === 1 ? 2_000 : 200), `${hiddenCount} hidden segments of opacity ${alpha}`);
  assert.ok(cutCount > 100, `${cutCount} shorter segments of opacity ${alpha}`);
}

// Rows far outside of the plot hide and show the same with and without kernels, and their lines stay where they are.
{
  const [width, height] = [160, 90];
  const covers = [true, false].map((hasKernels) => new LineCover(width, height, 1.5, 6, 1, hasKernels));
  const getFar = () => 10 ** (random() * 12) * (random() < 0.15 ? -1 : 1);
  for (let round = 0; round < 3_000; round += 1) {
    // Level and upright lines, almost level ones, and all others.
    const [unitX, unitY] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, random() * 1e-7], [random() - 0.5, random() - 0.5]][round % 6]!;
    const [x, y, before, after] = [random() * width, random() * height, getFar(), round % 7 < 3 ? random() * 50 : getFar()];
    const radius = Math.round((0.75 + random() * 2.25) * 64) / 64;
    const dash = round % 5 === 0 ? 1 << 13 : 0;
    const top = round % 2 === 0 ? getFar() : random() * height;
    const bottom = top + (round % 4 < 2 ? getFar() : random() * 20);
    const baseline = [getFar(), -getFar(), random() * height, NaN, Infinity][round % 5]!;
    const results = covers.map((cover) => {
      const { bottoms, cells, found, groups, isVisible, looks, places, tops } = cover.lists;
      if (round % 500 === 0) for (const list of [cells, groups, cover.lists.areas]) list.fill(0);
      places.set([x - before * unitX!, y - before * unitY!, 3, 7, x + after * unitX!, y + after * unitY!, 0, 0]);
      looks.set([0xff00_0000, radius * 64 | dash, 0, 0]);
      cover.coverPoints(2);
      cover.finishLine();
      if (round % 500 < 6 && before > 0 && after > 0) assert.ok(cover.foundCount > 0, `The line in round ${round} is missing.`);
      tops.fill(top);
      bottoms.fill(bottom);
      return [found.slice(0, cover.foundCount * 5), cover.testGroups(), isVisible.slice(), cover.coverAreas(baseline, 3, 1, 5), isVisible.slice(), cells]
        .map((part) => typeof part === 'number' ? String(part) : Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('base64'));
    });
    assert.ok(results[0]!.every((part, index) => part === results[1]![index]), `Kernels do something else in round ${round}.`);
  }
  for (const cover of covers) cover.release();
}

let [widthPx, heightPx] = [420, 220];
/** Positions have fewer digits on the GPU. */
const TOLERANCE = 0.03;

function createScene(columns: LineColumns, options: Partial<Omit<LineSceneOptions, 'columns' | 'spec'>>) {
  const scene = new LineScene({
    columns, navigatorCssPx: 0, spec: resolveLineSpec({ plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'a' }] }], xLabel: 'X' }),
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) } }, ...options,
  });
  scene.resize(widthPx, heightPx, widthPx);
  return scene;
}

/** Draws every line for one frame, without a picture. */
function createReference(...parameters: Parameters<typeof createScene>) {
  return Object.assign(createScene(...parameters), { countPoints: () => 0 }) as LineScene;
}

/** Color of the middle of each pixel, with the depth test and blending of the GPU, or 0 where a line may just miss it. */
function drawPixels({ draws }: LineFrame): Uint32Array {
  const color = new Float64Array(widthPx * heightPx * 3).fill(255);
  const depth = new Float64Array(widthPx * heightPx).fill(-1);
  // The front-most lines that may just miss a pixel, and that surely fill it.
  const uncertain = new Float64Array(widthPx * heightPx);
  const opaque = new Float64Array(widthPx * heightPx);
  // Lines are in front of all areas.
  const areaDepth = new Float64Array(widthPx * heightPx).fill(-1);
  const isAreaUncertain = new Uint8Array(widthPx * heightPx);
  for (const draw of draws) {
    // The background.
    if (draw === draws[0]) continue;
    const floats = draw.points.getUpload();
    const words = new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
    for (let point = draw.first; point < draw.first + draw.count - 1; point += 1) {
      if (draw.kind === 'area') drawArea(draw, floats, words, point);
      else drawSegment(draw, floats, words, point);
    }
  }
  return Uint32Array.from(uncertain, (index, pixel) => index > opaque[pixel]! || isAreaUncertain[pixel] === 1 ? 0
    : (Math.round(color[pixel * 3]!) << 16 | Math.round(color[pixel * 3 + 1]!) << 8 | Math.round(color[pixel * 3 + 2]!)) + 1);

  function paint(pixel: number, rgba: number, alpha: number): void {
    const at = pixel * 3;
    color[at] = color[at]! * (1 - alpha) + (rgba & 255) * alpha;
    color[at + 1] = color[at + 1]! * (1 - alpha) + (rgba >>> 8 & 255) * alpha;
    color[at + 2] = color[at + 2]! * (1 - alpha) + (rgba >>> 16 & 255) * alpha;
  }

  /** Fills between a segment and the baseline. */
  function drawArea({ baselinePx, opacity, scissor, transform }: LineDraw, floats: Float32Array, words: Uint32Array, point: number): void {
    const at = point * 5;
    const style = words[at + 3]!;
    if ((style & 8191) === 0) return;
    const x0 = floats[at]! * transform.scaleX + transform.x;
    const x1 = floats[at + 5]! * transform.scaleX + transform.x;
    const y0 = floats[at + 1]! * transform.scaleY + transform.y;
    const y1 = floats[at + 6]! * transform.scaleY + transform.y;
    const index = style >>> 16;
    const rgba = words[at + 2]!;
    const alpha = (rgba >>> 24) / 255 * opacity;
    const lastColumn = Math.min(scissor.x + scissor.width, x1 - 0.5);
    for (let column = Math.max(scissor.x, Math.ceil(x0 - 0.5)); column < lastColumn; column += 1) {
      const y = y0 + (y1 - y0) * (column + 0.5 - x0) / (x1 - x0);
      const from = Math.min(y, baselinePx);
      const to = Math.max(y, baselinePx);
      const lastRow = Math.min(scissor.y + scissor.height, to + TOLERANCE - 0.5);
      for (let row = Math.max(scissor.y, Math.ceil(from - TOLERANCE - 0.5)); row < lastRow; row += 1) {
        const pixel = row * widthPx + column;
        if (index <= areaDepth[pixel]!) continue;
        if (row + 0.5 < from + TOLERANCE || row + 0.5 > to - TOLERANCE) {
          isAreaUncertain[pixel] = 1;
          continue;
        }
        if (alpha === 1) isAreaUncertain[pixel] = 0;
        areaDepth[pixel] = index;
        paint(pixel, rgba, alpha);
      }
    }
  }

  function drawSegment({ scissor, transform }: LineDraw, floats: Float32Array, words: Uint32Array, point: number): void {
    const at = point * 5;
    const style = words[at + 3]!;
    const radius = (style & 8191) / 64;
    if (radius === 0) return;
    const x0 = floats[at]! * transform.scaleX + transform.x;
    const x1 = floats[at + 5]! * transform.scaleX + transform.x;
    const y0 = floats[at + 1]! * transform.scaleY + transform.y;
    const y1 = floats[at + 6]! * transform.scaleY + transform.y;
    const length = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
    const unitX = length === 0 ? 1 : (x1 - x0) / length;
    const unitY = length === 0 ? 0 : (y1 - y0) / length;
    const index = style >>> 16;
    const rgba = words[at + 2]!;
    const alpha = (rgba >>> 24) / 255;
    const firstRow = Math.max(scissor.y, Math.floor(Math.min(y0, y1) - radius - 1));
    const lastRow = Math.min(scissor.y + scissor.height, Math.ceil(Math.max(y0, y1) + radius + 1));
    const firstColumn = Math.max(scissor.x, Math.floor(Math.min(x0, x1) - radius - 1));
    const lastColumn = Math.min(scissor.x + scissor.width, Math.ceil(Math.max(x0, x1) + radius + 1));
    for (let row = firstRow; row < lastRow; row += 1) {
      const down = row + 0.5 - y0;
      for (let column = firstColumn; column < lastColumn; column += 1) {
        const pixel = row * widthPx + column;
        if (index <= depth[pixel]!) continue;
        const right = column + 0.5 - x0;
        const along = right * unitX + down * unitY;
        // As in `createStrip`, which would be slow for so many segments.
        const distance = Math.max(Math.abs(down * unitX - right * unitY), Math.max(-along, along - length)) - radius;
        if (distance > TOLERANCE) continue;
        if (distance > -TOLERANCE) {
          uncertain[pixel] = Math.max(uncertain[pixel]!, index);
          continue;
        }
        if (alpha === 1) {
          opaque[pixel] = index;
          isAreaUncertain[pixel] = 0;
        }
        depth[pixel] = index;
        paint(pixel, rgba, alpha);
      }
    }
  }
}

function assertSamePixels(scene: LineScene, reference: LineScene, message: string, { edgePx = 2, maxCount = 0, maxDifference = 0, minShare = 1 / 3 } = {}): void {
  assert.equal(scene.isCoarse, false, message);
  const [own, expected] = [drawPixels(scene.getFrame()), drawPixels(reference.getFrame())];
  const { width, x: left } = scene.getFrame().draws[0]!.scissor;
  let differentCount = 0;
  let comparedCount = 0;
  for (let pixel = 0; pixel < own.length; pixel += 1) {
    // The reference leaves out rows beside the view, though their marks can reach into it.
    if (own[pixel] === 0 || expected[pixel] === 0 || pixel % widthPx < left + edgePx || pixel % widthPx >= left + width - edgePx) continue;
    comparedCount += 1;
    if ([0, 8, 16].some((shift) => Math.abs((own[pixel]! - 1 >>> shift & 255) - (expected[pixel]! - 1 >>> shift & 255)) > maxDifference)) differentCount += 1;
  }
  assert.ok(comparedCount > own.length * minShare, `${message}: ${comparedCount} pixels are certain`);
  assert.ok(differentCount <= maxCount, `${message}: ${differentCount} of ${comparedCount} pixels are different`);
}

/** Lines that go up and down in turn, as in a table sorted by time. */
function createColumns(seriesCount: number, rowCount: number, getY: (row: number) => number): LineColumns {
  const count = seriesCount * rowCount;
  const a = Float32Array.from({ length: count }, (_, row) => getY(row));
  return {
    ids: [], series: Uint16Array.from({ length: count }, (_, row) => row % seriesCount), y: { a },
    x: Float64Array.from({ length: count }, (_, row) => Math.floor(row / seriesCount) / rowCount * 10),
  };
}
/** The same rows in another order. */
function shuffle({ series, x, y: { a } }: LineColumns): LineColumns {
  const rows = Array.from(x, (_, row) => row);
  for (let row = rows.length - 1; row > 0; row -= 1) {
    const other = Math.floor(random() * (row + 1));
    [rows[row], rows[other]] = [rows[other]!, rows[row]!];
  }
  return { ids: [], series: Uint16Array.from(rows, (row) => series![row]!), x: Float64Array.from(rows, (row) => x[row]!), y: { a: Float32Array.from(rows, (row) => a![row]!) } };
}
const noise = () => 5 + (random() + random() - 1) * 4;
/** Close to the current time in milliseconds, where the closest numbers are 50 pixels apart in the views below. */
const [NOW, DIGIT] = [1_700_000_000_000, 2 ** -12];
const toNow = (value: number) => NOW + Math.round(value * 10) * DIGIT;
const toNowRange = ({ max, min }: { readonly max: number; readonly min: number }) => ({ max: toNow(max), min: toNow(min) });
const views = [
  { x: range(1, 6), yByPlot: { p: range(0, 10) } },
  // Moved, zoomed in, and out again.
  { x: range(1.7, 6), yByPlot: { p: range(0.4, 10) } },
  { x: range(3.2, 1.3), yByPlot: { p: range(3, 4) } },
  { x: range(-1, 12), yByPlot: { p: range(-1, 12) } },
];
const nowViews = [[3, 0.6, 4, 2], [3.1, 0.6, 4.1, 2], [3.1, 0.5, 5, 0.4], [2, 2, 2, 5]]
  .map(([x, width, y, height]) => ({ x: toNowRange(range(x!, width!)), yByPlot: { p: toNowRange(range(y!, height!)) } }));

for (const [name, columns, options, limits] of [
  ['noise', createColumns(300, 100, noise), {}, {}],
  ['unsorted', shuffle(createColumns(300, 100, noise)), {}, {}],
  // A moved picture has its pixel columns, and with them its peaks, between those of the reference.
  ['many rows', createColumns(20, 4_000, noise), {}, { maxCount: 200 }],
  ['gaps', createColumns(300, 100, (row) => row % 7 === 3 ? Number.NaN : noise()), {}, {}],
  ['connected gaps', createColumns(300, 100, (row) => row % 7 === 3 ? Number.NaN : noise()), { connectGaps: true }, {}],
  ['wide', createColumns(300, 100, noise), { lineWidthScale: 1.9 }, {}],
  ['transparent', createColumns(300, 100, noise), { opacityScale: 0.4 }, { maxDifference: 2 }],
  // Hidden lines are one step of a color at most, and every line in front of them rounds once.
  ['faint', createColumns(4_000, 60, noise), { opacityScale: 0.06 }, { maxDifference: 2, minShare: 0.1 }],
  // Every row looks different, so it shows which part of a line is in front of the others.
  ['own looks', ((columns) => ({
    ...columns, color: Uint32Array.from(columns.x, () => (Math.floor(random() * 0xffffff) << 8 | 100) >>> 0), width: Float32Array.from(columns.x, () => 1 + random() * 5),
  }))(createColumns(100, 300, noise)), {}, { maxDifference: 2 }],
  ['selection', createColumns(300, 100, noise), { selectedSourceIndices: Uint32Array.from({ length: 900 }, (_, index) => 12_000 + index * 2) }, { maxDifference: 1 }],
  ['few digits', (({ x, y: { a }, ...columns }) => ({ ...columns, x: x.map(toNow) as Float64Array, y: { a: Float64Array.from(a!, toNow) } }))(
    createColumns(4_000, 100, noise)), {}, {}],
] as const) {
  const scene = createScene(columns, options);
  const reference = createReference(columns, options);
  for (const viewport of name === 'few digits' ? nowViews : views) {
    for (const own of [scene, reference]) own.update({ viewport });
    // Little time per frame gives the same picture, only later. What is on the GPU stays there meanwhile.
    const sent = new Map<LineDraw['points'], number>();
    for (let frame = 0; frame === 0 || scene.isCoarse; frame += 1) {
      const { draws } = scene.getFrame(performance.now() + 0.5, true);
      for (const { points } of draws) {
        assert.equal(sent.get(points) ?? points.version, points.version, `${name}: points only go to the GPU once`);
        if (points.isFinal && points.count >= 2 ** 14) sent.set(points, points.version);
      }
      assert.ok(frame < 10_000, 'A picture gets ready.');
      // The rows of a large table are put in order between two frames.
      await new Promise((resolve) => setImmediate(resolve));
    }
    while (!scene.prepareMargins(performance.now() + 0.5));
    assertSamePixels(scene, reference, name, limits);
    if (name === 'noise' && viewport === views[0]) assert.ok(scene.pointCount < reference.pointCount, `${scene.pointCount} of ${reference.pointCount} points`);
  }
}

// Lines above and below the first view are there when it moves up or down to them, also if all others are on one side.
for (const [low, high] of [[-10, 20], [6.5, 12.8], [-2.8, 3.5]] as const) {
  const columns = createColumns(300, 100, (row) => low + (row % 300 + random()) / 300 * (high - low));
  const scene = createScene(columns, {});
  const reference = createReference(columns, {});
  for (const bottom of [0, 3, 0, -3, 2, 4, 7, -1, -4, 0.2]) {
    for (const own of [scene, reference]) own.update({ viewport: { x: range(1, 6), yByPlot: { p: range(bottom, 10) } } });
    scene.getFrame();
    assertSamePixels(scene, reference, `view from ${bottom} for lines from ${low}`);
  }
}

// An area reaches from its line to the baseline, also where the view shows neither of them. An edge of the view moves with it.
// So many large areas take long to draw here, so the view is smaller.
[widthPx, heightPx] = [260, 120];
for (const [low, high] of [[1, 9], [15, 16], [-6, -5]] as const) {
  const columns = createColumns(300, 100, () => low + random() * (high - low));
  for (const areaBaseline of [0, 5, 30, Number.NaN, 'bottom', 'top'] as const) {
    for (const areaOpacity of [0.2, 1]) {
      const options = { areaBaseline, areaOpacity, visualizationMode: 'area', viewport: { x: range(1, 6), yByPlot: { p: range(20, 10) } } } as const;
      const scene = createScene(columns, options);
      const reference = createReference(columns, options);
      scene.getFrame();
      for (const bottom of [1, 3, 5, 4, 2, -8, -10, -11, 0]) {
        for (const own of [scene, reference]) own.update({ viewport: { x: range(1, 6), yByPlot: { p: range(bottom, 10) } } });
        scene.getFrame();
        assertSamePixels(scene, reference, `area from ${low} to ${areaBaseline} with opacity ${areaOpacity} in a view from ${bottom}`, { maxDifference: 1 });
      }
    }
  }
}
[widthPx, heightPx] = [420, 220];

// New rows give the same picture as all rows at once, in a view that stays and in one that follows them. Some come late.
for (const isFollowing of [false, true]) {
  const all = createColumns(250, 200, noise);
  if (isFollowing) all.x.forEach((x, row) => row % 50 === 0 && ((all.x as Float64Array)[row] = x - random()));
  const read = (count: number): LineColumns => ({
    ids: [], series: all.series!.subarray(0, count), x: all.x.subarray(0, count) as Float64Array, y: { a: all.y.a!.subarray(0, count) as Float32Array },
  });
  let count = 20_000;
  const scene = createScene(read(count), {});
  scene.getFrame();
  while (count < all.x.length) {
    count = Math.min(all.x.length, count + 1 + Math.floor(random() * 6_000));
    scene.append(read(count));
    const end = Math.floor((count - 1) / 250) / 20;
    const viewport = { x: isFollowing ? range(end - 5.8, 6) : range(1, 9), yByPlot: { p: range(0, 10) } };
    scene.update({ viewport });
    // The next rows can arrive before a picture is ready.
    if (random() < 0.5 && count < all.x.length) scene.getFrame(performance.now(), true);
    else {
      scene.getFrame();
      assertSamePixels(scene, createReference(read(count), { viewport }), `${isFollowing ? 'following' : 'fixed'} view with ${count} rows`);
    }
  }
}

// On identical scales, alternating between axes must not change which translucent layers blend at a pixel.
for (const prepared of [false, true]) {
  const columns = createColumns(3, 500, (row) => [5.4, 5, 5.2][row % 3]! + Math.sin(row / 150 + row % 3));
  const create = (ids: string[]) => {
    const scene = new LineScene({
      columns, navigatorCssPx: 0, visualizationMode: 'area', areaOpacity: 0.4,
      lineWidthScale: 4, theme: { selectedOverlayColor: [0.98, 0.72, 0.08, 0.35] },
      spec: resolveLineSpec({
        plots: [{ id: 'p', label: 'P', yAxes: [{ id: 'a' }, { id: 'b' }], yKey: 'a' }],
        series: ids.map((yAxisId) => ({ opacity: 0.7, yAxisId })), xLabel: 'X',
      }),
      viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) }, yByAxis: { p: { b: range(0, 10) } } },
    });
    scene.resize(widthPx, heightPx, widthPx);
    Object.assign(scene, { countPoints: () => prepared ? Infinity : 0 });
    scene.getFrame();
    return scene;
  };
  const expected = create(['a', 'a', 'a']);
  const split = create(['b', 'a', 'b']);
  assertSamePixels(split, expected, `overlapping fills, prepared=${prepared}`, { maxDifference: 1 });
  for (const scene of [expected, split]) {
    scene.update({ selectedSourceIndices: Uint32Array.from({ length: 1400 }, (_, i) => i + 50) });
    scene.getFrame();
  }
  assertSamePixels(split, expected, `translucent selection, prepared=${prepared}`, { maxDifference: 1 });
  expected.dispose();
  split.dispose();
}

// Each pending strip holds a coverage grid proportional to the size of the plot. A zoom must
// not start one per series, and completed draws must not keep those grids alive.
{
  const count = 24;
  const viewport = (start: number, span: number) => ({
    x: range(start, span), yByPlot: { p: range(0, 10) }, yByAxis: { p: { b: range(0, 10) } },
  });
  const spec = (runLength: number) => resolveLineSpec({
    plots: [{ id: 'p', label: 'P', yAxes: [{ id: 'a' }, { id: 'b' }], yKey: 'a' }],
    series: Array.from({ length: count }, (_, i) => ({ opacity: 0.7, yAxisId: Math.floor(i / runLength) % 2 ? 'b' : 'a' })),
    xLabel: 'X',
  });
  const columns = createColumns(count, 3500, (i) => 4 + 3 * Math.sin(i % count + i / 2000));
  // The left edge of an area strip can be several views before the original picture.
  const filled = { columns, navigatorCssPx: 0, spec: spec(12), visualizationMode: 'area' } as const;
  const panned = new LineScene({ ...filled, viewport: viewport(8, 1) });
  const fresh = new LineScene({ ...filled, viewport: viewport(1, 1) });
  for (const own of [panned, fresh]) own.resize(widthPx, heightPx, widthPx);
  panned.getFrame();
  panned.update({ viewport: viewport(1, 1) });
  panned.getFrame();
  assertSamePixels(panned, fresh, 'area fills after panning left', { maxDifference: 1 });
  for (const own of [panned, fresh]) own.dispose();

  const scene = new LineScene({ columns, navigatorCssPx: 0, spec: spec(1), viewport: viewport(0, 10) });
  scene.resize(800, 400, 800);
  scene.getFrame();
  scene.update({ viewport: viewport(1, 7) });
  scene.getFrame(0, true);
  const pending = [...scene['pictures'].values()].filter(({ next }) => next?.isPreparing);
  assert.ok(pending.length <= 2);
  const { draws } = scene.getFrame();
  assert.equal(scene.isCoarse, false);
  assert.equal(draws.filter(({ kind }) => kind === 'line').length, count);
  for (const { points } of draws) assert.equal(points['cover'], null);

  // An interrupted margin can be outside the visible area. It must not occupy a slot while
  // selections or a pan in the other direction need visible strips.
  const settle = (lineCount: number) => {
    let frame = scene.getFrame(0, true);
    for (let i = 0; scene.isCoarse && i < 60; i++) frame = scene.getFrame(performance.now() + 100);
    assert.equal(scene.isCoarse, false);
    assert.ok(frame.draws.filter(({ kind }) => kind === 'line').length >= lineCount);
    for (const { shown } of scene['pictures'].values()) assert.ok(!shown?.isPreparing);
  };
  assert.equal(scene.prepareMargins(0), false);
  const all = Uint32Array.from(scene.columns.x, (_, i) => i);
  scene.update({ selectedSourceIndices: all });
  settle(2 * count);
  scene.update({ viewport: viewport(2, 7) });
  scene.getFrame(0, true);
  scene.update({ viewport: viewport(0, 7) });
  settle(2 * count);

  // A linked brush can change the selection every frame without moving the viewport.
  scene.update({ viewport: viewport(0, 4) });
  scene.getFrame();
  const highlights = [...scene['pictures']].filter(([key]) => key.startsWith('selection:'))
    .map(([, pictures]) => ({ pictures, shown: pictures.shown }));
  assert.equal(highlights.length, count);
  for (let frame = 1; frame <= 120; frame++) {
    scene.update({ selectedSourceIndices: all.subarray(frame) });
    scene.getFrame(0);
  }
  assert.ok(highlights.every(({ pictures, shown }) => pictures.shown !== shown));

  // With several series per picture a strip may leave the viewport before it is finished.
  for (const runLength of [1, 6]) {
    scene.update({ spec: spec(runLength), selectedSourceIndices: all, viewport: viewport(8, 0.25) });
    scene.getFrame();
    const waiting = new Map([...scene['pictures'].values()].map(({ shown }) => [shown!, new Set(shown!.strips)]));
    for (let frame = 1; frame <= 120; frame++) {
      scene.update({ viewport: viewport(8 - frame * 0.06, 0.25) });
      scene.getFrame(0, true);
      for (const [picture, previous] of waiting) {
        if (picture.strips.some((strip) => !previous.has(strip) && strip.pointCount > 0)) waiting.delete(picture);
      }
    }
    assert.equal(waiting.size, 0);

    // A zoom out adds columns on both sides. Every picture must advance during the zoom.
    for (const isMoving of [true, false]) {
      scene.update({ selectedSourceIndices: new Uint32Array(0), viewport: viewport(4.5, 1) });
      scene.getFrame();
      const before = [...scene['pictures'].values()].map((pictures) => ({ pictures, shown: pictures.shown }));
      for (let frame = 1; frame <= 120; frame++) {
        scene.update({ viewport: viewport(4.5 - frame * 0.03, 1 + frame * 0.06) });
        scene.getFrame(0, isMoving);
      }
      assert.ok(before.every(({ pictures, shown }) => pictures.shown !== shown));
    }
    settle(count / runLength);
  }
  scene.dispose();

  // Two groups can both abandon their strips on every jump. Even without a cached
  // wider view they should start on the newly visible lines in that same frame.
  const jumping = new LineScene({ columns, navigatorCssPx: 0, spec: spec(12), viewport: viewport(0, 0.5) });
  jumping.resize(800, 400, 800);
  jumping.getFrame();
  for (let frame = 1; frame <= 12; frame++) {
    jumping.update({ viewport: viewport(frame * 0.75, 0.5) });
    const { draws } = jumping.getFrame(0, true);
    assert.ok(draws.some(({ kind }) => kind === 'line'), `no line at jump ${frame}`);
  }
  jumping.dispose();

  const rows = 20_000;
  const indices = Uint32Array.from({ length: count * rows }, (_, i) => i);
  // Jump during a zoom. A pending picture for the old range cannot draw any of
  // the new range and must not keep the only preparation slot.
  const dense = createColumns(count, rows, (i) => 4.5 + 4 * Math.sin(i * 0.19));
  for (const selectedSourceIndices of [new Uint32Array(0), indices]) {
    const zoom = new LineScene({ columns: dense, navigatorCssPx: 0, selectedSourceIndices, spec: spec(12), viewport: viewport(0, 0.5) });
    zoom.resize(1440, 900, 1440);
    zoom.getFrame();
    zoom.update({ viewport: viewport(1, 1.5) });
    zoom.getFrame(0, true);
    zoom.update({ viewport: viewport(6, 1.5) });
    assert.ok(zoom.getFrame(0, true).draws.some(({ kind }) => kind === 'line'), 'no line after jumping during a zoom');

    // At a fixed scale a jump can also leave no visible strips. Simulate slow
    // batches so that preparing one dense line takes several steps.
    zoom.getFrame();
    zoom.update({ viewport: viewport(2, 1.5), selectedSourceIndices: selectedSourceIndices.subarray(1) });
    const now = performance.now;
    let time = 1000;
    try {
      performance.now = () => time += 0.25;
      assert.ok(zoom.getFrame(0, true).draws.some(({ kind }) => kind === 'line'), 'no line after jumping at a fixed scale');
    } finally { performance.now = now; }
    zoom.dispose();
  }

  // Finding the ends of a middle slice spans several frames. New selections must
  // leave time for the base lines and let every group display a fresh highlight.
  const moving = new LineScene({
    columns: createColumns(count, rows, (i) => 4 + 3 * Math.sin(i % count + i / 2000)), navigatorCssPx: 0,
    spec: spec(6), selectedSourceIndices: indices, viewport: viewport(0, 1),
  });
  moving.resize(800, 400, 800);
  moving.getFrame();
  const pictures = [...moving['pictures']];
  const groups = pictures.filter(([key]) => key.startsWith('selection:')).map(([, group]) => group);
  assert.equal(groups.length, 4);
  let visible = true;
  for (let frame = 1; frame <= 180; frame++) {
    const selectedSourceIndices = indices.subarray(indices.length / 4 + frame, 3 * indices.length / 4 + frame);
    if (frame % 10 === 0) {
      assert.ok(visible, `the selection search blocked the base lines before frame ${frame}`);
      visible = false;
      moving.update({ viewport: viewport(frame === 10 ? 4 : frame % 20 ? 2.8 : 5.7, 1) });
    }
    moving.update({ selectedSourceIndices });
    const { draws } = moving.getFrame(0, true);
    visible ||= draws.some(({ kind }) => kind === 'line');
    for (const prefix of ['lines:', 'selection:']) {
      const active = pictures.filter(([key]) => key.startsWith(prefix)).flatMap(([, { next, shown }]) => [next, shown]);
      assert.ok(active.filter((picture) => picture?.isPreparing).length <= 1);
    }
  }
  for (const { shown } of groups) {
    const { levels, seriesStart } = shown!.content.layers[0]!;
    assert.ok(!levels.isActive(seriesStart) && levels.isActive(seriesStart + rows / 2));
  }
  // When the brush stops, a later frame must pick up the final update on its own.
  moving.update({ selectedSourceIndices: indices.subarray(indices.length * 3 / 4) });
  moving.getFrame(0);
  for (let frame = 0; moving.isCoarse && frame < 60; frame++) moving.getFrame(performance.now() + 100);
  assert.equal(moving.isCoarse, false);
  for (const { shown } of groups) {
    const { levels, seriesStart, seriesEnd } = shown!.content.layers[0]!;
    assert.ok(!levels.isActive(seriesStart + rows / 2) && levels.isActive(seriesEnd - 1));
  }
  // Ignore any unfinished snapshot when an exact frame is requested.
  moving.update({ selectedSourceIndices: indices.subarray(indices.length / 4, indices.length * 3 / 4) });
  moving.getFrame(0);
  moving.update({ selectedSourceIndices: indices.subarray(0, indices.length / 4) });
  moving.getFrame();
  assert.equal(moving.isCoarse, false);
  for (const { shown } of groups) {
    const { levels, seriesStart } = shown!.content.layers[0]!;
    assert.ok(levels.isActive(seriesStart) && !levels.isActive(seriesStart + rows / 2));
  }
  moving.update({ selectedSourceIndices: indices.subarray(indices.length / 4, indices.length * 3 / 4) });
  moving.getFrame(0);
  // A spec update invalidates an unfinished selection. Use the latest rows on the very next frame.
  moving.update({ spec: spec(6) });
  const latest = indices.subarray(indices.length / 2);
  moving.update({ selectedSourceIndices: latest });
  moving.getFrame(0);
  assert.ok(moving['selectedRows'] === latest);
  moving.update({ selectedSourceIndices: new Uint32Array(0) });
  moving.getFrame(0);
  assert.equal([...moving['pictures'].keys()].some((key) => key.startsWith('selection:')), false);
  moving.dispose();
}

// Panning only the second scale or replacing the selection must invalidate the right pictures.
{
  const first = createColumns(80, 100, (row) => 4 + 2 * Math.sin(row / 240 + row % 80 / 64));
  const columns = { ...first, y: { ...first.y, b: Float64Array.from(first.y.a!, (value) => 200 - 10 * value) } };
  const options = {
    columns, navigatorCssPx: 0,
    spec: resolveLineSpec({ plots: [{
      id: 'p', label: 'P', yAxes: [{ id: 'a' }, { id: 'b' }],
      lines: [{ yKey: 'a' }, { yKey: 'b', yAxisId: 'b' }],
    }], xLabel: 'X' }),
    viewport: { x: range(0, 10), yByPlot: { p: range(0, 10) }, yByAxis: { p: { b: range(100, 100) } } },
  };
  const scene = new LineScene(options);
  scene.resize(widthPx, heightPx, widthPx);
  for (const [step, min] of [100, 125, 125, 100].entries()) {
    const viewport = { ...options.viewport, yByAxis: { p: { b: range(min, 100) } } };
    const selectedSourceIndices = Uint32Array.from({ length: step === 0 ? 0 : 160 }, (_, i) => step * 1600 + i);
    scene.update({ selectedSourceIndices, viewport });
    const reference = Object.assign(new LineScene({ ...options, selectedSourceIndices, viewport }), { countPoints: () => 0 }) as LineScene;
    reference.resize(widthPx, heightPx, widthPx);
    scene.getFrame();
    assertSamePixels(scene, reference, `two axes, step ${step}`, { maxDifference: 1 });
    reference.dispose();
  }
  scene.dispose();
}

// Whatever changes, a scene shows the same as a new one with these options.
{
  const { series, x, y: { a } } = createColumns(250, 100, noise);
  const spec = resolveLineSpec({
    plots: [
      { id: 'p', label: 'P', lines: [{ yKey: 'a' }] }, { id: 'q', label: 'Q', lines: [{ yKey: 'a' }, { width: 3, yKey: 'b' }] },
    ],
    xLabel: 'X',
  });
  const b = Float32Array.from(a!, (value, row) => row % 11 === 0 ? Number.NaN : 10 - value);
  const read = (count: number): LineColumns => ({ ids: [], series: series!.subarray(0, count), x: x.subarray(0, count) as Float64Array, y: { a: a!.subarray(0, count), b: b.subarray(0, count) } });
  let options: Omit<LineSceneOptions, 'columns' | 'spec' | 'viewport'> & Pick<LineSceneOptions, 'columns' | 'spec' | 'viewport'> = {
    columns: read(22_000), navigatorCssPx: 0, spec, viewport: { x: range(0, 10), yByPlot: { p: range(0, 10), q: range(0, 10) } },
  };
  let size: readonly [widthPx: number, heightPx: number] = [widthPx, heightPx];
  const scene = new LineScene(options);
  const change = (changes: Partial<LineSceneOptions>) => {
    options = { ...options, ...changes };
    scene.update(changes);
  };
  const changes: readonly (() => void)[] = [
    () => change({ viewport: { x: range(random() * 3, 5 + random() * 3), yByPlot: { p: range(random(), 9), q: range(random() * 3, 7) } } }),
    () => change({ focusedPlotId: options.focusedPlotId === 'q' ? null : 'q' }),
    () => { size = [widthPx - Math.floor(random() * 60), heightPx - Math.floor(random() * 30)]; },
    () => change({ selectedSourceIndices: random() < 0.3 ? new Uint32Array(0) : Uint32Array.from({ length: 300 }, () => Math.floor(random() * 20_000)) }),
    () => change({ connectGaps: options.connectGaps !== true }),
    () => change({ lineWidthScale: 1 + random() }),
    () => change({ columns: { ...options.columns, activeMask: Uint32Array.from({ length: 782 }, () => random() < 0.5 ? 0xffff_ffff : 0xffff_00ff) } }),
    () => {
      const count = Math.min(x.length, options.columns.x.length + 600);
      const { activeMask } = options.columns;
      options = { ...options, columns: { ...read(count), ...(activeMask && { activeMask }) } };
      scene.append(options.columns);
    },
  ];
  for (let step = 0; step < 24; step += 1) {
    changes[step < changes.length ? step : Math.floor(random() * changes.length)]!();
    scene.resize(size[0], size[1], size[0]);
    // Some changes come before the last one is ready.
    if (random() < 0.4) {
      scene.getFrame(performance.now(), true);
      continue;
    }
    scene.getFrame();
    const reference = Object.assign(new LineScene(options), { countPoints: () => 0 }) as LineScene;
    reference.resize(size[0], size[1], size[0]);
    // The reference draws dots last, and so loses the ones behind a transparent selection.
    assertSamePixels(scene, reference, `step ${step}`, { edgePx: 8, maxCount: 20, maxDifference: 1 });
  }
}

// A few long lines take several frames, too. Until then nobody sees half of one, and no subplot waits for the others.
for (const looks of ['same', 'own'] as const) {
  const count = 200_000;
  const createY = (gap: number) => Float32Array.from({ length: count }, (_, row) => row % 5_000 < gap ? Number.NaN : noise());
  const columns: LineColumns = {
    ids: [], x: Float64Array.from({ length: count }, (_, row) => row / count * 10), y: { a: createY(0), b: createY(40) },
    ...(looks === 'own' && { color: Uint32Array.from({ length: count }, (_, row) => (row * 7_919 << 8 | 160) >>> 0), width: Float32Array.from({ length: count }, (_, row) => 1 + row % 5) }),
  };
  const spec = resolveLineSpec({ plots: ['p', 'q', 'r'].map((id) => ({ id, label: id, lines: [{ yKey: 'a' }, { yKey: 'b' }] })), xLabel: 'X' });
  const getViewport = (step: number) => ({ x: range(4 - step / 80, 2 + step / 40), yByPlot: { p: range(0, 10), q: range(2, 6), r: range(-1, 12) } });
  const options = { columns, navigatorCssPx: 0, spec, viewport: getViewport(0) };
  const scene = new LineScene(options);
  scene.resize(2_400, heightPx, 2_400);
  scene.getFrame();
  const shown = new Map<number, Set<LineDraw['points']>>();
  let coarseCount = 0;
  const check = () => {
    const { draws } = scene.getFrame(performance.now(), true);
    if (scene.isCoarse) coarseCount += 1;
    for (const { count: drawn, first, kind, points, scissor } of draws) {
      if (kind !== 'line') continue;
      assert.equal(points.words[(first + drawn) * 5 - 2], 0, 'The last line has an end.');
      shown.set(scissor.y, (shown.get(scissor.y) ?? new Set()).add(points));
    }
  };
  for (let step = 1; step <= 240; step += 1) {
    scene.update({ viewport: getViewport(step) });
    check();
  }
  assert.equal(shown.size, 3);
  for (const lists of shown.values()) assert.ok(lists.size > 2, `${lists.size} pictures of a subplot`);
  assert.equal(coarseCount, 240);
  // Every point is the same as without pauses.
  const other = new LineScene(options);
  other.resize(2_400, heightPx, 2_400);
  other.getFrame();
  for (const own of [scene, other]) own.update({ viewport: { ...getViewport(0), x: range(4, 2) } });
  for (let frame = 0; frame === 0 || scene.isCoarse; frame += 1) {
    assert.ok(frame < 1_000);
    check();
  }
  const [inSteps, atOnce] = [scene, other].map((own) => Buffer.concat(own.getFrame().draws.filter(({ kind }) => kind === 'line')
    .map(({ count: drawn, first, points }) => Buffer.from(points.words.slice(first * 5, (first + drawn) * 5).buffer))));
  assert.ok(inSteps!.length > 1_000 && inSteps!.equals(atOnce!), `Long lines with ${looks} looks are the same in steps.`);
}

// Time decides how many draw calls the lines take, but not their order, which shows at the smooth edges.
for (const [name, isTransparent] of [
  ['solid', () => false], ['transparent in front', (series: number) => series > 280], ['transparent behind', (series: number) => series < 40],
  ['one of them transparent', (series: number) => series === 150], ['transparent', () => true],
] as const) for (const visualizationMode of ['line', 'area'] as const) {
  const { ids, series, x, y } = createColumns(300, 400, (row) => row % 11 < 2 ? Number.NaN : row % 300 / 30 + random());
  const color = Uint32Array.from(series!, (own) => (own * 7_919 << 8 | (isTransparent(own) ? 100 : 255)) >>> 0);
  const [inSteps, atOnce] = [true, false].map((hasSteps) => {
    const scene = createScene({ color, ids, series: series!, x, y }, { areaOpacity: 1, visualizationMode });
    // The first picture has an extra time budget and may finish at once on a fast machine.
    // Start with a smaller picture so the resize really exercises a multi-frame build.
    if (hasSteps) scene.getFrame();
    scene.resize(1_600, 900, 1_600);
    for (let frame = 0; hasSteps && (frame === 0 || scene.isCoarse); frame += 1) scene.getFrame(performance.now(), true);
    const draws = scene.getFrame().draws.slice(1);
    const kinds = ['area', 'line', 'mark'].map((kind) => Buffer.concat(draws.filter((draw) => draw.kind === kind).map(({ count, first, points }) => {
      const { buffer, byteOffset } = points.getUpload();
      return Buffer.from(buffer as ArrayBuffer, byteOffset + first * 20, count * 20);
    })));
    return { drawCount: draws.length, kinds };
  });
  const message = `${visualizationMode}s, ${name}`;
  assert.ok(inSteps!.drawCount > atOnce!.drawCount, `${message}: ${inSteps!.drawCount} and ${atOnce!.drawCount} draw calls`);
  assert.ok(inSteps!.kinds.every((own, kind) => own.equals(atOnce!.kinds[kind]!)), `${message}: the order is the same`);
}

console.log('line picture tests passed');
