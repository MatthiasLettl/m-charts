// Checks every TypeScript block of the pages and every example against the library.
//   pnpm docs:check-code [page…]
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { SLUGS } from '../pages.ts';
import { createCodeFiles, LIBRARY_ENTRY, readExampleFiles, readExportedNames } from './code.ts';
import { docsDir, pagePath, readPage } from './pages.ts';

const work = join(docsDir, '.code');
const options: ts.CompilerOptions = {
  allowImportingTsExtensions: true, jsx: ts.JsxEmit.ReactJSX, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true,
  paths: { '@matthiaslettl/m-charts': [LIBRARY_ENTRY] }, skipLibCheck: true, strict: true, target: ts.ScriptTarget.ES2023,
  types: ['@webgpu/types'],
};

const program = ts.createProgram([LIBRARY_ENTRY], options);
const wanted = process.argv.slice(2);
const pages = SLUGS.filter((slug) => (!wanted.length || wanted.includes(slug)) && existsSync(pagePath('en', slug)))
  .map((slug) => readPage('en', slug));
const files = [...createCodeFiles(pages, readExportedNames(program)), ...readExampleFiles()];

rmSync(work, { force: true, recursive: true });
try {
  for (const { code, name } of files) {
    mkdirSync(dirname(join(work, name)), { recursive: true });
    writeFileSync(join(work, name), code);
  }
  writeFileSync(join(work, 'styles.d.ts'), "declare module '*.css';\n");
  const errors = ts.getPreEmitDiagnostics(ts.createProgram(['styles.d.ts', ...files.map(({ name }) => name)].map((name) => join(work, name)), options, undefined, program))
    .filter((diagnostic) => diagnostic.file?.fileName.startsWith(work));
  for (const { file, messageText, start } of errors) {
    const { line } = file!.getLineAndCharacterOfPosition(start ?? 0);
    console.error(`${relative(work, file!.fileName)}: ${file!.text.split('\n')[line]!.trim()}\n    ${
      ts.flattenDiagnosticMessageText(messageText, '\n    ')}`);
  }
  if (errors.length) process.exitCode = 1;
  else console.log(`${files.length} code blocks and examples match the library`);
} finally {
  rmSync(work, { force: true, recursive: true });
}
