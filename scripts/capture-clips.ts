/**
 * Films the clips of the demo's start page in the running demo, picture by picture, and encodes them:
 *
 *   pnpm dev --port 5292
 *   pnpm exec tsx scripts/capture-clips.ts http://localhost:5292
 *
 * Add the name of a scene, such as `galaxy` or `linked-de`, for only that one, and `encode` after it to use the
 * pictures of the last run again. Needs a GPU with WebGPU, and ffmpeg with x264 and SVT-AV1.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { chromium, type Page } from '@playwright/test';

const base = process.argv[2] ?? 'http://localhost:5173';
const [only, step] = process.argv.slice(3);
const assets = fileURLToPath(new URL('../apps/demo/src/assets/', import.meta.url));
/** Pictures without any loss, some hundred megabytes. */
const masters = fileURLToPath(new URL('../node_modules/.cache/m-charts-clips/', import.meta.url));
await mkdir(masters, { recursive: true });

const FPS = 30;
/** H.264 needs more data, so it gets a smaller picture. AV1 leaves streaks at an edge that is no multiple of 8. */
const SIZES = {
  /** Phones hold it upright. */
  tall: { h264: '540:676', height: 540, output: '640:800', width: 432 },
  wide: { h264: '1280:720', height: 720, output: '1536:864', width: 1280 },
} as const;
type Size = keyof typeof SIZES;
interface Stage {
  /** Where the scene begins, when something else is above it. */
  readonly top?: number;
  /** Shows the scene as it is after a share of its time. */
  readonly show: (share: number) => Promise<unknown>;
}
interface Scene {
  readonly name: string;
  readonly open: (page: Page, size: Size) => Promise<Stage>;
  /** How good the first picture is, and how much AV1 and H.264 may leave out. Skies full of stars take far more data than anything else. */
  readonly quality: readonly [webp: number, av1: number, h264: Readonly<Record<Size, number>>];
  readonly seconds: number;
  /** A smaller first picture for wide screens. */
  readonly start?: string;
}

/** How far a part of the scene is. It starts and ends slowly. */
function part(share: number, start: number, end: number): number {
  const way = Math.min(1, Math.max(0, (share - start) / (end - start)));
  return way < 0.5 ? 4 * way ** 3 : 1 - (2 - 2 * way) ** 3 / 2;
}

/** A scene that `clipScenes.ts` draws. */
const drawn = (name: string, quality: Scene['quality'], start?: string): Scene => ({
  name, quality, seconds: 6, start,
  async open(page) {
    await page.route(`${base}/clip?*`, (route) => route.fulfill({
      body: `<!doctype html><meta charset="utf-8"><style>body { background: rgb(5 6 10); margin: 0 } #stage { inset: 0; overflow: hidden; position: fixed }</style>
        <div id="stage"></div><script type="module" src="/src/capture/clipScenes.ts"></script>`,
      contentType: 'text/html',
      headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Opener-Policy': 'same-origin' },
    }));
    await page.goto(`${base}/clip?scene=${name}`);
    await page.locator('body[data-ready]').waitFor({ state: 'attached', timeout: 60_000 });
    return { show: (share) => page.evaluate((value) => (window as unknown as { showClip: (value: number) => void }).showClip(value), share) };
  },
});

const PANELS = {
  de: { distributions: 'Verteilungen', only: 'Nur diese zeigen', scatter: 'Fahrpreis nach Strecke' },
  en: { distributions: 'Distributions', only: 'Show only these', scatter: 'Fare by Distance' },
} as const;

