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
    /// The sums of 64 rows in one direction, then the same in the order of their steps, and then the means of neighbors.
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

fn floor_wide(value: f64) -> i32 {
    i32x4_extract_lane::<0>(i32x4_trunc_sat_f64x2_zero(f64x2_floor(f64x2_splat(value))))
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

/// The first of these cells with lines, and the one after the last.
unsafe fn find_ends(cells: *const f32, count: usize, channels: usize) -> Option<[usize; 2]> {
    let cells = unsafe { core::slice::from_raw_parts(cells, count * channels) };
    let first = cells.iter().position(|&lines| lines != 0.0)?;
    let last = cells.iter().rposition(|&lines| lines != 0.0)?;
    Some([first / channels, last / channels + 1])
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
        let used = (size - block * LARGE).min(LARGE);
        let mut parts = [[usize::MAX, 0]; LARGE / SMALL];
        for (part, ends) in parts.iter_mut().enumerate() {
            let planes = view.small.add(part * (SMALL + 1) * fine * small);
            for row in part * SMALL..((part + 1) * SMALL).min(used) {
                let line = view.cells.add((block * LARGE + row) * size * channels);
                let Some([from, to]) = find_ends(line, size, channels) else {
                    continue;
                };
                if ends[1] == 0 {
                    clear(planes, (SMALL + 1) * fine * small);
                }
                // The lines go up to one row less than a sum has.
                *ends = [ends[0].min(from), ends[1].max(to + SMALL + 1)];
                let middle = (row % SMALL) as f32 + 0.5 - (SMALL / 2) as f32;
                for slope in 0..=SMALL {
                    let ahead = (SMALL / 2) as f32 + slope as f32 / SMALL as f32 * middle;
                    let step = floor((0.5 + ahead) * fine as f32) as usize;
                    add_all(
                        planes.add(
                            (slope * fine + step % fine) * small + (step / fine + from) * channels,
                        ),
                        line.add(from * channels),
                        (to - from) * channels,
                    );
                }
            }
        }

        let half = (LARGE / 2 * fine) as f64;
        let middle = (block * LARGE + LARGE / 2) as f64;
        let column_size = (size + 2) * channels;
        let mut known = usize::MAX;
        let mut sums = Sums {
            from: 0,
            to: 0,
            steps: view.large,
            means: view.large,
        };
        for x in view.from..view.to {
            let column = view.columns.add((x - view.from) * column_size);
            for sample in 0..view.samples {
                let place = view.place(x, sample);
                let stretch = 1.0 / (1.0 - place);
                let slope = floor((place * stretch).min(1.0) * LARGE as f32 + 0.5) as usize;
                if slope != known {
                    known = slope;
                    sums = add_slope(view, slope, &parts);
                }
                if sums.to == 0 {
                    return;
                }
                // Each step lies in the row that has its middle. The tiny part decides like the shader where that is an edge.
                let steps = f64::from(stretch * fine as f32);
                let start = half + 0.5 - 1e-6 - f64::from(place) * middle * steps;
                // Other rows have none of these lines.
                let first = floor_wide((sums.from as f64 - start) / steps).max(-1);
                let last = floor_wide((sums.to as f64 - start) / steps).min(size as i32);
                if first > last {
                    continue;
                }
                let out = column.add((first + 1) as usize * channels);
                let rows = Rows {
                    out,
                    shares: out.add((view.to - view.from) * column_size),
                    count: (last - first + 1) as usize,
                    at: ((start + f64::from(first) * steps) * WHOLE) as i64,
                    advance: (steps * WHOLE) as i64,
                };
                match (channels, view.shares, steps as usize) {
                    (1, _, 1) => add_rows::<1, 1, false>(rows, &sums),
                    (1, _, 2) => add_rows::<1, 2, false>(rows, &sums),
                    (1, _, 3) => add_rows::<1, 3, false>(rows, &sums),
                    (1, _, _) => add_rows::<1, 4, false>(rows, &sums),
                    (_, 0, 1) => add_rows::<4, 1, false>(rows, &sums),
                    (_, 0, _) => add_rows::<4, 2, false>(rows, &sums),
                    (_, _, 2) => add_rows::<4, 2, true>(rows, &sums),
                    (_, _, 3) => add_rows::<4, 3, true>(rows, &sums),
                    _ => add_rows::<4, 4, true>(rows, &sums),
                }
            }
        }
    }
}

