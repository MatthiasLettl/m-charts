import { CHUNK_ROWS, type RowMaker, splitRows } from '../rowMaker.ts';
import { createChunkRandom, createRandom } from './random.ts';

export interface Stars {
  /** The temperature, which also gives the color. Odd numbers are clouds of gas, so that a star needs no further column. */
  readonly kelvin: Uint16Array;
  readonly size: Float32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
}

/** A bright star far out in an arm that turns out to be something else. */
export const SECRET = { radius: 0.000_9, x: 0.512, y: 0.331 } as const;
/** The logo in a square of 64 by 64, see `BrandMark`: every point opens up into smaller ones. */
const LOGO = [
  [19.25, 19.25, 11.25], [19.25, 44.75, 11.25], [44.75, 44.75, 11.25], [38.5, 13, 5], [38.5, 25.5, 5], [51, 25.5, 5],
  [48.125, 10.125, 2.125], [48.125, 15.875, 2.125], [53.875, 15.875, 2.125], [53.875, 10.125, 1.5],
] as const;
const LOGO_AREA = LOGO.reduce((sum, [, , radius]) => sum + radius ** 2, 0);
export const SECRET_STARS = 6000;

const TURNS = 2.55;
/** Four arms, two of them faint. */
const ARMS = [{ share: 0.36, start: 0 }, { share: 0.36, start: Math.PI }, { share: 0.14, start: Math.PI / 2 + 0.25 }, { share: 0.14, start: -Math.PI / 2 + 0.25 }];

/** From red dwarfs to blue giants, close to how a black body of this temperature looks. */
function toRgb(kelvin: number): readonly [number, number, number] {
  const t = kelvin / 100;
  const red = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.133;
  const green = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [red, green, blue].map((value) => Math.max(0, Math.min(255, value))) as [number, number, number];
}
const pack = (red: number, green: number, blue: number, alpha: number) => (red << 24 | green << 16 | blue << 8 | alpha) >>> 0;

/** All temperatures, first those of 256 stars from red to blue, and then those of the gas. */
export const KELVIN = Uint16Array.from({ length: 512 }, (_, index) => Math.round(1300 + 7000 * ((index & 255) / 255) ** 1.5) * 2 + (index >> 8));

/** Their colors as 0xRRGGBBAA. */
export function createStarPalette(isDark: boolean): Uint32Array {
  return Uint32Array.from(KELVIN, (kelvin, index) => {
    const share = (index & 255) / 255;
    if (index >= 256) return isDark ? pack(255, 70 + 60 * share, 130 + 60 * share, 235) : pack(190, 20 + 30 * share, 90 + 30 * share, 235);
    const [red, green, blue] = toRgb(kelvin);
    if (isDark) {
      // More color than the eye would see, as in pictures of long exposure.
      const mean = (red + green + blue) / 3;
      const [r, g, b] = [red, green, blue].map((value) => Math.max(0, Math.min(255, mean + (value - mean) * 1.9)));
      return pack(r!, g!, b!, 225);
    }
    // Like ink on paper, as astronomers printed their negatives.
    return share < 0.5 ? pack(150 - 90 * share, 62 + 30 * share, 20 + 190 * share, 235) : pack(105 - 90 * (share - 0.5), 77 - 20 * (share - 0.5), 115 + 180 * (share - 0.5), 235);
  });
}

/** Clouds of dust: smooth values from 0 to 1 that change over the given distance. */
function createClouds(random: () => number): (x: number, y: number) => number {
  const grid = Float32Array.from({ length: 128 * 128 }, random);
  // This runs a few times for each of millions of stars, so it makes no arrays.
  const layer = (x: number, y: number) => {
    const [left, top] = [Math.floor(x), Math.floor(y)];
    const u = x - left;
    const v = y - top;
    const right = u * u * (3 - 2 * u);
    const lower = v * v * (3 - 2 * v);
    const [column, next, row, below] = [left & 127, left + 1 & 127, (top & 127) << 7, (top + 1 & 127) << 7];
    const high = grid[row | column]! * (1 - right) + grid[row | next]! * right;
    const low = grid[below | column]! * (1 - right) + grid[below | next]! * right;
    return high * (1 - lower) + low * lower;
  };
  return (x, y) => 0.5 * layer(x * 9, y * 9) + 0.3 * layer(x * 23 + 40, y * 23) + 0.2 * layer(x * 61, y * 61 + 70);
}

const SEED = 20_261_225;

