import { applyRule, type Rule, type RuleRows } from './rules.ts';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ readonly rows: RuleRows } | { readonly rule: Rule }>) => void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};
let rows: RuleRows | null = null;

scope.onmessage = ({ data }) => {
  if ('rows' in data) {
    rows = data.rows;
    return;
  }
  const look = applyRule(rows!, data.rule);
  scope.postMessage(look, Object.values(look).filter(ArrayBuffer.isView).map(({ buffer }) => buffer as ArrayBuffer));
};
