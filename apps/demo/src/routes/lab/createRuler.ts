import type { Stars } from '../../data/lab/galaxy.ts';
import { colorStars } from '../../data/lab/loadLabRows.ts';
import { type Rule, type RuleColumns, ruleMaker } from '../../data/lab/rules.ts';
import { allocate, deriveRows } from '../../data/loadRows.ts';

export interface RuleResult extends RuleColumns { readonly color: Uint32Array; readonly matches: number }

const isSame = (left: Rule | null, right: Rule) => left?.above === right.above && left.isDark === right.isDark && left.look === right.look;

/**
 * Applies rules one after the other, each with all workers. While one runs, only the latest of the others waits, so a
 * slider never builds up a queue.
 */
export function createRuler(stars: Stars, onResult: (result: RuleResult, startedAt: number) => void, onError: (error: unknown) => void, signal: AbortSignal) {
  let isBusy = false;
  let last: Rule | null = null;
  let next: Rule | null = null;
  // The chart still draws the last columns while the next ones are made, so two of them take turns.
  let shown: RuleColumns | undefined;
  let spare: RuleColumns | undefined;
  /** The colors of stars that a rule leaves as they are. */
  let own: { readonly color: Uint32Array; readonly isDark: boolean } | null = null;
  const run = async (rule: Rule): Promise<RuleResult> => {
    last = rule;
    const matches = new Int32Array(allocate(4));
    const columns = await deriveRows(ruleMaker, { matches, rule, stars }, signal, spare);
    [shown, spare] = [columns, shown];
    if (columns.color === undefined && own?.isDark !== rule.isDark) own = { color: await colorStars(stars.tone, rule.isDark, signal), isDark: rule.isDark };
    return { ...columns, color: columns.color ?? own!.color, matches: matches[0]! };
  };
  const work = async () => {
    isBusy = true;
    try {
      while (next !== null) {
        const [rule, startedAt]: [Rule, number] = [next, performance.now()];
        next = null;
        onResult(await run(rule), startedAt);
      }
      isBusy = false;
    } catch (error) {
      if (!signal.aborted) onError(error);
    }
  };
  return {
    apply(rule: Rule) {
      if (next === null && isSame(last, rule)) return;
      next = rule;
      if (!isBusy) void work();
    },
    /** The first rule, before there is a chart. */
    start: run,
  };
}
