import { createFlightGenerator } from './flights.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ readonly count: number; readonly start?: number }>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

let next: ReturnType<typeof createFlightGenerator> = () => null;

/** Each message asks for the next rows, the first one also says of how many. */
scope.onmessage = ({ data: { count, start } }) => {
  if (start !== undefined) next = createFlightGenerator(start);
  const rows = next(count);
  scope.postMessage(rows, rows === null ? [] : [rows.series.buffer, rows.x.buffer, ...Object.values(rows.y).map(({ buffer }) => buffer)]);
};