/** One color for each star, for a dark or for a light sky. */
export const starColorMaker: RowMaker<{ readonly isDark: boolean; readonly kelvin: Uint16Array }, { readonly color: Uint32Array }> = {
  countRows: ({ kelvin }) => kelvin.length,
  getColumns: () => ({ color: 'u32' }),
  kind: 'star-colors',
  start({ isDark, kelvin }) {
    const starts = splitRows(kelvin.length);
    const colors = new Uint32Array(KELVIN.at(-1)! + 1);
    createStarPalette(isDark).forEach((value, index) => { colors[KELVIN[index]!] = value; });
    return {
      starts,
      fill(chunk, { color }) {
        const start = starts[chunk]!;
        for (let row = 0; row < color.length; row += 1) color[row] = colors[kelvin[start + row]!]!;
      },
    };
  },
};

/** Clusters lie on the arms and are where new stars light up the gas, others are far out. All chunks share them. */
function createSky() {
  const random = createRandom(SEED);
  const gauss = createGauss(random);
  const clusters = Array.from({ length: 260 }, () => {
    const radius = 0.16 + 0.8 * random() ** 1.2;
    const arm = ARMS[random() < 0.74 ? (random() < 0.5 ? 0 : 1) : random() < 0.5 ? 2 : 3]!;
    const angle = arm.start + TURNS * Math.log(radius / 0.09) + gauss() * 0.09;
    return { gas: random() < 0.55, size: 0.002 + 0.008 * random() ** 2, x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
  });
  const halo = Array.from({ length: 70 }, () => {
    const radius = 0.25 + 1.15 * random();
    const angle = random() * 2 * Math.PI;
    return { size: 0.002 + 0.004 * random(), x: radius * Math.cos(angle), y: radius * Math.sin(angle) * 0.9 };
  });
  return { clouds: createClouds(random), clusters, halo };
}

/** Close enough to a bell curve, and faster than its formula. */
const createGauss = (random: () => number) => () => (random() + random() + random() + random() - 2) * 1.732;

/** No star is further out. */
const EDGE = 5;

/**
 * A spiral galaxy that never changes its stars: more of them only fill the gaps between the first ones.
 * The rows come sorted by X, so that charts find a part of it at once.
 */
export const starMaker: RowMaker<{ readonly rows: number }, Stars> = {
  countRows: ({ rows }) => rows,
  getColumns: () => ({ kelvin: 'u16', size: 'f32', x: 'f32', y: 'f32' }),
  kind: 'stars',
  order: { key: 'x', max: EDGE, min: -EDGE },
  start({ rows }) {
    const sky = createSky();
    // All of them are among the first 200,000 stars, or among the few that there are.
    const secretEvery = Math.max(2, Math.floor(Math.min(rows, 200_000) / SECRET_STARS));
    return { fill: (chunk, stars) => fillStars(chunk, stars, secretEvery, sky), starts: splitRows(rows) };
  },
};

function fillStars(chunk: number, { kelvin, size, x, y }: Stars, secretEvery: number, { clouds, clusters, halo }: ReturnType<typeof createSky>): void {
  const random = createChunkRandom(SEED + 1, chunk);
  const gauss = createGauss(random);
  const start = chunk * CHUNK_ROWS;
  for (let row = 0; row < x.length; row += 1) {
    let share: number;
    let isGas = false;
    let radius: number;
    let angle = 0;
    let [px, py] = [0, 0];
    const secret = Math.floor((start + row) / secretEvery);
    if ((start + row) % secretEvery === 1 && secret < SECRET_STARS) {
      const [cx, cy, r, place, all] = findLogoPlace(secret);
      // Seeds of a sunflower fill a circle evenly.
      radius = r * Math.sqrt((place + 0.5) / all);
      angle = place * 2.399_963;
      px = SECRET.x + (cx + radius * Math.cos(angle) - 32) / 32 * SECRET.radius;
      py = SECRET.y - (cy + radius * Math.sin(angle) - 32) / 32 * SECRET.radius;
      x[row] = px;
      y[row] = py;
      size[row] = 1.6;
      kelvin[row] = KELVIN[150 + (r > 8 ? 0 : r > 3 ? 40 : 90)]!;
      continue;
    }
    const kind = random();
    if (kind < 0.2) {
      // The bulge, with a bar through it.
      radius = (random() < 0.45 ? 0.045 : 0.12) * Math.sqrt(-Math.log(1 - random() * 0.999));
      angle = random() * 2 * Math.PI;
      const [bx, by] = [radius * Math.cos(angle) * 1.75, radius * Math.sin(angle) * 0.85];
      [px, py] = [bx * 0.82 - by * 0.57, bx * 0.57 + by * 0.82];
      share = 0.16 + 0.16 * random();
    } else if (kind < 0.67) {
      // The arms get wider and thinner towards the outside.
      radius = 0.1 - 0.27 * Math.log(1 - random() * 0.9998);
      const pick = random();
      const arm = pick < 0.36 ? ARMS[0]! : pick < 0.72 ? ARMS[1]! : pick < 0.86 ? ARMS[2]! : ARMS[3]!;
      let spread = 0;
      // Dust hides some of them, most of all along the inner edge.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        spread = gauss() * (0.17 + 0.05 / (radius + 0.1));
        angle = arm.start + TURNS * Math.log(radius / 0.09) + (spread > 0 ? spread * 1.5 : spread * 0.7) - 0.1;
        [px, py] = [radius * Math.cos(angle), radius * Math.sin(angle)];
        const dust = clouds(px + 3, py + 3);
        if (random() < (dust - 0.2) * 2.4 && !(spread > 0.02 && spread < 0.075 && random() < 0.75)) break;
        radius = Math.max(0.03, radius + gauss() * 0.03);
      }
      const young = Math.max(0, 1 - Math.abs(spread) * 3.2);
      share = 0.3 + 0.5 * young * random() + 0.12 * Math.min(1, radius);
    } else if (kind < 0.86) {
      // The disk between the arms.
      radius = -0.3 * Math.log(1 - random() * 0.9995);
      angle = random() * 2 * Math.PI;
      [px, py] = [radius * Math.cos(angle), radius * Math.sin(angle)];
      share = 0.2 + 0.22 * random() + 0.1 * Math.min(1, radius);
    } else if (kind < 0.95) {
      const cluster = clusters[Math.floor(random() * clusters.length)]!;
      isGas = cluster.gas && random() < 0.8;
      let spread = 0;
      // Gas hangs in clouds, thinner in the middle where young stars blow it away.
      for (let attempt = 0; attempt < (isGas ? 5 : 1); attempt += 1) {
        angle = random() * 2 * Math.PI;
        spread = cluster.size * (isGas ? 1.5 * Math.sqrt(-Math.log(1 - random() * 0.995)) : 0.75 * -Math.log(1 - random() * 0.995) * random());
        const [across, up] = [spread * Math.cos(angle) / cluster.size, spread * Math.sin(angle) / cluster.size];
        if (random() < (clouds(across * 0.09 + cluster.x * 20 + 30, up * 0.09 + cluster.y * 20 + 30) - 0.3) * 2.6 && random() < 0.25 + spread / cluster.size) break;
      }
      [px, py] = [cluster.x + spread * Math.cos(angle), cluster.y + spread * Math.sin(angle)];
      share = isGas ? random() : 0.72 + 0.28 * random();
    } else if (kind < 0.965) {
      const cluster = halo[Math.floor(random() * halo.length)]!;
      const spread = cluster.size * -Math.log(1 - random() * 0.99) * 0.6;
      angle = random() * 2 * Math.PI;
      [px, py] = [cluster.x + spread * Math.cos(angle), cluster.y + spread * Math.sin(angle)];
      share = 0.2 + 0.1 * random();
    } else if (kind < 0.98) {
      // A small companion at the end of an arm.
      radius = 0.05 * -Math.log(1 - random() * 0.9999);
      angle = random() * 2 * Math.PI + radius * 14;
      [px, py] = [1.14 + radius * Math.cos(angle) * 1.3, -0.62 + radius * Math.sin(angle) * 0.8];
      share = 0.35 + 0.35 * random();
    } else {
      // Far stars all over the sky.
      [px, py] = [(random() - 0.5) * 10, (random() - 0.5) * 5];
      share = 0.12 + 0.7 * random();
    }
    x[row] = Math.max(-EDGE, Math.min(EDGE, px));
    y[row] = py;
    kelvin[row] = KELVIN[(isGas ? 256 : 0) + Math.max(0, Math.min(255, Math.round(share * 255)))]!;
    // Few stars are large.
    const brightness = random();
    size[row] = brightness > 0.9995 ? 3.2 + 2.6 * random() : brightness > 0.985 ? 1.9 + random() : 0.9 + 0.7 * random();
  }
}

/** Circle of the logo and place in it for one of its stars. */
function findLogoPlace(star: number): readonly [x: number, y: number, radius: number, place: number, count: number] {
  let place = star;
  for (const [x, y, radius] of LOGO) {
    const count = Math.floor(SECRET_STARS * radius ** 2 / LOGO_AREA);
    if (place < count) return [x, y, radius, place, count];
    place -= count;
  }
  return [...LOGO[0], 0, 1];
}
