import { resolve } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

import type { TablePlotCommands } from '@matthiaslettl/m-charts/plots';
import type * as Fixture from '../browser/table.browser.ts';

const fixture = `/@fs${resolve('tests/browser/table.browser.ts')}`;
const HEADER = 36;
const ROW = 28;
/** The middle of a row, and places in the columns. */
const rowY = (position: number) => HEADER + (position + 0.5) * ROW;
const X = { id: 40, name: 150, value: 330, zone: 450 };

test.use({ hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'], viewport: { height: 700, width: 800 } });
let cdp: CDPSession;
const errors: string[] = [];
test.beforeEach(async ({ context, page }) => {
  errors.length = 0;
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  cdp = await context.newCDPSession(page);
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
});
test.afterEach(async ({ page }) => {
  await expect(page.locator('#host > *')).toHaveCount(0);
  expect(errors).toEqual([]);
});

type Api = typeof Fixture;
type Callable = { [K in keyof Api]: Api[K] extends (...args: never[]) => unknown ? K : never }[keyof Api];
function call<K extends keyof TablePlotCommands>(page: Page, name: 'run', command: K, ...args: Parameters<TablePlotCommands[K]>): Promise<Awaited<ReturnType<TablePlotCommands[K]>>>;
function call<K extends Exclude<Callable, 'run'>>(page: Page, name: K, ...args: unknown[]): Promise<Awaited<ReturnType<Extract<Api[K], (...args: never[]) => unknown>>>>;
function call(page: Page, name: Callable, ...args: unknown[]) {
  return page.evaluate(async ({ args, fixture, name }) => (await import(fixture))[name](...args), { args, fixture, name });
}
const read = (page: Page) => call(page, 'read');
const drag = async (page: Page, from: [number, number], to: [number, number], button: 'left' | 'middle' | 'right' = 'left') => {
  await page.mouse.move(...from);
  await page.mouse.down({ button });
  await page.mouse.move(...to, { steps: 6 });
  await page.mouse.up({ button });
};
type Finger = readonly [x: number, y: number];
const touch = (type: 'touchEnd' | 'touchMove' | 'touchStart', ...fingers: Finger[]) =>
  cdp.send('Input.dispatchTouchEvent', { touchPoints: fingers.map(([x, y], id) => ({ id, x, y })), type });

test('a left drag fills the height with its rows, and the others stay above and below', async ({ page }) => {
  await call(page, 'open');
  await call(page, 'run', 'setViewport', { rowHeight: 4 });
  await call(page, 'takeLog');
  const y = (position: number) => HEADER + (position + 0.5) * 4;
  await drag(page, [X.name, y(35)], [X.name, y(10)]);
  expect(await read(page)).toMatchObject({ rowCount: 200, rowHeight: 14, selected: [], top: 10, zoomed: null });
  expect(await call(page, 'takeLog')).toEqual(['rectangle-zoom commit']);
  await page.mouse.wheel(0, -140);
  expect(await read(page)).toMatchObject({ rowHeight: 14, top: 0 });
  await page.mouse.click(X.name, 200, { button: 'middle' });
  expect(await call(page, 'takeLog')).toContain('undo pointer');
  // Rows never get higher than usual, so a few of them only move to the top.
  await call(page, 'run', 'fitRows');
  await drag(page, [X.name, rowY(2)], [X.name, rowY(5)]);
  expect(await read(page)).toMatchObject({ rowCount: 200, rowHeight: ROW, top: 2, zoomed: null });
  await call(page, 'takeLog');
  // This changes nothing, so there is nothing to undo.
  await drag(page, [X.name, rowY(0)], [X.name, rowY(3)]);
  expect(await read(page)).toMatchObject({ rowHeight: ROW, top: 2 });
  expect(await call(page, 'takeLog')).toEqual([]);
  // A zoom into hidden rows keeps them hidden.
  await call(page, 'run', 'zoomToRows', { from: 0, to: 99 });
  await drag(page, [X.name, HEADER + 1], [X.name, HEADER + 180]);
  expect(await read(page)).toMatchObject({ rowCount: 100, rowHeight: 7.28, top: 0, zoomed: 100 });
  await call(page, 'close');
});

test('a drag can hide the other rows, a middle click goes back', async ({ page }) => {
  await call(page, 'open', { gestures: { drag: 'isolate' } });
  await drag(page, [X.name, rowY(2)], [X.name, rowY(5)]);
  expect(await read(page)).toMatchObject({ rowCount: 4, rowHeight: ROW, selected: [], zoomed: 4 });
  expect(await call(page, 'firstRows', 5)).toEqual([2, 3, 4, 5, null]);
  // The rows of a zoom stay the same ones in another order.
  await call(page, 'run', 'setSort', [{ columnId: 'id', direction: 'descending' }]);
  expect(await call(page, 'firstRows')).toEqual([5, 4, 3, 2]);
  await page.mouse.click(X.name, rowY(1), { button: 'middle' });
  expect(await call(page, 'takeLog')).toContain('undo pointer');
  await call(page, 'run', 'fitRows');
  expect(await read(page)).toMatchObject({ rowCount: 200, zoomed: null });
  await call(page, 'close');
});

test('right drags, clicks and modifiers select rows', async ({ page }) => {
  await call(page, 'open');
  await drag(page, [X.name, rowY(1)], [X.name, rowY(3)], 'right');
  expect((await read(page)).selected).toEqual([1, 2, 3]);
  await page.keyboard.down('Control');
  await drag(page, [X.name, rowY(6)], [X.name, rowY(5)], 'right');
  await page.mouse.click(X.name, rowY(2));
  await page.mouse.click(X.name, rowY(8));
  await page.keyboard.up('Control');
  expect((await read(page)).selected).toEqual([1, 3, 5, 6, 8]);
  await page.keyboard.down('Meta');
  await drag(page, [X.name, rowY(10)], [X.name, rowY(11)], 'right');
  await page.keyboard.up('Meta');
  expect((await read(page)).selected).toEqual([1, 3, 5, 6, 8, 10, 11]);
  await page.mouse.click(X.name, rowY(4));
  await page.keyboard.down('Shift');
  await page.mouse.click(X.name, rowY(7));
  await page.keyboard.up('Shift');
  expect((await read(page)).selected).toEqual([4, 5, 6, 7]);
  await page.keyboard.press('Escape');
  expect((await read(page)).selected).toEqual([]);
  await call(page, 'close');
});

test('a key can select from the same row anchor as a checkbox, Space or a right drag', async ({ page }) => {
  await call(page, 'open', {
    cells: true, checkboxes: true, gestures: {
      'shift+key:space': { action: 'select', range: true },
      'alt+key:r': { action: 'select', kind: 'append', range: true },
    },
  });
  const rows = async () => (await read(page)).selected;
  const focus = (position: number) => page.mouse.click(X.name, rowY(position));
  await page.mouse.click(20, rowY(2));
  await focus(5);
  expect(await rows()).toEqual([2]);
  await page.keyboard.press('Shift+Space');
  expect(await rows()).toEqual([2, 3, 4, 5]);
  await focus(8);
  await page.keyboard.press('Space');
  expect(await rows()).toEqual([2, 3, 4, 5, 8]);
  await focus(10);
  await page.keyboard.press('Alt+r');
  expect(await rows()).toEqual([2, 3, 4, 5, 8, 9, 10]);
  await focus(6);
  await page.keyboard.press('Shift+Space');
  expect(await rows()).toEqual([6, 7, 8]);
  await drag(page, [X.name, rowY(7)], [X.name, rowY(4)], 'right');
  expect(await rows()).toEqual([4, 5, 6, 7]);
  await focus(9);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+Space');
  expect(await rows()).toEqual([7, 8, 9, 10]);
  await page.keyboard.press('Shift+ArrowRight');
  expect((await call(page, 'readCells')).ranges).toEqual([[['name', 'value'], [9, 10]]]);
  expect(await rows()).toEqual([7, 8, 9, 10]);
  // Moving across the header with Shift cannot start a cell range or discard the row anchor.
  await focus(0);
  for (const key of ['ArrowUp', 'Shift+ArrowRight', 'ArrowDown', 'ArrowDown', 'Shift+Space']) await page.keyboard.press(key);
  expect(await rows()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  await call(page, 'close');
});

test('moving a cell focus through the header or hiding it keeps the checkbox anchor', async ({ page }) => {
  await call(page, 'open', { cells: true, checkboxes: true, count: 10 });
  const checkRange = async (position: number) => {
    await page.keyboard.down('Shift');
    await page.mouse.click(20, rowY(position));
    await page.keyboard.up('Shift');
  };
  await page.mouse.click(20, rowY(2));
  await page.mouse.click(X.name, rowY(0));
  for (const key of ['ArrowUp', 'Shift+ArrowRight', 'ArrowDown', 'ArrowDown']) await page.keyboard.press(key);
  await checkRange(3);
  expect((await read(page)).selected).toEqual([2, 3]);
  await page.mouse.click(X.name, rowY(5));
  await page.keyboard.press('ArrowDown');
  await call(page, 'run', 'zoomToRows', { sourceIndices: [0, 2, 4, 7, 9] });
  await checkRange(3);
  expect((await read(page)).selected).toEqual([2, 3, 4, 7]);
  await call(page, 'close');
});

test('a focus command supersedes row navigation even if a filter hides the new cell', async ({ page }) => {
  await call(page, 'open', { checkboxes: true, count: 10 });
  await page.mouse.click(20, rowY(2));
  await page.keyboard.press('ArrowDown');
  await call(page, 'run', 'setFocusedCell', { columnId: 'name', sourceIndex: 5 });
  await call(page, 'run', 'zoomToRows', { sourceIndices: [0, 2, 4, 7, 9] });
  await page.keyboard.down('Shift');
  await page.mouse.click(20, rowY(3));
  await page.keyboard.up('Shift');
  expect((await read(page)).selected).toEqual([2, 4, 7]);
  await call(page, 'close');
});

test('moving focus keeps the row anchor for a range key, while Shift+arrows start at the moved focus', async ({ page }) => {
  await call(page, 'open', { gestures: { click: 'focus', 'shift+key:space': { action: 'select', range: true } } });
  await page.locator('#host').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowDown');
  expect((await read(page)).selected).toEqual([0]);
  await page.keyboard.press('Shift+Space');
  expect((await read(page)).selected).toEqual([0, 1, 2, 3]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  expect((await read(page)).selected).toEqual([4, 5]);
  await page.keyboard.down('Shift');
  await page.mouse.click(X.name, rowY(2));
  await page.keyboard.up('Shift');
  expect((await read(page)).selected).toEqual([2, 3, 4]);
  await page.mouse.click(X.name, rowY(8));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  expect((await read(page)).selected).toEqual([9, 10]);
  await call(page, 'close');
});

test('returning to the table keeps the row reached by the arrow keys for Shift+Down', async ({ page }) => {
  await call(page, 'open');
  await page.mouse.click(X.name, rowY(2));
  await page.keyboard.press('ArrowDown');
  const host = page.locator('#host');
  await host.blur();
  await host.focus();
  await page.keyboard.press('Shift+ArrowDown');
  expect((await read(page)).selected).toEqual([3, 4]);
  await call(page, 'close');
});

test('default Shift-click still starts at the row reached by the arrow keys', async ({ page }) => {
  await call(page, 'open');
  const host = page.locator('#host');
  await host.focus();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowDown');
  await host.blur();
  await host.focus();
  await page.keyboard.down('Shift');
  await page.mouse.click(X.name, rowY(5));
  await page.keyboard.up('Shift');
  expect((await read(page)).selected).toEqual([2, 3, 4, 5]);
  // Without a custom binding, Shift+Space still resolves to the regular Space action.
  await page.keyboard.press('Shift+Space');
  expect((await read(page)).selected).toEqual([2, 3, 4]);
  await page.mouse.click(X.name, rowY(2));
  // The header has no row from which to extend the selection.
  for (const key of ['Home', 'ArrowUp', 'Shift+ArrowDown']) await page.keyboard.press(key);
  expect((await read(page)).selected).toEqual([2]);
  await page.mouse.click(X.name, rowY(2));
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowDown');
  await host.blur();
  await call(page, 'run', 'zoomToRows', { sourceIndices: [2, 3, 7, 9] });
  await page.keyboard.down('Shift');
  await page.mouse.click(X.name, rowY(3));
  await page.keyboard.up('Shift');
  expect((await read(page)).selected).toEqual([9]);
  await call(page, 'close');
});

test('a row range key follows sorting, falls back to one visible row and ignores the header', async ({ page }) => {
  await call(page, 'open', { count: 10, gestures: { click: 'focus', 'key:r': { action: 'select', range: true } } });
  await page.locator('#host').focus();
  await page.keyboard.press('r');
  expect((await read(page)).selected).toEqual([]);
  await page.mouse.click(X.name, rowY(2));
  await page.keyboard.press('r');
  expect((await read(page)).selected).toEqual([2]);
  await call(page, 'run', 'setSort', [{ columnId: 'id', direction: 'descending' }]);
  await page.mouse.click(X.name, rowY(5));
  await page.keyboard.press('r');
  expect((await read(page)).selected).toEqual([2, 3, 4]);
  await call(page, 'run', 'zoomToRows', { sourceIndices: [1, 4, 6] });
  await page.keyboard.press('r');
  expect((await read(page)).selected).toEqual([4]);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('r');
  expect((await read(page)).selected).toEqual([4]);
  await call(page, 'close');
});

test('cell gestures copy a rectangle without disturbing selected rows', async ({ page }) => {
  await call(page, 'open', { gestures: { click: 'focus', drag: 'select-cells' } });
  await drag(page, [X.name, rowY(6)], [X.name, rowY(7)], 'right');
  await call(page, 'takeLog');
  await page.mouse.click(X.zone, rowY(4));
  expect(await read(page)).toMatchObject({ focus: [4, 'zone'], selected: [6, 7] });
  await drag(page, [X.value, rowY(3)], [X.name, rowY(1)]);
  expect((await read(page)).selected).toEqual([6, 7]);
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Name 1\t37\nName 2\t74\nName 3\t10');
  expect(await call(page, 'takeLog')).toEqual(['cells 1 replace', 'copy 3 true']);
  await call(page, 'close');
});

test('Shift adjusts the active block, Escape cancels a preview and then clears cells before rows', async ({ page }) => {
  await call(page, 'open', { cells: true, preset: 'tables' });
  await drag(page, [X.name, rowY(1)], [X.value, rowY(2)]);
  await page.keyboard.down('Control');
  await drag(page, [X.zone, rowY(4)], [X.zone, rowY(5)]);
  await page.keyboard.up('Control');
  // Restoring an equivalent snapshot must keep the original corner of the active block.
  const { selectedCellRanges } = await call(page, 'run', 'getStateSnapshot');
  await call(page, 'update', { selectedCellRanges });
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowUp');
  const first = [['name', 'value'], [1, 2]];
  expect(await call(page, 'readCells')).toEqual({
    focus: [4, 'value'], ranges: [first, [['value', 'zone'], [4]]], text: 'Name 1\t37\t\nName 2\t74\t\n\t47\tsuburbs',
  });
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.down('Meta');
  await drag(page, [X.value, rowY(2)], [X.value, rowY(3)]);
  await page.keyboard.up('Meta');
  const before = await call(page, 'readCells');
  expect(before.ranges).toEqual([first, [['zone'], [4, 5]], [['value'], [2, 3]]]);
  // The overlap appears once, and the empty places keep each column aligned.
  expect(before.text).toBe('Name 1\t37\t\nName 2\t74\t\n\t10\t\n\t\tsuburbs\n\t\tairport');
  await page.mouse.move(X.id, rowY(1));
  await page.mouse.down();
  await page.mouse.move(X.zone, rowY(7));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await call(page, 'readCells')).toEqual(before);
  await drag(page, [X.value, rowY(0)], [X.value, rowY(1)], 'right');
  const rowText = '0\tName 0\t0\tcity\n1\tName 1\t37\tsuburbs';
  expect((await call(page, 'readCells')).text).toBe(rowText);
  expect(await call(page, 'run', 'getSelectionText', { target: 'cells' })).toBe(before.text);
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(rowText);
  await page.keyboard.press('Escape');
  expect((await read(page)).selected).toEqual([0, 1]);
  expect((await call(page, 'readCells')).ranges).toEqual([]);
  await page.keyboard.press('Escape');
  expect((await read(page)).selected).toEqual([]);
  await call(page, 'close');
});

test('a range from a new focus replaces or appends, and Shift navigation always extends cells', async ({ page }) => {
  await call(page, 'open', { cells: true, checkboxes: true });
  await page.mouse.click(20, rowY(2));
  await drag(page, [X.name, rowY(1)], [X.name, rowY(2)]);
  await page.keyboard.down('Control');
  await page.mouse.click(X.value, rowY(4));
  await page.keyboard.up('Control');
  await page.mouse.click(X.name, rowY(5));
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.mouse.click(X.value, rowY(6));
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  const ranges = async () => (await call(page, 'readCells')).ranges;
  const before = [[['name'], [1, 2]], [['value'], [4]]];
  expect(await ranges()).toEqual([...before, [['name', 'value'], [5, 6]]]);
  await page.keyboard.press('Shift+PageDown');
  expect((await call(page, 'readCells')).focus![0]).toBeGreaterThan(6);
  await page.keyboard.press('Shift+PageUp');
  expect(await ranges()).toEqual([...before, [['name', 'value'], [5, 6]]]);
  await page.keyboard.press('Shift+End');
  expect((await ranges()).at(-1)?.[1]).toHaveLength(195);
  await page.keyboard.press('Shift+Home');
  expect(await ranges()).toEqual([...before, [['name', 'value'], [0, 1, 2, 3, 4, 5]]]);
  expect((await read(page)).selected).toEqual([2]);
  await page.mouse.click(X.name, rowY(0));
  await page.keyboard.press('Shift+ArrowDown');
  expect(await ranges()).toEqual([[['name'], [0, 1]]]);
  await call(page, 'close');
});

test('a filter hiding the active corner keeps the earlier blocks on Shift+arrow', async ({ page }) => {
  await call(page, 'open', { cells: true, count: 10 });
  await drag(page, [X.name, rowY(0)], [X.name, rowY(1)]);
  await page.keyboard.down('Control');
  await drag(page, [X.value, rowY(4)], [X.value, rowY(6)]);
  await page.keyboard.up('Control');
  await call(page, 'run', 'zoomToRows', { sourceIndices: [0, 1, 5, 6, 7, 9] });
  await page.keyboard.press('Shift+ArrowDown');
  expect((await call(page, 'readCells')).ranges).toEqual([[['name'], [0, 1]], [['value'], [6, 7]]]);
  await call(page, 'close');
});

test('clearing rows returns copy to cells even when a linked selection arrives later', async ({ page }) => {
  await call(page, 'open');
  await call(page, 'run', 'selectCells', { columnIds: ['id'], from: 1, to: 2 });
  await call(page, 'run', 'selectRows', { from: 3, to: 5 });
  await call(page, 'run', 'clearSelection');
  await call(page, 'update', { selectedSourceIndices: Uint32Array.of(9) });
  expect((await call(page, 'readCells')).text).toBe('1\n2');
  await call(page, 'close');
});

test('cell focus and ranges keep their identities through sorting, hiding, reordering and zoom', async ({ page }) => {
  await call(page, 'open', { cells: true });
  await call(page, 'run', 'selectRows', { sourceIndices: [3] });
  await call(page, 'run', 'selectCells', { columnIds: ['name', 'value'], from: 1, to: 3 });
  await call(page, 'run', 'selectCells', { columnIds: ['zone'], kind: 'append', sourceIndices: [2, 3] });
  expect(await call(page, 'run', 'setFocusedCell', { columnId: 'name', sourceIndex: 100 })).toBe(true);
  expect((await read(page)).top).toBe(88);
  await call(page, 'run', 'setSort', [{ columnId: 'id', direction: 'descending' }]);
  expect((await read(page)).focus).toEqual([99, 'name']);
  await call(page, 'run', 'moveColumn', { columnId: 'zone', index: 1 });
  await call(page, 'run', 'setColumnHidden', 'value', true);
  expect(await call(page, 'run', 'setFocusedCell', { columnId: 'value', sourceIndex: 5 })).toBe(false);
  expect((await call(page, 'readCells')).focus).toEqual([100, 'name']);
  expect(await call(page, 'run', 'getSelectionText', { headers: true })).toBe('zone\tname\ncity\tName 3\nairport\tName 2\n\tName 1');
  await call(page, 'run', 'zoomToRows', { sourceIndices: [0, 1, 2, 5] });
  expect((await call(page, 'readCells')).focus).toBeNull();
  expect(await call(page, 'run', 'setFocusedCell', { columnId: 'id', sourceIndex: 3 })).toBe(false);
  await call(page, 'takeLog');
  expect(await call(page, 'run', 'copySelection', { maxRows: 1 })).toBe(true);
  await call(page, 'run', 'zoomToRows', { sourceIndices: [0, 5, 6] });
  expect(await call(page, 'run', 'copySelection')).toBe(false);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('airport\tName 2');
  expect((await call(page, 'takeLog')).filter((item) => item.startsWith('copy'))).toEqual(['copy 1 true truncated', 'copy 0 false']);
  await call(page, 'run', 'fitRows');
  await call(page, 'run', 'clearSelection');
  expect((await call(page, 'readCells')).ranges.length).toBe(2);
  await call(page, 'run', 'clearCellSelection');
  await call(page, 'run', 'setFocusedCell', { columnId: 'name', sourceIndex: 3 });
  expect(await call(page, 'run', 'getSelectionText')).toBe('');
  expect(await call(page, 'run', 'copySelection', { target: 'cells' })).toBe(false);
  expect(await call(page, 'run', 'copySelection')).toBe(true);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Name 3');
  await call(page, 'run', 'setFocusedCell', null);
  expect((await read(page)).focus).toBeNull();
  await call(page, 'close');
});

test('cell ranges round-trip through update, including sparse source indices and quoted text', async ({ page }) => {
  const initial = { focus: null, ranges: [[['first'], [72, 50]]], text: '"a\tb"\n"c\nd"' };
  expect(await call(page, 'checkCellUpdates')).toEqual({
    calls: [2], cells: 'x\ty (m)\n"a\tb"\t\n\t5\n"c\nd"\t1', initial, remapped: { ...initial, text: 'A\nB' },
    restored: initial, rows: '"a""b"\t5',
  });
  await call(page, 'close');
});

test('cell gestures keep checkbox drags and accessible row and cell states separate', async ({ page }) => {
  await call(page, 'open', { cells: true, checkboxes: true });
  await page.keyboard.down('Control');
  await drag(page, [20, rowY(2)], [20, rowY(4)]);
  await page.keyboard.up('Control');
  await page.mouse.click(X.name, rowY(1));
  await page.keyboard.down('Shift');
  await page.mouse.click(X.value, rowY(2));
  await page.keyboard.up('Shift');
  await expect(page.locator('[role=row][aria-selected=true]')).toHaveCount(3);
  await expect(page.locator('[role=gridcell][aria-selected=true]')).toHaveCount(4);
  expect((await call(page, 'readCells')).text).toBe('Name 1\t37\nName 2\t74');
  await page.keyboard.press('Control+a');
  expect((await read(page)).selected).toHaveLength(200);
  expect(await call(page, 'run', 'getSelectionText', { maxRows: 1 })).toBe('0\tName 0\t0\tcity');
  await call(page, 'close');
});

test('cell selection never previews or commits a row filter in a linked plot', async ({ page }) => {
  await call(page, 'openLinked', true, true);
  await call(page, 'run', 'selectRows', { from: 0, to: 9 });
  await call(page, 'takeLog');
  await drag(page, [X.name, rowY(0)], [X.value, rowY(3)]);
  expect(await call(page, 'takeLog')).toEqual(['cells 1 replace', 'linked 10']);
  await call(page, 'close');
});

test('a changing table keeps a drag only when its first row is still in place', async ({ page }) => {
  await call(page, 'open', { cells: true, count: 10 });
  const start = async () => {
    await page.mouse.move(X.name, rowY(1));
    await page.mouse.down();
    await page.mouse.move(X.value, rowY(3));
  };
  await start();
  await call(page, 'updateColumns', 20);
  await page.mouse.up();
  const ranges = [[['name', 'value'], [1, 2, 3]]];
  expect((await call(page, 'readCells')).ranges).toEqual(ranges);
  await start();
  await call(page, 'run', 'setSort', [{ columnId: 'id', direction: 'descending' }]);
  await page.mouse.up();
  expect((await call(page, 'readCells')).ranges).toEqual(ranges);
  await call(page, 'updateColumns', 2);
  await call(page, 'updateColumns', 20);
  expect((await call(page, 'readCells')).ranges).toEqual([[['name', 'value'], [1]]]);
  await call(page, 'close');
});

test('copy omits render-only columns and cells outside the row limit', async ({ page }) => {
  await call(page, 'open', { cells: true, extras: true });
  await call(page, 'run', 'selectCells', { columnIds: ['info'], from: 0, to: 4 });
  await expect(page.locator('.table-plot-element[aria-selected=true]')).toHaveCount(5);
  expect(await call(page, 'run', 'copySelection')).toBe(false);
  await call(page, 'run', 'selectCells', { columnIds: ['name'], from: 3, kind: 'append', to: 4 });
  await call(page, 'run', 'selectCells', { columnIds: ['value'], from: 4, kind: 'append', to: 4 });
  expect(await call(page, 'run', 'getSelectionText', { headers: true, maxRows: 1 })).toBe('name\nName 3');
  expect(await call(page, 'run', 'getSelectionText')).toBe('Name 3\t\nName 4\t47');
  await call(page, 'run', 'clearCellSelection');
  await call(page, 'run', 'setFocusedCell', { columnId: 'info', sourceIndex: 2 });
  expect(await call(page, 'run', 'copySelection')).toBe(false);
  await expect(page.locator('.table-plot-element[aria-selected=true]')).toHaveCount(0);
  await call(page, 'run', 'selectRows', { from: 1, to: 3 });
  for (const id of Object.keys(X)) await call(page, 'run', 'setColumnHidden', id, true);
  await page.evaluate(() => navigator.clipboard.writeText('keep'));
  expect(await call(page, 'run', 'getSelectionText', { headers: true, target: 'rows' })).toBe('');
  expect(await call(page, 'run', 'copySelection')).toBe(false);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('keep');
  await call(page, 'close');
});

test('focus-only copy keeps plain text, range copy quotes spreadsheet fields', async ({ page }) => {
  const text = 'left\tright\nnext';
  await call(page, 'open', { columns: { values: { name: [text] } }, spec: { columns: [{ key: 'name' }] } });
  await call(page, 'run', 'setFocusedCell', { columnId: 'name', sourceIndex: 0 });
  await call(page, 'run', 'copySelection');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await call(page, 'run', 'selectCells', { columnIds: ['name'], from: 0, to: 0 });
  expect(await call(page, 'run', 'getSelectionText')).toBe(`"${text}"`);
  await call(page, 'close');
});

test('a single selected cell remains visible when many rows share a pixel', async ({ page }) => {
  await call(page, 'open', { count: 100_000, theme: { selectionColor: '#008800' } });
  await call(page, 'run', 'selectCells', { columnIds: ['id'], sourceIndices: [0] });
  await call(page, 'run', 'setViewport', { rowHeight: 0.5 });
  const firstPixel = () => call(page, 'pixel', 0, HEADER);
  await expect.poll(firstPixel).toEqual([0, 136, 0, 255]);
  await call(page, 'run', 'showOverview');
  await expect.poll(firstPixel).toEqual([0, 136, 0, 255]);
  await call(page, 'run', 'setSort', [{ columnId: 'id', direction: 'descending' }]);
  await expect.poll(firstPixel).not.toEqual([0, 136, 0, 255]);
  const bottom = HEADER + (await call(page, 'run', 'getLayout')).bodyHeightCssPx - 1;
  await expect.poll(() => call(page, 'pixel', 0, bottom)).toEqual([0, 136, 0, 255]);
  await call(page, 'close');
});

test('a held finger marks cells across the pinned edge and a tap only moves focus', async ({ page }) => {
  await call(page, 'open', { cells: true, theme: { selectionColor: '#008800' } });
  await touch('touchStart', [X.id, rowY(2)]);
  await page.waitForTimeout(600);
  await touch('touchMove', [X.name, rowY(4)]);
  await touch('touchEnd');
  await page.touchscreen.tap(X.zone, rowY(6));
  expect(await call(page, 'readCells')).toEqual({
    focus: [6, 'zone'], ranges: [[['id', 'name'], [2, 3, 4]]], text: '2\tName 2\n3\tName 3\n4\tName 4',
  });
  expect((await read(page)).selected).toEqual([]);
  await expect.poll(() => call(page, 'pixel', 0, rowY(3))).toEqual([0, 136, 0, 255]);
  expect((await call(page, 'pixel', 255, rowY(3)))[3]).toBeGreaterThan(0);
  expect((await call(page, 'pixel', 255, rowY(1)))[3]).toBe(0);
  await call(page, 'run', 'setViewport', { top: 3 });
  // The range continues above the visible rows, so there is no solid border here.
  await expect.poll(async () => (await call(page, 'pixel', 30, HEADER))[3]).toBeLessThan(255);
  expect((await call(page, 'pixel', 30, HEADER))[3]).toBeGreaterThan(0);
  await call(page, 'close');
});

test('select-cells scrolls sideways and stops on pointer cancellation', async ({ page }) => {
  await call(page, 'open', { cells: true });
  await call(page, 'run', 'setColumnWidth', { columnId: 'name', width: 900 });
  await page.mouse.move(X.id, rowY(4));
  await page.mouse.down();
  await page.mouse.move(800, rowY(6));
  await expect.poll(async () => (await call(page, 'run', 'getLayout')).viewport.left).toBeGreaterThan(390);
  await page.mouse.up();
  const before = await call(page, 'readCells');
  expect(before.ranges).toEqual([[['id', 'name', 'value', 'zone'], [4, 5, 6]]]);
  // Scrolling left starts at the edge of the unpinned columns.
  await page.mouse.move(400, rowY(3));
  await page.mouse.down();
  await page.mouse.move(82, rowY(4), { steps: 4 });
  await expect.poll(async () => (await call(page, 'run', 'getLayout')).viewport.left).toBeLessThan(200);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.mouse.move(X.name, rowY(1));
  await page.mouse.down();
  await page.mouse.move(X.zone, rowY(3));
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' })));
  await page.mouse.up();
  expect(await call(page, 'readCells')).toEqual(before);
  await call(page, 'close');
});

test('the usual gestures of tables select with the left button', async ({ page }) => {
  await call(page, 'open', { preset: 'tables' });
  await drag(page, [X.name, rowY(1)], [X.name, rowY(3)]);
  expect(await read(page)).toMatchObject({ rowCount: 200, selected: [1, 2, 3] });
  await page.keyboard.down('Shift');
  await drag(page, [X.name, rowY(1)], [X.name, rowY(3)]);
  await page.keyboard.up('Shift');
  expect(await read(page)).toMatchObject({ rowCount: 200, top: 1 });
  await call(page, 'close');
});

test('gestures can be assigned, and events name the column', async ({ page }) => {
  await call(page, 'open', { gestures: { click: 'event', drag: 'scroll', 'right-click': 'event', 'right-drag': false } });
  await page.mouse.click(X.zone, rowY(1));
  await page.mouse.click(X.value, rowY(1), { button: 'right' });
  expect(await call(page, 'takeLog')).toEqual(['click commit zone', 'right-click commit value']);
  expect(await call(page, 'run', 'getCellAtPoint', { xCssPx: X.zone, yCssPx: rowY(1) })).toMatchObject({
    columnId: 'zone', position: 1, rect: { heightCssPx: ROW, widthCssPx: 140, xCssPx: 400, yCssPx: HEADER + ROW }, sourceIndex: 1, text: 'suburbs',
  });
  await drag(page, [X.name, rowY(8)], [X.name, rowY(3)]);
  expect((await read(page)).top).toBe(5);
  await call(page, 'close');
});

test('the header sorts, moves and resizes columns', async ({ page }) => {
  await call(page, 'open');
  await page.mouse.click(X.zone, 18);
  await page.keyboard.down('Shift');
  await page.mouse.click(X.value, 18);
  await page.mouse.click(X.value, 18);
  await page.keyboard.up('Shift');
  expect((await read(page)).sort).toEqual(['zone ascending', 'value descending']);
  const [first] = await call(page, 'firstRows', 1);
  expect(first! % 3).toBe(2);
  await expect(page.locator('[data-column-id=zone]')).toHaveAttribute('aria-sort', 'ascending');
  await page.mouse.click(X.zone, 18);
  expect((await read(page)).sort).toEqual(['zone descending']);
  await page.mouse.click(X.zone, 18);
  expect((await read(page)).sort).toEqual([]);

  await call(page, 'takeLog');
  await drag(page, [400, 18], [450, 18]);
  expect((await read(page)).widths.value).toBe(170);
  expect((await call(page, 'takeLog')).at(-1)).toBe('resize value commit');
  await page.mouse.dblclick(450, 18);
  expect((await read(page)).widths.value).toBeLessThan(120);
  await drag(page, [X.name, 18], [300, 18]);
  expect((await read(page)).columns).toEqual(['id', 'value', 'name', 'zone']);
  // A pinned column keeps its group.
  await call(page, 'run', 'setColumnPinned', 'zone', true);
  await drag(page, [X.id, 18], [600, 18]);
  expect((await read(page)).columns[0]).toBe('id');
  await call(page, 'run', 'setColumnHidden', 'value', true);
  expect((await read(page)).columns).toEqual(['id', '(value)', 'name', 'zone']);
  await call(page, 'close');
});

test('the wheel scrolls, and with Ctrl it flattens the rows down to an overview', async ({ page }) => {
  await call(page, 'open', { count: 5000 });
  await page.mouse.move(X.name, rowY(3));
  await page.mouse.wheel(0, 280);
  expect((await read(page)).top).toBe(10);
  await page.keyboard.down('Control');
  for (let step = 0; step < 30; step += 1) await page.mouse.wheel(0, 200);
  await page.keyboard.up('Control');
  const { rowHeight, top } = await read(page);
  expect(rowHeight).toBeCloseTo(364 / 5000, 5);
  expect(top).toBe(0);
  // Every value has a bar, and most of them are longer than this.
  expect((await call(page, 'pixel', 300, 200))[3]).toBeGreaterThan(0);
  // A drag over the overview shows its rows with text again.
  await drag(page, [X.name, HEADER + 100], [X.name, HEADER + 104]);
  const zoomed = await read(page);
  expect(zoomed.top).toBeCloseTo(100 / rowHeight, -2);
  expect(364 / zoomed.rowHeight).toBeGreaterThan(40);
  expect(364 / zoomed.rowHeight).toBeLessThan(100);
  await call(page, 'close');
});

test('the page scrolls on at the last row', async ({ page }) => {
  await page.evaluate(() => { document.body.style.height = '3000px'; });
  await call(page, 'open', { count: 20 });
  await page.mouse.move(X.name, rowY(3));
  await page.mouse.wheel(0, 2000);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.waitForTimeout(350);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await call(page, 'close');
});

test('a drag beyond the last visible row scrolls', async ({ page }) => {
  await call(page, 'open');
  await page.mouse.move(X.name, rowY(5));
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(X.name, 396, { steps: 5 });
  await expect.poll(async () => (await read(page)).top).toBeGreaterThan(5);
  await page.mouse.up({ button: 'right' });
  const { selected } = await read(page);
  expect(selected[0]).toBe(5);
  expect(selected.length).toBeGreaterThan(12);
  await call(page, 'close');
});

test('the keyboard reaches every cell and the header', async ({ page }) => {
  await call(page, 'open');
  await page.locator('#host').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  expect((await read(page)).focus).toEqual([1, 'name']);
  await page.waitForTimeout(200);
  const active = await page.locator('#host').getAttribute('aria-activedescendant');
  await expect(page.locator(`[id="${active}"]`)).toHaveText('Name 1');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  expect((await read(page)).selected).toEqual([1, 2, 3]);
  await page.keyboard.press('Control+c');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('1\tName 1\t37\tsuburbs\n2\tName 2\t74\tairport\n3\tName 3\t10\tcity');
  expect(await call(page, 'takeLog')).toContain('copy 3 true');
  await page.keyboard.press('Space');
  expect((await read(page)).selected).toEqual([1, 2]);
  await page.keyboard.press('Control+a');
  expect((await read(page)).selected.length).toBe(200);
  await page.keyboard.press('End');
  expect(await read(page)).toMatchObject({ focus: [199, 'name'], top: 187 });
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  expect((await read(page)).sort).toEqual(['name ascending']);
  await page.keyboard.press('Alt+ArrowRight');
  await page.keyboard.press('Alt+Shift+ArrowRight');
  expect(await read(page)).toMatchObject({ columns: ['id', 'value', 'name', 'zone'], widths: { name: 216 } });
  // A step goes past a hidden column, and not into the pinned ones.
  await call(page, 'run', 'setColumnHidden', 'value', true);
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  expect((await read(page)).columns).toEqual(['id', '(value)', 'name', 'zone']);
  await call(page, 'run', 'setColumnHidden', 'value', false);
  await call(page, 'run', 'setColumnHidden', 'zone', true);
  await call(page, 'run', 'moveColumn', { columnId: 'name', index: 1 });
  await call(page, 'run', 'moveColumn', { columnId: 'zone', index: 2 });
  await page.keyboard.press('Alt+Shift+ArrowRight');
  expect((await read(page)).columns).toEqual(['id', '(zone)', 'value', 'name']);
  await call(page, 'close');
});

test('fingers scroll, select, zoom and undo', async ({ page }) => {
  await call(page, 'open', { count: 2000 });
  await touch('touchStart', [X.name, 300]);
  for (let step = 1; step <= 10; step += 1) await touch('touchMove', [X.name, 300 - step * 14]);
  await page.waitForTimeout(120);
  await touch('touchEnd');
  expect((await read(page)).top).toBeGreaterThan(3);
  await call(page, 'run', 'fitRows');
  await touch('touchStart', [X.name, rowY(2)]);
  await page.waitForTimeout(600);
  for (let step = 1; step <= 4; step += 1) await touch('touchMove', [X.name, rowY(2) + step * 14]);
  await touch('touchEnd');
  expect((await read(page)).selected).toEqual([2, 3, 4]);
  await touch('touchStart', [200, 100], [200, 300]);
  for (let step = 1; step <= 8; step += 1) await touch('touchMove', [200, 100 + step * 10], [200, 300 - step * 10]);
  await touch('touchEnd');
  expect((await read(page)).rowHeight).toBeLessThan(10);
  await call(page, 'takeLog');
  for (let tap = 0; tap < 2; tap += 1) {
    await touch('touchStart', [X.name, 200]);
    await touch('touchEnd');
  }
  await expect.poll(() => call(page, 'takeLog')).toContain('undo pointer');
  await call(page, 'close');
});

test('boxes, colors and elements of the application', async ({ page }) => {
  await call(page, 'open', { extras: true });
  // Boxes before the first column take one row in or out, also with a drag and Shift.
  await page.mouse.click(20, rowY(1));
  await page.mouse.click(20, rowY(4));
  await page.keyboard.down('Shift');
  await page.mouse.click(20, rowY(6));
  await page.keyboard.up('Shift');
  await page.mouse.click(20, rowY(5));
  expect((await read(page)).selected).toEqual([1, 4, 6]);
  const all = page.getByRole('checkbox', { name: 'Select all rows' });
  expect(await all.evaluate((box: HTMLInputElement) => box.indeterminate)).toBe(true);
  await all.click();
  expect((await read(page)).selected.length).toBe(200);
  await expect(all).toBeChecked();
  await all.click();
  expect((await read(page)).selected).toEqual([]);
  await expect(all).not.toBeChecked();

  // A stripe, a cell with its own color, a tint and colored text.
  expect(await call(page, 'pixel', 2, rowY(0))).toEqual([255, 0, 0, 255]);
  expect(await call(page, 'pixel', 2, rowY(1))).toEqual([0, 0, 0, 0]);
  expect(await call(page, 'pixel', 370, rowY(1))).toEqual([0, 255, 0, 255]);
  await call(page, 'update', { rowColor: 'background' });
  const tint = await call(page, 'pixel', 700, rowY(0));
  expect(tint[0]).toBe(255);
  expect(tint[3]).toBeGreaterThan(20);
  expect(tint[3]).toBeLessThan(80);

  // Elements react by themselves, and scrolling fills only the ones of new rows.
  await page.getByRole('button', { exact: true, name: 'i3' }).click();
  expect(await call(page, 'takeLog')).toEqual(expect.arrayContaining(['info 3']));
  expect((await read(page)).selected).toEqual([]);
  const before = await page.evaluate(async (path) => ({ ...(await import(path)).renders }), fixture);
  await call(page, 'run', 'scrollBy', { rows: 1 });
  const after = await page.evaluate(async (path) => ({ ...(await import(path)).renders }), fixture);
  expect(after.filled - before.filled).toBe(1);
  await call(page, 'run', 'showOverview');
  await expect(page.getByRole('button', { name: 'i3' })).toBeHidden();
  await call(page, 'run', 'fitRows');
  // They stay with their rows, and screen readers find them in the right one.
  await expect(page.getByRole('button', { exact: true, name: 'i3' })).toBeVisible();
  const owner = page.locator('[role=row][aria-rowindex="5"]');
  await expect(owner).toContainText('Name 3');
  // Rows for screen readers follow a little later.
  await expect(owner).toHaveAttribute('aria-owns', /./);
  await expect(page.locator(`[id="${await owner.getAttribute('aria-owns')}"]`)).toHaveText('i3');
  // A finger on a button scrolls the table, and only a tap belongs to the button.
  await call(page, 'takeLog');
  await touch('touchStart', [150, rowY(8)]);
  for (let step = 1; step <= 5; step += 1) await touch('touchMove', [150, rowY(8) - step * ROW]);
  await page.waitForTimeout(100);
  await touch('touchEnd');
  expect((await read(page)).top).toBeGreaterThan(4);
  expect(await call(page, 'takeLog')).not.toContainEqual(expect.stringContaining('info'));
  await call(page, 'run', 'fitRows');
  await page.touchscreen.tap(150, rowY(2));
  expect(await call(page, 'takeLog')).toContain('info 2');
  expect((await read(page)).selected).toEqual([]);
  // Columns without values are not part of a copy, and cannot sort.
  await call(page, 'run', 'selectRows', { from: 0, to: 0 });
  expect(await call(page, 'run', 'getSelectionText', { headers: true })).toBe('id\tname\tvalue\tzone\n0\tName 0\t0\tcity');
  await page.mouse.click(145, 18);
  expect((await read(page)).sort).toEqual([]);
  await call(page, 'close');
  const { cleaned, filled } = await page.evaluate(async (path) => ({ ...(await import(path)).renders }), fixture);
  expect(cleaned).toBe(filled);
});

test('rows can be found, marked and updated', async ({ page }) => {
  await call(page, 'open', { count: 1000, sort: [{ columnId: 'id', direction: 'descending' }] });
  expect(await call(page, 'run', 'scrollToRow', { align: 'center', sourceIndex: 500 })).toBe(true);
  const { top } = await read(page);
  expect(top).toBeGreaterThan(490);
  expect(top).toBeLessThan(499);
  expect(await call(page, 'run', 'getRowPosition', 500)).toBe(499);
  await call(page, 'run', 'zoomToRows', { sourceIndices: [1, 2, 3] });
  expect(await call(page, 'run', 'scrollToRow', { sourceIndex: 500 })).toBe(false);
  // Fewer rows drop what no longer exists.
  await call(page, 'run', 'selectRows', { sourceIndices: [1, 2] });
  await call(page, 'run', 'fitRows');
  await call(page, 'run', 'zoomToRows', { from: 0, to: 199 });
  expect((await read(page)).rowHeight).toBeLessThan(14);
  await call(page, 'takeLog');
  await call(page, 'updateColumns', 1200);
  expect(await call(page, 'takeLog')).toContain('rows commit');
  expect(await read(page)).toMatchObject({ rowCount: 1200, rowHeight: ROW, zoomed: null });
  await call(page, 'updateColumns', 2);
  expect(await read(page)).toMatchObject({ rowCount: 2, sort: ['id descending'], zoomed: null });
  expect(await call(page, 'firstRows')).toEqual([1, 0, null, null]);
  await expect(call(page, 'update', { spec: { columns: [{ key: 'nope' }] } })).rejects.toThrow(/not in columns\.values/);
  expect((await read(page)).rowCount).toBe(2);
  await call(page, 'close');
});

test('a source index with the numbers of the rows selects the same rows as any other one', async ({ page }) => {
  const own = await call(page, 'walkNumbers', 0);
  await call(page, 'close');
  const others = await call(page, 'walkNumbers', 1000);
  await call(page, 'close');
  expect(own).toEqual(others);
  expect(new Set(own.map((step) => JSON.stringify(step))).size).toBeGreaterThan(12);
});

test('marks show selected rows and jumps in every zoom', async ({ page }) => {
  await call(page, 'open', { count: 100 });
  await call(page, 'run', 'selectRows', { sourceIndices: [99] });
  expect((await call(page, 'readMarks'))![0]).toBeGreaterThan(355);
  // They stay sharp when a scrollbar for the columns takes some of the height.
  const { widths } = await read(page);
  const [columnId] = Object.keys(widths);
  const before = await call(page, 'readMarks');
  await call(page, 'run', 'setColumnWidth', { columnId: columnId!, width: 5000 });
  expect(await call(page, 'readMarkHeight')).toBe(1);
  expect((await call(page, 'readMarks'))![0]).toBeLessThan(before![0]);
  await call(page, 'close');

  // The marks also go when the selection and the rows change at once.
  await call(page, 'open', { count: 5000 });
  await call(page, 'run', 'selectRows', { from: 0, to: 4000 });
  expect(await call(page, 'readMarks')).not.toBeNull();
  await call(page, 'replaceAll', 4000);
  expect(await call(page, 'readMarks')).toBeNull();
  await call(page, 'close');

  // A line of the overview stands for many rows here.
  await call(page, 'open', { count: 100_000, sort: [{ columnId: 'id', direction: 'descending' }] });
  await call(page, 'run', 'showOverview');
  const lines = await call(page, 'findJump', 25_000);
  expect(lines.length).toBeGreaterThanOrEqual(2);
  for (const line of lines) expect(line).toBeCloseTo(0.75, 2);
  await call(page, 'close');
});

test('a copy has the rows that show', async ({ page }) => {
  await call(page, 'open');
  await call(page, 'run', 'selectRows', { from: 0, to: 9 });
  await call(page, 'run', 'zoomToRows', { from: 5, to: 30 });
  await call(page, 'takeLog');
  await call(page, 'run', 'copySelection');
  await call(page, 'run', 'copySelection', { maxRows: 3 });
  await call(page, 'run', 'fitRows');
  await call(page, 'run', 'zoomToRows', { from: 20, to: 30 });
  expect(await call(page, 'run', 'copySelection')).toBe(false);
  expect((await call(page, 'takeLog')).filter((entry) => entry.startsWith('copy'))).toEqual(['copy 5 true', 'copy 3 true truncated', 'copy 0 false']);
  expect((await page.evaluate(() => navigator.clipboard.readText())).split('\n').length).toBe(3);
  await call(page, 'close');
});

test('a new order keeps the filter, the zoom and new names', async ({ page }) => {
  expect(await call(page, 'openManyFiltered')).toEqual({ first: { isOrdering: true, rowCount: 2_000_000 }, isAsPromised: true, top: 0, zooms: [{ rows: 200_000, top: 0 }] });
  await call(page, 'close');
  expect(await call(page, 'sortRenamedCategories')).toEqual([[0, 1, 2], [2, 1, 0]]);
  await call(page, 'close');
  expect(await call(page, 'refillRows')).toEqual({ after: [0, 1, 2], before: [2, 1, 0], copied: '3', hover: 40, position: 2, recreated: [0, 2] });
  await call(page, 'close');
});

test('many sorted rows are right at once, and stay so in the overview and with a filter', async ({ page }) => {
  for (const hasMemory of [true, false]) {
    expect(await call(page, 'sortMany', hasMemory)).toEqual({
      changes: 2, filtered: { count: true, isRight: true }, isReady: true, isRight: true, isSelectionRight: true, later: { isRight: true, text: 2 },
      refusals: hasMemory ? 0 : 1, rowPosition: 1234,
    });
    await call(page, 'close');
  }
});

test('a column that somebody unpinned stays so on the next visits', async ({ page }) => {
  expect(await call(page, 'storeUnpinned')).toEqual([0, 0, 0]);
  expect(await call(page, 'restoreLayout')).toEqual(['id!', 'name', 'value', 'zone']);
  await call(page, 'close');
});

test('taking out a row leaves hidden rows selected', async ({ page }) => {
  expect(await call(page, 'toggleHidden')).toEqual({ boxes: [[0, 1, 2], [2]], linked: [2], own: [2] });
  await call(page, 'close');
});

test('columns without a chosen width fit new values and fonts', async ({ page }) => {
  expect(await call(page, 'refit')).toEqual({ error: 'Cannot sort by "other", which is not a column of the table.', fits: true, grows: true, isLonger: true, least: 450, text: 2 });
  await call(page, 'close');
});

test('widths follow formulas and new columns, but not filters', async ({ page }) => {
  expect(await call(page, 'refitView')).toEqual({ grows: true, isStable: true, reasons: ['filter', 'data'], returned: 200 });
  await call(page, 'close');
});

for (const rowCount of [2000, 40_000]) {
  test(`${rowCount} rows with formulas only show and measure the rows that a filter in front of them leaves`, async ({ page }) => {
    expect(await call(page, 'showCalculated', rowCount)).toEqual(Array(12).fill(true));
    await call(page, 'close');
  });
}

test('the selection stays usable when its rows are gone or on another page', async ({ page }) => {
  expect(await call(page, 'deleteSelected')).toEqual({
    all: [5, 10, 11, 12, 20], none: [5, 20], paged: { ids: ['b'], selected: [5, 11, 20] }, removed: { ids: ['r1', 'r2'], selected: [1, 2] }, untoggled: [5, 20],
  });
  await call(page, 'close');
});

for (const height of [400, 400.25, 400.75]) {
  test(`the overview keeps its last row, its texts and all rows at a height of ${height}`, async ({ page }) => {
    expect(await call(page, 'keepOverview', height)).toEqual({
      afterFilter: true, afterHiding: true, afterReset: 28, few: 28, hasTexts: true, isLastMarked: true, isReported: [true, true, true], knowsSize: true,
      started: { rowHeight: 4, top: 5000 }, withScrollbar: true,
    });
    await call(page, 'close');
  });
}

test('an update reports the view that it ends with', async ({ page }) => {
  for (const isControlled of [false, true]) {
    expect(await call(page, 'updateWithPlace', isControlled)).toEqual([{ isKnown: true, top: 0 }, { isKnown: true, top: 50 }]);
  }
  expect(await call(page, 'updateManyWithPlace')).toEqual([5000, 5000, 7]);
  await call(page, 'close');
  expect(await call(page, 'changeWhileSorting')).toEqual({
    echoed: [0, 'sort 0'], flat: [30, 2, 9000], later: 60, merged: [30, 40, 5000], overviewRows: 800_000, reported: [[true, true], [true, true]],
    tops: { echo: 5000, height: 900, sideways: 5000 },
    zooms: [[false, false, 5000], [true, false, 70], [true, true, 0]],
  });
  await call(page, 'close');
  expect(await call(page, 'echoOverview')).toEqual({ withPlace: [true, true], withView: [true, true] });
  await call(page, 'close');
});

test('a zoom with the wheel stays a step when scrolling follows, also over buttons in cells', async ({ page }) => {
  await call(page, 'open', { extras: true });
  const button = (await page.locator('.table-plot-element button').nth(3).boundingBox())!;
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.wheel(0, 280);
  await expect.poll(async () => (await read(page)).top).toBe(10);
  await call(page, 'takeLog');
  // Both within the time that a wheel has to go on.
  await page.locator('canvas').first().evaluate((canvas) => {
    for (const ctrlKey of [true, false]) canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 200, clientY: 200, ctrlKey, deltaY: 60 }));
  });
  await page.waitForTimeout(250);
  expect((await call(page, 'takeLog')).filter((entry) => entry.endsWith('commit'))).toEqual(['zoom commit', 'scroll commit']);

  // Windows and Linux repeat a held key.
  await page.locator('#host').focus();
  await page.mouse.move(200, 200);
  for (let notch = 0; notch < 6; notch += 1) {
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -30);
  }
  await page.keyboard.up('Control');
  await page.waitForTimeout(250);
  expect((await call(page, 'takeLog')).filter((entry) => entry.endsWith('commit'))).toEqual(['zoom commit']);

  // The scrollbar at the right edge.
  await page.mouse.move(200, 200);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 30);
  await page.keyboard.up('Control');
  await page.mouse.move(794, 300);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(250);
  expect((await call(page, 'takeLog')).filter((entry) => entry.endsWith('commit'))).toEqual(['zoom commit', 'scroll commit']);
  await call(page, 'close');
});

