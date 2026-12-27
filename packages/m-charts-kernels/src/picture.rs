//! Pictures of the lines between two axes for computers without a graphics card.
//! `m-parallel/core/linePainter.ts` explains how, and has the same layout of `View`.

use core::arch::wasm32::*;

/// Cells that lie behind each other in a sum of the first and of the second kind. `lineDrawing.ts` has the same numbers.
const SMALL: usize = 8;
const LARGE: usize = 64;
/// Empty steps at both ends of a sum, more than a row of pixels has.
const MARGIN: usize = 8;
/// One step in 32 more bits.
const WHOLE: f64 = 4_294_967_296.0;

#[repr(C)]
pub struct View {
    /// Two lines of a table with the sums of its cells, the one below a row of pixels and the one above it.
    below: *const u32,
    above: *const u32,
    /// Entries of the table below each row of pixels of the left axis.
    edges: *const u32,
    /// One line for each row of the axis that lines spread to.
    cells: *mut f32,
    small: *mut f32,
    /// The sums of 64 rows, then the same in their order, and then the means of neighbors.
    large: *mut f32,
    /// Columns of pixels with one more row at both ends, first of sums and then of shares.
    columns: *mut f32,
    /// The finished picture, and then its shares.
    out: *mut f32,
    /// Rows of pixels, numbers per cell, and steps per row of the sums.
    size: usize,
    channels: usize,
    fine: usize,
    /// Places per column of pixels.
    samples: usize,
    /// Columns of pixels of the picture, and those that this half draws.
    stride: usize,
    from: usize,
    to: usize,
    /// Lines spread from the right axis instead of the left one, if not zero.
    swap: u32,
    /// Also wants the share of each line that lies in a row, if not zero. Then `fine` is 2.
    shares: u32,
    width: f32,
    scale: f32,
    /// From a sum to its lines, and how many of them need no second look.
    lines: f32,
    crowd: f32,
    /// Lines of a neighbor that a pixel without lines cannot have next to it, and the largest sum.
    edge: f32,
    limit: f32,
}

#[inline(always)]
unsafe fn load(from: *const f32, channels: usize) -> v128 {
    unsafe {
        if channels == 4 {
            v128_load(from.cast())
        } else {
            v128_load32_zero(from.cast())
        }
    }
}

#[inline(always)]
unsafe fn store(out: *mut f32, channels: usize, value: v128) {
    unsafe {
        if channels == 4 {
            v128_store(out.cast(), value);
        } else {
            v128_store32_lane::<0>(value, out.cast());
        }
    }
}

#[inline(always)]
unsafe fn add(out: *mut f32, channels: usize, value: v128) {
    unsafe { store(out, channels, f32x4_add(load(out, channels), value)) }
}

#[inline(always)]
fn floor(value: f32) -> i32 {
    i32x4_extract_lane::<0>(i32x4_trunc_sat_f32x4(f32x4_floor(f32x4_splat(value))))
}

#[inline(always)]
fn ceil(value: f32) -> i32 {
    -floor(-value)
}

#[inline(never)]
unsafe fn add_all(out: *mut f32, from: *const f32, count: usize) {
    unsafe {
        let mut at = 0;
        while at + 16 <= count {
            for more in [0, 4, 8, 12] {
                add(out.add(at + more), 4, v128_load(from.add(at + more).cast()));
            }
            at += 16;
        }
        while at < count {
            *out.add(at) += *from.add(at);
            at += 1;
        }
    }
}

unsafe fn clear(out: *mut f32, count: usize) {
    unsafe { out.write_bytes(0, count) }
}

/// Lines through the cells of one row of the right axis, where a steep one counts for each of the rows it covers per column.
pub unsafe fn cells(view: &View, y: usize) {
    unsafe {
        let &View { channels, size, .. } = view;
        let cell = |x: usize| {
            let (line, at) = if view.swap != 0 { (x, y) } else { (y, x) };
            view.cells.add((line * size + at) * channels)
        };
        let sum = |x: usize| {
            let at = *view.edges.add(x) as usize * channels;
            i32x4_sub(
                load(view.above.add(at).cast(), channels),
                load(view.below.add(at).cast(), channels),
            )
        };
        let mut left = sum(0);
        for x in 0..size {
            let right = sum(x + 1);
            let steep = ((x as f32 - y as f32).abs() / view.width).max(1.0) * view.scale;
            let lines = f32x4_convert_u32x4(i32x4_sub(right, left));
            store(cell(x), channels, f32x4_mul(lines, f32x4_splat(steep)));
            left = right;
        }
    }
}

