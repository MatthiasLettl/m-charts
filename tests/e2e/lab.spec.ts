import { expect as baseExpect, test, type Page } from '@playwright/test';

const HAS_GPU = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
// Without a graphics card every picture takes long.
const expect = HAS_GPU ? baseExpect : baseExpect.configure({ timeout: 20_000 });
test.beforeEach(() => { if (!HAS_GPU) test.slow(); });
const RENDERERS = HAS_GPU ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const;
/** Of those that this browser offers. */
const FEWEST_STARS = HAS_GPU ? '1000000' : '200000';
const EXPERIMENTS = [
  ['galaxy', 'Fly into a galaxy'], ['test', 'Device test'], ['rules', 'Your rules'], ['wall', 'Chart wall'], ['word', 'Write with points'],
  ['stream', 'Data stream'], ['globe', 'Globe'], ['lines', /lines$/u],
] as const;

/** Without the first flight, and with the fewest rows. */
async function open(page: Page, query: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/lab?${query}`);
}
/** The chart tells what it draws with only once it runs. */
const ready = (page: Page) => expect(page.getByTestId('lab-stage').locator('canvas').first()).toBeVisible({ timeout: 30_000 });
const isBusy = (page: Page) => page.getByTestId('lab-stage').locator('progress');

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (['error', 'warning'].includes(message.type()) && !/GPU stall|ReadPixels|No available adapters/u.test(message.text())) problems.push(message.text()); });
  return problems;
}

type Clip = { height: number; width: number; x: number; y: number };
/** All pixels of the stage or of a part of the page, as red, green, blue and alpha. */
async function readPixels(page: Page, clip?: Clip): Promise<Buffer> {
  const picture = (await (clip === undefined ? page.getByTestId('lab-stage').screenshot() : page.screenshot({ clip }))).toString('base64');
  return Buffer.from(await page.evaluate(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const blob = new Blob([data]);
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(',')[1]!);
      reader.readAsDataURL(blob);
    });
  }, picture), 'base64');
}
/** Whether something other than the background is there. */
async function countColors(page: Page, clip?: Clip): Promise<number> {
  const pixels = await readPixels(page, clip);
  const colors = new Set<number>();
  for (let at = 0; at < pixels.length; at += 4) colors.add(pixels.readUInt32LE(at));
  return colors.size;
}
/** How much the pixels differ from white, on average per pixel. */
async function measureInk(page: Page, clip: Clip): Promise<number> {
  const pixels = await readPixels(page, clip);
  let ink = 0;
  for (let at = 0; at < pixels.length; at += 4) ink += 765 - pixels[at]! - pixels[at + 1]! - pixels[at + 2]!;
  return ink * 4 / pixels.length;
}
/** How many pixels have almost this color. */
async function countNear(page: Page, clip: Clip, color: readonly number[]): Promise<number> {
  const pixels = await readPixels(page, clip);
  let count = 0;
  for (let at = 0; at < pixels.length; at += 4) if (color.every((part, index) => Math.abs(pixels[at + index]! - part) < 40)) count += 1;
  return count;
}

for (const renderer of RENDERERS) {
  for (const [experiment, title] of EXPERIMENTS) {
    test(`${experiment} draws with ${renderer}, and asks for nothing once it runs`, async ({ page }) => {
      const problems = watch(page);
      await open(page, `experiment=${experiment}&renderer=${renderer}&points=${{ galaxy: FEWEST_STARS, word: 'small' }[experiment as string] ?? ''}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await ready(page);
      await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
      await expect.poll(() => countColors(page), { timeout: 20_000 }).toBeGreaterThan(40);
      const requests: string[] = [];
      page.on('request', (request) => { if (!request.url().startsWith('blob:') && !request.url().includes('/src/data/lab/')) requests.push(request.url()); });
      await page.getByTestId('lab-hud').click();
      await expect(page.getByTestId('lab-diagnosis')).toContainText(renderer === 'webgpu' ? 'WebGPU' : 'WebGL2');
      await page.waitForTimeout(500);
      expect(requests).toEqual([]);
      expect(problems).toEqual([]);
    });
  }
}

