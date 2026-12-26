import { type RowMaker, splitRows } from '../rowMaker.ts';
import type { Places } from './letters.ts';
import { createChunkRandom } from './random.ts';

export const FLIGHTS = ['swirl', 'burst', 'rain'] as const;
export type Flight = (typeof FLIGHTS)[number];
export interface Pointer { readonly x: number; readonly y: number }

/** Points on their way, and how far each of them went in the last step. */
export interface Flock extends Places { readonly speedX: Float32Array; readonly speedY: Float32Array }

/** All speeds are per step of 1/60 second, all distances in the units of the word, which is about 1 high. */
const PULL = 0.012;
const BRAKE = 0.86;
const REACH = 0.2;
const PUSH = 0.016;
const REST = 2e-4;
/** Pulls sideways as well while the way is long, so that a point flies in a curve. */
const TURN = 0.03;
const TURN_BRAKE = 0.965;
/** Enough points to tell whether all of them rest. */
const WATCHED = 50_000;

type Color = readonly [red: number, green: number, blue: number];
/** What stays the same for each point: its color, from the left end of the word to the right one, and its own pace. */
export const pointMaker: RowMaker<{ readonly count: number; readonly stops: readonly Color[] }, { readonly color: Uint32Array; readonly pace: Float32Array }> = {
  countRows: ({ count }) => count,
  getColumns: () => ({ color: 'u32', pace: 'f32' }),
  kind: 'word-points',
  start({ count, stops }) {
    const starts = splitRows(count);
    return {
      fill(chunk, { color, pace }) {
        const random = createChunkRandom(count + 1, chunk);
        for (let index = 0; index < pace.length; index += 1) {
          pace[index] = 0.5 + random();
          const place = (starts[chunk]! + index) / count * (stops.length - 1);
          const [from, to] = [stops[Math.floor(place)]!, stops[Math.min(stops.length - 1, Math.floor(place) + 1)]!];
          const share = place % 1;
          color[index] = ((Math.round(from[0] + (to[0] - from[0]) * share) << 24) | (Math.round(from[1] + (to[1] - from[1]) * share) << 16) |
            (Math.round(from[2] + (to[2] - from[2]) * share) << 8) | 215) >>> 0;
        }
      },
      starts,
    };
  },
};

const FLOCK_COLUMNS = { speedX: 'f32', speedY: 'f32', x: 'f32', y: 'f32' } as const;

/** Throws the points into the air, from where they are or else from their new places. Without a flight they land there at once. */
export const launchMaker: RowMaker<{ readonly flight: 'burst' | 'rain' | null; readonly from: Places | null; readonly seed: number; readonly to: Places }, Flock> = {
  countRows: ({ to }) => to.x.length,
  getColumns: () => FLOCK_COLUMNS,
  kind: 'word-launch',
  start({ flight, from, seed, to }) {
    const starts = splitRows(to.x.length);
    return {
      fill(chunk, { speedX, speedY, x, y }) {
        const random = createChunkRandom(seed, chunk);
        const { x: startX, y: startY } = flight === 'burst' && from !== null ? from : to;
        for (let index = 0, point = starts[chunk]!; index < x.length; index += 1, point += 1) {
          const [angle, speed] = flight === 'burst' ? [random() * 2 * Math.PI, 0.02 + 0.13 * random() ** 2] : [0, 0];
          speedX[index] = Math.cos(angle) * speed;
          speedY[index] = Math.sin(angle) * speed;
          x[index] = startX[point]! + (flight === 'rain' ? (random() - 0.5) * 0.06 : 0);
          y[index] = flight === 'rain' ? 1.1 + random() * 2.4 : startY[point]!;
        }
      },
      starts,
    };
  },
};

export interface FlightRequest {
  readonly from: Flock;
  readonly pace: Float32Array;
  readonly pointer: Pointer | null;
  readonly steps: number;
  readonly to: Places;
  readonly turn: number;
}
/** Moves each point to its place, and out of the way of the pointer. */
export const flyMaker: RowMaker<FlightRequest, Flock> = {
  countRows: ({ to }) => to.x.length,
  getColumns: () => FLOCK_COLUMNS,
  kind: 'word-flight',
  start({ from, pace, pointer, steps, to, turn: firstTurn }) {
    const starts = splitRows(to.x.length);
    return {
      fill(chunk, columns) {
        const [start, end] = [starts[chunk]!, starts[chunk + 1]!];
        const [toX, toY, ownPace] = [to.x.subarray(start, end), to.y.subarray(start, end), pace.subarray(start, end)];
        let [speedX, speedY, x, y] = [from.speedX, from.speedY, from.x, from.y].map((column) => column.subarray(start, end)) as [Float32Array, Float32Array, Float32Array, Float32Array];
        let turn = firstTurn;
        for (let step = 0; step < steps; step += 1) {
          for (let point = 0; point < x.length; point += 1) {
            const [fromX, fromY] = [x[point]!, y[point]!];
            const [wayX, wayY] = [toX[point]! - fromX, toY[point]! - fromY];
            const pull = PULL * ownPace[point]!;
            const aside = turn * ownPace[point]!;
            let nextSpeedX = speedX[point]! * BRAKE + wayX * pull - wayY * aside;
            let nextSpeedY = speedY[point]! * BRAKE + wayY * pull + wayX * aside;
            if (pointer !== null) {
              const [awayX, awayY] = [fromX - pointer.x, fromY - pointer.y];
              const distance = awayX * awayX + awayY * awayY;
              if (distance < REACH * REACH && distance > 0) {
                const far = Math.sqrt(distance);
                const push = (1 - far / REACH) * PUSH * ownPace[point]! / far;
                nextSpeedX += awayX * push;
                nextSpeedY += awayY * push;
              }
            }
            columns.speedX[point] = nextSpeedX;
            columns.speedY[point] = nextSpeedY;
            columns.x[point] = fromX + nextSpeedX;
            columns.y[point] = fromY + nextSpeedY;
          }
          ({ speedX, speedY, x, y } = columns);
          turn *= TURN_BRAKE;
        }
      },
      starts,
    };
  },
};

export const startTurn = (flight: Flight | null) => (flight === 'swirl' ? TURN : 0);
export const brakeTurn = (turn: number, steps: number) => turn * TURN_BRAKE ** steps;

export function isResting({ speedX, speedY }: Flock): boolean {
  const step = Math.ceil(speedX.length / WATCHED);
  for (let point = 0; point < speedX.length; point += step) if (Math.abs(speedX[point]!) > REST || Math.abs(speedY[point]!) > REST) return false;
  return true;
}
