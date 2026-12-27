//! Lines that others hide, from the front to the back. `m-line/core/lineCover.ts` explains how, and `plainCover.ts` does the
//! same without WebAssembly.
use core::arch::wasm32::*;

const LANES: usize = 16;
/// Columns of cells that are tested together.
const GROUP: usize = 8;
const FULL: u8 = 255;
const TOLERANCE: f64 = 0.02;
const MIN_CUT_CELLS: f64 = 24.0;
const MIN_UNIT: f64 = 1e-150;
/// Bits of the width in a style, and their steps per pixel of a radius.
const WIDTH_BITS: u32 = 13;
const WIDTH_STEPS: f64 = 64.0;
const DOT_CODE: u32 = 4;

/// Numbers and lists of a picture, in the order of `lineCover.ts`.
#[repr(C)]
pub struct Cover {
    cell_px: f64,
    reach_px: f64,
    end_share: f64,
    /// Where the line that is being written goes on.
    out: [f64; 2],
    columns: usize,
    rows: usize,
    group_count: usize,
    reach: usize,
    is_drawing: u32,
    color: u32,
    found_count: usize,
    dot_count: usize,
    cells: *mut u8,
    groups: *mut u8,
    areas: *mut u8,
    own: *mut [i32; 2],
    dirty_starts: *mut u32,
    dirty_ends: *mut u32,
    tops: *const f64,
    bottoms: *const f64,
    is_visible: *mut u8,
    places: *const [f64; 4],
    looks: *const [u32; 2],
    found: *mut Point,
    dots: *mut Dot,
    weights: *const [u8; 256],
}

const NO_ROWS: v128 = i32x4(i32::MAX, 0, i32::MAX, 0);
const LANE_NUMBERS: v128 = i8x16(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);

#[repr(C)]
struct Point {
    x: f32,
    y: f32,
    color: u32,
    style: u32,
    distance: f32,
}

#[repr(C)]
struct Dot {
    x: f32,
    y: f32,
    color: u32,
    style: u32,
}

/// Bytes from the first to `count`, which is up to 16.
#[inline(always)]
fn first_bytes(count: usize) -> v128 {
    static ENDS: [u8; 32] = {
        let mut bytes = [0; 32];
        let mut at = 0;
        while at < 16 {
            bytes[at] = 0xff;
            at += 1;
        }
        bytes
    };
    unsafe { v128_load(ENDS.as_ptr().add(16 - count).cast()) }
}

/// Numbers below zero and those that are none become zero.
#[inline(always)]
fn floor(value: f64) -> usize {
    value as usize
}

#[inline(always)]
fn ceil(value: f64) -> usize {
    let whole = value as usize;
    // Places far below the picture are above the largest number.
    whole.saturating_add(usize::from(whole as f64 != value && value > 0.0))
}

#[inline(always)]
unsafe fn has_open(cells: *const u8, count: usize) -> bool {
    let full = u8x16_splat(FULL);
    (0..count).step_by(LANES).any(|at| {
        let open = unsafe { u8x16_ne(v128_load(cells.add(at).cast()), full) };
        v128_any_true(v128_and(open, first_bytes((count - at).min(LANES))))
    })
}

/// A segment in cells, always from top to bottom.
struct Segment {
    start: [f64; 2],
    end: [f64; 2],
    middle: [f64; 2],
    unit: [f64; 2],
    length: f64,
    is_reversed: bool,
}

