import type { TableElementCell } from '@matthiaslettl/m-charts';

import type { TableTexts } from '../../intl/texts/table.ts';

export interface RideInfoTarget {
  /** In the window. */
  readonly rect: DOMRect;
  readonly row: number;
}
/** The numbers of one ride that the info shows. */
export interface RideNumbers {
  readonly distance: number;
  readonly duration: number;
  readonly fare: number;
}

const ICON = '<svg aria-hidden="true" fill="none" height="15" stroke="currentColor" stroke-linecap="round" stroke-width="2" viewBox="0 0 24 24" width="15"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>';
const BUTTON = 'grid size-7 cursor-help place-items-center rounded-md border-0 bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

/** Puts a button into each visible row. The table reuses the elements, so the button stays and only its ride changes. */
export function createInfoRenderer(t: TableTexts, onChange: (target: RideInfoTarget | null) => void) {
  return (element: HTMLElement, { sourceIndex }: TableElementCell) => {
    let button = element.querySelector('button');
    if (button === null) {
      button = document.createElement('button');
      button.className = BUTTON;
      button.type = 'button';
      button.innerHTML = ICON;
      element.style.padding = '0';
      element.style.justifyContent = 'center';
      element.append(button);
    }
    const show = ({ currentTarget }: Event) => onChange({ rect: (currentTarget as Element).getBoundingClientRect(), row: sourceIndex });
    const hide = () => onChange(null);
    button.setAttribute('aria-label', t('Details of ride {$number :number}', { number: sourceIndex + 1 }));
    button.onclick = show;
    button.onfocus = show;
    button.onpointerenter = show;
    button.onblur = hide;
    button.onpointerleave = hide;
  };
}