/// The lines of a block that go in one direction, by the height where they pass its middle.
struct Sums {
    /// Steps with lines. There are `MARGIN` empty ones at both ends.
    from: usize,
    to: usize,
    steps: *const f32,
    /// The mean of each step and the one before it.
    means: *const f32,
}

/// Rows of pixels in one column.
struct Rows {
    out: *mut f32,
    shares: *mut f32,
    count: usize,
    /// The first step of the first row, with 32 more bits, and the steps of each row.
    at: i64,
    advance: i64,
}

/// Adds the steps to the rows that they lie in, which have `SURE` steps or one more.
#[inline(never)]
unsafe fn add_rows<const CHANNELS: usize, const SURE: usize, const SHARES: bool>(
    rows: Rows,
    sums: &Sums,
) {
    unsafe {
        let Rows {
            mut out,
            mut shares,
            count,
            mut at,
            advance,
        } = rows;
        let read = |values: *const f32, step: isize| {
            load(values.offset(step * CHANNELS as isize), CHANNELS)
        };
        for _ in 0..count {
            let from = (at >> 32) as isize;
            let part = at as u32;
            at += advance;
            let to = (at >> 32) as isize;
            let more = i32x4_splat(SURE as i32 - (to - from) as i32);
            let add_steps = |values: *const f32| {
                let mut sum = v128_and(read(values, from + SURE as isize), more);
                for step in 0..SURE as isize {
                    sum = f32x4_add(sum, read(values, from + step));
                }
                sum
            };
            add(out, CHANNELS, add_steps(sums.steps));
            out = out.add(CHANNELS);
            if SHARES {
                let end = |step, part: u32| {
                    f32x4_mul(
                        read(sums.means, step),
                        f32x4_splat(part as f32 / WHOLE as f32),
                    )
                };
                let ends = f32x4_sub(end(to, at as u32), end(from, part));
                add(shares, CHANNELS, f32x4_add(add_steps(sums.means), ends));
                shares = shares.add(CHANNELS);
            }
        }
    }
}

