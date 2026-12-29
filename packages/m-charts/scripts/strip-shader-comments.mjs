// Shaders and the code of the workers are text for JavaScript, so a bundler leaves their comments and indentation in. They stay in `src`,
// but no page has to load them. Empty lines stay as well, since the line numbers of errors and source maps count them.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';

const isShader = (text) => /^\s*(?:@\w+|fn |struct |var<|const |let |void |uniform |precision |#version|in |out |return |if \(|for \()/mu.test(text);

let saved = 0;
for (const entry of await readdir('dist', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
  const path = join(entry.parentPath ?? entry.path, entry.name);
  const source = await readFile(path, 'utf8');
  if (!source.includes('`')) continue;
  const parts = [];
  let at = 0;
  const visit = (node) => {
    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const start = node.getStart(file), text = source.slice(start, node.end);
      if (text.includes('\n') && isShader(text)) {
        parts.push(source.slice(at, start), text.replace(/\n[ \t]*(?:\/\/[^\n`$]*|\/\*(?:(?!\*\/)[^\n`$])*\*\/)(?=\n)/gu, '\n').replace(/\n[ \t]+/gu, '\n'));
        at = node.end;
      }
    }
    ts.forEachChild(node, visit);
  };
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  visit(file);
  if (at === 0) continue;
  const result = parts.join('') + source.slice(at);
  saved += source.length - result.length;
  await writeFile(path, result);
}
console.log(`shaders and workers: ${(saved / 1024).toFixed(0)} KiB of comments and indentation left out`);
