import { createRideGenerator, type RideRequest } from './rideTable.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ readonly count: number; readonly start?: RideRequest }>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

let next: ReturnType<typeof createRideGenerator> = () => null;

/** Each message asks for the next rows, the first one also says of what. */
scope.onmessage = ({ data: { count, start } }) => {
  if (start !== undefined) next = createRideGenerator(start);
  const rows = next(count);
  scope.postMessage(rows, rows === null ? [] : Object.values(rows).map(({ buffer }) => buffer as ArrayBuffer));
};