/// Whether these rows of cells have any lines.
unsafe fn has_lines(cells: *const f32, count: usize) -> bool {
    unsafe { core::slice::from_raw_parts(cells, count) }
        .iter()
        .any(|&lines| lines != 0.0)
}

/// Adds the lines to 64 rows of an axis to all pixels.
unsafe fn add_block(view: &View, block: usize) {
    unsafe {
        let &View {
            channels,
            fine,
            size,
            ..
        } = view;
        // Every `fine`th step lies next to each other, so that both sums add up whole lines.
        let small = (size + SMALL + 1) * channels;
        let large = (size + LARGE + 2) * channels;
        let used = (size - block * LARGE).min(LARGE);
        let mut is_empty = true;
        for row in 0..used {
            let line = view.cells.add((block * LARGE + row) * size * channels);
            if !has_lines(line, size * channels) {
                continue;
            }
            if is_empty {
                clear(view.small, LARGE / SMALL * (SMALL + 1) * fine * small);
                is_empty = false;
            }
            let middle = (row % SMALL) as f32 + 0.5 - (SMALL / 2) as f32;
            for slope in 0..=SMALL {
                let ahead = (SMALL / 2) as f32 + slope as f32 / SMALL as f32 * middle;
                let step = floor((0.5 + ahead) * fine as f32) as usize;
                let plane = (row / SMALL * (SMALL + 1) + slope) * fine + step % fine;
                add_all(
                    view.small.add(plane * small + step / fine * channels),
                    line,
                    size * channels,
                );
            }
        }
        if is_empty {
            return;
        }

        let half = LARGE / 2 * fine;
        let height = (size + LARGE) * fine;
        let middle = (block * LARGE + LARGE / 2) as f64;
        // The steps in their order, with empty ones around them, and then the means of neighbors.
        let sums = view.large.add(large * fine);
        let means = sums.add((height + 2 * MARGIN) * channels);
        let column_size = (size + 2) * channels;
        let mut known = usize::MAX;
        for x in view.from..view.to {
            let column = view.columns.add((x - view.from) * column_size);
            let shares = column.add((view.to - view.from) * column_size);
            for sample in 0..view.samples {
                let place = view.place(x, sample);
                let stretch = 1.0 / (1.0 - place);
                let slope = floor((place * stretch).min(1.0) * LARGE as f32 + 0.5) as usize;
                if slope != known {
                    known = slope;
                    add_slope(view, slope, used.div_ceil(SMALL));
                }
                let offset = f64::from(place) * middle;
                let steps = f64::from(stretch * fine as f32);
                // Other rows have none of these lines.
                let first = (offset - half as f64 / steps) as i32 - 2;
                let last = (offset + (height - half) as f64 / steps) as i32 + 1;
                let [first, last] = [first.max(-1), last.min(size as i32)];
                // Each step lies in the row that has its middle. The tiny part decides like the shader where that is an edge.
                let start = (f64::from(first) - offset) * steps + (half + MARGIN) as f64 + 0.5;
                let mut at = ((start - 1e-6) * WHOLE) as i64;
                let advance = (steps * WHOLE) as i64;
                let sure = steps as usize;
                let read = |values: *const f32, step: i64| {
                    load(values.add(step as usize * channels), channels)
                };
                for row in first..=last {
                    let from = at >> 32;
                    let part = f32x4_splat(at as u32 as f32 / WHOLE as f32);
                    at += advance;
                    let to = at >> 32;
                    // Further out than the empty steps.
                    if from < 0 || to as usize >= height + 2 * MARGIN {
                        continue;
                    }
                    let out = (row + 1) as usize * channels;
                    let more = i32x4_splat(sure as i32 - (to - from) as i32);
                    let add_steps = |values: *const f32| {
                        let mut sum = v128_and(read(values, from + sure as i64), more);
                        for step in 0..sure as i64 {
                            sum = f32x4_add(sum, read(values, from + step));
                        }
                        sum
                    };
                    add(column.add(out), channels, add_steps(sums));
                    if view.shares != 0 {
                        let next = f32x4_splat(at as u32 as f32 / WHOLE as f32);
                        let ends = f32x4_sub(
                            f32x4_mul(read(means, to), next),
                            f32x4_mul(read(means, from), part),
                        );
                        add(shares.add(out), channels, f32x4_add(add_steps(means), ends));
                    }
                }
            }
        }
    }
}

