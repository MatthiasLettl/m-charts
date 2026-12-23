import type { Page } from '@playwright/test';

/** Pick a theme in the menu of the page header, and close the menu again. */
export async function chooseTheme(page: Page, theme: 'System' | 'Light' | 'Dark'): Promise<void> {
  await page.getByTestId('theme-mode-switch').click();
  await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click();
  await page.keyboard.press('Escape');
}
