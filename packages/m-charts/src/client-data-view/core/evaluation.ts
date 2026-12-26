import { getRowMaskIndices, type RowMask } from './rowMask.js';

interface Rows {
  readonly activeMask: RowMask;
}

/**
 * Lists the rows of the mask when something reads them. They take four bytes
 * each, and charts work with the mask.
 */
export function createEvaluation<T extends Rows>(evaluation: T): T & { readonly activeSourceIndices: Uint32Array } {
  const { activeMask } = evaluation;
  return Object.defineProperty(evaluation, 'activeSourceIndices', {
    configurable: true, enumerable: true, get: () => getRowMaskIndices(activeMask),
  }) as T & { readonly activeSourceIndices: Uint32Array };
}

/** A copy with other or more properties, which still lists the rows only on request. */
export function extendEvaluation<T extends Rows, U extends object>(evaluation: T, properties: U): Omit<T, keyof U> & U {
  return Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(evaluation)) as T, properties);
}
