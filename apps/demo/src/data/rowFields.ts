import { type RowMaker, splitRows } from './rowMaker.ts';

/** Three values per row that only the filters of a page use. */
export const rowFieldMaker: RowMaker<{ readonly rows: number }, {
  readonly group: Uint8Array; readonly isReferenceMember: Uint8Array; readonly sourceRow: Uint32Array;
}> = {
  countRows: ({ rows }) => rows,
  getColumns: () => ({ group: 'u8', isReferenceMember: 'u8', sourceRow: 'u32' }),
  kind: 'fields',
  start({ rows }) {
    const starts = splitRows(rows);
    return {
      starts,
      fill(chunk, { group, isReferenceMember, sourceRow }) {
        for (let index = 0, row = starts[chunk]!; index < sourceRow.length; index += 1, row += 1) {
          sourceRow[index] = row;
          group[index] = row % 5;
          isReferenceMember[index] = row % 17 === 0 ? 1 : 0;
        }
      },
    };
  },
};