test('the billion counts every star once, in the picture and in a lasso', async ({ page }) => {
  test.skip(!HAS_GPU, 'Needs WebGPU.');
  const problems = watch(page);
  await open(page, 'experiment=billion&points=100000000');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Every star counts');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => countColors(page), { timeout: 20_000 }).toBeGreaterThan(1000);
  await page.getByTestId('lab-hud').click();
  await expect(page.getByTestId('lab-diagnosis')).toContainText(/\d+,\d+,\d+ stars in \d+ ms/u);
  await page.getByTestId('lab-hud').click();
  await page.getByTestId('lab-tool').getByText('Lasso').click();
  await page.mouse.move(540, 300);
  await page.mouse.down();
  for (const [x, y] of [[640, 260], [760, 300], [780, 420], [640, 480], [520, 420]] as const) await page.mouse.move(x, y, { steps: 6 });
  // The number is there before the shape is complete.
  const selected = page.getByTestId('lab-selected');
  await expect(selected).toContainText(/\d+,\d+ stars selected/u);
  await page.mouse.up();
  await expect(page.getByTestId('lab-outline')).toBeVisible();
  const outline = page.getByTestId('lab-outline').locator('path');
  const before = await outline.getAttribute('d');
  const text = (await selected.textContent())!.split(' ')[0]!;
  await page.mouse.wheel(0, -300);
  await expect.poll(() => outline.getAttribute('d')).not.toBe(before);
  await expect(selected).toContainText(text);
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.getByTestId('lab-outline')).toHaveCount(0);

  // Shapes that share an edge have every star between them, and only once. A picture of a part of the sky does not count stars that the last chunk has no room for.
  const { counts, rests } = await page.evaluate(async () => {
    const path = '/src/routes/lab/billion/starPicture.ts';
    const { createStarPicture } = await import(/* @vite-ignore */ path) as typeof import('../../apps/demo/src/routes/lab/billion/starPicture.ts');
    const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
    const ignore = () => {};
    let tell: (count: number) => void = ignore;
    const stars = await createStarPicture(document.createElement('canvas'), device, 2_345_678, { isLight: false, onCounted: ({ stars: read }) => { tell(read); }, onFrame: ignore, onProgress: ignore, signal: new AbortController().signal });
    const edge = Array.from({ length: 60 }, (_, index) => ({ x: Math.sin(index * 1.7) * 0.4, y: index / 5 - 6 }));
    const [left, right] = [-6, 6].map((x) => [{ x, y: -6 }, ...edge, { x, y: 5.8 }]);
    const found = [];
    for (const corners of [left!, right!]) found.push((await stars.select(corners)).stars);
    const read: number[] = [];
    for (const place of [{ span: 20, x: 0, y: 0 }, ...[-1, 1].flatMap((x) => [-1, 1].map((y) => ({ span: 2, x, y })))]) {
      const next = new Promise<number>((resolve) => { tell = resolve; });
      stars.show(place);
      read.push(await next);
    }
    stars.dispose();
    return { counts: found, rests: read.map((count) => count === 2_345_678 ? 'all' : count % 16_384) };
  });
  expect(rests[0]).toBe('all');
  expect(rests).toContain(2_345_678 % 16_384);
  expect(new Set(rests)).toEqual(new Set(['all', 0, 2_345_678 % 16_384]));
  expect(Math.min(...counts)).toBeGreaterThan(500_000);
  expect(counts[0]! + counts[1]!).toBe(2_345_678);
  expect(problems).toEqual([]);
});

test('the billion says that it needs WebGPU', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'gpu', { get: () => ({ requestAdapter: () => Promise.resolve(null) }) }); });
  await open(page, 'experiment=billion');
  await expect(page.getByTestId('lab-unsupported')).toContainText('needs WebGPU');
  await page.getByTestId('lab-unsupported').getByRole('link', { name: 'Galaxy' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fly into a galaxy');
});

test('changing the experiment ends the last one completely', async ({ page }) => {
  await page.addInitScript(() => {
    const counts = { workers: 0 };
    Object.assign(window, { counts });
    window.Worker = class extends Worker {
      constructor(...values: ConstructorParameters<typeof Worker>) { super(...values); counts.workers += 1; }
      override terminate() { counts.workers -= 1; super.terminate(); }
    };
  });
  const problems = watch(page);
  await open(page, 'experiment=lines&renderer=webgl2');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0);
  const state = () => page.evaluate(() => ({
    canvases: document.querySelectorAll('canvas').length, workers: (window as unknown as { counts: { workers: number } }).counts.workers,
  }));
  const before = await state();
  const tabs = page.getByRole('navigation', { name: 'Experiments' });
  // Some end while they still start.
  for (const [index, name] of ['Galaxy', 'Your rules', 'Chart wall', 'Globe', 'Data stream', 'Write with points', 'Device test', 'Globe', 'Galaxy', '10,000 lines'].entries()) {
    await tabs.getByRole('link', { name }).click();
    if (index % 3 === 0) await ready(page);
    else await page.waitForTimeout(80);
  }
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0);
  await expect.poll(state).toEqual(before);
  expect(problems).toEqual([]);
});

