/**
 * The order of texts in a language, as `Intl.Collator` with `numeric` has it, for millions of them. Every character gets the weights that the
 * collator shows for it: its place among the letters, then the one of its accent, and then upper or lower case (Unicode Technical Standard #10,
 * https://www.unicode.org/reports/tr10/). Texts with anything that weights cannot tell are left to the collator.
 */
export interface Collation {
  /** By UTF-16 code: 0 without a weight, `DIGIT`, or one or two bytes. */
  readonly letters: Uint16Array;
  readonly accents: Uint8Array;
  /** Whether the last accent counts first, as in Canada. */
  readonly hasLastAccentFirst: boolean;
  readonly cases: Uint8Array;
  /** The first byte of a number is this plus the number of its digits. */
  readonly beforeNumbers: number;
  readonly maxDigits: number;
  /** Two letters that count as one, by the weights of both, or null without any. */
  readonly pairs: Uint8Array | null;
  /** The weights of characters that count as two letters, such as "ß", by UTF-16 code. */
  readonly doubles: ReadonlyMap<number, readonly [number, number]>;
}

export const DIGIT = 255;
/** All letters of the alphabets that most texts use. */
const KNOWN = [[0x20, 0x7e], [0xa1, 0x17f]] as const;
/** Comparing more than this with each other takes too long. */
const MAX_CHARACTERS = 6000;
/** From here on, scripts have more characters than a byte can tell apart. */
const FIRST_WIDE = '\u3000';
/**
 * Characters that keep their weight next to any other one. In other scripts, vowels change places with the letters around them, or are made of
 * several characters, and a Japanese mark such as "ー" sorts like the letter before it.
 */
const PLAIN = /[\u0020-\u058f\u05d0-\u05f4\u0600-\u06ff\u0750-\u077f\u10a0-\u10ff\u1e00-\u2bff\u3001-\u3029\u3041-\u3096\u30a1-\u30fb\u3105-\u312f\u3400-\u9fff\uac00-\ud7a3\uff01-\uff6f\uff71-\uff9d]/;
const MIN_DIGITS = 18;
const collations = new Map<string, Collation | null>();

/** Null for a language with an order that weights do not have. `texts` are some of those to sort. */
export function getCollation(locale: string | undefined, texts: readonly string[]): Collation | null {
  const found = new Set<number>();
  for (const text of texts) for (let at = 0; at < text.length; at += 1) if (text.charCodeAt(at) > 0x17f) found.add(text.charCodeAt(at));
  const characters = [...found].filter((code) => code < 0xd800 || code > 0xdfff).sort((left, right) => left - right);
  const key = `${locale ?? ''} ${String.fromCharCode(...characters.slice(0, MAX_CHARACTERS))}`;
  let known = collations.get(key);
  if (known === undefined) {
    // Few pages need more than one.
    if (collations.size > 8) collations.clear();
    collations.set(key, known = createCollation(locale, characters));
  }
  return known;
}

