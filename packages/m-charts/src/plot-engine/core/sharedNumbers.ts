import type { NumberKernel } from './rowKernelProgram.js';

/** A part of a program. Parts with the same text are the same. */
interface ProgramPart {
  /** About how many steps calculate it. */
  readonly cost: number;
  readonly id: number;
  useCount: number;
}

/** Steps that take as long as many others. */
const SLOW_STEPS: ReadonlySet<string> = new Set(['elapsed', 'epoch', 'exp', 'log', 'log10', 'lookup', 'modulo', 'power']);
const SLOW_COST = 8;

/**
 * Finds what a program would calculate several times. A color from a formula
 * alone needs the same number for each part of its ramp.
 */
export class SharedNumbers {
  /** The most numbers that the program has at once. */
  deepest = 0;
  private readonly byText = new Map<string, ProgramPart>();
  private readonly parts = new Map<unknown, ProgramPart>();
  /** Places without a number. Null while the program is only read. */
  private free: number[] | null = null;
  /** The numbers that are known at this step, with their places. */
  private known = new Map<ProgramPart, number>();
  private level = 0;

  /** Whether to write the program again and keep some numbers. Its stack leaves some of the places for them. */
  plan(placeCount: number): boolean {
    // Some steps use the place behind the first number.
    const free = placeCount - Math.max(2, this.deepest);
    if (free <= 0 || ![...this.byText.values()].some(isWorthKeeping)) return false;
    this.free = Array.from({ length: free }, (_, index) => placeCount - free + index);
    this.deepest = 0;
    return true;
  }

  reach(depth: number): void {
    this.deepest = Math.max(this.deepest, depth);
  }

  /** The place of a number that is already known. */
  recall(node: NumberKernel): number | null {
    const part = this.find(node);
    if (this.free !== null) return this.known.get(part) ?? null;
    // Those inside of others are counted with them.
    if (this.level === 0) part.useCount += 1;
    this.level += 1;
    return null;
  }

  /** A place for a number that has just been calculated, if the program needs it again. */
  keep(node: NumberKernel): number | null {
    if (this.free === null) this.level -= 1;
    const part = this.find(node);
    const place = isWorthKeeping(part) ? this.free?.pop() : undefined;
    if (place === undefined) return null;
    this.known.set(part, place);
    return place;
  }

  /** The program may leave these steps out, so nothing after them knows their numbers. */
  skip<T>(write: () => T): T {
    const before = new Map(this.known);
    const result = write();
    for (const [part, place] of this.known) if (!before.has(part)) this.free!.push(place);
    this.known = before;
    return result;
  }

  /** From here on, a step sees other rows, so all numbers have to be calculated again. */
  forget(): void {
    this.free?.push(...this.known.values());
    this.known.clear();
  }

  private find(value: object): ProgramPart {
    const found = this.parts.get(value);
    if (found !== undefined) return found;
    const isStep = !ArrayBuffer.isView(value);
    const used: ProgramPart[] = [];
    const describe = (field: unknown): string => {
      if (typeof field !== 'object' || field === null) return Object.is(field, -0) ? '-0' : `${typeof field} ${String(field)}`;
      const part = this.find(field);
      used.push(part);
      return `#${part.id}`;
    };
    // An array of values is only the same as itself.
    const text = isStep ? Object.entries(value).map(([name, field]) => `${name}:${describe(field)}`).join() : `values ${this.parts.size}`;
    let part = this.byText.get(text);
    if (part === undefined) {
      const { op } = value as { readonly op?: string };
      const ownCost = op === undefined || op === 'number' ? 0 : SLOW_STEPS.has(op) ? SLOW_COST : 1;
      part = { cost: used.reduce((sum, { cost }) => sum + cost, ownCost), id: this.byText.size, useCount: 0 };
      this.byText.set(text, part);
      for (const other of used) other.useCount += 1;
    }
    this.parts.set(value, part);
    return part;
  }
}

/** To keep a number and to take it again takes about one step each. */
const isWorthKeeping = ({ cost, useCount }: ProgramPart): boolean => (useCount - 1) * (cost - 1) > 1;
