import { resolve } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

import type { Kind } from '../browser/gestures.browser.ts';

const fixture = `/@fs${resolve('tests/browser/gestures.browser.ts')}`;
const kinds: readonly Kind[] = ['scatter', 'line', 'map', 'histogram', 'parallel'];
type Point = readonly [number, number];

test.use({ hasTouch: true, viewport: { height: 600, width: 800 } });

let cdp: CDPSession;
const errors: string[] = [];
test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  cdp = await context.newCDPSession(page);
  // A map animates a zoom otherwise.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
});
test.afterEach(async ({ page }) => {
  await page.evaluate(async (path) => (await import(path)).close(), fixture);
  expect(errors).toEqual([]);
});

const open = (page: Page, kind: Kind, options: object = {}) =>
  page.evaluate(async ({ fixture, kind, options }) => (await import(fixture)).open(kind, options), { fixture, kind, options });
const read = (page: Page): Promise<{ events: string[]; view: Record<'x' | 'y', { max: number; min: number }> }> =>
  page.evaluate(async (path) => (await import(path)).read(), fixture);
const touch = (type: 'touchCancel' | 'touchEnd' | 'touchMove' | 'touchStart', ...points: Point[]) =>
  cdp.send('Input.dispatchTouchEvent', { touchPoints: points.map(([x, y], id) => ({ id, x, y })), type });
const slide = async (from: Point[], to: Point[]) => {
  for (let step = 1; step <= 6; step += 1) {
    await touch('touchMove', ...from.map(([x, y], index): Point => [
      x + (to[index]![0] - x) * step / 6, y + (to[index]![1] - y) * step / 6,
    ]));
  }
};
const swipe = async (from: Point, to: Point, hold = 0) => {
  await touch('touchStart', from);
  await new Promise((done) => setTimeout(done, hold));
  await slide([from], [to]);
  await touch('touchEnd');
};
const tap = async (point: Point) => {
  await touch('touchStart', point);
  await touch('touchEnd');
};
const HOLD = 520;
const span = ({ max, min }: { max: number; min: number }) => max - min;