test('a line of the overview shows the average of all its rows', async ({ page }) => {
  expect(await call(page, 'averageLines')).toEqual({ colors: [1, 1], isHalf: true });
  await call(page, 'close');
});

test('rows that a drag scrolls are reported once it ends', async ({ page }) => {
  await call(page, 'open');
  await page.mouse.move(X.name, rowY(3));
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(X.name, 398, { steps: 6 });
  await expect.poll(async () => (await read(page)).top).toBeGreaterThan(3);
  await page.mouse.up({ button: 'right' });
  const log = await call(page, 'takeLog');
  expect(log.filter((entry) => entry === 'scroll commit')).toHaveLength(1);
  // A zoom starts from there.
  await page.mouse.move(X.name, rowY(2));
  await page.mouse.down();
  await page.mouse.move(X.name, rowY(5), { steps: 3 });
  await page.mouse.wheel(0, 280);
  await page.mouse.up();
  const zoomed = (await call(page, 'takeLog')).filter((entry) => entry.endsWith('commit'));
  expect(zoomed).toEqual(['scroll commit', 'rectangle-zoom commit']);
  await call(page, 'close');
});

test('a wheel for one direction ignores the other one', async ({ page }) => {
  await page.locator('#host').evaluate((host) => { host.style.width = '360px'; });
  await call(page, 'open', { gestures: { wheel: { action: 'scroll', axis: 'y' } } });
  const { x, y } = (await page.locator('#host').boundingBox())!;
  await page.mouse.move(x + 200, y + 200);
  await page.mouse.wheel(90, 280);
  await call(page, 'read');
  expect((await call(page, 'run', 'getLayout')).viewport).toMatchObject({ left: 0, top: 10 });
  await call(page, 'close');
});

