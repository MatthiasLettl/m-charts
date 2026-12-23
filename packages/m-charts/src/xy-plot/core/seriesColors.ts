type Rgba = readonly [number, number, number, number];

/**
 * Eight colors that people with color vision deficiencies can tell apart from
 * their neighbors, for light backgrounds.
 */
export const SERIES_COLORS: readonly Rgba[] = [
  [37, 125, 224, 255], [244, 114, 48, 255], [0, 184, 148, 255], [242, 166, 0, 255],
  [238, 127, 172, 255], [0, 138, 23, 255], [106, 76, 226, 255], [236, 70, 71, 255],
];

/** The same colors for dark backgrounds. */
export const SERIES_COLORS_DARK: readonly Rgba[] = [
  [51, 140, 237, 255], [231, 102, 36, 255], [0, 168, 136, 255], [210, 142, 5, 255],
  [226, 77, 139, 255], [10, 172, 35, 255], [152, 135, 239, 255], [235, 98, 99, 255],
];
