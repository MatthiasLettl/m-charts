import { nextNumber } from './nextNumber.js';
import type { KernelRamp, PaintSteps } from './rowKernelProgram.js';

type Paint = PaintSteps['paints'][number];

/** Part of a ramp that the end of one and the start of the next can be apart, as both are sums of 64-bit floats. */
const ROUNDING = 2 ** -40;

/**
 * Finds the ramps that start where the one before them ends, as in a scale of three colors: each of them paints the
 * rows after its start. A row there looks the same with either of the two. So its place on the ramp tells a shader
 * well enough whether it comes after the start, and no kernel has to test the exact value.
 */
export function findJoinedRamps(paints: readonly Paint[]): readonly boolean[] {
  let isPainted = false;
  return paints.map((paint, index) => {
    const isJoined = isPainted && isNext(paint, paints[index - 1]!);
    // Rows before the start of a joined ramp have the ones before it.
    isPainted = isJoined || paint.op !== 'cells' && paint.rows.op === 'all';
    return isJoined;
  });
}

function isNext(paint: Paint, before: Paint): boolean {
  const number = getNumber(paint);
  if (number === null || number !== getNumber(before)) return false;
  const { rows, ramp } = paint as Paint & { ramp: KernelRamp };
  const { start } = ramp;
  const isAfterStart = (rows.op === 'range' && rows.values === number || rows.op === 'between' && rows.number === number) &&
    rows.max === Number.MAX_VALUE && (rows.min === start || rows.min === nextNumber(start, 1));
  return isAfterStart && ramp.span > 0 && ramp.span < Infinity && meets((before as { ramp: KernelRamp }).ramp, ramp);
}

function getNumber(paint: Paint): object | null {
  return paint.op === 'ramp' ? paint.values : paint.op === 'formula' ? paint.number : null;
}

function meets(before: KernelRamp, { span, start, to }: KernelRamp): boolean {
  if (!(Math.abs(before.start + before.span - start) <= Math.min(Math.abs(before.span), span) * ROUNDING)) return false;
  if ('colors' in to) return 'colors' in before.to && before.to.colors[1] === to.colors[0];
  return 'numbers' in before.to && before.to.numbers[1] === to.numbers[0] && before.to.max === to.max && before.to.min === to.min &&
    // Half of a step there would be rounded to different numbers.
    before.to.isWhole !== true && to.isWhole !== true;
}
