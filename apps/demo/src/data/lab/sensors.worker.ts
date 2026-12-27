import { createSensors } from './sensors.ts';

let sensors: ReturnType<typeof createSensors> | null = null;

/** One worker is one stream: each message asks for the next rows. */
onmessage = ({ data: { count, rowsPerSecond } }: MessageEvent<{ readonly count: number; readonly rowsPerSecond: number }>) => {
  sensors ??= createSensors(rowsPerSecond);
  const rows = sensors.read(count);
  postMessage(rows, { transfer: [rows.time.buffer, ...Object.values(rows.values).map(({ buffer }) => buffer)] });
};
