import type { Rule, RuleResult, RuleRows } from '../../data/lab/rules.ts';
import RulesWorker from '../../data/lab/rules.worker.ts?worker&inline';

/**
 * Applies rules in a worker, one after the other. While one runs, only the latest of the others waits, so a slider
 * never builds up a queue.
 */
export function createRuler(rows: RuleRows, onResult: (result: RuleResult, startedAt: number) => void, onError: (error: unknown) => void) {
  const worker = new RulesWorker();
  worker.onerror = (event) => onError(new Error(event.message || 'The worker did not start.'));
  try {
    worker.postMessage({ rows });
  } catch (error) {
    worker.terminate();
    throw error;
  }
  let isBusy = false;
  let startedAt = 0;
  let next: Rule | null = null;
  const send = (rule: Rule) => {
    isBusy = true;
    startedAt = performance.now();
    worker.postMessage({ rule });
  };
  worker.onmessage = ({ data }: MessageEvent<RuleResult>) => {
    try {
      onResult(data, startedAt);
    } catch (error) {
      onError(error);
      return;
    }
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