test('the galaxy moves with the keyboard, the wheel and the buttons, and a lasso selects', async ({ page }) => {
  await open(page, `renderer=webgl2&points=${FEWEST_STARS}`);
  await expect(page.getByTestId('lab-caption')).toHaveText('Now you.');
  await expect(page.getByTestId('lab-caption')).toHaveCount(0);
  // Around the middle, where nothing else lies on the picture.
  const picture = async () => (await page.screenshot({ clip: { height: 180, width: 360, x: 460, y: 260 } })).toString('base64');
  await page.waitForTimeout(1000);
  const home = await picture();
  const isHome = async () => (await picture()) === home;
  await page.getByTestId('lab-plot').focus();
  for (let press = 0; press < 8; press += 1) await page.keyboard.press('+');
  await expect.poll(isHome).toBe(false);
  await page.keyboard.press('0');
  await expect.poll(isHome).toBe(true);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -800);
  await expect.poll(isHome).toBe(false);
  if (HAS_GPU) {
    // Far out, there are still stars at the edge.
    for (let turn = 0; turn < 10; turn += 1) await page.mouse.wheel(0, 800);
    await page.waitForTimeout(500);
    const edge = { height: 300, width: 60, x: 0, y: 260 };
    expect(await countColors(page, edge)).toBeGreaterThan(20);
    // Also not after the window got wider.
    const before = page.viewportSize()!;
    await page.setViewportSize({ height: before.height, width: 700 });
    for (let turn = 0; turn < 10; turn += 1) await page.mouse.wheel(0, 800);
    await page.waitForTimeout(500);
    await page.setViewportSize(before);
    await page.waitForTimeout(500);
    expect(await countColors(page, edge)).toBeGreaterThan(20);
  }
  await page.getByRole('button', { name: 'Whole galaxy' }).click();
  await expect.poll(isHome, { timeout: 10_000 }).toBe(true);

  await page.getByTestId('lab-tool').getByText('Lasso').click();
  await page.mouse.move(540, 300);
  await page.mouse.down();
  for (const [x, y] of [[740, 300], [740, 450], [540, 450], [540, 310]] as const) await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('lab-selected')).toContainText('stars selected');
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.getByTestId('lab-selected')).toHaveCount(0);
});

test('a rule changes the stars and the code', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 1440 });
  await open(page, 'experiment=rules&renderer=webgl2');
  const code = page.getByTestId('lab-code').filter({ visible: true });
  await expect(code).toContainText("field: 'kelvin', op: 'gt', value: 9000");
  await ready(page);
  await page.getByRole('slider').first().press('End');
  await expect(code).not.toContainText('value: 9000');
  await page.getByTestId('lab-drag-choice').getByText('zooms').click();
  await expect(code).toContainText("drag: { action: 'zoom'");
  // Phones unfold it below the controls.
  await page.setViewportSize({ height: 844, width: 390 });
  await expect(code).toHaveCount(0);
  await page.getByTestId('lab-code-fold').locator('summary').click();
  await expect(code).toContainText("field: 'kelvin'");
});

test('dragging zooms into the drawn box, also in a rule', async ({ page }) => {
  test.skip(!HAS_GPU, 'Ten million stars take long without a graphics card.');
  await page.setViewportSize({ height: 800, width: 1440 });
  await open(page, 'experiment=rules&renderer=webgl2');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  // Between the arms and the edge of the picture there are few stars.
  const edge = { height: 300, width: 100, x: 40, y: 330 };
  await page.waitForTimeout(1000);
  const before = await measureInk(page, edge);
  await page.getByTestId('lab-drag-choice').getByText('zooms').click();
  await page.mouse.move(640, 370);
  await page.mouse.down();
  await page.mouse.move(800, 450, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => measureInk(page, edge)).toBeGreaterThan(before * 2);
  // And back, also out of a small box.
  await page.mouse.dblclick(640, 370);
  await expect.poll(() => measureInk(page, edge)).toBeLessThan(before * 1.5);
});

test('a word stays in the address, and the point cloud stays a word', async ({ page }) => {
  await open(page, 'experiment=word&renderer=webgl2&word=Hallo&points=small');
  await expect(page.getByTestId('lab-word-points').getByRole('radio', { checked: true })).toHaveText('100K');
  await ready(page);
  const input = page.getByRole('textbox');
  await expect(input).toHaveValue('Hallo');
  await input.fill('Grüße');
  await expect(page).toHaveURL(/word=Gr%C3%BC%C3%9Fe/u);
});

test('the device test finishes with numbers to copy', async ({ context, page }) => {
  test.setTimeout(150_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, 'experiment=test&renderer=webgl2');
  await page.getByTestId('lab-test-start').click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  await expect(page.getByTestId('lab-test-result')).toContainText(/points|much for this device/u, { timeout: 140_000 });
  await page.getByTestId('lab-test-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/m-charts · Device test[\s\S]*fps, slowest[\s\S]*\/lab\?experiment=test/u);
  // It is no crash.
  await page.reload();
  await expect(page.getByTestId('lab-test-start')).toBeVisible();
  await expect(page.getByTestId('lab-test-result')).toHaveCount(0);
});

test('the device test stops within a second, and when the page is hidden', async ({ page }) => {
  await open(page, 'experiment=test&renderer=webgl2');
  await page.getByTestId('lab-test-start').click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  await page.waitForTimeout(600);
  // From the moment a hand wants to, not from the moment the page listens.
  const wanted = Date.now();
  await page.getByTestId('lab-test-cancel').click();
  await expect(page.getByTestId('lab-test-result')).toContainText(/cancelled/iu);
  expect(Date.now() - wanted).toBeLessThan(HAS_GPU ? 1500 : 4000);

  await page.getByRole('button', { name: 'Test again' }).click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByTestId('lab-test-result')).toHaveText('The test stopped because the page was hidden.');

  await page.reload();
  await page.getByTestId('lab-test-start').click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  await page.waitForTimeout(300);
  // The bars of a phone come and go. The points keep their room.
  const canvas = page.getByTestId('lab-stage').locator('canvas').first();
  const getHeight = () => canvas.evaluate((element) => element.clientHeight);
  const height = await getHeight();
  await page.setViewportSize({ height: 660, width: 1280 });
  await page.waitForTimeout(300);
  expect(await getHeight()).toBe(height);
  await expect(page.getByTestId('lab-test-result')).toHaveCount(0);
  await page.setViewportSize({ height: 720, width: 900 });
  await expect(page.getByTestId('lab-test-result')).toHaveText('The test stopped because the size of the chart or the screen changed.');
  // Another screen has other pixels at the same size.
  await page.getByRole('button', { name: 'Test again' }).click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setDeviceMetricsOverride', { deviceScaleFactor: 1.5, height: 720, mobile: false, width: 900 });
  await expect(page.getByTestId('lab-test-result')).toHaveText('The test stopped because the size of the chart or the screen changed.');
});

