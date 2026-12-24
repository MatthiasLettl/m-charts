import { RIDE_ZONES } from '../../data/rideTable.ts';

/** Filters of this page. The table only keeps a place for them in its header. */
export interface RideFilters {
  readonly driver: string;
  /** Codes of the zones that stay. */
  readonly zones: readonly number[];
}
export const NO_FILTERS: RideFilters = { driver: '', zones: RIDE_ZONES.map((_, code) => code) };

/** The bars above the table. */
export const HISTOGRAMS = [
  { key: 'distance', label: 'Distance', max: 40, unit: 'km' },
  { key: 'duration', label: 'Duration', max: 80, unit: 'min' },
  { key: 'fare', label: 'Fare', max: 100, unit: '€' },
] as const;
export type HistogramColumn = (typeof HISTOGRAMS)[number];