for (const kind of kinds) {
  test(`${kind} zooms, pans, inspects and selects with fingers`, async ({ page }) => {
    await open(page, kind);
    const start = (await read(page)).view;
    const axis = kind === 'parallel' ? 'y' : 'x';

    // On a point, a bar and a line.
    const target: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await tap(target);
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.waitForTimeout(350);
    await tap(target);
    await tap(target);
    const twice = (await read(page)).events;
    // Parallel coordinates have nothing to undo yet.
    expect(twice).toEqual(expect.arrayContaining(kind === 'parallel' ? ['hide'] : ['hide', 'undo']));
    await page.waitForTimeout(350);
    await tap(target);
    await expect.poll(async () => (await read(page)).events).toContain('show');

    await page.waitForTimeout(350);
    await swipe([kind === 'parallel' ? 600 : 300, 100], [kind === 'parallel' ? 640 : 500, 260]);
    let result = await read(page);
    expect(result.events).toEqual(expect.arrayContaining(['hide', 'view commit']));
    const zoomed = result.view[axis];
    expect(span(zoomed)).toBeLessThan(span(start[axis]) * 0.7);

    if (kind === 'parallel') {
      await tap([600, 180]);
      await tap([600, 180]);
      result = await read(page);
      expect(result.events).toContain('undo');
      expect(result.view).toEqual(start);
      await page.waitForTimeout(350);
    }

    // Fingers apart by a factor of two, while their center moves.
    const before = result.view[axis];
    const fingers: Point[] = kind === 'parallel' ? [[700, 150], [700, 210]] : [[350, 180], [450, 180]];
    await touch('touchStart', fingers[0]!);
    await touch('touchStart', ...fingers);
    await slide(fingers, kind === 'parallel' ? [[700, 140], [700, 260]] : [[320, 180], [520, 180]]);
    await touch('touchEnd');
    result = await read(page);
    expect(result.events.slice(-2)).toEqual(['view preview', 'view commit']);
    expect(span(result.view[axis])).toBeCloseTo(span(before) / 2, 5);
    if (kind !== 'histogram') expect(result.events).not.toContain('select true');

    await swipe([kind === 'parallel' ? 620 : 300, 120], [kind === 'parallel' ? 620 : 560, 330], HOLD);
    await expect.poll(async () => (await read(page)).events.join()).toMatch(/select (true|1)/);
  });

  test(`${kind} reports gestures or leaves them out`, async ({ page }) => {
    await open(page, kind, {
      gestures: {
        'alt+click': 'event', click: 'event', 'double-click': 'event', drag: 'event', 'key:f': 'event', 'middle-click': 'event',
        'middle-drag': false, 'right-drag': false, 'touch-double-tap': false, 'touch-drag': 'event', 'touch-hold-drag': false,
        'touch-pinch': 'event', 'touch-tap': 'event', wheel: 'event',
      },
    });
    const before = await read(page);
    const id = kind === 'scatter' || kind === 'line' ? 'y' : kind === 'map' ? 'map' : 'x';

    await page.mouse.click(300, 200);
    expect((await read(page)).events).toEqual([`drag start ${id}`, `drag cancel ${id}`, `click commit ${id}`]);
    await page.mouse.click(300, 200, { button: 'middle' });
    expect((await read(page)).events).toEqual([`middle-click commit ${id}`]);
    await page.mouse.move(300, 200);
    await page.mouse.down();
    await page.mouse.move(360, 220, { steps: 3 });
    await page.mouse.up();
    expect((await read(page)).events).toEqual([`drag start ${id}`, `drag preview ${id}`, `drag commit ${id}`]);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(300, 120, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    await page.mouse.wheel(0, 30);
    expect((await read(page)).events).toEqual([`wheel commit ${id} 30`]);
    await page.mouse.dblclick(300, 200);
    expect((await read(page)).events.at(-1)).toBe(`double-click commit ${id}`);

    await page.waitForTimeout(350);
    await tap([300, 200]);
    await tap([300, 200]);
    expect((await read(page)).events).toEqual([`touch-tap commit ${id}`, `touch-tap commit ${id}`]);
    // Without an action for the hold, a slow start still drags.
    for (const hold of [0, HOLD]) {
      await swipe([300, 200], [340, 260], hold);
      expect((await read(page)).events).toEqual([`touch-drag start ${id}`, `touch-drag preview ${id}`, `touch-drag commit ${id}`]);
    }
    await touch('touchStart', [300, 200]);
    await touch('touchStart', [300, 200], [300, 260]);
    await slide([[300, 200], [300, 260]], [[300, 180], [300, 300]]);
    await touch('touchEnd');
    const { events, view } = await read(page);
    expect(events[0]).toBe(`touch-pinch start ${id} 1.0`);
    expect(events.at(-1)).toBe(`touch-pinch commit ${id} 2.0`);
    expect(view).toEqual(before.view);
  });

  test(`${kind} keeps finger gestures that need a held key`, async ({ page }) => {
    await open(page, kind, { gestures: { 'shift+touch-drag': 'event', 'touch-drag': false, 'touch-hold-drag': false } });
    const swipeWith = async (modifiers: number) => {
      const send = (type: 'touchEnd' | 'touchMove' | 'touchStart', ...touchPoints: { x: number; y: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { modifiers, touchPoints, type });
      await send('touchStart', { x: 300, y: 200 });
      for (let step = 1; step <= 4; step += 1) await send('touchMove', { x: 300 + step * 10, y: 200 });
      await send('touchEnd');
      return (await read(page)).events.filter((event) => event.startsWith('touch-drag')).length;
    };
    expect(await swipeWith(0)).toBe(0);
    expect(await swipeWith(8)).toBeGreaterThan(1);
  });

  test(`${kind} leaves typed letters in a field next to it`, async ({ page }) => {
    await open(page, kind, { gestures: { 'key:f': 'clear', 'key:g': 'event' } });
    await page.evaluate(() => document.querySelector('#host')!.append(document.createElement('input')));
    await page.locator('#host > input').focus();
    await page.keyboard.type('fg');
    expect(await page.locator('#host > input').inputValue()).toBe('fg');
    expect((await read(page)).events).toEqual([]);
    await page.locator('#host > input').evaluate((input) => input.remove());
  });

  test(`${kind} finishes a pinch after its held key was released`, async ({ page }) => {
    await open(page, kind, { gestures: { 'shift+touch-pinch': 'event' } });
    const { view } = await read(page);
    const send = (type: 'touchEnd' | 'touchMove' | 'touchStart', modifiers: number, ...ys: number[]) =>
      cdp.send('Input.dispatchTouchEvent', { modifiers, touchPoints: ys.map((y) => ({ x: 300, y })), type });
    await send('touchStart', 8, 200);
    await send('touchStart', 8, 200, 260);
    await send('touchMove', 8, 190, 280);
    await send('touchMove', 0, 180, 300);
    await send('touchEnd', 0);
    const result = await read(page);
    expect(result.events[0]).toContain('touch-pinch start');
    expect(result.events.at(-1)).toContain('touch-pinch commit');
    expect(result.view).toEqual(view);
  });

  test(`${kind} lets the page scroll when asked to`, async ({ page }) => {
    await page.evaluate(() => { document.body.style.height = '2000px'; });
    await open(page, kind);
    await swipe([300, 300], [300, 120]);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await page.evaluate(async (path) => (await import(path)).close(), fixture);

    await open(page, kind, { pageScroll: true });
    const before = await read(page);
    // Next to an axis and on it.
    await swipe([500, 300], [500, 220]);
    await swipe([20, 300], [20, 220]);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(80);
    expect(await read(page)).toEqual({ events: expect.not.arrayContaining(['view commit']), view: before.view });
    // The page still glides after a swipe.
    await page.waitForTimeout(900);
    await page.evaluate(() => scrollTo(0, 0));
    if (kind === 'parallel') return;
    await swipe([300, 200], [500, 220]);
    expect((await read(page)).events).toContain('view commit');
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
}

test('a second finger or the browser ends a drag without a result', async ({ page }) => {
  await open(page, 'scatter');
  const { view } = await read(page);
  await touch('touchStart', [300, 200]);
  await slide([[300, 200]], [[400, 300]]);
  await touch('touchCancel');
  expect(await read(page)).toEqual({ events: ['cancel'], view });
  await touch('touchStart', [300, 200]);
  await slide([[300, 200]], [[360, 240]]);
  await touch('touchStart', [360, 240], [460, 240]);
  await touch('touchEnd');
  expect((await read(page)).events[0]).toBe('cancel');
});

test('text cannot be selected while a finger is on a plot', async ({ page }) => {
  await open(page, 'scatter');
  const selectable = () => page.evaluate(() => getComputedStyle(document.elementFromPoint(300, 200)!).userSelect);
  expect(await selectable()).toBe('auto');
  await touch('touchStart', [300, 200]);
  expect(await selectable()).toBe('none');
  await touch('touchEnd');
  expect(await selectable()).toBe('auto');
});

test('a tap beside a reference line shows it, and only a drag moves it', async ({ page }) => {
  await open(page, 'scatter', { referenceLine: 0.52 });
  const x = 104 + 0.52 * 684;
  await tap([x + 14, 200]);
  expect((await read(page)).events).toEqual(['line details']);
  await swipe([x + 14, 200], [x + 14 + 68.4, 200]);
  const { events } = await read(page);
  expect(events.slice(0, 2)).toEqual(['line hide', 'line start 0.52']);
  // The line keeps its distance to the finger.
  expect(events).toContain('line commit 0.62');
  await tap([104 + 0.62 * 684, 200]);
  expect((await read(page)).events).toEqual(['line details']);
  await swipe([200, 100], [300, 260]);
  const zoomed = await read(page);
  expect(zoomed.events).toContain('line hide');
  // The navigator stays where a second finger ends its drag.
  await touch('touchStart', [250, 370]);
  await slide([[250, 370]], [[330, 370]]);
  await touch('touchStart', [330, 370], [430, 370]);
  await touch('touchEnd');
  const moved = await read(page);
  expect(moved.events.at(-1)).toBe('view commit');
  expect(moved.view.x.min).toBeGreaterThan(zoomed.view.x.min);
});

test('the mouse leaves a reference line, but not the one of a tap', async ({ page }) => {
  await open(page, 'scatter', { gestures: { move: 'event' }, referenceLine: 0.52 });
  const x = 104 + 0.52 * 684;
  await page.mouse.move(x, 200);
  expect((await read(page)).events).toContain('line details');
  await page.mouse.move(x + 60, 200);
  expect((await read(page)).events).toEqual(['move commit y', 'line hide', 'cursor default']);
  await tap([x + 14, 200]);
  await page.mouse.move(x + 70, 200);
  expect((await read(page)).events).toEqual(['line details', 'move commit y']);
});

test('Shift shows other details only while it is held, also after a click', async ({ page }) => {
  for (const kind of ['scatter', 'line', 'histogram'] as const) {
    await open(page, kind, { gestures: { click: 'inspect' } });
    const y = kind === 'histogram' ? 340 : 200;
    await page.mouse.click(400, y);
    await page.mouse.move(514, y);
    await read(page);
    await page.keyboard.down('Shift');
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.keyboard.up('Shift');
    expect((await read(page)).events).toContain('hide');
    if (kind !== 'histogram') await page.evaluate(async (path) => (await import(path)).close(), fixture);
  }
});

test('a click that only reports keeps details on a button that measures', async ({ page }) => {
  await open(page, 'scatter', { gestures: { click: 'inspect', 'right-click': 'event', 'right-drag': 'measure' } });
  await page.mouse.click(400, 200);
  await read(page);
  await page.mouse.click(514, 200, { button: 'right' });
  expect((await read(page)).events).toEqual(['right-click commit y']);
  await page.mouse.move(514, 200);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(580, 200, { steps: 3 });
  expect((await read(page)).events).toContain('show');
  await page.mouse.up({ button: 'right' });
});

test('the navigator hides what a click shows, and a click hides a line', async ({ page }) => {
  await open(page, 'scatter', {
    gestures: { click: 'inspect', drag: false, 'right-click': 'inspect' }, referenceLine: 0.52,
  });
  await page.mouse.click(104 + 0.52 * 684 + 3, 200, { button: 'right' });
  await page.mouse.move(600, 260);
  expect((await read(page)).events).toEqual(expect.arrayContaining(['line details', 'line hide', 'show']));
  await page.mouse.move(500, 370);
  await page.mouse.down();
  await page.mouse.move(520, 370, { steps: 3 });
  await page.mouse.up();
  expect((await read(page)).events).toContain('hide');
});

test('the navigator comes before a measurement on the left button', async ({ page }) => {
  await open(page, 'scatter', { gestures: { drag: 'measure' } });
  await page.mouse.move(400, 370);
  await page.mouse.down();
  await page.mouse.move(460, 370, { steps: 3 });
  await page.mouse.up();
  expect((await read(page)).events).toContain('view commit');
});

for (const kind of kinds) {
  test(`${kind} keeps the finger that stays after a pinch, and ignores fingers that rest`, async ({ page }) => {
    await page.evaluate(() => { document.body.style.height = '2000px'; });
    await open(page, kind);
    const { view } = await read(page);
    const fingers: Point[] = [[300, 150], [300, 250]];
    await touch('touchStart', fingers[0]!);
    await touch('touchStart', ...fingers);
    await touch('touchEnd');
    expect(await read(page)).toEqual({ events: [], view });

    await touch('touchStart', fingers[0]!);
    await touch('touchStart', ...fingers);
    await slide(fingers, [[300, 120], [300, 300]]);
    await touch('touchEnd', [300, 120]);
    await slide([[300, 120]], [[300, 20]]);
    await touch('touchEnd');
    expect((await read(page)).events.at(-1)).toBe('view commit');
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  test(`${kind} leaves what it shows alone while it only reports`, async ({ page }) => {
    await open(page, kind, {
      gestures: { 'middle-drag': 'pan', move: 'event', 'right-click': 'event', 'right-drag': 'event', 'touch-drag': 'event', 'touch-pinch': 'event' },
    });
    const target: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await tap(target);
    await expect.poll(async () => (await read(page)).events).toEqual(['show']);
    await swipe([300, 200], [340, 260]);
    await touch('touchStart', [300, 200]);
    await touch('touchStart', [300, 200], [300, 260]);
    await slide([[300, 200], [300, 260]], [[300, 180], [300, 300]]);
    await touch('touchEnd');
    expect((await read(page)).events).not.toContain('hide');
    // A drag that comes back is no click.
    await page.mouse.move(300, 200);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(360, 200, { steps: 3 });
    await page.mouse.move(300, 200, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    const { events } = await read(page);
    expect(events.filter((entry) => entry.startsWith('right-'))).toEqual([
      expect.stringContaining('start'), expect.stringContaining('preview'), expect.stringContaining('commit'),
    ]);
    expect(events).not.toContain('hide');
  });

  test(`${kind} hides what a move shows when the mouse leaves, but not what a click shows`, async ({ page }) => {
    await open(page, kind, { gestures: { click: 'inspect', move: 'inspect' } });
    const [x, y]: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await page.mouse.move(x, y);
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.mouse.move(400, 590);
    expect((await read(page)).events.at(-1)).toBe('hide');
    await page.mouse.move(x, y);
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.mouse.click(x, y);
    await page.waitForTimeout(100);
    await read(page);
    await page.mouse.move(400, 590);
    expect((await read(page)).events).not.toContain('hide');
  });

  test(`${kind} keeps what a click shows until something else happens`, async ({ page }) => {
    await open(page, kind, { gestures: { click: 'inspect', drag: 'pan', 'right-click': 'event', 'right-drag': false } });
    const [x, y]: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await page.mouse.click(x, y);
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.mouse.click(x, y, { button: 'right' });
    await page.mouse.move(x - 20, y - 5, { steps: 3 });
    const { events } = await read(page);
    expect(events).not.toContain('hide');
    expect(events[0]).toContain('right-click commit');
    // Away and back is a pan and no click.
    await page.mouse.down();
    await page.mouse.move(x - 120, y, { steps: 3 });
    await page.mouse.move(x - 20, y - 5, { steps: 3 });
    await page.mouse.up();
    await page.mouse.move(x - 22, y - 5);
    const after = (await read(page)).events;
    expect(after).toContain('hide');
    expect(after).not.toContain('show');
  });

  test(`${kind} keeps what is shown while a click only reports and Shift is released`, async ({ page }) => {
    await open(page, kind, { gestures: { click: 'event', move: 'event', 'shift+click': 'inspect', 'shift+move': 'event' } });
    const [x, y]: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await page.keyboard.down('Shift');
    await page.mouse.click(x, y);
    await expect.poll(async () => (await read(page)).events).toContain('show');
    await page.keyboard.up('Shift');
    await page.mouse.click(x, y);
    await page.mouse.move(x - 5, y);
    const { events } = await read(page);
    expect(events).not.toContain('hide');
    expect(events.some((entry) => entry.startsWith('click commit'))).toBe(true);
    // Now the press drags.
    await page.mouse.down();
    await page.mouse.move(x - 60, y - 40, { steps: 3 });
    expect((await read(page)).events).toContain('hide');
    await page.mouse.up();
  });

  test(`${kind} keeps what a tap shows until something else happens`, async ({ page }) => {
    await open(page, kind, {
      gestures: { drag: false, move: 'event', 'right-click': 'event', 'right-drag': false, wheel: 'zoom' },
    });
    const [x, y]: Point = kind === 'parallel' ? [790, 192] : [400, kind === 'histogram' ? 340 : 200];
    await tap([x, y]);
    await expect.poll(async () => (await read(page)).events).toEqual(['show']);
    await page.mouse.move(x - 20, y);
    await page.mouse.click(x - 20, y, { button: 'right' });
    await page.mouse.click(x - 30, y);
    expect((await read(page)).events).not.toContain('hide');
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await read(page)).events).toContain('hide');
  });

  test(`${kind} reports each move once`, async ({ page }) => {
    await open(page, kind, { gestures: { 'shift+move': 'event' } });
    await page.mouse.move(300, 200);
    await page.keyboard.down('Shift');
    expect((await read(page)).events).toEqual([]);
    await page.mouse.move(310, 200);
    await page.mouse.move(310, 590);
    await page.keyboard.up('Shift');
    expect((await read(page)).events.filter((entry) => entry.startsWith('move'))).toHaveLength(1);
  });

  test(`${kind} ignores key events without a key`, async ({ page }) => {
    await open(page, kind);
    await page.evaluate(() => {
      for (const type of ['keydown', 'keyup']) dispatchEvent(new Event(type));
    });
  });
}

for (const kind of ['scatter', 'line', 'histogram'] as const) {
  test(`${kind} ends a finger pan where it is, and the lasso with its key`, async ({ page }) => {
    await open(page, kind, { gestures: { 'shift+key:l': 'lasso', 'touch-drag': 'pan' } });
    const { view } = await read(page);
    await touch('touchStart', [300, 200]);
    await slide([[300, 200]], [[360, 200]]);
    await touch('touchStart', [360, 200], [460, 200]);
    await touch('touchEnd');
    const panned = await read(page);
    expect(panned.events).toEqual(['view preview', 'view commit']);
    expect(panned.view.x.min).toBeLessThan(view.x.min);

    await page.keyboard.down('Shift');
    await page.keyboard.down('L');
    await page.keyboard.up('Shift');
    await page.keyboard.up('L');
    await page.mouse.move(300, 100);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(400, 160, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    expect((await read(page)).events).toContain('rectangle');
  });
}

test('a double tap hides the line of its first tap', async ({ page }) => {
  await open(page, 'parallel');
  await swipe([10, 100], [10, 260]);
  await read(page);
  await tap([790, 192]);
  await tap([790, 192]);
  await expect.poll(async () => (await read(page)).events.at(-1)).toBe('undo');
  expect(await page.evaluate(async (path) => (await import(path)).inspecting(), fixture)).toBe(false);
});

test('a finger moves a brush and its ends, and a double tap removes it', async ({ page }) => {
  await open(page, 'parallel');
  await swipe([700, 120], [700, 260], HOLD);
  const band = page.locator('.parallel-fast-axis-brush-band');
  await expect(band).toBeVisible();
  const box = async () => (await band.boundingBox())!;
  const first = await box();
  const x = first.x + first.width / 2;
  // Beside the handle, where only a finger still reaches it.
  await swipe([x, first.y - 12], [x, first.y - 52]);
  await expect.poll(async () => (await box()).height).toBeGreaterThan(first.height + 25);
  const taller = await box();
  const middle = taller.y + taller.height / 2;
  await swipe([x, middle], [x, middle + 30]);
  await expect.poll(async () => (await box()).y).toBeGreaterThan(taller.y + 20);
  expect((await box()).height).toBeCloseTo(taller.height, 0);
  await page.waitForTimeout(550);
  await tap([x, middle]);
  await tap([x, middle]);
  await expect(band).toHaveCount(0);
});