test('after a crash, the device test shows the results so far and where it ended', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, 'experiment=test&renderer=webgl2');
  await page.getByTestId('lab-test-start').click();
  await expect(page.getByTestId('lab-test-live').getByRole('row')).not.toHaveCount(0, { timeout: 60_000 });
  // Only a browser that closes the page leaves this behind.
  const left = await page.evaluate(() => sessionStorage.getItem('m-charts-lab-test')!);
  await page.goto('/');
  await page.evaluate((result) => sessionStorage.setItem('m-charts-lab-test', result), left);
  await open(page, 'experiment=test&renderer=webgl2');
  await expect(page.getByTestId('lab-test-result')).toContainText(/Limit reached: smooth up to|too much for this device/u);
  await expect(page.getByTestId('lab-test-card')).toContainText('the browser closed the page');
  await page.reload();
  await expect(page.getByTestId('lab-test-start')).toBeVisible();
  await expect(page.getByTestId('lab-test-result')).toHaveCount(0);
});

/** While `isFull` is set, the browser has no memory for rows. */
const limitMemory = (page: Page, isFull: boolean) => page.addInitScript((isFullAtStart) => {
  Object.assign(window, { isFull: isFullAtStart });
  window.SharedArrayBuffer = new Proxy(SharedArrayBuffer, {
    construct(target, values, newTarget) {
      if ((window as unknown as { isFull: boolean }).isFull && values[0] > 100_000) throw new RangeError('Array buffer allocation failed');
      return Reflect.construct(target, values, newTarget) as object;
    },
  });
}, isFull);

