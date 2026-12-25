import { createRandom } from './random.ts';

export const SENSOR_KEYS = ['north', 'east', 'center', 'west', 'south'] as const;
export type SensorKey = (typeof SENSOR_KEYS)[number];

/** Has room for the strongest quake above the first and below the last sensor. */
export const SENSOR_RANGE = { max: 5.2, min: -1.2 } as const;

export interface Measurements {
  /** Seconds since the start. */
  readonly time: Float64Array;
  /** Each sensor swings around its place: 4 at the top, 0 at the bottom. */
  readonly values: Readonly<Record<SensorKey, Float32Array>>;
}

/** Seconds from one quake to the next, on average. */
const QUIET = 5;
/** Seconds that a quake needs from one sensor to the next. */
const TRAVEL = 0.16;

/** Made-up earthquake sensors: a hum, some noise, and now and then a quake that reaches one after the other. */
export function createSensors(rowsPerSecond: number): { read: (count: number) => Measurements } {
  const random = createRandom(5);
  const quakes: { readonly at: number; readonly first: number; readonly power: number; readonly tone: number }[] = [{ at: 1.2, first: 2, power: 0.75, tone: 9 }];
  let row = 0;
  return {
    read(count) {
      const time = new Float64Array(count);
      const values = Object.fromEntries(SENSOR_KEYS.map((key) => [key, new Float32Array(count)])) as Record<SensorKey, Float32Array>;
      const end = (row + count) / rowsPerSecond;
      while (quakes.at(-1)!.at < end) {
        quakes.push({ at: quakes.at(-1)!.at + QUIET * (0.4 + 1.2 * random()), first: Math.floor(random() * 5), power: 0.2 + 0.9 * random() ** 2, tone: 5 + random() * 9 });
      }
      const lately = quakes.filter(({ at }) => at < end && at > row / rowsPerSecond - 8);
      for (let index = 0; index < count; index += 1) time[index] = (row + index) / rowsPerSecond;
      SENSOR_KEYS.forEach((key, sensor) => {
        const column = values[key];
        for (let index = 0; index < count; index += 1) {
          const now = time[index]!;
          const hum = 0.035 * Math.sin(now * 2 * Math.PI * (0.31 + sensor * 0.07)) + 0.03 * Math.sin(now * 2 * Math.PI * 50 + sensor) + (random() - 0.5) * 0.06;
          let shake = 0;
          for (const { at, first, power, tone } of lately) {
            const since = now - at - Math.abs(sensor - first) * TRAVEL;
            if (since <= 0) continue;
            const strength = power * Math.min(1, since * 9) * Math.exp(-since * 1.15) / (1 + Math.abs(sensor - first) * 0.35);
            shake += strength * (Math.sin(since * 2 * Math.PI * tone) + 0.5 * Math.sin(since * 2 * Math.PI * tone * 2.7 + sensor));
          }
          // Two strong quakes at once would leave the chart.
          column[index] = SENSOR_KEYS.length - 1 - sensor + (hum + Math.max(-1.3, Math.min(1.3, shake))) * 0.8;
        }
      });
      row += count;
      return { time, values };
    },
  };
}