impl Segment {
    #[inline(always)]
    fn new([x0, y0]: [f64; 2], [x1, y1]: [f64; 2], cell_px: f64) -> Self {
        let is_reversed = y1 < y0;
        let [x0, y0, x1, y1] = [x0, y0, x1, y1].map(|side| side / cell_px);
        let (start, end) = if is_reversed {
            ([x1, y1], [x0, y0])
        } else {
            ([x0, y0], [x1, y1])
        };
        let (width, height) = (end[0] - start[0], end[1] - start[1]);
        let length = sqrt(width * width + height * height);
        let (x, y) = if length > 0.0 {
            (width / length, height / length)
        } else {
            (1.0, 0.0)
        };
        let x = if x >= MIN_UNIT || x <= -MIN_UNIT {
            x
        } else if x < 0.0 {
            -MIN_UNIT
        } else {
            MIN_UNIT
        };
        Self {
            start,
            end,
            middle: [start[0] + width / 2.0, start[1] + height / 2.0],
            unit: [x, if y > MIN_UNIT { y } else { MIN_UNIT }],
            length,
            is_reversed,
        }
    }

    /// The strip around it: two borders along it and two at its ends, each a line over the columns. Its rows are the ones
    /// that it touches, or else only the ones that it fills.
    #[inline(always)]
    fn strip<const TOUCHES: bool>(&self, radius: f64, half: f64, columns: usize) -> Strip {
        let ([x, y], [unit_x, unit_y]) = (self.middle, self.unit);
        let width = if unit_x < 0.0 { -unit_x } else { unit_x };
        let reach = width * half + unit_y * radius;
        let first = floor(x - reach);
        let (along, across) = (-unit_x / unit_y, unit_y / unit_x);
        let slopes = f64x2(along, across);
        let middle = f64x2_add(
            f64x2_splat(y),
            f64x2_mul(slopes, f64x2_splat(first as f64 - x)),
        );
        let height = f64x2(half / unit_y, radius / width);
        let (down, up) = (
            f64x2_pmin(f64x2_splat(0.0), slopes),
            f64x2_pmax(f64x2_splat(0.0), slopes),
        );
        let (low, high) = if TOUCHES { (down, up) } else { (up, down) };
        Strip {
            first,
            end: ceil(x + reach).min(columns),
            low: f64x2_sub(f64x2_add(middle, low), height),
            high: f64x2_add(f64x2_add(middle, high), height),
            slopes,
        }
    }
}

struct Strip {
    first: usize,
    end: usize,
    /// Of the borders along the segment and the ones at its ends.
    low: v128,
    high: v128,
    slopes: v128,
}

impl Strip {
    /// First row and the one after the last in two columns. Rows start and end inside of the strip, or around it.
    #[inline(always)]
    fn rows<const TOUCHES: bool>(&self, column: usize, rows: v128) -> v128 {
        let step = (column - self.first) as f64;
        let steps = f64x2(step, step + 1.0);
        let border = |base: v128, lane: v128| f64x2_add(base, f64x2_mul(lane, steps));
        let along = i64x2_shuffle::<0, 0>(self.slopes, self.slopes);
        let across = i64x2_shuffle::<1, 1>(self.slopes, self.slopes);
        let low = f64x2_pmax(
            border(i64x2_shuffle::<0, 0>(self.low, self.low), along),
            border(i64x2_shuffle::<1, 1>(self.low, self.low), across),
        );
        let high = f64x2_pmin(
            border(i64x2_shuffle::<0, 0>(self.high, self.high), along),
            border(i64x2_shuffle::<1, 1>(self.high, self.high), across),
        );
        let (low, high) = if TOUCHES {
            (f64x2_floor(low), f64x2_ceil(high))
        } else {
            (f64x2_ceil(low), f64x2_floor(high))
        };
        let both = i64x2_shuffle::<0, 2>(
            i32x4_trunc_sat_f64x2_zero(low),
            i32x4_trunc_sat_f64x2_zero(high),
        );
        i32x4_max(i32x4_splat(0), i32x4_min(both, rows))
    }
}

#[inline(always)]
fn sqrt(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(value)))
}