test('too little memory and a lost graphics card end in words or in a new start', async ({ page }) => {
  await limitMemory(page, true);
  await open(page, `renderer=webgl2&points=${FEWEST_STARS}`);
  await expect(page.getByRole('alert')).toContainText('The memory of this browser is not enough');
  await page.evaluate(() => { Object.assign(window, { isFull: false }); });
  await page.getByRole('button', { name: 'Try again' }).click();
  await ready(page);
  await expect(page.getByRole('alert')).toHaveCount(0);

  const first = await page.getByTestId('lab-stage').locator('canvas').first().elementHandle();
  await page.evaluate(() => {
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>('[data-testid="lab-stage"] canvas')) canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect.poll(() => first!.evaluate((canvas) => canvas.isConnected), { timeout: 10_000 }).toBe(false);
  await ready(page);
  await expect.poll(() => countColors(page), { timeout: 20_000 }).toBeGreaterThan(40);
});

for (const experiment of ['galaxy', 'wall', 'globe', 'stream', 'lines']) {
  test(`${experiment} says so when the graphics card does not come back`, async ({ page }) => {
    test.skip(!HAS_GPU, 'Needs WebGPU.');
    await page.addInitScript(() => {
      const find = GPU.prototype.requestAdapter;
      let isGone = false;
      let unplug = () => {};
      // A device that a page destroys itself counts as given up, so this one tells of a real loss.
      const lost = new Promise<GPUDeviceLostInfo>((resolve) => {
        unplug = () => {
          isGone = true;
          resolve({ message: 'The graphics card is gone.', reason: 'unknown' } as GPUDeviceLostInfo);
        };
      });
      Object.defineProperty(GPUDevice.prototype, 'lost', { get: () => lost });
      GPU.prototype.requestAdapter = function requestAdapter(options) { return isGone ? Promise.resolve(null) : find.call(this, options); };
      Object.assign(window, { unplug });
    });
    await open(page, `experiment=${experiment}&renderer=webgpu&points=${experiment === 'galaxy' ? FEWEST_STARS : ''}`);
    await ready(page);
    await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('lab-hud')).toBeVisible();
    await page.evaluate(() => (window as unknown as { unplug: () => void }).unplug());
    await expect(page.getByRole('alert')).toContainText('Something went wrong');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
}

test('stars that nobody wants any more stay away', async ({ page }) => {
  await page.addInitScript(() => {
    const state = { held: null as (() => void)[] | null };
    Object.assign(window, { state });
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = function (this: Worker, ...values: Parameters<typeof postMessage>) {
      if (state.held !== null && (values[0] as { kind?: string }).kind === 'star-colors') state.held.push(() => postMessage.apply(this, values));
      else postMessage.apply(this, values);
    } as typeof postMessage;
  });
  type State = { state: { held: (() => void)[] | null } };
  await open(page, `renderer=webgl2&points=${FEWEST_STARS}`);
  await ready(page);
  await expect(page.getByTestId('lab-arriving')).toHaveCount(0);
  const stars = page.getByTestId('lab-points');
  const first = stars.getByRole('radio', { checked: true });
  const before = (await first.textContent())!;
  await page.evaluate(() => { (window as unknown as State).state.held = []; });
  await stars.getByRole('radio', { checked: false }).first().click();
  await expect.poll(() => page.evaluate(() => (window as unknown as State).state.held!.length)).toBeGreaterThan(0);
  await stars.getByText(before, { exact: true }).click();
  await expect(first).toHaveText(before);
  await page.getByTestId('lab-hud').click();
  const facts = page.getByTestId('lab-diagnosis');
  await expect(facts).toContainText(`${Number(FEWEST_STARS).toLocaleString('en')} stars`);
  await page.evaluate(async () => {
    const { state } = window as unknown as State;
    const held = state.held!;
    state.held = null;
    for (const send of held) send();
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });
  await expect(facts).toContainText(`${Number(FEWEST_STARS).toLocaleString('en')} stars`);
});

test('a canceled lasso over the billion stays away when its number arrives', async ({ page }) => {
  test.skip(!HAS_GPU, 'Needs WebGPU.');
  await page.addInitScript(() => {
    const state = { waiting: 0, wall: null as Promise<void> | null };
    Object.assign(window, { state });
    const { mapAsync } = GPUBuffer.prototype;
    GPUBuffer.prototype.mapAsync = async function (this: GPUBuffer, ...values) {
      await mapAsync.apply(this, values);
      if (state.wall === null) return;
      state.waiting += 1;
      await state.wall;
    };
  });
  type State = { open: () => void; state: { waiting: number; wall: Promise<void> | null } };
  await open(page, 'experiment=billion&points=100000000');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId('lab-tool').getByText('Lasso').click();
  // No picture is counted any more.
  await page.waitForTimeout(500);
  const selected = page.getByTestId('lab-selected');
  const draw = async () => {
    await page.mouse.move(540, 300);
    await page.mouse.down();
    for (const [x, y] of [[640, 260], [760, 300], [780, 420]] as const) await page.mouse.move(x, y, { steps: 6 });
    await expect(selected).toBeVisible();
    await page.evaluate(() => {
      const { state } = window as unknown as State;
      state.wall = new Promise((resolve) => { Object.assign(window, { open: resolve }); });
    });
    await page.mouse.move(640, 480, { steps: 6 });
    await expect.poll(() => page.evaluate(() => (window as unknown as State).state.waiting)).toBeGreaterThan(0);
  };
  const finish = () => page.evaluate(async () => {
    const { open, state } = window as unknown as State;
    Object.assign(state, { waiting: 0, wall: null });
    open();
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  await draw();
  await page.mouse.up();
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await finish();
  await expect(selected).toHaveCount(0);

  await draw();
  // The browser takes the pointer away, as for a gesture of its own.
  await page.evaluate(() => document.elementFromPoint(640, 480)!.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })));
  await expect(selected).toHaveCount(0);
  await finish();
  await expect(selected).toHaveCount(0);
  await page.mouse.up();
});

test('stars that do not arrive leave the ones before, and say so', async ({ page }) => {
  await limitMemory(page, false);
  await open(page, `renderer=webgl2${HAS_GPU ? '&points=1000000' : ''}`);
  await ready(page);
  const stars = page.getByTestId('lab-points');
  const before = await stars.getByRole('radio', { checked: true }).textContent();
  await page.getByTestId('lab-tool').getByText('Lasso').click();
  await page.mouse.move(540, 300);
  await page.mouse.down();
  for (const [x, y] of [[740, 300], [740, 450], [540, 450], [540, 310]] as const) await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('lab-selected')).toBeVisible();
  await page.evaluate(() => { Object.assign(window, { isFull: true }); });
  await stars.getByRole('radio', { checked: false }).last().click();
  await expect(page.getByRole('alert')).toContainText('The ones you see stay.');
  await expect(stars.getByRole('radio', { checked: true })).toHaveText(before!);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('lab-selected')).toBeVisible();
  // A million stars take minutes without a graphics card.
  if (!HAS_GPU) return;
  // The same rows are other stars after a change.
  await page.evaluate(() => { Object.assign(window, { isFull: false }); });
  await stars.getByRole('radio', { checked: false }).first().click();
  await expect(page.getByTestId('lab-selected')).toHaveCount(0);
  await expect(page.getByTestId('lab-arriving')).toHaveCount(0);
});

