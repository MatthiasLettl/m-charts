import { createTaxiRides } from './taxiRides.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<number>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.onmessage = ({ data: count }) => {
  const table = createTaxiRides(count);
  scope.postMessage(table, table.columns.map(({ values }) => values.buffer));
};
