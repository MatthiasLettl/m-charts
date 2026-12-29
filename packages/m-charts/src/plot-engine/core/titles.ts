/** Characters of scripts such as Chinese, Japanese and Korean are about as wide as the text is high. */
const WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/gu;

/** The length for a title that is too long for `available` pixels. Undefined for one that fits, whose letters stay as they are. */
export function fitTitle(title: string, available: number): number | undefined {
  const length = title.length * 6.6 + (title.match(WIDE)?.length ?? 0) * 5.4;
  return available < 24 || length <= available ? undefined : available;
}
