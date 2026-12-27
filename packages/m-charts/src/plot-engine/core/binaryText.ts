/**
 * WebAssembly as text in the source code. A small byte takes one character and a large one two, so equal bytes
 * are equal text. A page therefore loads about a quarter less than with base64, where the same bytes look
 * different at every third place, which compression does not notice.
 */

/** Printable characters that need no escape, in quotes of any kind and in HTML. */
const DIGITS = '#%&()*+,-./0123456789:;=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}~!';
/** Bytes that a digit stands for. The three digits after them say that the next one means a larger byte. */
const SMALL = 85;

/** @internal */
export function encodeBinary(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += (byte < SMALL ? '' : DIGITS[SMALL + Math.floor(byte / SMALL) - 1]!) + DIGITS[byte % SMALL]!;
  return text;
}

/** @internal */
export function decodeBinary(text: string): Uint8Array<ArrayBuffer> {
  const values = new Uint8Array(128);
  for (let digit = 0; digit < DIGITS.length; digit += 1) values[DIGITS.charCodeAt(digit)] = digit;
  const bytes = new Uint8Array(text.length);
  let length = 0;
  for (let at = 0, larger = 0; at < text.length; at += 1) {
    const value = values[text.charCodeAt(at)]!;
    if (value < SMALL) {
      bytes[length] = larger + value;
      length += 1;
      larger = 0;
    } else larger = (value - SMALL + 1) * SMALL;
  }
  return bytes.slice(0, length);
}
