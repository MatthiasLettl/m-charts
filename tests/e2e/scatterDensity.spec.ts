import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { drawDensity, DensityLook } from '../browser/scatterDensity.browser.ts';
import { isolatePage } from './isolatePage.ts';

type Drawn = Awaited<ReturnType<typeof drawDensity>>;
const fixture = `/@fs${resolve('tests/browser/scatterDensity.browser.ts')}`;

async function draw(page: Page, look: DensityLook, hasKernels: boolean): Promise<Drawn> {
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  return page.evaluate(async ({ fixture, hasKernels, look }) => {
    if (!hasKernels) Object.defineProperty(globalThis, 'WebAssembly', { value: undefined });
    return (await import(fixture) as { drawDensity(look: DensityLook, isShared: boolean): Promise<Drawn> }).drawDensity(look, crossOriginIsolated);
  }, { fixture, hasKernels, look });
}

/** The share of pixels that differ, and of those that show anything. */
function compare(left: string, right: string) {
  const [first, second] = [left, right].map((text) => Buffer.from(text, 'base64'));
  let [different, shown] = [0, 0];
  for (let at = 0; at < first!.length; at += 4) {
    const isEqual = [0, 1, 2].every((channel) => Math.abs(first![at + channel]! - second![at + channel]!) <= 3);
    if (!isEqual) different += 1;
    if (first!.readUInt32LE(at) !== first!.readUInt32LE(0)) shown += 1;
  }
  return { different: different / (first!.length / 4), shown: shown / (first!.length / 4) };
}

for (const look of ['plain', 'codes', 'numbers', 'arrays'] as const) {
  test(`a density with ${look} colors looks the same from the processor as from the graphics card`, async ({ page }) => {
    test.setTimeout(90_000);
    await isolatePage(page);
    const counted = await draw(page, look, true);
    const drawn = await draw(page, look, false);
    expect(counted.error).toBe(0);
    // The graphics card only gets the pixels, once the other threads are there.
    for (const step of ['select', 'filter', 'clear', 'zoom', 'opacity']) {
      expect(counted.rowsByStep[step], step).toBeLessThan(counted.rowCount / 4);
      expect(drawn.rowsByStep[step], step).toBeGreaterThan(62_000);
    }
    for (const [step, picture] of Object.entries(counted.pictures)) {
      const { different, shown } = compare(picture, drawn.pictures[step]!);
      expect(shown, step).toBeGreaterThan(0.3);
      // A few points lie so close to the edge of a pixel that 32-bit floats put them into the next one.
      expect(different, step).toBeLessThan(5e-4);
    }
  });
}
