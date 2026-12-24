import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts } from '../../intl/texts/table.ts';
import type { RideInfoTarget, RideNumbers } from './rideInfoButton.ts';

/** Values that no column has. */
export function RideInfo({ numbers: { distance, duration, fare }, target: { rect, row } }: { numbers: RideNumbers; target: RideInfoTarget }) {
  const t = useTexts(getTableTexts);
  const isBelow = rect.bottom + 130 < window.innerHeight;
  // Transformations can leave a ride without a distance or a duration.
  const format = (value: number, digits: number, unit: string) => (Number.isFinite(value) ? `${t.fixed(value, digits)} ${unit}` : '–');
  return (
    <div
      className="pointer-events-none fixed z-20 grid min-w-44 gap-1 rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-lg"
      data-testid="table-ride-info" role="tooltip"
      style={{ left: rect.right + 4, ...(isBelow ? { top: rect.top } : { bottom: window.innerHeight - rect.bottom }) }}
    >
      <strong className="font-semibold">{t('Ride {$number :number}', { number: row + 1 })}</strong>
      <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 tabular-nums [&_dd]:m-0 [&_dd]:text-right [&_dt]:text-muted-foreground">
        <dt>{t('Average speed')}</dt><dd>{format(distance / duration * 60, 1, 'km/h')}</dd>
        <dt>{t('Fare per km')}</dt><dd>{format(fare / distance, 2, '€')}</dd>
        <dt>{t('Fare per minute')}</dt><dd>{format(fare / duration, 2, '€')}</dd>
      </dl>
    </div>
  );
}
