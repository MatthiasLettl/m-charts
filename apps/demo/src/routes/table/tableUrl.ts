import type { TableColumnState, TableGesturePreset, TableRowColor, TableSort } from '@matthiaslettl/m-charts';

import { writeUrl } from '../line/lineUrl.ts';

const put = (key: string, value: string) => writeUrl((params) => {
  if (value === '') params.delete(key);
  else params.set(key, value);
});

export const TABLE_PARAM = 'table';
export const readTableDataset = (params: URLSearchParams): 'live' | 'people' | 'rides' =>
  (params.get(TABLE_PARAM) === 'people' ? 'people' : params.get('webgpuData') === 'stream-local' ? 'live' : 'rides');

export const readGestures = (params: URLSearchParams): TableGesturePreset => (params.get('gestures') === 'tables' ? 'tables' : 'charts');
export const writeGestures = (preset: TableGesturePreset) => put('gestures', preset === 'charts' ? '' : preset);
export const readCellGestures = (params: URLSearchParams) => params.get('cells') === 'on';
export const writeCellGestures = (isOn: boolean) => put('cells', isOn ? 'on' : '');

export type RowColorChoice = TableRowColor | 'none';
export const ROW_COLORS = ['none', 'mark', 'background', 'text'] as const satisfies readonly RowColorChoice[];
export const readRowColor = (params: URLSearchParams): RowColorChoice => ROW_COLORS.find((color) => color === params.get('rowColor')) ?? 'none';
export const writeRowColor = (color: RowColorChoice) => put('rowColor', color === 'none' ? '' : color);

export const readCheckboxes = (params: URLSearchParams): boolean => params.get('checkboxes') !== 'off';
export const writeCheckboxes = (isOn: boolean) => put('checkboxes', isOn ? '' : 'off');

export const readIsOverview = (params: URLSearchParams): boolean => params.get('view') === 'overview';
export const writeIsOverview = (isOverview: boolean) => put('view', isOverview ? 'overview' : '');

/** `fare.desc,zone` sorts by fare first. */
export const readSort = (params: URLSearchParams, columnIds: readonly string[]): readonly TableSort[] =>
  (params.get('sort') ?? '').split(',').flatMap((part): TableSort[] => {
    const [columnId = '', order] = part.split('.');
    return columnIds.includes(columnId) ? [{ columnId, direction: order === 'desc' ? 'descending' : 'ascending' }] : [];
  });
export const writeSort = (sort: readonly TableSort[]) =>
  put('sort', sort.map(({ columnId, direction }) => (direction === 'descending' ? `${columnId}.desc` : columnId)).join(','));

/** Order, width and pinning, such as `ride:90:p,fare:120`. The table reports them, and this page keeps them in the link. */
export const readColumns = (params: URLSearchParams, columnIds: readonly string[]): readonly TableColumnState[] =>
  (params.get('columns') ?? '').split(',').flatMap((part): TableColumnState[] => {
    const [id = '', width, flags = ''] = part.split(':');
    if (!columnIds.includes(id) || !(Number(width) > 0)) return [];
    return [{ hidden: flags.includes('h'), id, pinned: flags.includes('p'), width: Number(width) }];
  });
export const writeColumns = (layout: readonly TableColumnState[] | null) => put('columns', (layout ?? [])
  .map(({ hidden, id, pinned, width }) => [id, Math.round(width!), `${pinned ? 'p' : ''}${hidden ? 'h' : ''}`].join(':').replace(/:$/u, '')).join(','));
