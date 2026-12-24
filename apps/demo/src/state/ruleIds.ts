import type { ClientDataViewInstance } from '@matthiaslettl/m-charts';

/** Filters, transformations and styles share their ids, and an import can bring any of them. */
export function getFreeRuleId(view: ClientDataViewInstance, prefix: string, first = 1): string {
  const { filters, styles, transformations } = view.getState();
  const used = new Set([...filters, ...styles, ...transformations].map(({ id }) => id));
  let number = first;
  while (used.has(`${prefix}-${number}`)) number += 1;
  return `${prefix}-${number}`;
}
