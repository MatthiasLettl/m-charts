import type { Outlook } from './runDeviceTest.ts';

/**
 * Which of `levels` can come after `last`. `isStrong` asks for all of them at once, others only for the next one.
 * `hasRoom` tells whether the graphics card has the memory for so many points.
 */
export async function findNextLevels({ hasRoom, isStrong, last, levels, signal }: {
  readonly hasRoom: (count: number) => Promise<boolean>; readonly isStrong: boolean; readonly last: number; readonly levels: readonly number[]; readonly signal: AbortSignal;
}): Promise<Outlook> {
  const rest = levels.filter((count) => count > last);
  for (let length = isStrong ? rest.length : Math.min(1, rest.length); length > 0 && !signal.aborted; length--) {
    if (await hasRoom(rest[length - 1]!)) return { blockedAt: null, next: rest.slice(0, length) };
  }
  return { blockedAt: rest[0] ?? null, next: [] };
}
