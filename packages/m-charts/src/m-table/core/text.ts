const MAX_CACHED_TEXTS = 20_000;
const ELLIPSIS = '…';

/** Measures text and shortens it to the width of a column. */
export class TableTextFitter {
  readonly #context: CanvasRenderingContext2D;
  readonly #fonts = new Map<string, { readonly digitWidth: number; readonly isMonospace: boolean }>();
  readonly #widths = new Map<string, Map<string, number>>();

  constructor(context: CanvasRenderingContext2D) {
    this.#context = context;
  }

  /** Fonts can change their widths once they are loaded. */
  clear(): void {
    this.#fonts.clear();
    this.#widths.clear();
  }

  /** The context must already use `font`. */
  measure(text: string, font: string): number {
    let info = this.#fonts.get(font);
    if (info === undefined) {
      const digitWidth = this.#context.measureText('0').width;
      info = { digitWidth, isMonospace: this.#context.measureText('i').width === digitWidth && this.#context.measureText('W').width === digitWidth };
      this.#fonts.set(font, info);
    }
    // Most cells are numbers in a font where every character is as wide.
    if (info.isMonospace && isAscii(text)) return text.length * info.digitWidth;
    let widths = this.#widths.get(font);
    if (widths === undefined) this.#widths.set(font, widths = new Map());
    let width = widths.get(text);
    if (width === undefined) {
      if (widths.size >= MAX_CACHED_TEXTS) widths.clear();
      widths.set(text, width = this.#context.measureText(text).width);
    }
    return width;
  }

  fit(text: string, maxWidth: number, font: string): string {
    if (this.measure(text, font) <= maxWidth) return text;
    // Characters can consist of several code units.
    const characters = [...text.slice(0, 1000)];
    let low = 0;
    let high = characters.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.#context.measureText(characters.slice(0, middle).join('') + ELLIPSIS).width <= maxWidth) low = middle;
      else high = middle - 1;
    }
    return characters.slice(0, low).join('').trimEnd() + ELLIPSIS;
  }
}

function isAscii(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code > 126) return false;
  }
  return true;
}