test('a graphics card that gives up ends the device test', async ({ page }) => {
  await open(page, 'experiment=test&renderer=webgl2');
  await page.getByTestId('lab-test-start').click();
  await expect(page.getByTestId('lab-test-status')).toContainText('points');
  await expect(page.getByTestId('lab-stage').locator('canvas').first()).toBeVisible();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>('[data-testid="lab-stage"] canvas')) canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect(page.getByTestId('lab-test-card')).toContainText('the graphics card gave up');
});

test('nobody can move the stream and the lines to where nothing is', async ({ page }) => {
  await page.setViewportSize({ height: 800, width: 1280 });
  const getLabels = () => page.getByTestId('lab-stage').locator('svg text').allTextContents();
  const steer = async () => {
    // Each turn of the wheel takes seconds without a graphics card.
    if (!HAS_GPU) return;
    const box = (await page.getByTestId('lab-plot').boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    for (const key of ['Control', 'Shift', 'Alt'] as const) {
      await page.keyboard.down(key);
      for (let turn = 0; turn < 3; turn += 1) await page.mouse.wheel(0, -300);
      await page.waitForTimeout(300);
      await page.keyboard.up(key);
    }
    for (let turn = 0; turn < 8; turn += 1) await page.mouse.wheel(0, -600);
    await page.waitForTimeout(400);
    // As close as it gets, all times still differ.
    const near = (await getLabels()).filter((label) => /[:s]/u.test(label));
    expect(new Set(near).size).toBe(near.length);
    for (let turn = 0; turn < 40; turn += 1) await page.mouse.wheel(0, 600);
    await page.waitForTimeout(400);
    for (const button of ['left', 'middle'] as const) {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await page.mouse.move(x + 300, y + 150, { steps: 5 });
      await page.mouse.up({ button });
    }
    await page.waitForTimeout(400);
  };
  await open(page, 'experiment=lines&renderer=webgl2&lines=few');
  await ready(page);
  await expect.poll(getLabels).toContain('24:00');
  await steer();
  for (const label of await getLabels()) expect(label).toMatch(/^(([01]\d|2[0-4]):[0-5]\d|-?[0-5](\.\d)? kW|)$/u);
  // Fewer times fit on a phone.
  await page.setViewportSize({ height: 800, width: 360 });
  await expect.poll(async () => (await getLabels()).filter((label) => label.includes(':')).length).toBeLessThan(5);
  // The experiment and the answer to a tap are on the screen as well.
  await expect(page.getByRole('navigation', { name: 'Experiments' }).locator('[aria-current]')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ height: 714, width: 360 });
  await expect(page.getByTestId('lab-home')).toBeInViewport({ ratio: 1 });
  // On its side there is only room for the chart and the answer.
  await page.setViewportSize({ height: 390, width: 844 });
  await page.getByTestId('lab-home').scrollIntoViewIfNeeded();
  await expect(page.getByRole('banner')).not.toBeInViewport();
  await expect(page.getByTestId('lab-stage')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('lab-home')).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ height: 800, width: 1280 });
  await open(page, 'experiment=stream&renderer=webgl2&rate=slow');
  await ready(page);
  await page.waitForTimeout(1500);
  await steer();
  expect((await getLabels()).filter((label) => /[-\u2212]/u.test(label))).toEqual([]);
  // Each line runs at the height of its name.
  const names = page.getByTestId('lab-stage').locator('li');
  await expect(names).toHaveCount(5);
  const stage = (await page.getByTestId('lab-stage').boundingBox())!;
  for (const name of await names.all()) {
    const { height, y } = (await name.boundingBox())!;
    const clip = { height: 24, width: 300, x: stage.x + 20, y: y + height / 2 - 12 };
    const color = await name.evaluate((element) => getComputedStyle(element).color.match(/\d+/gu)!.map(Number));
    expect(await countNear(page, clip, color), await name.textContent() ?? '').toBeGreaterThan(20);
  }
});

test('the way out of a device test is in sight on a phone on its side, and has the focus', async ({ page }) => {
  await page.setViewportSize({ height: 390, width: 844 });
  await open(page, 'experiment=test&renderer=webgl2');
  // Whoever holds the key starts the test only.
  await page.getByTestId('lab-test-start').focus();
  await page.keyboard.down('Enter');
  const cancel = page.getByTestId('lab-test-cancel');
  await expect(cancel).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(cancel).toBeFocused();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => scrollTo({ top: 0 }));
  await expect(cancel).toBeInViewport({ ratio: 1 });
  // An open diagnosis is not in the way.
  await page.getByTestId('lab-hud').click();
  await expect(page.getByTestId('lab-diagnosis')).toBeVisible();
  await cancel.click();
  await expect(page.getByTestId('lab-test-result')).toBeFocused();
  await page.getByText('Change the test').focus();
  await page.keyboard.down('Enter');
  await expect(page.getByTestId('lab-test-start')).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(cancel).toHaveCount(0);
});

test('the wall also hangs in browsers that say little about their graphics card', async ({ page }) => {
  test.skip(!HAS_GPU, 'Needs an adapter.');
  await page.addInitScript(() => { Object.defineProperty(GPUAdapter.prototype, 'info', { value: undefined }); });
  await open(page, 'experiment=wall');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('lab-wall').locator('[data-tile]')).toHaveCount(24);
});

