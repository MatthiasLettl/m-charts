import type { FastScatterRange } from './types.js';

/** The largest error of a position on the screen. */
const MAX_ERROR_PX = 1 / 8;
/** Largest rounding error of a 32-bit float, relative to its value. */
const FLOAT_ERROR = 2 ** -24;

/**
 * The GPU gets the distance of every value from an origin, as 32-bit floats. Deep
 * in a view that is far away from the origin, such floats are further apart than
 * the pixels. A timestamp in a year of milliseconds, for example, is off by up to
 * a second. Returns the middle of the view then, from which they are close enough
 * until the view has moved by a million pixels.
 */
export function findNearerOrigin({ max, min }: FastScatterRange, origin: number, sizePx: number): number | undefined {
  const reach = Math.max(Math.abs(min - origin), Math.abs(max - origin));
  const pixel = Math.abs(max - min) / Math.max(1, sizePx);
  const middle = min + (max - min) / 2;
  return reach * FLOAT_ERROR > pixel * MAX_ERROR_PX && pixel > 0 && Number.isFinite(middle) ? middle : undefined;
}

/** A plot, or the X axis of all plots, and the column that it reads. */
export interface OriginUser<Column> {
  readonly column: Column;
  readonly origin: number;
  readonly range: FastScatterRange;
  readonly sizePx: number;
}

export interface OriginMove<Column, User> {
  readonly column: Column;
  /** Whether nobody needs the column as it was. */
  readonly isReplaced: boolean;
  readonly origin: number;
  readonly range: FastScatterRange;
  readonly users: readonly User[];
}

/**
 * New origins for columns that are too coarse for a view. One origin can serve many
 * plots with the same column, but not two that are deep in different places of it.
 */
export function findOriginMoves<Column, User extends OriginUser<Column>>(users: readonly User[]): OriginMove<Column, User>[] {
  const moves: OriginMove<Column, User>[] = [];
  const isCoarse = ({ range, sizePx }: User, origin: number) => findNearerOrigin(range, origin, sizePx) !== undefined;
  for (const column of new Set(users.map((user) => user.column))) {
    const all = users.filter((user) => user.column === column);
    // The origin of a narrow view is usually fine for a wide one, but not the other way around.
    let coarse = all.filter((user) => isCoarse(user, user.origin))
      .sort((left, right) => Math.abs(left.range.max - left.range.min) - Math.abs(right.range.max - right.range.min));
    while (coarse.length > 0) {
      const { origin: previous, range, sizePx } = coarse[0]!;
      const origin = findNearerOrigin(range, previous, sizePx)!;
      const served = all.filter((user) => user === coarse[0] || !isCoarse(user, origin));
      const isReplaced = served.length === all.length;
      moves.push({ column, isReplaced, origin, range, users: isReplaced ? all : served.filter((user) => coarse.includes(user)) });
      coarse = coarse.filter((user) => !served.includes(user));
    }
  }
  return moves;
}
