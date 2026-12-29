import type { Page } from '@playwright/test';

/** Browsers only share memory between threads on isolated pages. */
export async function isolatePage(page: Page): Promise<void> {
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      headers: { ...response.headers(), 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin' }, response,
    });
  });
}
