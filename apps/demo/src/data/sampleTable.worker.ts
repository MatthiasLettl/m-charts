import { createSampleTable, type SampleId } from './sampleTables.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ readonly count: number; readonly id: SampleId }>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.onmessage = ({ data: { count, id } }) => {
  const table = createSampleTable(id, count);
  scope.postMessage(table, table.columns.map(({ values }) => values.buffer));
};
