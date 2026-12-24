import type { ClientDataViewInstance } from '@matthiaslettl/m-charts';

/** Filters, transformations and styles share their ids, and an import can bring any of them. */
function getRuleIds(view: ClientDataViewInstance): Set<string> {
  const { filters, styles, transformations } = view.getState();
  return new Set([...filters, ...styles, ...transformations].map(({ id }) => id));
}

/** `id`, or with a number if another rule has it. */
export const getRuleId = (view: ClientDataViewInstance, id: string): string => (getRuleIds(view).has(id) ? getNumberedRuleId(view, id) : id);

export function getNumberedRuleId(view: ClientDataViewInstance, prefix: string, first = 1): string {
  const ids = getRuleIds(view);
  let number = first;
  while (ids.has(`${prefix}-${number}`)) number += 1;
  return `${prefix}-${number}`;
}