test('the box in the header does not wait for the counts', async ({ page }) => {
  expect(await call(page, 'clickHeaderBoxFast')).toEqual([200, 0]);
  await call(page, 'close');
});

test('the focus brings its column into view, together with the rows', async ({ page }) => {
  await page.locator('#host').evaluate((host) => { host.style.width = '360px'; });
  await call(page, 'open');
  await call(page, 'addHeaderButtons');
  await page.getByRole('button', { name: 'filter value' }).focus();
  await page.keyboard.press('Tab');
  const button = page.getByRole('button', { name: 'filter zone' });
  await expect(button).toBeFocused();
  await call(page, 'read');
  const { columns } = await call(page, 'run', 'getLayout');
  const { xCssPx, widthCssPx } = columns.find(({ columnId }) => columnId === 'zone')!;
  expect(xCssPx + widthCssPx).toBeLessThanOrEqual(360);
  expect((await page.locator('[data-column-id="zone"]').boundingBox())!.x).toBeCloseTo(xCssPx, 0);
  await call(page, 'close');
});

test('marks of many sorted rows need no list of all of them', async ({ page }) => {
  const { half, kinds, none, overview, resized, single } = await call(page, 'markMany');
  // The third quarter of the rows, those of the first kind, and one near the start.
  const marked = { box: 'some', lists: 0, marks: [181, 273] };
  expect(half).toEqual(marked);
  expect(kinds).toEqual({ box: 'some', lists: 0, marks: [0, 122] });
  expect(resized).toEqual({ box: 'some', lists: 0, marks: [0, 88] });
  expect(single).toEqual({ box: 'some', lists: 0, marks: [1, 2] });
  expect(none).toEqual({ box: 'none', lists: 0, marks: null });
  expect(overview).toEqual({ ...marked, lists: true });
  await call(page, 'close');
});

