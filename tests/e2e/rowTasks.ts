import type { Page } from '@playwright/test';

/** Counts what the page asks its workers for. */
export async function countRowTasks(page: Page) {
  await page.addInitScript(() => {
    const counter = window as unknown as { __e2eRowTasks: number };
    counter.__e2eRowTasks = 0;
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      if (typeof message === 'object' && message !== null && 'chunk' in message) counter.__e2eRowTasks += 1;
      return (postMessage as (...values: unknown[]) => void).call(this, message, ...rest);
    } as Worker['postMessage'];
  });
}
export const readRowTasks = (page: Page) => page.evaluate(() => (window as unknown as { __e2eRowTasks: number }).__e2eRowTasks);
