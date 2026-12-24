import { ListFilter } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { TablePlotInstance } from '@matthiaslettl/m-charts';

import { Popover } from '../../components/ui/popover.tsx';
import { RIDE_ZONES } from '../../data/rideTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts } from '../../intl/texts/table.ts';
import type { RideFilters } from './rideFilters.ts';

const BUTTON = 'size-6 p-0 aria-pressed:bg-primary aria-pressed:text-primary-foreground pointer-coarse:size-8 [&_svg]:size-3.5!';

export function HeaderFilters({ filters: { driver, zones }, onChange, table }: {
  filters: RideFilters;
  onChange: (change: Partial<RideFilters>) => void;
  table: TablePlotInstance;
}) {
  const t = useTexts(getTableTexts);
  const [driverSlot, zoneSlot] = ['driver', 'zone'].map((id) => table.commands.getHeaderSlot(id));
  return (
    <>
      {driverSlot == null ? null : createPortal((
        <Popover
          aria-label={t('Filter drivers')}
          aria-pressed={driver !== ''}
          className={BUTTON}
          content={(
            <label className="grid gap-1.5 text-xs font-normal text-muted-foreground">
              {t('Name contains')}
              <input
                className="w-44" onChange={({ target }) => onChange({ driver: target.value })} placeholder={t('for example Ada')}
                type="search" value={driver}
              />
            </label>
          )}
          size="icon"
          variant="ghost"
        >
          <ListFilter aria-hidden="true" />
        </Popover>
      ), driverSlot)}
      {zoneSlot == null ? null : createPortal((
        <Popover
          aria-label={t('Filter zones')}
          aria-pressed={zones.length < RIDE_ZONES.length}
          className={BUTTON}
          content={(
            <fieldset className="m-0 grid min-w-36 gap-0.5 border-0 p-0 font-normal">
              <legend className="mb-1 p-0 text-xs text-muted-foreground">{t('Zone')}</legend>
              {RIDE_ZONES.map((zone, code) => (
                <label className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent pointer-coarse:py-2" key={zone}>
                  <input
                    checked={zones.includes(code)}
                    onChange={({ target }) => onChange({ zones: RIDE_ZONES.map((_, other) => other).filter((other) => (other === code ? target.checked : zones.includes(other))) })}
                    type="checkbox"
                  />
                  {t(zone)}
                </label>
              ))}
            </fieldset>
          )}
          size="icon"
          variant="ghost"
        >
          <ListFilter aria-hidden="true" />
        </Popover>
      ), zoneSlot)}
    </>
  );
}