test('sorted times are marked and counted without room for a list of all rows', async ({ page }) => {
  expect(await call(page, 'markTimes')).toEqual({
    early: true, few: [0, 1], half: { box: true, marks: [181, 273] }, rows: [1, 2, 0], shrinkLists: 0, triedList: true,
  });
  await call(page, 'close');
});

test('a copy has the rows in the order that shows while another one is sorted', async ({ page }) => {
  expect(await call(page, 'copyWhileSorting')).toEqual({ isOrdering: true, text: 't4\t1\nt3\t2\nt2\t3' });
  await call(page, 'close');
});

test('many rows are sorted in the background', async ({ page }) => {
  await call(page, 'open', { count: 400_000 });
  await page.mouse.click(X.value, 18);
  await expect.poll(async () => (await read(page)).rowCount).toBe(400_000);
  await expect(page.locator('#host')).toHaveAttribute('aria-busy', 'false');
  // Equal values keep the order of the rows.
  expect(await call(page, 'firstRows')).toEqual([0, 101, 202, 303]);
  await call(page, 'close');
});

test('a link filters the table, or only marks its selection elsewhere', async ({ page }) => {
  expect(await call(page, 'checkLink', true)).toEqual({ afterScatter: { count: 0, rows: 50, selected: 0 }, afterTable: { count: 10, rows: 200 } });
  await call(page, 'close');
  expect(await call(page, 'checkLink', false)).toEqual({ afterScatter: { count: 50, rows: 50, selected: 10 }, afterTable: { count: 200, rows: 200 } });
  await call(page, 'close');
});