/** The explorer, in which someone selects rides in the scatter plot, sees them in all charts, and then only those. */
const linked = (language: keyof typeof PANELS): Scene => ({
  name: `linked-${language}`, quality: [80, 52, { tall: 27, wide: 27 }], seconds: 6,
  async open(page, size) {
    const names = PANELS[language];
    const isTall = size === 'tall';
    // Below the header, all charts fit into the wide picture, and the scatter plot and a histogram into the upright one.
    await page.setViewportSize({ height: isTall ? 1000 : 777, width: SIZES[size].width });
    await page.goto(`${base}/explorer?points=1000000&lang=${language}`);
    if (isTall) await page.addStyleTag({ content: `
      [aria-label="${names.scatter}"] .h-96 { height: 14rem }
      [aria-label="${names.distributions}"] > div > div { height: 11.75rem }
      [aria-label="${names.distributions}"] > div > div > :nth-child(n + 2) { display: none }` });
    await page.locator('main[data-charts="ready"]').waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1000);
    const scatter = page.getByRole('region', { name: names.scatter });
    const plot = (await scatter.locator('canvas').first().boundingBox())!;
    const top = isTall ? (await scatter.boundingBox())!.y - 8 : (await page.locator('main').boundingBox())!.y;
    // The plot keeps this room for its axes.
    const at = (km: number, euros: number) => [
      plot.x + 104 + (plot.width - 116) * km / 40, plot.y + 12 + (plot.height - 62) * (1 - euros / 120),
    ] as const;
    let done = 0;
    return {
      top,
      async show(share) {
        if (share > 0.08 && done === 0) {
          await page.mouse.move(...at(17.5, 72));
          await page.mouse.down({ button: 'right' });
          done = 1;
        }
        if (done === 1) await page.mouse.move(...at(17.5 + 13 * part(share, 0.08, 0.5), 72 - 20 * part(share, 0.08, 0.5)));
        if (share > 0.55 && done === 1) {
          await page.mouse.up({ button: 'right' });
          done = 2;
        }
        if (share > 0.72 && done === 2) {
          await page.getByRole('button', { name: names.only }).click();
          await page.mouse.move(2, 2);
          done = 3;
        }
      },
    };
  },
});

const SCENES: readonly Scene[] = [
  // The page waits for its first picture.
  drawn('galaxy', [25, 59, { tall: 32, wide: 36 }], '1120:630'),
  linked('en'), linked('de'),
  drawn('rules', [60, 60, { tall: 35, wide: 35 }]), drawn('globe', [50, 62, { tall: 37, wide: 37 }]),
];

function run(args: readonly string[]) {
  const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = once(ffmpeg, 'close').then(([code]) => { if (code !== 0) throw new Error(`ffmpeg ended with ${code}.`); });
  return { done, input: ffmpeg.stdin };
}

/** The charts draw a quick picture for a movement first, and one with every row a moment later. */
const SETTLE_MS = 180;
const getMaster = (name: string, size: Size) => `${masters}${name}-${size}.mkv`;

async function film({ name, open, seconds }: Scene, size: Size): Promise<void> {
  const { height, width } = SIZES[size];
  const page = await browser.newPage({ colorScheme: 'dark', deviceScaleFactor: 2, viewport: { height, width } });
  const { show, top = 0 } = await open(page, size);
  await page.waitForTimeout(1500);
  const { done, input } = run(['-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-c:v', 'libx264rgb', '-crf', '0', '-preset', 'ultrafast', getMaster(name, size)]);
  const count = seconds * FPS;
  for (let picture = 0; picture < count; picture += 1) {
    await show(picture / (count - 1));
    await page.waitForTimeout(picture === 0 ? 1500 : SETTLE_MS);
    if (!input.write(await page.screenshot({ clip: { height, width, x: 0, y: top }, type: 'png' }))) await once(input, 'drain');
  }
  input.end();
  await done;
  await page.close();
}

/** The first picture, the clip for browsers that know AV1, and the one for all others. */
async function encode({ name, quality: [webp, av1, h264], start }: Scene, size: Size): Promise<void> {
  const { h264: smaller, output } = SIZES[size];
  const from = ['-i', getMaster(name, size)];
  const to = `${assets}clip-${name}-${size}`;
  const at = (output: string) => [...from, '-vf', `scale=${output}:flags=area,format=yuv420p`, '-movflags', '+faststart'];
  await Promise.all([
    run([...from, '-vf', `scale=${size === 'wide' ? start ?? output : output}:flags=area`, '-frames:v', '1', '-c:v', 'libwebp', '-quality', String(webp), '-compression_level', '6', `${to}.webp`]).done,
    run([...at(output), '-c:v', 'libsvtav1', '-preset', '3', '-crf', String(av1), `${to}.av1.mp4`]).done,
    run([...at(smaller), '-c:v', 'libx264', '-preset', 'veryslow', '-crf', String(h264[size]), `${to}.mp4`]).done,
  ]);
  const sizes = await Promise.all(['.webp', '.av1.mp4', '.mp4'].map(async (kind) => `${kind} ${Math.round((await stat(`${to}${kind}`)).size / 1000)} KB`));
  console.log(`${name} ${size}: ${sizes.join(', ')}`);
}

const jobs = SCENES.filter(({ name }) => only === undefined || only === name)
  .flatMap((scene) => (['wide', 'tall'] as const).map((size) => ({ scene, size })));
const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu'], channel: 'chromium' });
/** Each chart has millions of rows. More at once would need too much memory. */
await Promise.all([0, 1, 2].map(async () => {
  for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
    if (step !== 'encode') await film(job.scene, job.size);
    await encode(job.scene, job.size);
  }
}));
await browser.close();