function createCollation(locale: string | undefined, others: readonly number[]): Collation | null {
  const codes = [...KNOWN.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, index) => from + index)), ...others];
  if (codes.length > MAX_CHARACTERS) return null;
  const { compare } = new Intl.Collator(locale, { numeric: true });
  const { compare: compareLetters } = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const { compare: compareAccents } = new Intl.Collator(locale, { numeric: true, sensitivity: 'accent' });
  // Some characters do not count at all, and others are digits in disguise.
  const characters = codes.map((code) => String.fromCharCode(code)).filter((character) => PLAIN.test(character) && compareLetters(`x${character}x`, 'xx') !== 0 &&
    (compareLetters(character, '0') < 0 || compareLetters(character, '9') > 0)).sort(compareLetters);
  const groups: string[][] = [];
  for (const character of characters) {
    const group = groups.at(-1);
    if (group !== undefined && compareLetters(group[0]!, character) === 0) group.push(character);
    else groups.push([character]);
  }
  const last = groups.at(-1)?.[0] ?? '';
  // A character that stands for several letters comes before others that start with the first of them.
  const long: { readonly first: string; readonly group: string[] }[] = [];
  let before = '';
  const letters = groups.filter((group) => {
    const [first] = group;
    if (before !== '' && compareLetters(first!, before + last) <= 0) {
      long.push({ first: before, group });
      return false;
    }
    before = first!;
    return true;
  });
  /** Characters of large scripts share their first byte with the ones next to them. */
  const weights: number[] = [];
  let [lead, second] = [0, 0];
  for (const [first] of letters) {
    if (first! < FIRST_WIDE) {
      lead += 1;
      second = 0;
      weights.push(lead);
      continue;
    }
    if (second === 0 || second === 255) [lead, second] = [lead + 1, 0];
    second += 1;
    weights.push(lead << 8 | second);
  }
  const numberIndex = letters.findIndex(([first]) => compareLetters(first!, '0') > 0);
  const beforeNumbers = numberIndex < 0 ? lead : getLead(weights[numberIndex]!) - 1;
  const maxDigits = Math.min(64, DIGIT - 1 - lead);
  if (maxDigits < MIN_DIGITS) return null;

  const collation = {
    accents: new Uint8Array(1 << 16), beforeNumbers, cases: new Uint8Array(1 << 16), doubles: new Map<number, readonly [number, number]>(),
    // In some languages, "é" comes before "e".
    hasLastAccentFirst: Math.sign(compare('eé', 'ée')) !== Math.sign(compare('e', 'é')), letters: new Uint16Array(1 << 16), maxDigits,
  };
  for (let digit = 0; digit < 10; digit += 1) collation.letters[48 + digit] = DIGIT;
  letters.forEach((group, index) => {
    const weight = weights[index]!;
    const own = getLead(weight) <= beforeNumbers ? weight : weight + (weight > DIGIT ? maxDigits << 8 : maxDigits);
    addDetails(group, compare, compareAccents, (character, accent, letterCase) => {
      const code = character.charCodeAt(0);
      collation.letters[code] = own;
      // The accents of characters with two letters come in between.
      collation.accents[code] = accent * 2;
      collation.cases[code] = letterCase;
    });
  });
  const plain = letters.map(([first]) => first!).filter((character) => character < FIRST_WIDE);
  for (const { first, group } of long) {
    group.sort(compare);
    const next = plain.find((character) => compareLetters(first + character, group[0]!) === 0);
    // Without an accent, only the case tells the two apart, as for "ĳ".
    if (next === undefined || compareAccents(first + next, group[0]!) === 0) continue;
    const accented = letters.find((characters) => characters.includes(first))!.filter((character) => compare(character + next, group[0]!) < 0);
    const accent = Math.max(...accented.map((character) => collation.accents[character.charCodeAt(0)]!), 0) + 1;
    addDetails(group, compare, compareAccents, (character, ownAccent, letterCase) => {
      const code = character.charCodeAt(0);
      if (ownAccent > 0) return;
      collation.accents[code] = accent;
      collation.cases[code] = letterCase;
      collation.doubles.set(code, [collation.letters[first.charCodeAt(0)]!, collation.letters[next.charCodeAt(0)]!]);
    });
  }
  const result = { ...collation, pairs: findPairs(letters.filter(([first]) => first! < FIRST_WIDE), collation.letters, compareLetters) };
  // The weights of a character that counts as two letters can be in another place, as those of an Arabic "\u0622" are.
  for (const code of [...result.doubles.keys()]) if (!isExactDouble(result, code, letters, compare)) result.doubles.delete(code);
  if (isExact(result, characters, others, compare)) return result;
  if (result.doubles.size === 0) return null;
  result.doubles.clear();
  return isExact(result, characters, others, compare) ? result : null;
}

const getLead = (weight: number) => weight > DIGIT ? weight >>> 8 : weight;

/** Counts the accents and the cases of characters with the same letter. */
function addDetails(
  group: string[], compare: (left: string, right: string) => number, compareAccents: (left: string, right: string) => number,
  add: (character: string, accent: number, letterCase: number) => void,
): void {
  let [accent, letterCase] = [0, 0];
  for (const [index, character] of group.sort(compare).entries()) {
    if (index > 0) {
      const isSameAccent = compareAccents(group[index - 1]!, character) === 0;
      accent += Number(!isSameAccent);
      letterCase = isSameAccent ? letterCase + Number(compare(group[index - 1]!, character) !== 0) : 0;
    }
    add(character, accent, letterCase);
  }
}