test('a stream still follows after a selection, another size or a hidden start', async ({ page }) => {
  expect(await call(page, 'followOn')).toEqual({
    afterEcho: [true, true], afterFullEcho: [true, true, true], afterOptions: true, afterResize: [true, true], afterSelection: [true, true], afterTab: [true, true], withLessRoom: true,
  });
  await call(page, 'feed', null);
  await call(page, 'close');
});

test('a stream appends rows and follows them until somebody scrolls', async ({ page }) => {
  await call(page, 'openStream', 'expand');
  expect(await call(page, 'feed', 100)).toEqual({ following: true, loaded: 140 });
  expect((await read(page)).top).toBe(127);
  await page.mouse.move(X.name, rowY(3));
  await page.mouse.wheel(0, -280);
  expect(await call(page, 'feed', 100)).toEqual({ following: false, loaded: 240 });
  expect(await read(page)).toMatchObject({ rowCount: 240, top: 117 });
  await call(page, 'resume');
  expect((await read(page)).top).toBe(227);
  // A zoom has no new rows, so going on also ends it.
  await call(page, 'run', 'zoomToRows', { from: 0, to: 4 });
  await call(page, 'resume');
  expect(await call(page, 'feed', 10)).toEqual({ following: true, loaded: 250 });
  expect(await read(page)).toMatchObject({ rowCount: 250, rowHeight: ROW, top: 237, zoomed: null });
  await call(page, 'run', 'zoomToRows', { from: 0, to: 199 });
  await call(page, 'resume');
  expect(await read(page)).toMatchObject({ rowHeight: ROW, top: 237, zoomed: null });
  await call(page, 'run', 'showOverview');
  await call(page, 'resume');
  expect(await read(page)).toMatchObject({ rowHeight: ROW, top: 237 });
  await call(page, 'feed', null);
  await call(page, 'close');

  expect(await call(page, 'streamExactTimes')).toEqual([1, 0]);
  await call(page, 'close');
  expect(await call(page, 'streamDuringSort')).toEqual([2_000_000, 1_999_999]);
  await call(page, 'close');
  expect(await call(page, 'streamLateEncoding')).toEqual([
    'Streamed table column "value" changed its encoding between batches.', 'Streamed table column "value" cannot use indexDisplay.', 'none',
    'Streamed table column "value" changed its encoding between batches.',
  ]);
  expect(await call(page, 'streamLateMarks')).toEqual({
    later: { hover: null, selected: ['45', '70'] }, marks: { copied: '45', hover: 45 }, rowCount: 260, showsAll: true, top: 0,
  });
  await call(page, 'close');
  expect(await call(page, 'streamOtherEncoding')).toEqual({
    error: 'Streamed table column "zone" changed its encoding between batches.', isWider: true, rows: 2,
  });
  await call(page, 'close');

  // Other labels move the rows before, and so does the first label of a code.
  expect(await call(page, 'streamLabels', ['a', 'b'], ['b', 'a'])).toEqual([1, 3, 5]);
  await call(page, 'close');
  expect(await call(page, 'streamLabels', ['b'], ['b', 'a'])).toEqual([1, 3, 5]);
  await call(page, 'close');

  // New rows that already are in order are there once.
  await call(page, 'openStream', 'preserve', [{ columnId: 'id', direction: 'ascending' }]);
  await call(page, 'takeRowCounts');
  await call(page, 'feed', 10);
  expect(new Set(await call(page, 'takeRowCounts'))).toEqual(new Set([50]));
  await call(page, 'feed', null);
  await call(page, 'close');

  // Sorted rows find their place, and the selection stays with its rows.
  await call(page, 'openStream', 'preserve', [{ columnId: 'id', direction: 'descending' }]);
  await call(page, 'run', 'selectRows', { sourceIndices: [39] });
  await call(page, 'feed', 10);
  await call(page, 'feed', null);
  expect(await call(page, 'firstRows', 2)).toEqual([49, 48]);
  expect((await read(page)).selected).toEqual([39]);
  await call(page, 'close');
});

test('the overview of a stream shows the same as that of all its rows', async ({ page }) => {
  for (const sort of [[], [{ columnId: 'value', direction: 'descending' }]]) {
    const { colors, different } = await call(page, 'streamOverview', sort);
    expect(colors).toBeGreaterThan(20);
    expect(different).toBe(0);
    await call(page, 'close');
  }
});

test('a table leaves nothing behind', async ({ page }) => {
  const before = await call(page, 'leftovers');
  await call(page, 'open', { extras: true });
  await page.locator('#host').focus();
  await page.keyboard.press('ArrowDown');
  await call(page, 'close');
  const after = await call(page, 'leftovers');
  expect({ ...after, attributes: after.attributes.filter((name) => name !== 'class' && name !== 'style'), style: after.style || null })
    .toEqual({ ...before, attributes: before.attributes.filter((name) => name !== 'class' && name !== 'style') });
});