test('the wall hangs with WebGL2 when WebGPU is there but does not start', async ({ page }) => {
  test.skip(!HAS_GPU, 'Needs an adapter.');
  await page.addInitScript(() => { GPUAdapter.prototype.requestDevice = () => Promise.reject(new Error('Not today.')); });
  await open(page, 'experiment=wall');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('lab-wall').locator('[data-tile]')).toHaveCount(12);
  await page.getByTestId('lab-hud').click();
  await expect(page.getByTestId('lab-diagnosis')).toContainText('WebGL2');
  await expect(page.getByTestId('lab-diagnosis')).toContainText('it did not start here');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the wall keeps its time of day', async ({ page }) => {
  test.skip(!HAS_GPU, 'Twelve charts with a million rows each take minutes without a graphics card.');
  await open(page, 'experiment=wall&renderer=webgl2');
  await expect(page.getByTestId('lab-hour')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('lab-hour').press('End');
  const matches = page.getByTestId('lab-matches');
  await expect(matches).toContainText('of 1,000,000');
  await expect(matches).not.toContainText('1,000,000 of');
  await page.getByTestId('lab-rides').getByRole('radio', { checked: false }).first().click();
  await expect(matches).toContainText('of 100,000');
  await expect(matches).not.toContainText('100,000 of');
});

test('the globe comes back to its size while it turns, and a double click comes closer', async ({ page }) => {
  test.skip(!HAS_GPU, 'The globe turns at about one picture per second without a graphics card.');
  await page.goto('/lab?experiment=globe&renderer=webgl2');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  const ball = page.getByTestId('lab-ball');
  const width = async () => (await ball.boundingBox())?.width ?? 0;
  await expect.poll(width).toBeGreaterThan(100);
  const home = await width();
  await page.getByTestId('lab-plot').focus();
  for (let press = 0; press < 5; press += 1) await page.keyboard.press('+');
  await expect.poll(width).toBeGreaterThan(home * 2);
  await page.getByTestId('lab-motion').getByText('everything').click();
  await expect.poll(async () => Math.round(await width() / home * 50)).toBe(50);
  const { height, width: across, x, y } = (await page.getByTestId('lab-stage').boundingBox())!;
  await page.mouse.dblclick(x + across / 2, y + height / 2);
  await expect.poll(width).toBeGreaterThan(home * 1.5);
});

test('a drag turns the globe to a pole on a phone without changing its size', async ({ page }) => {
  test.skip(!HAS_GPU, 'The globe turns at about one picture per second without a graphics card.');
  await page.setViewportSize({ height: 844, width: 390 });
  await page.goto('/lab?experiment=globe&renderer=webgl2');
  await ready(page);
  await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
  const ball = page.getByTestId('lab-ball');
  const width = async () => Math.round((await ball.boundingBox())?.width ?? 0);
  await expect.poll(width).toBeGreaterThan(100);
  const home = await width();
  const { height, width: across, x, y } = (await ball.boundingBox())!;
  const middle = { x: x + across / 2, y: y + height / 2 };
  for (let swipe = 0; swipe < 2; swipe += 1) {
    await page.mouse.move(middle.x, middle.y - 90);
    await page.mouse.down();
    for (let step = 1; step <= 6; step += 1) {
      await page.mouse.move(middle.x, middle.y - 90 + 30 * step);
      expect(Math.abs(await width() - home)).toBeLessThanOrEqual(1);
    }
    await page.mouse.up();
  }
  // Neither do the arrow keys, nor the way back to the start.
  await page.getByTestId('lab-plot').focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowDown');
  await expect.poll(async () => Math.abs(await width() - home)).toBeLessThanOrEqual(1);
  await page.keyboard.press('+');
  await expect.poll(width).toBeGreaterThan(home * 1.2);
  await page.keyboard.press('0');
  await expect.poll(async () => Math.abs(await width() - home)).toBeLessThanOrEqual(1);
});

test('the lab opens every experiment without a network, once it runs', async ({ context, page }) => {
  const [galaxy, ...others] = EXPERIMENTS;
  const all = [galaxy, ['billion', /star/u], ...others] as const;
  const loaded = new Set<string>();
  let latest = 0;
  page.on('requestfinished', (request) => {
    latest = Date.now();
    if (/Experiment\.tsx/u.test(request.url())) loaded.add(request.url());
  });
  await open(page, 'experiment=stream&renderer=webgl2');
  await ready(page);
  // The others come after the first picture, each with its own modules.
  await expect.poll(() => loaded.size === all.length && Date.now() - latest > 1500).toBe(true);
  await context.setOffline(true);
  // The workers are part of the page only in the build, so this looks no further than the names.
  for (const [index, [, title]] of all.entries()) {
    await page.getByRole('navigation', { name: 'Experiments' }).getByRole('link').nth(index).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  }
});