impl Cover {
    /// Marks the groups where a line between their tops and bottoms may show. Returns how many there are.
    pub unsafe fn test_groups(&mut self) -> usize {
        let mut count = 0;
        for group in 0..self.group_count {
            let (top, bottom) = unsafe { (*self.tops.add(group), *self.bottoms.add(group)) };
            let first = floor((top - self.reach_px) / self.cell_px);
            let end = ceil((bottom + self.reach_px) / self.cell_px).min(self.rows);
            let is_visible = top <= bottom
                && first < end
                && unsafe {
                    self.update_group(group);
                    has_open(self.groups.add(group * self.rows + first), end - first)
                };
            unsafe { *self.is_visible.add(group) = is_visible.into() };
            count += usize::from(is_visible);
        }
        count
    }

    /// The same for the areas between a line and the baseline, which are behind all lines. They fill the groups from `from` to
    /// `to` and hide other areas there.
    pub unsafe fn cover_areas(
        &mut self,
        baseline: f64,
        weight: u8,
        from: usize,
        to: usize,
    ) -> usize {
        let mut count = 0;
        for group in 0..self.group_count {
            let (top, bottom) = unsafe { (*self.tops.add(group), *self.bottoms.add(group)) };
            let at = group * self.rows;
            // The baseline may be no number.
            let first = floor(top.min(baseline) / self.cell_px - TOLERANCE);
            let end = ceil(bottom.max(baseline) / self.cell_px + TOLERANCE).min(self.rows);
            let is_visible = top <= bottom
                && !baseline.is_nan()
                && first < end
                && unsafe {
                    self.update_group(group);
                    let (lines, areas) = (self.groups.add(at), self.areas.add(at));
                    (first..end).step_by(LANES).any(|row| {
                        let full = u8x16_max(
                            v128_load(lines.add(row).cast()),
                            v128_load(areas.add(row).cast()),
                        );
                        let open = u8x16_ne(full, u8x16_splat(FULL));
                        v128_any_true(v128_and(open, first_bytes((end - row).min(LANES))))
                    })
                };
            unsafe { *self.is_visible.add(group) = is_visible.into() };
            count += usize::from(is_visible);
            if !is_visible || group < from || group >= to || (bottom >= baseline && top <= baseline)
            {
                continue;
            }
            let first = ceil(bottom.min(baseline) / self.cell_px + TOLERANCE);
            let end = floor(top.max(baseline) / self.cell_px - TOLERANCE).min(self.rows);
            if first < end {
                unsafe { add(self.areas.add(at + first), end - first, weight) };
            }
        }
        count
    }

