/** Boxes that one test goes through, and boxes and rows that `hide` goes through at once, in the memory of the kernels. */
export const TESTED_BOXES = 2048;
export const HIDDEN_BOXES = 16_384;
export const HIDDEN_ROWS = 2 ** 16;
/** Where a view of the kernels has its first line and the one after the last. */
export const LINES_AT = 96;

/**
 * What a worker does for `HiddenPoints`: it finds the marks that show on some lines of a map, see `hide.rs`. It is a text for
 * the reason that `rowKernelThreads.ts` has.
 */
export const HIDE_SOURCE = `
sortPhases.hide = ({ at, bands, bounds, boxCount, columns, counts, found, left, looks, order, places, starts, times, view }, from, to, chunk) => {
  const startedAt = performance.now();
  const { base, exports } = kernels;
  const band = order[chunk];
  const [first, end] = [bands[band], bands[band + 1]];
  const own = reserve(kernels, base + at.left + (end - first) * columns + 16);
  const { buffer } = own;
  const words = (name, length) => new Uint32Array(buffer, base + at[name], length);
  const pixels = left.subarray(first * columns, end * columns);
  own.set(view, base + at.view);
  words('view', ${LINES_AT / 4 + 2}).set([first, end], ${LINES_AT / 4});
  own.set(pixels, base + at.left);
  const job = words('job', 6), ownFound = words('found', ${HIDDEN_ROWS / 32}), open = words('open', ${TESTED_BOXES / 32}), tested = words('tested', ${TESTED_BOXES * 4});
  const ownBounds = words('bounds', ${HIDDEN_BOXES * 4}), ownLooks = words('looks', ${HIDDEN_ROWS * 2}), ownPlaces = words('places', ${HIDDEN_ROWS * 2});
  const boxes = new Uint32Array(${HIDDEN_BOXES});
  job.set([at.bounds, at.counts, at.places, at.looks, at.found].map((place) => base + place));
  let count = 0, rows = 0;
  const hide = () => {
    job[5] = count;
    exports.hide(base + at.view, base + at.left, base + at.job);
    for (let index = 0, start = 0; index < count; index += 1) {
      const box = boxes[index];
      for (let row = 0; row < counts[box]; row += 1, start += 1) {
        if ((ownFound[start >>> 5] >>> (start & 31) & 1) === 0) continue;
        const place = starts[box] + row;
        Atomics.or(found, place >>> 5, 1 << (place & 31));
      }
    }
    count = rows = 0;
  };
  for (let box = 0; box < boxCount; box += ${TESTED_BOXES}) {
    const last = Math.min(boxCount, box + ${TESTED_BOXES});
    tested.set(bounds.subarray(box * 4, last * 4));
    exports.find_open(base + at.view, base + at.left, base + at.tested, last - box, base + at.open);
    for (let index = box; index < last; index += 1) {
      if ((open[index - box >>> 5] >>> (index & 31) & 1) === 0) continue;
      const size = counts[index], start = starts[index];
      if (count === ${HIDDEN_BOXES} || rows + size > ${HIDDEN_ROWS}) hide();
      ownBounds.set(bounds.subarray(index * 4, index * 4 + 4), count * 4);
      own[base + at.counts + count] = size;
      ownPlaces.set(places.subarray(start * 2, (start + size) * 2), rows * 2);
      ownLooks.set(looks.subarray(start * 2, (start + size) * 2), rows * 2);
      boxes[count++] = index;
      rows += size;
    }
  }
  if (count > 0) hide();
  pixels.set(own.subarray(base + at.left, base + at.left + pixels.length));
  times[band] = performance.now() - startedAt;
};`;