/** Two letters that together have a place of their own, such as "ch" in Czech, are not where their letters tell. */
function findPairs(groups: readonly (readonly string[])[], weights: Uint16Array, compare: (left: string, right: string) => number): Uint8Array | null {
  const characters = groups.map(([first]) => first!);
  const last = characters.at(-1) ?? '';
  // Breton has a "c'h", and Greenlandic a "K'", but no "k'".
  const latin = characters.filter((character) => /[a-z]/i.test(character));
  const quoted = ["'", '\u2019'].filter((quote) => weights[quote.charCodeAt(0)]! > 0).flatMap((quote) => latin.filter((letter) =>
    [letter.toLowerCase(), letter.toUpperCase()].some((form) => {
      const texts = [`${form} `, form + quote, ...latin.map((next) => form + quote + next)];
      return compare(form + quote, `${form}0`) >= 0 || texts.some((text, at) => at > 0 && compare(texts[at - 1]!, text) >= 0);
    })).map((letter) => weights[letter.charCodeAt(0)]! << 8 | weights[quote.charCodeAt(0)]!));
  // In Hausa, an apostrophe can be the first one.
  const found = characters.flatMap((first) => {
    // Most of them come after all others with the same first letter.
    const isLate = characters.map((second) => second !== last && compare(first + second, first + last) >= 0);
    const others = characters.filter((_, at) => !isLate[at]);
    const isMisplaced = others.map((second, at) => at > 0 && compare(first + others[at - 1]!, first + second) >= 0);
    const seconds = [...characters.filter((_, at) => isLate[at]), ...others.filter((_, at) => isMisplaced[at] || isMisplaced[at + 1])];
    // A letter with an accent can be one of its own, and still make a pair without its accent.
    const accented = seconds.length === 0 ? [] : groups.flat().filter((character) => {
      const [plain] = character.normalize('NFD');
      return plain !== character && seconds.some((second) => compare(plain!, second) === 0);
    });
    return [...seconds, ...accented]
      .map((second) => weights[first.charCodeAt(0)]! << 8 | weights[second.charCodeAt(0)]!);
  });
  if (found.length + quoted.length === 0) return null;
  const pairs = new Uint8Array(1 << 16);
  for (const pair of [...found, ...quoted]) pairs[pair] = 1;
  return pairs;
}

/** Whether a character that counts as two letters is in its place next to all others with these letters. */
function isExactDouble(collation: Collation, code: number, letters: readonly (readonly string[])[], compare: (left: string, right: string) => number): boolean {
  const double = String.fromCharCode(code);
  const [firsts, seconds] = collation.doubles.get(code)!.map((weight) => letters.find(([letter]) => collation.letters[letter!.charCodeAt(0)] === weight)!);
  const pairs = [double, ...firsts!.flatMap((first) => seconds!.map((second) => first + second))];
  // After letters of another case, only an accent still counts first.
  const texts = [double + double, ...[...firsts!, ...seconds!].flatMap((letter) => [letter + double, double + letter]), ...pairs, ...pairs.flatMap((pair) => [`x${pair}`, `X${pair}`])];
  const keyed = texts.flatMap((text) => {
    const key = createFullKey(text, collation);
    return key === null ? [] : [{ key, text }];
  }).sort((left, right) => left.key < right.key ? -1 : Number(left.key > right.key));
  return keyed.every(({ key, text }, at) => at === 0 || Math.sign(compare(keyed[at - 1]!.text, text)) === (keyed[at - 1]!.key === key ? 0 : -1));
}

/** Compares many short texts to be sure that the collator has no rule that weights miss. */
function isExact(collation: Collation, characters: readonly string[], others: readonly number[], compare: (left: string, right: string) => number): boolean {
  // Those that only a few languages have are the ones with rules of their own.
  const special = [...others.map((code) => String.fromCharCode(code)), "'"].filter((character) => characters.includes(character));
  const common = characters.filter((character) => character < '\u007f');
  let seed = 7;
  const pick = (count: number) => {
    seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return (seed >>> 0) % count;
  };
  const create = () => Array.from({ length: 1 + pick(4) }, () => [
    String(pick(120)), '0', common[pick(common.length)]!, characters[pick(characters.length)]!, special[pick(special.length)] ?? 'x',
  ][pick(5)]!).join('');
  for (let round = 0; round < 1800; round += 1) {
    const left = create();
    // Texts that are nearly the same tell the most.
    const at = pick(left.length);
    const right = [
      create, () => left.slice(0, at) + create() + left.slice(at + 1), () => left.toUpperCase(), () => left.toLowerCase(), () => [...left].reverse().join(''),
    ][pick(5)]!();
    const keys = [left, right].map((text) => createFullKey(text, collation));
    if (keys[0] == null || keys[1] == null) continue;
    if (Math.sign(compare(left, right)) !== (keys[0] < keys[1] ? -1 : keys[0] > keys[1] ? 1 : 0)) return false;
  }
  return true;
}

