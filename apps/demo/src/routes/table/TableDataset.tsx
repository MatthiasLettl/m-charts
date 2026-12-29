import { useSearchParams } from 'react-router-dom';

import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts } from '../../intl/texts/table.ts';
import { ROWS_PARAM, withSize } from '../../state/demoRows.ts';
import { Choice } from '../RouteControls.tsx';
import { readTableDataset, TABLE_PARAM } from './tableUrl.ts';

/** Which table the page shows, and how many rows. Both start the page anew, see `DataPage`. */
export function TableDatasetChoices({ rows, sizes }: { rows: number; sizes: readonly number[] }) {
  const t = useTexts(getTableTexts);
  const [params, setSearchParams] = useSearchParams();
  const change = (update: (next: URLSearchParams) => void) => {
    // The columns and the order are in the URL without the router.
    const next = new URLSearchParams(window.location.search);
    update(next);
    setSearchParams(next);
  };
  return (
    <>
      <Choice
        label={t('Dataset')}
        onChange={(dataset) => change((next) => {
          next.delete('webgpuData');
          if (dataset === 'live') next.set('webgpuData', 'stream-local');
          if (dataset !== 'people' && !next.has(TABLE_PARAM)) return;
          // Other columns, other sizes.
          for (const name of ['columns', 'sort', ROWS_PARAM, TABLE_PARAM]) next.delete(name);
          if (dataset === 'people') next.set(TABLE_PARAM, dataset);
        })}
        options={[['rides', t('Rides')], ['live', t('Live rides')], ['people', t('Names')]]}
        testId="table-dataset"
        value={readTableDataset(params)}
      />
      <Choice
        label={t('Rows')}
        onChange={(value) => change((next) => next.set(ROWS_PARAM, value))}
        options={withSize(sizes, rows).map((count) => [String(count), t.compact(count)])}
        testId="table-rows"
        value={String(rows)}
      />
    </>
  );
}
