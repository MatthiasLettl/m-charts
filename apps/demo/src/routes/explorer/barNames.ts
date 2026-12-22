const GAP = 8;
/** About six letters. */
const MIN_WIDTH = 40;

/**
 * Names below bars of the same width, without overlaps. Names are cut a bit first, then only every nth bar gets one.
 * `start` is where the first bar begins and `end` where the space for names ends.
 */
export function fitBarNames(names: readonly string[], { barWidth, canCut, end, measure, start }: {
  barWidth: number;
  /** Numbers would become other numbers. */
  canCut: boolean;
  end: number;
  measure: (text: string) => number;
  start: number;
}): string[] {
  const longest = Math.max(...names.map(measure));
  const least = canCut ? Math.min(longest, MIN_WIDTH) : longest;
  const every = Math.ceil((least + GAP) / barWidth);
  const offset = Math.floor((every - 1) / 2);
  return names.map((name, index) => {
    if (index % every !== offset) return '';
    const center = start + (index + 0.5) * barWidth;
    const width = Math.min(barWidth * every - GAP, (end - center) * 2);
    if (measure(name) <= width) return name;
    return canCut && width >= least ? cut(name, names, (text) => measure(text) <= width) : '';
  });
}

/** Cuts the end, or the middle where names would look the same. */
function cut(name: string, names: readonly string[], fits: (text: string) => boolean): string {
  // Whole characters, also those of two code units.
  const letters = [...name];
  for (let length = letters.length - 1; length > 0; length -= 1) {
    const head = letters.slice(0, length).join('');
    if (!fits(`${head}…`)) continue;
    if (names.filter((other) => other.startsWith(head)).length < 2 || length < 2) return `${head}…`;
    const tail = Math.floor(length / 2);
    const middle = `${letters.slice(0, length - tail).join('')}…${letters.slice(-tail).join('')}`;
    if (fits(middle)) return middle;
  }
  return '';
}