/// Adds up the lines of a block that go in one direction.
unsafe fn add_slope(view: &View, slope: usize, parts: usize) {
    unsafe {
        let &View {
            channels,
            fine,
            size,
            ..
        } = view;
        let small = (size + SMALL + 1) * channels;
        let large = (size + LARGE + 2) * channels;
        let steep = slope as f32 / LARGE as f32;
        let column = floor(steep * SMALL as f32 + 0.5) as usize;
        clear(view.large, large * fine);
        for part in 0..parts {
            let middle = ((part as f32 + 0.5) * SMALL as f32 - (LARGE / 2) as f32) * steep;
            let ahead = ((LARGE - SMALL) / 2 * fine) as i32 - floor(0.5 - middle * fine as f32);
            for step in 0..fine {
                let to = ahead as usize + step;
                let plane = (part * (SMALL + 1) + column) * fine + step;
                add_all(
                    view.large.add(to % fine * large + to / fine * channels),
                    view.small.add(plane * small),
                    small,
                );
            }
        }
        let height = (size + LARGE) * fine;
        let sums = view.large.add(large * fine);
        let means = sums.add((height + 2 * MARGIN) * channels);
        clear(sums, (height + 2 * MARGIN) * channels * 2);
        let mut last = f32x4_splat(0.0);
        for step in 0..=height {
            let lines = load(
                view.large.add(step % fine * large + step / fine * channels),
                channels,
            );
            store(sums.add((step + MARGIN) * channels), channels, lines);
            let mean = f32x4_mul(f32x4_add(last, lines), f32x4_splat(0.5));
            store(means.add((step + MARGIN) * channels), channels, mean);
            last = lines;
        }
    }
}

impl View {
    /// Place of a sample between the axes, from the one that lines spread from.
    #[inline(always)]
    fn place(&self, x: usize, sample: usize) -> f32 {
        let place = (x as f32 + (sample as f32 + 0.5) / self.samples as f32) / self.width;
        if self.swap != 0 {
            1.0 - place.min(1.0)
        } else {
            place.min(1.0)
        }
    }

    /// Adds up cell by cell instead of block by block.
    unsafe fn exact(&self, x: usize, row: usize) -> v128 {
        let &View { channels, size, .. } = self;
        let mut sum = f32x4_splat(0.0);
        for sample in 0..self.samples {
            let place = self.place(x, sample);
            let stretch = 1.0 / (1.0 - place);
            for along in 0..size {
                let low = (row as f32 - place * (along as f32 + 0.5)) * stretch;
                let to = ceil(low + stretch - 0.5).min(size as i32);
                for cross in ceil(low - 0.5).max(0)..to {
                    let cell = (along * size + cross as usize) * channels;
                    sum = f32x4_add(sum, unsafe { load(self.cells.add(cell), channels) });
                }
            }
        }
        sum
    }
}

