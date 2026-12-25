import type { Rule, RuleResult, RuleRows } from '../../data/lab/rules.ts';

/**
 * Applies rules in a worker, one after the other. While one runs, only the latest of the others waits, so a slider
 * never builds up a queue.
 */
export function createRuler(rows: RuleRows, onResult: (result: RuleResult) => void) {
  const worker = new Worker(new URL('../../data/lab/rules.worker.ts', import.meta.url), { type: 'module' });
  worker.postMessage({ rows });
  let isBusy = false;
  let next: Rule | null = null;
  const send = (rule: Rule) => {
    isBusy = true;
    worker.postMessage({ rule });
  };
  worker.onmessage = ({ data }: MessageEvent<RuleResult>) => {
    onResult(data);
    isBusy = false;
    if (next === null) return;
    const rule = next;
    next = null;
    send(rule);
  };
  return {
    apply(rule: Rule) {
      if (isBusy) next = rule;
      else send(rule);
    },
    dispose: () => worker.terminate(),
  };
}
