/** Constants that are set for an entry point that does not use them, not even through another function. Safari makes no pipeline then. */
export function findUnusedConstants({ code, constants, entryPoint }: { code: string; constants: readonly string[]; entryPoint: string }): string[] {
  const functions = new Map([...code.matchAll(/^(?:@\S+ )*fn (\w+)[^]*?^\}/gm)].map(([text, name]) => [name!, text]));
  const reads = (name: string, constant: string, seen: Set<string>): boolean => {
    seen.add(name);
    const text = functions.get(name)!;
    return new RegExp(`\\b${constant}\\b`).test(text)
      || [...text.matchAll(/(\w+)\(/g)].some(([, called]) => functions.has(called!) && !seen.has(called!) && reads(called!, constant, seen));
  };
  return constants.filter((constant) => !reads(entryPoint, constant, new Set())).map((constant) => `${entryPoint} does not use ${constant}`);
}