test('the word follows the address and the language', async ({ page }) => {
  await open(page, 'experiment=word&renderer=webgl2&points=small');
  const word = page.getByTestId('lab-word');
  await expect(word).toHaveValue('Hello!');
  // Letters from elsewhere come from a file that is there already.
  await page.waitForLoadState('networkidle');
  await expect.poll(() => page.evaluate(() => [...document.fonts].every(({ family, status }) => !/^"?Geist Variable"?$/u.test(family) || status === 'loaded'))).toBe(true);
  await word.fill('first');
  await expect(page).toHaveURL(/word=first/u);
  await page.getByRole('link', { name: 'Data stream' }).click();
  await page.goBack();
  await expect(word).toHaveValue('first');
  await page.evaluate(() => { history.pushState(history.state, '', location.href.replace('word=first', 'word=second')); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); });
  await expect(word).toHaveValue('second');
  await page.goBack();
  await expect(word).toHaveValue('first');
  await word.fill('');
  await expect(page).not.toHaveURL(/word=/u);
  await expect(word).toHaveValue('');
  await page.reload();
  await expect(word).toHaveValue('Hello!');
  await page.getByTestId('language-switch').first().click();
  await page.getByRole('radio', { name: 'Deutsch' }).click();
  await expect(word).toHaveValue('Hallo!');
});

test('the stream stands still on request', async ({ page }) => {
  await open(page, 'experiment=stream&renderer=webgl2&rate=slow');
  await ready(page);
  await expect(page.getByTestId('lab-arrived')).toContainText('rows');
  const axis = async () => (await page.getByTestId('lab-stage').textContent())!;
  const start = await axis();
  // Nothing moves before the first rows have filled the picture.
  await expect.poll(axis, { timeout: 20_000 }).not.toBe(start);
  await page.getByTestId('lab-follow').getByText('your view').click();
  await page.waitForTimeout(300);
  const still = await axis();
  await page.waitForTimeout(1500);
  expect(await axis()).toBe(still);
  // Rows that arrive are no movement.
  await expect(page.getByTestId('lab-hud')).toContainText('At rest');
  await expect(page.getByTestId('lab-follow').getByRole('radio', { checked: true })).toHaveText('your view');
});

test('the keyboard moves the stream, the globe and the lines, and closes the diagnosis', async ({ page }) => {
  for (const experiment of ['stream', 'globe', 'lines']) {
    await open(page, `experiment=${experiment}&renderer=webgl2`);
    await ready(page);
    await expect(isBusy(page)).toHaveCount(0, { timeout: 30_000 });
    if (experiment === 'stream') await page.getByTestId('lab-follow').getByText('your view').click();
    if (experiment === 'globe') await page.getByTestId('lab-motion').getByText('nothing').click();
    await page.waitForTimeout(500);
    const picture = async () => (await page.getByTestId('lab-stage').screenshot()).toString('base64');
    await page.getByTestId('lab-plot').focus();
    const before = await picture();
    await page.keyboard.press('+');
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await picture()) === before, experiment).toBe(false);
  }
  const hud = page.getByTestId('lab-hud');
  await hud.click();
  await expect(page.getByTestId('lab-diagnosis')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('lab-diagnosis')).toHaveCount(0);
  await expect(hud).toBeFocused();
});

test('tablets and low windows have room for everything', async ({ page }) => {
  for (const width of [768, 1024]) {
    await page.setViewportSize({ height: 900, width });
    for (const path of ['/lab', '/explorer']) {
      await page.goto(`${path}?renderer=webgl2&lang=de`);
      await expect(page.getByRole('banner')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
  await open(page, 'experiment=rules&renderer=webgl2&look=alone');
  for (const size of [{ height: 600, width: 1280 }, { height: 720, width: 1280 }]) {
    await page.setViewportSize(size);
    const code = page.getByRole('complementary');
    if (size.height < 720) await expect(code).toHaveCount(0);
    else {
      await expect(code).toBeVisible({ timeout: 30_000 });
      const [panel, controls] = [(await code.boundingBox())!, (await page.getByTestId('lab-controls').boundingBox())!];
      expect(panel.y + panel.height).toBeLessThan(controls.y);
    }
  }
});

for (const [name, size] of [['a phone', { height: 844, width: 390 }], ['a phone on its side', { height: 390, width: 844 }]] as const) {
  test(`on ${name} everything fits and works in German`, async ({ page }) => {
    await page.setViewportSize(size);
    for (const [experiment] of EXPERIMENTS) {
      await open(page, `experiment=${experiment}&renderer=webgl2&lang=de&theme=dark`);
      await ready(page);
      await expect(page.getByRole('link', { name: 'Diagrammwand' })).toBeAttached();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), experiment).toBeLessThanOrEqual(0);
      const stage = (await page.getByTestId('lab-stage').boundingBox())!;
      expect(stage.height, experiment).toBeGreaterThan(200);
      // The narrowest phones. Without a graphics card, drawing everything twice more takes too long.
      if (size.width !== 390 || !HAS_GPU) continue;
      await page.setViewportSize({ height: 568, width: 320 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${experiment} at 320`).toBeLessThanOrEqual(0);
      await page.setViewportSize(size);
    }
  });
}