/// Draws one half of a picture from its cells.
pub unsafe fn half(view: &View) {
    unsafe {
        let &View { channels, size, .. } = view;
        let column_size = (size + 2) * channels;
        let count = (view.to - view.from) * column_size;
        clear(
            view.columns,
            if view.shares != 0 { count * 2 } else { count },
        );
        for block in 0..size.div_ceil(LARGE) {
            add_block(view, block);
        }
        let mean = f32x4_splat(1.0 / view.samples as f32);
        let limit = f32x4_splat(view.limit);
        let picture = view.out.add(view.stride * size * channels);
        for x in view.from..view.to {
            let sums = view.columns.add((x - view.from) * column_size);
            let lines = |row: usize| *sums.add(row * channels + channels - 1) * view.lines;
            for row in 0..size {
                let [below, here, above] = [lines(row), lines(row + 1), lines(row + 2)];
                // Blocks can be a row of pixels off, which shows where some lines end next to none.
                let is_edge = here < view.crowd
                    && if here == 0.0 {
                        below.max(above) >= view.edge
                    } else {
                        here >= view.edge && below.min(above) == 0.0
                    };
                let sum = if is_edge {
                    view.exact(x, row)
                } else {
                    load(sums.add((row + 1) * channels), channels)
                };
                let at = (row * view.stride + x) * channels;
                store(
                    view.out.add(at),
                    channels,
                    f32x4_pmin(f32x4_mul(sum, mean), limit),
                );
                if view.shares != 0 {
                    let share = load(sums.add(count + (row + 1) * channels), channels);
                    store(
                        picture.add(at),
                        channels,
                        f32x4_pmin(f32x4_mul(share, mean), limit),
                    );
                }
            }
        }
    }
}

/// A line across the whole picture: the heights of its ends from 0 to 1, and what it adds.
#[repr(C)]
pub struct Stroke {
    left: f32,
    right: f32,
    unused: [f32; 2],
    color: [f32; 4],
}

/// Adds lines one by one, each with a pixel per column, or per row where it is steep.
pub unsafe fn strokes(view: &View, strokes: &[Stroke]) {
    unsafe {
        let &View {
            channels,
            size,
            stride,
            width,
            ..
        } = view;
        let picture = view.out.add(stride * size * channels);
        for stroke in strokes {
            let color = load(stroke.color.as_ptr(), channels);
            let [left, right] = [stroke.left, stroke.right].map(|height| height * size as f32);
            let rise = right - left;
            let mark = |x: i32, row: i32| {
                if x >= 0 && (x as usize) < stride && row >= 0 && (row as usize) < size {
                    add(
                        view.out
                            .add((row as usize * stride + x as usize) * channels),
                        channels,
                        color,
                    );
                }
            };
            if rise.abs() > width {
                let [low, high] = [left.min(right), left.max(right)];
                for row in ceil(low - 0.5)..ceil(high - 0.5) {
                    mark(floor((row as f32 + 0.5 - left) / rise * width), row);
                }
            } else {
                for x in 0..stride {
                    mark(
                        x as i32,
                        floor(left + rise * ((x as f32 + 0.5) / width).min(1.0)),
                    );
                }
            }
            if view.shares == 0 {
                continue;
            }
            let steep = (rise.abs() / width).max(1.0);
            let steps = ceil(steep);
            let part = steep / steps as f32;
            for x in 0..stride {
                for step in 0..steps {
                    let place = (x as f32 + (step as f32 + 0.5) / steps as f32) / width;
                    let wide = place.max(1.0 - place);
                    let low = left + rise * place - wide * 0.5;
                    let high = low + wide;
                    for row in floor(low).max(0)..ceil(high).min(size as i32) {
                        let share = high.min(row as f32 + 1.0) - low.max(row as f32);
                        let value = f32x4_mul(color, f32x4_splat(share / wide * part));
                        add(
                            picture.add((row as usize * stride + x) * channels),
                            channels,
                            value,
                        );
                    }
                }
            }
        }
    }
}

/// Gives each pixel the mean color of the shares and the opacity of its lines.
pub unsafe fn means(view: &View) {
    unsafe {
        let count = view.stride * view.size;
        for at in 0..count {
            let out = view.out.add(at * 4);
            let shares = load(out.add(count * 4), 4);
            let whole = f32x4_extract_lane::<3>(shares);
            if whole > 0.0 {
                let lines = *out.add(3);
                store(out, 4, f32x4_mul(shares, f32x4_splat(lines / whole)));
                *out.add(3) = lines;
            }
        }
    }
}