/// Adds up the lines of a block that go in one direction.
unsafe fn add_slope(view: &View, slope: usize, parts: &[[usize; 2]]) -> Sums {
    unsafe {
        let &View {
            channels,
            fine,
            size,
            ..
        } = view;
        let small = (size + SMALL + 1) * channels;
        let large = (size + LARGE + 2 + 2 * MARGIN) * channels;
        let steep = slope as f32 / LARGE as f32;
        let column = floor(steep * SMALL as f32 + 0.5) as usize;
        let [mut from, mut to] = [usize::MAX, 0];
        clear(view.large, large * fine);
        for (part, &[first, last]) in parts.iter().enumerate() {
            if last == 0 {
                continue;
            }
            let middle = ((part as f32 + 0.5) * SMALL as f32 - (LARGE / 2) as f32) * steep;
            let ahead = ((LARGE - SMALL) / 2 * fine) as i32 - floor(0.5 - middle * fine as f32);
            let ahead = ahead as usize;
            from = from.min(ahead + first * fine);
            to = to.max(ahead + last * fine);
            for step in ahead..ahead + fine {
                let plane = (part * (SMALL + 1) + column) * fine + step - ahead;
                add_all(
                    view.large
                        .add(step % fine * large + (step / fine + first + MARGIN) * channels),
                    view.small.add(plane * small + first * channels),
                    (last - first) * channels,
                );
            }
        }
        let plane = view.large.add(MARGIN * channels);
        if fine == 1 || to == 0 {
            return Sums {
                from,
                to,
                steps: plane,
                means: plane,
            };
        }
        // Brings the steps into their order, four numbers of each kind at a time.
        let steps = view.large.add(large * fine + MARGIN * channels);
        let means = steps.add(large * fine);
        let start = (from as isize / 2 - MARGIN as isize / 2) * channels as isize;
        let end = (to + MARGIN) as isize / 2 * channels as isize;
        let mut last = f32x4_splat(0.0);
        for at in (start..end).step_by(4) {
            let even = v128_load(plane.offset(at).cast());
            let odd = v128_load(plane.offset(at + large as isize).cast());
            let [low, high] = if channels == 1 {
                [
                    i32x4_shuffle::<0, 4, 1, 5>(even, odd),
                    i32x4_shuffle::<2, 6, 3, 7>(even, odd),
                ]
            } else {
                [even, odd]
            };
            let out = steps.offset(at * 2);
            v128_store(out.cast(), low);
            v128_store(out.add(4).cast(), high);
            if view.shares != 0 {
                let half = f32x4_splat(0.5);
                let out = means.offset(at * 2);
                v128_store(out.cast(), f32x4_mul(f32x4_add(last, low), half));
                v128_store(out.add(4).cast(), f32x4_mul(f32x4_add(low, high), half));
                last = high;
            }
        }
        Sums {
            from,
            to,
            steps,
            means,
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
        if view.shares != 0 {
            for from in (0..stride).step_by(FLAT_COLUMNS * 4) {
                flat(view, strokes, from);
            }
        }
        for stroke in strokes {
            let color = load(stroke.color.as_ptr(), channels);
            let [left, right] = [stroke.left, stroke.right].map(|height| height * size as f32);
            let rise = right - left;
            if view.shares != 0 && rise.abs() <= width {
                continue;
            }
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

/// Columns of pixels that `flat` draws at a time, by four. Those of all rows fit into the fastest memory of a processor.
const FLAT_COLUMNS: usize = 8;

/// Adds the lines that have one place per column, and their shares, to some columns from `from` on.
/// A share is as wide as a row at most, apart from less than a hundredth in a last column that is only a part.
unsafe fn flat(view: &View, strokes: &[Stroke], from: usize) {
    unsafe {
        let &View { size, stride, .. } = view;
        let picture = view.out.add(stride * size * 4);
        let [one, half] = [1.0, 0.5].map(|value| f32x4_splat(value));
        let columns: [[v128; 4]; FLAT_COLUMNS] = core::array::from_fn(|at| {
            let x = f32x4_add(
                f32x4_splat((from + at * 4) as f32),
                f32x4(0.5, 1.5, 2.5, 3.5),
            );
            let place = f32x4_div(x, f32x4_splat(view.width));
            let wide = f32x4_max(place, f32x4_sub(one, place));
            [place, wide, f32x4_mul(wide, half), f32x4_div(one, wide)]
        });
        for stroke in strokes {
            let [left, right] = [stroke.left, stroke.right].map(|height| height * size as f32);
            if (right - left).abs() > view.width {
                continue;
            }
            let color = v128_load(stroke.color.as_ptr().cast());
            let [left, rise] = [left, right - left].map(|value| f32x4_splat(value));
            for (at, &[place, wide, half, thin]) in columns.iter().enumerate() {
                let x = from + at * 4;
                if x >= stride {
                    break;
                }
                let marked = f32x4_add(left, f32x4_mul(rise, f32x4_min(place, one)));
                let low = f32x4_sub(f32x4_add(left, f32x4_mul(rise, place)), half);
                let high = f32x4_add(low, wide);
                let first = f32x4_floor(low);
                let next = f32x4_add(first, one);
                let here = f32x4_mul(f32x4_sub(f32x4_min(high, next), low), thin);
                let above = f32x4_mul(f32x4_sub(f32x4_min(high, f32x4_add(next, one)), next), thin);
                let rows = |value: v128| {
                    core::mem::transmute::<v128, [i32; 4]>(i32x4_trunc_sat_f32x4(value))
                };
                let [marked, first] = [rows(f32x4_floor(marked)), rows(first)];
                let shares = core::mem::transmute::<[v128; 2], [[f32; 4]; 2]>([here, above]);
                for lane in 0..(stride - x).min(4) {
                    let at = |row: i32| (row as usize * stride + x + lane) * 4;
                    if (marked[lane] as u32) < size as u32 {
                        add(view.out.add(at(marked[lane])), 4, color);
                    }
                    let row = first[lane];
                    if (row as u32) < size as u32 {
                        let value = f32x4_mul(color, f32x4_splat(shares[0][lane]));
                        add(picture.add(at(row)), 4, value);
                    }
                    if shares[1][lane] > 0.0 && ((row + 1) as u32) < size as u32 {
                        let value = f32x4_mul(color, f32x4_splat(shares[1][lane]));
                        add(picture.add(at(row + 1)), 4, value);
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
