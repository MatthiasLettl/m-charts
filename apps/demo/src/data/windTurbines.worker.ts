import { createTurbineGenerator, type TurbineRequest } from './windTurbines.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ readonly count: number; readonly start?: TurbineRequest }>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

let next: ReturnType<typeof createTurbineGenerator> = () => null;

/** Each message asks for the next rows, the first one also says of what. */
scope.onmessage = ({ data: { count, start } }) => {
  if (start !== undefined) next = createTurbineGenerator(start);
  const rows = next(count);
  scope.postMessage(rows, rows === null ? []
    : [rows.time.buffer, ...Object.values(rows.y).map(({ buffer }) => buffer), ...(rows.series === undefined ? [] : [rows.series.buffer])]);
};
