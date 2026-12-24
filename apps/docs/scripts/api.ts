import { resolve } from 'node:path';
import ts from 'typescript';

const source = resolve(import.meta.dirname, '../../../packages/m-charts/src');

export interface ApiRow { description: string; name: string; required: boolean; type: string }
export interface ApiTable { kind: 'commands' | 'events' | 'options'; rows: ApiRow[] }

/** Reads option, command and event tables from the types and comments of the library. */
export function createApiReader() {
  const program = ts.createProgram([resolve(source, 'index.ts')], {
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, strict: true, target: ts.ScriptTarget.ES2022,
    types: ['@webgpu/types'],
  });
  const checker = program.getTypeChecker();
  const entry = checker.getSymbolAtLocation(program.getSourceFile(resolve(source, 'index.ts'))!)!;
  const exported = new Map(checker.getExportsOfModule(entry).map((symbol) => [symbol.name, symbol]));

  const find = (name: string) => {
    const symbol = exported.get(name);
    if (!symbol) throw new Error(`The library does not export ${name}.`);
    return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  };

  return {
    has: (name: string) => exported.has(name),
    /** The declared type, on one line. */
    alias(name: string) {
      const declaration = find(name).declarations?.find(ts.isTypeAliasDeclaration);
      if (!declaration) throw new Error(`${name} is not a type alias.`);
      return printType(declaration.type);
    },
    table(name: string): ApiTable {
      const kind = /Commands$/u.test(name) ? 'commands' : /Events$/u.test(name) ? 'events' : 'options';
      const type = checker.getDeclaredTypeOfSymbol(find(name));
      const variants = type.isUnion() ? type.types : [type];
      // The field that tells the variants apart, such as the type of a map layer.
      const key = type.isUnion() ? type.getProperties().find((property) =>
        variants.every((variant) => checker.getTypeOfSymbol(variant.getProperty(property.name)!).isStringLiteral()))?.name : undefined;
      const rows = [...new Set(variants.flatMap((variant) => variant.getProperties().map((property) => property.name)))]
        .flatMap((property) => readRow(name, property, variants, key));
      return { kind, rows };
    },
  };

  /** A member of a type, or of all variants of a union that have it. */
  function readRow(owner: string, name: string, variants: readonly ts.Type[], key: string | undefined): ApiRow[] {
    const uses = variants.flatMap((variant) => {
      const property = variant.getProperty(name);
      const isLeftOut = !property || property.getJsDocTags(checker).some((tag) => tag.name === 'deprecated')
        || checker.typeToString(checker.getTypeOfSymbol(property)) === 'undefined';
      return isLeftOut ? [] : [{
        description: ts.displayPartsToString(property.getDocumentationComment(checker))
          .replace(/\{@link\s+([^}]+)\}/gu, '`$1`').replace(/\s+/gu, ' ').trim(),
        isRequired: !(property.flags & ts.SymbolFlags.Optional),
        type: describe(property),
        variant: key ? `'${(checker.getTypeOfSymbol(variant.getProperty(key)!) as ts.StringLiteralType).value}'` : '',
      }];
    });
    if (!uses.length) return [];
    const descriptions = [...new Set(uses.map((use) => use.description).filter(Boolean))];
    if (!descriptions.length) throw new Error(`${owner}.${name} needs a comment in the source, for the docs.`);
    const isEverywhere = uses.length === variants.length;
    const notes = !key || (isEverywhere && descriptions.length === 1) ? descriptions : descriptions.map((description) => {
      const users = uses.filter((use) => use.description === description);
      const required = users.every((use) => use.isRequired) && name !== key ? ' (required)' : '';
      return `${users.map((use) => `\`${use.variant}\``).join(', ')}${required}: ${description}`;
    });
    return [{
      description: notes.join(' '), name, required: isEverywhere && uses.every((use) => use.isRequired),
      type: [...new Set(uses.map((use) => use.type))].join(' | '),
    }];
  }

  function describe(property: ts.Symbol): string {
    const declaration = property.declarations?.[0];
    if (!declaration) return checker.typeToString(checker.getTypeOfSymbol(property));
    if (usesTypeParameter(declaration)) {
      // `LineColumns` instead of the `Columns` that the shared type is written with.
      return checker.typeToString(checker.getNonNullableType(checker.getTypeOfSymbol(property)), undefined,
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
    }
    if (ts.isMethodSignature(declaration)) {
      const parameters = declaration.parameters.map((parameter) =>
        `${parameter.name.getText()}${parameter.questionToken ? '?' : ''}: ${parameter.type ? printType(parameter.type) : 'any'}`);
      return `(${parameters.join(', ')}) => ${declaration.type ? printType(declaration.type) : 'void'}`;
    }
    const node = (declaration as ts.PropertySignature).type;
    if (!node) return checker.typeToString(checker.getTypeOfSymbol(property));
    const type = checker.getNonNullableType(checker.getTypeFromTypeNode(node));
    // A short list of allowed values says more than the name of its type.
    if (type.isUnion() && type.types.length <= 12
      && type.types.every((member) => member.isStringLiteral() || member.isNumberLiteral())) {
      const isNullable = /\bnull\b/u.test(node.getText());
      const values = type.types.map((member) => {
        const { value } = member as ts.LiteralType;
        return typeof value === 'string' ? `'${value}'` : String(value);
      });
      return [...values, ...(isNullable ? ['null'] : [])].join(' | ');
    }
    return printType(node);
  }

  function usesTypeParameter(node: ts.Node): boolean {
    return (ts.isTypeReferenceNode(node) && Boolean(checker.getTypeFromTypeNode(node).flags & ts.TypeFlags.TypeParameter))
      || Boolean(ts.forEachChild(node, usesTypeParameter));
  }

  function printType(node: ts.TypeNode): string {
    return node.getText()
      .replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '')
      .replace(/import\([^)]*\)\./gu, '').replace(/\breadonly /gu, '').replace(/\s+/gu, ' ')
      .replace(/^\| /u, '').replace(/\( /gu, '(').replace(/,? \)/gu, ')').replace(/; \}/gu, ' }').trim();
  }
}
