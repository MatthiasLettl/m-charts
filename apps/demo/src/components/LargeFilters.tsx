import type { ClientDataPredicate, ClientDataViewInstance } from '@matthiaslettl/m-charts';

import { SIGNAL_COUNTS, SIGNAL_RANGE } from '../data/benchmarkRows.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getScatterTexts } from '../intl/texts/scatter.ts';
import { useClientViewState } from '../state/demoClientView.ts';

interface Filter { readonly id: string; readonly label: string; readonly predicate: ClientDataPredicate }

/** The look tells the phase and whether a row is accepted, so one byte per row is enough for two filters. */
const createRowFilters = ({ max, min }: { readonly max: number; readonly min: number }) => [
  { id: 'demo-range', label: 'Middle numeric range', predicate: { field: 'signalValue', max: max - (max - min) / 4, min: min + (max - min) / 4, op: 'between' } },
  { id: 'demo-category', label: 'Idle + Ramp phases', predicate: { field: 'look', op: 'lt', value: 4 } },
  { id: 'demo-boolean', label: 'Accepted only', predicate: { field: 'look', op: 'in', values: [1, 3, 5, 7] } },
] as const satisfies readonly Filter[];
const FLIGHT_FILTERS = [
  { id: 'demo-high', label: 'Above 9 km', predicate: { field: 'altitude', op: 'gt', value: 9000 } },
  { id: 'demo-low', label: 'Below 3 km', predicate: { field: 'altitude', op: 'lt', value: 3000 } },
  { id: 'demo-north', label: 'North of the equator', predicate: { field: 'latitude', op: 'gt', value: 0 } },
] as const satisfies readonly Filter[];
const FILTERS = {
  histogram: createRowFilters(SIGNAL_COUNTS), map: FLIGHT_FILTERS, parallel: createRowFilters(SIGNAL_COUNTS), scatter: createRowFilters(SIGNAL_RANGE),
};

export function LargeFilters({ chart, view }: { readonly chart: keyof typeof FILTERS; readonly view: ClientDataViewInstance }) {
  const t = useTexts(getScatterTexts);
  const active = useClientViewState(view)?.filters ?? [];
  return (
    <section className="control-section" data-testid={`${chart}-large-filters`}>
      <h2>{t('Filters')}</h2>
      <div className="route-focus-controls">
        {FILTERS[chart].map(({ id, label, predicate }) => {
          const isActive = active.some((filter) => filter.id === id);
          return (
            <button
              aria-pressed={isActive}
              className={isActive ? 'is-active' : undefined}
              key={id}
              onClick={() => (isActive ? view.removeFilter(id) : view.addFilter({ id, predicate }))}
              type="button"
            >
              {t(label)}
            </button>
          );
        })}
      </div>
    </section>
  );
}
