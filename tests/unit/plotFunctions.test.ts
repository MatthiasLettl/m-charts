import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';

// Safari and Firefox keep what an async function got as long as a function that it made is there. One that such a
// function adds to a plot would keep the first columns, also after others replaced them. Chromium lets them go.
const found: string[] = [];
let checked = 0;
for (const file of globSync('packages/m-charts/src/plots/*.ts')) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node, isInAsync: boolean, isAdded: boolean): void => {
    if (ts.isFunctionLike(node)) {
      if (isAdded) found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      isInAsync = ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) ?? false);
      if (isInAsync) checked += 1;
      isAdded = false;
    }
    if (isInAsync && ts.isCallExpression(node) && node.expression.getText() === 'Object.assign') isAdded = true;
    ts.forEachChild(node, (child) => visit(child, isInAsync, isAdded));
  };
  visit(source, false, false);
}
assert.ok(checked > 10, `${checked} async functions`);
assert.deepEqual(found, [], 'Make this function outside of the async one.');