/** Everything that decides about a text in one: its letters, its accents and its cases. Null for a text without such a key. */
export function createFullKey(text: string, collation: Collation): string | null {
  const bytes = new Uint8Array(text.length * 2);
  const end = writeLetters(text, collation, bytes, 0, new Float64Array(1), 0);
  if (end < 0) return null;
  const details = new Uint8Array(text.length * MAX_DETAILS + 1);
  return String.fromCharCode(...bytes.subarray(0, end), 0, ...details.subarray(0, writeDetails(text, collation, details, 0)));
}

/** The most bytes of `writeDetails` for a character. */
export const MAX_DETAILS = 4;

/** Writes the accents of a text and then its cases, with one more byte in between. Returns where they end. */
export function writeDetails(text: string, { accents, cases, hasLastAccentFirst, letters }: Collation, bytes: Uint8Array, start: number): number {
  let at = start;
  let isNumber = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const isDigit = letters[code] === DIGIT;
    // All digits of a number are one.
    if (!(isDigit && isNumber)) bytes[at++] = accents[code]! + 2;
    if (letters[code] === 0) bytes[at++] = 2;
    isNumber = isDigit;
  }
  const count = at - start;
  if (hasLastAccentFirst) bytes.subarray(start, at).reverse();
  bytes[at++] = 1;
  isNumber = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const isDigit = letters[code] === DIGIT;
    if (!(isDigit && isNumber)) bytes[at++] = cases[code]! + 1;
    if (letters[code] === 0) bytes[at++] = cases[code]! + 1;
    isNumber = isDigit;
  }
  return count === 0 ? start : at;
}

/** Upper-case letters behind this many bytes do not fit into one number. */
const CASE_PLACES = Float64Array.from({ length: 52 }, (_, place) => 2 ** (51 - place));

/**
 * Writes the letters of a text, up to two bytes for each character. Returns where they end, or -1 for a text without weights. `details` gets a
 * number that sorts texts with the same letters, or NaN when that takes `writeDetails`.
 */
export function writeLetters(
  text: string, { accents, beforeNumbers, cases, doubles, letters, maxDigits, pairs }: Collation, bytes: Uint8Array, start: number,
  details: Float64Array, place: number,
): number {
  const { length } = text;
  let upper = 0;
  let at = start;
  let last = 0;
  for (let index = 0; index < length; index += 1) {
    const code = text.charCodeAt(index);
    const weight = letters[code]!;
    if (weight === DIGIT) {
      let end = index + 1;
      while (end < length && letters[text.charCodeAt(end)] === DIGIT) end += 1;
      // Zeros in front do not count.
      while (index < end - 1 && text.charCodeAt(index) === 48) index += 1;
      if (end - index > maxDigits) return -1;
      bytes[at++] = beforeNumbers + end - index;
      for (; index < end; index += 2) {
        bytes[at++] = (text.charCodeAt(index) - 48) * 10 + (index + 1 < end ? text.charCodeAt(index + 1) - 48 : 0) + 1;
      }
      index = end - 1;
      last = 0;
      continue;
    }
    const letterCase = cases[code]!;
    if (accents[code]! > 0 || letterCase > 1) upper = NaN;
    else if (letterCase === 1) upper += at - start < CASE_PLACES.length ? CASE_PLACES[at - start]! : NaN;
    if (weight > DIGIT) {
      bytes[at++] = weight >>> 8;
      bytes[at++] = weight & 255;
      last = 0;
      continue;
    }
    const double = weight === 0 ? doubles.get(code) : undefined;
    if (weight === 0 && double === undefined) return -1;
    const first = double === undefined ? weight : double[0];
    if (pairs !== null && pairs[last << 8 | first] === 1) return -1;
    bytes[at++] = first;
    last = first;
    if (double !== undefined) bytes[at++] = last = double[1];
  }
  details[place] = upper;
  return at;
}
