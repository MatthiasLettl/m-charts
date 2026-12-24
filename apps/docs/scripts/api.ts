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
      const properties = type.isUnion() ? unionProperties(type) : type.getProperties();
      const rows: ApiRow[] = [];
      for (const property of properties) {
        if (property.getJsDocTags(checker).some((tag) => tag.name === 'deprecated')) continue;
        const description = ts.displayPartsToString(property.getDocumentationComment(checker))
          .replace(/\{@link\s+([^}]+)\}/gu, '`$1`').replace(/\s+/gu, ' ').trim();
        if (!description) throw new Error(`${name}.${property.name} needs a comment in the source, for the docs.`);
        rows.push({
          description, name: property.name, required: !(property.flags & ts.SymbolFlags.Optional),
          type: describe(property),
        });
      }
      return { kind, rows };
    },
  };

  /** Members of a union, such as the layers of a map. A member that not every variant has is optional. */
  function unionProperties(type: ts.UnionType) {
    const members = new Map<string, ts.Symbol>();
    for (const variant of type.types) {
      for (const property of variant.getProperties()) {
        if (!members.has(property.name)) members.set(property.name, property);
      }
    }
    return [...members.values()];
  }

  function describe(property: ts.Symbol): string {
    const declaration = property.declarations?.[0];
    if (!declaration) return checker.typeToString(checker.getTypeOfSymbol(property));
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

  function printType(node: ts.TypeNode): string {
    return node.getText()
      .replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '')
      .replace(/import\([^)]*\)\./gu, '').replace(/\breadonly /gu, '').replace(/\s+/gu, ' ')
      .replace(/^\| /u, '').replace(/\( /gu, '(').replace(/,? \)/gu, ')').replace(/; \}/gu, ' }').trim();
  }
}