    /// Finds what shows of the staged points, and covers what is behind it.
    pub unsafe fn cover_points(&mut self, count: usize) {
        let mut found = self.found;
        let mut dots = self.dots;
        let mut write = |point: Point| unsafe {
            found.write(point);
            found = found.add(1);
        };
        let weights = unsafe { &*self.weights };
        for at in 0..count {
            let [color, style] = unsafe { *self.looks.add(at) };
            let width = style & ((1 << WIDTH_BITS) - 1);
            if width == 0 {
                self.pause(&mut write);
                continue;
            }
            if at == count - 1 {
                break;
            }
            let [x, y, distance, period] = unsafe { *self.places.add(at) };
            let radius = f64::from(width) / WIDTH_STEPS;
            let alpha = color >> 24;
            let weight = weights[alpha as usize];
            let dash = style >> WIDTH_BITS & 7;
            if dash == DOT_CODE {
                let place = Segment::new([x, y], [x, y], self.cell_px);
                if alpha == 0 || unsafe { self.find(&place, radius) }.is_none() {
                    continue;
                }
                unsafe {
                    dots.write(Dot {
                        x: x as f32,
                        y: y as f32,
                        color,
                        style: style ^ DOT_CODE << WIDTH_BITS,
                    });
                    dots = dots.add(1);
                    // The largest part of the circle that is a wide segment.
                    let part =
                        Segment::new([x - 0.78 * radius, y], [x + 0.78 * radius, y], self.cell_px);
                    self.add(&part, 0.58 * radius, 0.0, weight);
                }
                continue;
            }
            let [next_x, next_y, ..] = unsafe { *self.places.add(at + 1) };
            let segment = Segment::new([x, y], [next_x, next_y], self.cell_px);
            let shown = if alpha == 0 {
                None
            } else {
                unsafe { self.find(&segment, radius) }
            };
            let Some([from, to]) = shown else {
                self.pause(&mut write);
                continue;
            };
            if from > 0.0 {
                self.pause(&mut write);
            }
            let (width, height) = (next_x - x, next_y - y);
            let mut distance = distance;
            if dash > 0 && from > 0.0 {
                // Patterns along X come after the other ones.
                let height = if dash > DOT_CODE { 0.0 } else { height };
                distance += from * sqrt(width * width + height * height);
                distance -=
                    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(distance / period))) * period;
            }
            write(Point {
                x: (x + from * width) as f32,
                y: (y + from * height) as f32,
                color,
                style,
                distance: distance as f32,
            });
            self.out = [x + to * width, y + to * height];
            self.is_drawing = 1;
            self.color = color;
            if to < 1.0 {
                self.pause(&mut write);
            }
            if dash == 0 {
                unsafe { self.add(&segment, radius, radius * self.end_share, weight) };
            }
        }
        self.found_count = unsafe { found.offset_from(self.found) } as usize;
        self.dot_count = unsafe { dots.offset_from(self.dots) } as usize;
    }

    /// The next points belong to another line.
    pub unsafe fn finish_line(&mut self) {
        // There is room for one more.
        for column in (0..self.columns).step_by(2) {
            unsafe { v128_store(self.own.add(column).cast(), NO_ROWS) };
        }
    }

    /// Ends the written line, although the line itself may go on.
    #[inline(always)]
    fn pause(&mut self, write: &mut impl FnMut(Point)) {
        if self.is_drawing == 1 {
            let [x, y] = self.out.map(|side| side as f32);
            write(Point {
                x,
                y,
                color: self.color,
                style: 0,
                distance: 0.0,
            });
        }
        self.is_drawing = 0;
    }

    /// Whether something shows in the cell of a place. False outside of the picture.
    #[inline(always)]
    unsafe fn is_open(&self, [x, y]: [f64; 2]) -> bool {
        let (column, row) = (floor(x), floor(y));
        x >= 0.0
            && y >= 0.0
            && column < self.columns
            && row < self.rows
            && unsafe { *self.cells.add(column * self.rows + row) } != FULL
    }

    /// The visible part of a segment with square ends, as shares of its length.
    #[inline(always)]
    unsafe fn find(&self, segment: &Segment, radius: f64) -> Option<[f64; 2]> {
        // Most segments show at both of their ends.
        if unsafe { self.is_open(segment.start) && self.is_open(segment.end) } {
            return Some([0.0, 1.0]);
        }
        let radius = radius / self.cell_px + TOLERANCE;
        let strip = segment.strip::<true>(radius, segment.length / 2.0 + radius, self.columns);
        let is_long = segment.length > MIN_CUT_CELLS;
        let rows = i32x4_splat(self.rows as i32);
        // Positions along the segment of the first and last visible cell.
        let mut near = f64::INFINITY;
        let mut far = f64::NEG_INFINITY;
        let ([unit_x, unit_y], [start_x, start_y]) = (segment.unit, segment.start);
        // Adds what shows in two columns.
        let mut visit = |column: usize| {
            let ends = strip.rows::<true>(column, rows);
            for (lane, first, end) in [
                (
                    0,
                    i32x4_extract_lane::<0>(ends) as usize,
                    i32x4_extract_lane::<2>(ends) as usize,
                ),
                (
                    1,
                    i32x4_extract_lane::<1>(ends) as usize,
                    i32x4_extract_lane::<3>(ends) as usize,
                ),
            ] {
                if first >= end || column + lane >= strip.end {
                    continue;
                }
                let cells = unsafe { self.cells.add((column + lane) * self.rows) };
                if !unsafe { has_open(cells.add(first), end - first) } {
                    continue;
                }
                let (mut first, mut end) = (first, end);
                if is_long {
                    while unsafe { *cells.add(first) } == FULL {
                        first += 1;
                    }
                    while unsafe { *cells.add(end - 1) } == FULL {
                        end -= 1;
                    }
                }
                let way = ((column + lane) as f64 - start_x) * unit_x;
                near = near.min(way + (first as f64 - start_y) * unit_y + unit_x.min(0.0));
                far = far.max(way + (end as f64 - start_y) * unit_y + unit_x.max(0.0));
            }
            (near, far)
        };
        // From both sides up to the columns that only have cells in between. No part of a cell is further away than this.
        let corner = 1.5;
        let room = radius * unit_y;
        let mut column = strip.first;
        while column < strip.end {
            let (near, far) = visit(column);
            if !is_long && near <= far {
                return Some([0.0, 1.0]);
            }
            column += 2;
            let way = (column as f64 - start_x - room) / unit_x;
            if (unit_x > 0.0 && way - corner > near) || (unit_x < 0.0 && way + corner < far) {
                break;
            }
        }
        let first = column;
        column = strip.first + strip.end.saturating_sub(strip.first).div_ceil(2) * 2;
        while column > first {
            column -= 2;
            let (near, far) = visit(column);
            let way = (column as f64 - start_x + room) / unit_x;
            if (unit_x > 0.0 && way + corner < far) || (unit_x < 0.0 && way - corner > near) {
                break;
            }
        }
        if near > far {
            return None;
        }
        // Round ends need this much room to fill the last visible cell.
        let room = radius + 1.0;
        let length = segment.length;
        let (from, to) = ((near - room).max(0.0), (far + room).min(length));
        Some(if to - from >= length - MIN_CUT_CELLS {
            [0.0, 1.0]
        } else if segment.is_reversed {
            [(length - to) / length, (length - from) / length]
        } else {
            [from / length, to / length]
        })
    }

    /// `end_px` is how far the ends surely reach beyond the segment.
    #[inline(always)]
    unsafe fn add(&mut self, segment: &Segment, radius_px: f64, end_px: f64, weight: u8) {
        let radius = radius_px / self.cell_px - TOLERANCE;
        if weight == 0 || radius <= 0.0 {
            return;
        }
        let half = segment.length / 2.0 + end_px / self.cell_px - TOLERANCE;
        let strip = segment.strip::<false>(radius, half, self.columns);
        let (rows, weight) = (i32x4_splat(self.rows as i32), u8x16_splat(weight));
        let mut column = strip.first;
        while column < strip.end {
            let ends = strip.rows::<false>(column, rows);
            unsafe {
                self.add_cells(column, i32x4_shuffle::<0, 2, 0, 2>(ends, ends), weight);
                if column + 1 < strip.end {
                    self.add_cells(column + 1, i32x4_shuffle::<1, 3, 1, 3>(ends, ends), weight);
                }
            }
            column += 2;
        }
    }

    /// Adds a weight to the first and second cells from `ends`, a first row and one after the last. Without branches where no
    /// processor could guess them.
    #[inline(always)]
    unsafe fn add_cells(&mut self, column: usize, ends: v128, weight: v128) {
        unsafe {
            let first = i32x4_extract_lane::<0>(ends) as usize;
            let end = i32x4_extract_lane::<1>(ends) as usize;
            let own = self.own.add(column).cast();
            let known = v128_load64_zero(own);
            // First and last row of the new cells, and of the ones that the line has here already. Cells between two parts of
            // a line count as its own, which only leaves out some weight.
            let bounds = i64x2_shuffle::<0, 2>(ends, known);
            let is_filled = i32x4_lt(ends, i32x4_shuffle::<1, 1, 1, 1>(ends, ends));
            let joined =
                i32x4_shuffle::<0, 5, 0, 5>(i32x4_min(known, ends), i32x4_max(known, ends));
            v128_store64_lane::<0>(
                v128_bitselect(
                    joined,
                    known,
                    i32x4_shuffle::<0, 0, 0, 0>(is_filled, is_filled),
                ),
                own,
            );
            let mut cells = self.cells.add(column * self.rows + first);
            let mut from = first;
            loop {
                let bounds = i32x4_sub(bounds, i32x4_splat(from as i32));
                let bounds =
                    i32x4_max(i32x4_splat(0), i32x4_min(bounds, i32x4_splat(LANES as i32)));
                let before = |bound: v128| i8x16_lt(LANE_NUMBERS, bound);
                let own = v128_andnot(
                    before(i8x16_shuffle::<
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                        4,
                    >(bounds, bounds)),
                    v128_andnot(
                        before(i8x16_shuffle::<
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                            12,
                        >(bounds, bounds)),
                        before(i8x16_shuffle::<
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                            8,
                        >(bounds, bounds)),
                    ),
                );
                let old = v128_load(cells.cast());
                let new = u8x16_add_sat(old, v128_and(own, weight));
                v128_store(cells.cast(), new);
                // Full now, and not before.
                let is_full = v128_and(u8x16_eq(new, u8x16_splat(FULL)), v128_xor(old, new));
                if v128_any_true(is_full) {
                    self.mark_groups(column, from as u32, (from + LANES).min(end) as u32);
                }
                from += LANES;
                if from >= end {
                    break;
                }
                cells = cells.add(LANES);
            }
        }
    }

    unsafe fn mark_groups(&mut self, column: usize, first: u32, end: u32) {
        let last = ((column + self.reach) / GROUP).min(self.group_count - 1);
        for group in column.saturating_sub(self.reach) / GROUP..=last {
            unsafe {
                let (dirty_start, dirty_end) =
                    (self.dirty_starts.add(group), self.dirty_ends.add(group));
                *dirty_start = if *dirty_end == 0 {
                    first
                } else {
                    first.min(*dirty_start)
                };
                *dirty_end = end.max(*dirty_end);
            }
        }
    }

    #[inline(always)]
    unsafe fn update_group(&mut self, group: usize) {
        let (first, end) = unsafe {
            (
                *self.dirty_starts.add(group) as usize,
                *self.dirty_ends.add(group) as usize,
            )
        };
        if end == 0 {
            return;
        }
        let from = (group * GROUP).saturating_sub(self.reach);
        let to = ((group + 1) * GROUP + self.reach).min(self.columns);
        for row in (first / LANES * LANES..end).step_by(LANES) {
            unsafe {
                let mut least = u8x16_splat(FULL);
                for column in from..to {
                    least = u8x16_min(
                        least,
                        v128_load(self.cells.add(column * self.rows + row).cast()),
                    );
                }
                v128_store(
                    self.groups.add(group * self.rows + row).cast(),
                    u8x16_eq(least, u8x16_splat(FULL)),
                );
            }
        }
        unsafe { *self.dirty_ends.add(group) = 0 };
    }
}

/// Adds a weight to some cells. Returns whether one of them is full now that was not before.
#[inline(always)]
unsafe fn add(cells: *mut u8, count: usize, weight: u8) -> bool {
    let mut full = u8x16_splat(0);
    for at in (0..count).step_by(LANES) {
        unsafe {
            let cells = cells.add(at).cast();
            let old = v128_load(cells);
            let own = v128_and(u8x16_splat(weight), first_bytes((count - at).min(LANES)));
            let new = u8x16_add_sat(old, own);
            v128_store(cells, new);
            full = v128_or(
                full,
                v128_and(u8x16_eq(new, u8x16_splat(FULL)), v128_xor(old, new)),
            );
        }
    }
    v128_any_true(full)
}
