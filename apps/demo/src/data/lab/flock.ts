import { createRandom } from './random.ts';
import type { Places } from './letters.ts';

export const FLIGHTS = ['swirl', 'burst', 'rain'] as const;
export type Flight = (typeof FLIGHTS)[number];
export interface Pointer { readonly x: number; readonly y: number }

/** Points that fly to their places, each at its own pace, and make room for the pointer. */
export interface Flock {
  readonly getPlaces: () => Places;
  /** Puts every point where it belongs. */
  readonly land: () => void;
  readonly send: (to: Places, flight: Flight) => void;
  /** Moves all points by one step of 1/60 second. False once all of them rest. */
  readonly step: (pointer: Pointer | null) => boolean;
}

/** All speeds are per step, all distances in the units of the word, which is about 1 high. */
const PULL = 0.012;
const BRAKE = 0.86;
const REACH = 0.2;
const PUSH = 0.016;
const REST = 2e-4;

export function createFlock(first: Places): Flock {
  const count = first.x.length;
  const random = createRandom(count + 1);
  const pace = Float32Array.from({ length: count }, () => 0.5 + random());
  const [speedX, speedY] = [new Float32Array(count), new Float32Array(count)];
  let target = first;
  let places: Places = { x: first.x.slice(), y: first.y.slice() };
  // The chart keeps the arrays it draws, so every step writes into the other ones.
  let spare: Places = { x: new Float32Array(count), y: new Float32Array(count) };
  let turn = 0;
  return {
    getPlaces: () => places,
    land() {
      speedX.fill(0);
      speedY.fill(0);
      places = { x: target.x.slice(), y: target.y.slice() };
    },
    send(to, flight) {
      target = to;
      turn = flight === 'swirl' ? 0.03 : 0;
      const { x, y } = places;
      for (let point = 0; point < count; point += 1) {
        if (flight === 'burst') {
          const angle = random() * 2 * Math.PI;
          const speed = 0.02 + 0.13 * random() ** 2;
          speedX[point] = Math.cos(angle) * speed;
          speedY[point] = Math.sin(angle) * speed;
        } else if (flight === 'rain') {
          x[point] = to.x[point]! + (random() - 0.5) * 0.06;
          y[point] = 1.1 + random() * 2.4;
          speedX[point] = 0;
          speedY[point] = 0;
        }
      }
    },
    step(pointer) {
      const { x, y } = places;
      const { x: nextX, y: nextY } = spare;
      const { x: toX, y: toY } = target;
      let fastest = 0;
      for (let point = 0; point < count; point += 1) {
        const [fromX, fromY] = [x[point]!, y[point]!];
        const [wayX, wayY] = [toX[point]! - fromX, toY[point]! - fromY];
        const pull = PULL * pace[point]!;
        // Pulls sideways as well while the way is long, so that the point flies in a curve.
        let nextSpeedX = speedX[point]! * BRAKE + wayX * pull - wayY * turn * pace[point]!;
        let nextSpeedY = speedY[point]! * BRAKE + wayY * pull + wayX * turn * pace[point]!;
        if (pointer !== null) {
          const [awayX, awayY] = [fromX - pointer.x, fromY - pointer.y];
          const distance = awayX * awayX + awayY * awayY;
          if (distance < REACH * REACH && distance > 0) {
            const far = Math.sqrt(distance);
            const push = (1 - far / REACH) * PUSH * pace[point]! / far;
            nextSpeedX += awayX * push;
            nextSpeedY += awayY * push;
          }
        }
        speedX[point] = nextSpeedX;
        speedY[point] = nextSpeedY;
        nextX[point] = fromX + nextSpeedX;
        nextY[point] = fromY + nextSpeedY;
        fastest = Math.max(fastest, Math.abs(nextSpeedX), Math.abs(nextSpeedY));
      }
      turn *= 0.965;
      [places, spare] = [spare, places];
      return fastest > REST;
    },
  };
}
