import type { RowMask } from '../../client-data-view/core/rowMask.js';

/** @internal What the command behind a selection event added. */
export interface PlotSelectionInput {
  /** Whether a gesture or command made the selection before. */
  readonly continues: boolean;
  /** All rows of the shape, also the ones that a client view hides, when they are already known. */
  readonly rows?: RowMask;
  /** Visible rows of this command, without the selection it appends to. */
  readonly sourceIndices: Uint32Array;
}

/** @internal By selection event. */
export const selectionInputs = new WeakMap<object, PlotSelectionInput>();

/** @internal Plots whose selection a gesture or command made, and not an option. */
export const ownSelections = new WeakSet<object>();

/** @internal Plots whose linked selection is active, also while other plots hide all of its rows. */
export const linkedSelections = new WeakSet<object>();

/** @internal What the command behind an event added. */
export function getSelectionInput(event: object): PlotSelectionInput | undefined {
  return selectionInputs.get(event);
}

/** @internal Whether a gesture or command made the plot's selection, and not an option. */
export function hasOwnSelection(plot: object): boolean {
  return ownSelections.has(plot);
}

/** @internal A linked selection can be active while other plots hide all of its rows. */
export function setLinkedSelection(plot: object, active: boolean): void {
  if (active) linkedSelections.add(plot);
  else linkedSelections.delete(plot);
}
