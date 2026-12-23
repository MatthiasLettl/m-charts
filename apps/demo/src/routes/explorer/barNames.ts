const GAP = 8;
/** About six letters. */
const MIN_WIDTH = 40;
/** More never fit below a bar. Cells of a file can hold whole pages, which take long to measure. */
const MAX_LETTERS = 100;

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
  const isShort = (name: string) => name.length <= MAX_LETTERS;
  const longest = Math.max(...names.map((name) => measure(name.slice(0, MAX_LETTERS))));
  const least = canCut ? Math.min(longest, MIN_WIDTH) : longest;
  const place = (every: number) => names.map((name, index) => {
    if (index % every !== Math.floor((every - 1) / 2)) return '';
    const center = start + (index + 0.5) * barWidth;
    const width = Math.min(barWidth * every - GAP, (end - center) * 2);
    if (isShort(name) && measure(name) <= width) return name;
    // The last name can have a bit less room.
    return canCut && width >= least * 0.75 ? cut(name, names, (text) => measure(text) <= width) : '';
  });
  for (let every = Math.ceil((least + GAP) / barWidth); ; every += 1) {
    const labels = place(every);
    const shown = labels.filter((label) => label !== '');
    // Names that still look the same need more room.
    if (new Set(shown).size === shown.length) return labels;
  }
}

/** Cuts the end, or the middle where names would look the same. */
function cut(name: string, names: readonly string[], fits: (text: string) => boolean): string {
  // Whole characters, also those of two code units.
  const letters = [...name.slice(0, MAX_LETTERS)];
  const ending = [...name.slice(-MAX_LETTERS)];
  let length = Math.min(letters.length, MAX_LETTERS) - 1;
  while (length > 0 && !fits(`${letters.slice(0, length).join('')}…`)) length -= 1;
  if (length <= 0) return '';
  const head = letters.slice(0, length).join('');
  const isUnique = (start: string, end: string) =>
    names.filter((other) => other.startsWith(start) && other.endsWith(end)).length < 2;
  if (isUnique(head, '')) return `${head}…`;
  // Other letters can be wider.
  for (let count = length; count > Math.max(1, length - 3); count -= 1) {
    for (let tail = Math.floor(count / 2); tail < count; tail += 1) {
      const [start, end] = [letters.slice(0, count - tail).join(''), ending.slice(-tail).join('')];
      if (isUnique(start, end) && fits(`${start}…${end}`)) return `${start}…${end}`;
    }
  }
  return `${head}…`;
}
