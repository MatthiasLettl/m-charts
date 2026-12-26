import type { XyPlotCommands } from './commands.js';

type PrepareHover = (pointerCssX: number, pointerCssY: number) => Promise<unknown> | null;

const preparations = new WeakMap<XyPlotCommands, PrepareHover>();

export function setHoverPreparation(commands: XyPlotCommands, prepare: PrepareHover): void {
  preparations.set(commands, prepare);
}

/** Null when a hover at this place is fast. Otherwise wait for the promise first, as the command itself would block the page. */
export function prepareHover(commands: XyPlotCommands, pointerCssX: number, pointerCssY: number): Promise<unknown> | null {
  return preparations.get(commands)?.(pointerCssX, pointerCssY) ?? null;
}
