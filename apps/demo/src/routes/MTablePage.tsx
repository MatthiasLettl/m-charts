import { useSearchParams } from 'react-router-dom';

import { MTablePlotRoute } from './MTablePlotRoute.tsx';
import { PeopleTable } from './table/PeopleTable.tsx';
import { readTableDataset } from './table/tableUrl.ts';

export function MTablePage() {
  const [params] = useSearchParams();
  return readTableDataset(params) === 'people' ? <PeopleTable /> : <MTablePlotRoute />;
}
