//! Ways of paths that others hide, from the front to the back. `m-map/core/hiddenStrokes.ts` explains how.

use core::arch::wasm32::*;

/// The rank of a row where no visible way starts.
const NO_WAY: u32 = 255;
/// Marks the first row of a stroke.
const START: u32 = 1 << 31;
/// Marks rows whose way does not count.
const SKIPPED: u32 = 1 << 31;
/// Marks ways that do not hide the ones behind them. The other bits have the pixels beside the middle to each side.
const SEE_THROUGH: u8 = 128;
/// Squares of 16 pixels, and of 128.
const SMALL: usize = 4;
const LARGE: usize = 7;
/// A pixel has the last path in 14 bits, how often it was there in 2 bits, and above them the number of paths.
const VISIT: u32 = 1 << 14;
const MAX_VISITS: u32 = 2;
const PATH_BITS: u32 = VISIT - 1;
const COUNT_SHIFT: u32 = 16;

/// What a square still has to show: pixels in a small one, and small ones in a large one.
#[repr(C)]
struct Square {
    open: u16,
    /// The path that came last, and how many of the open ones have nothing more to show of it.
    path: u16,
    closed: u16,
    unused: u16,
}

impl Square {
    fn is_closed(&self, path: u32) -> bool {
        self.open
            == if u32::from(self.path) == path {
                self.closed
            } else {
                0
            }
    }

    fn close_one(&mut self, path: u32) {
        if u32::from(self.path) != path {
            self.path = path as u16;
            self.closed = 0;
        }
        self.closed += 1;
    }
}

/// The pixels of a view and the paths in them. `hiddenStrokes.ts` has the same layout.
#[repr(C)]
pub struct Pixels {
    /// From steps to pixels: X minus `center_x` plus `half_width`, and Y minus `min_y`, times `scale`.
    half_width: f64,
    min_y: f64,
    scale: f64,
    center_x: u32,
    columns: u32,
    lines: u32,
    /// So many paths hide the ones behind them.
    layers: u32,
    /// One small square after the other.
    pixels: *mut u32,
    small: *mut Square,
    small_columns: u32,
    large: *mut Square,
    large_columns: u32,
    /// Pixels with room for more paths.
    open: u32,
    path: u32,
    /// The last pixel, and how many paths are in front of this one there.
    last: u32,
    rank: u32,
}

/// Rows of paths, and what is known about the way from each of them to the next one.
#[repr(C)]
pub struct Ways {
    rows: *mut u32,
    x: *mut u32,
    y: *mut u32,
    paths: *const u32,
    ranks: *mut u8,
    /// Where the fewest paths are in front of a way.
    pixels: *mut u32,
    /// With `SEE_THROUGH`, or null when all ways hide others and are as wide as each other.
    forms: *const u8,
}

impl Pixels {
    #[inline(always)]
    fn find(&self, column: usize, line: usize) -> usize {
        let square = (line >> SMALL) * self.small_columns as usize + (column >> SMALL);
        (square << (2 * SMALL)) + ((line & 15) << SMALL) + (column & 15)
    }

    #[inline(always)]
    unsafe fn large(&self, column: usize, line: usize) -> *mut Square {
        unsafe {
            self.large
                .add((line >> LARGE) * self.large_columns as usize + (column >> LARGE))
        }
    }

    /// Without `HIDES` it only looks at the pixel.
    #[inline(always)]
    unsafe fn visit<const HIDES: bool>(&mut self, at: usize, column: usize, line: usize) {
        if at as u32 == self.last {
            return;
        }
        self.last = at as u32;
        self.rank = NO_WAY;
        let path = self.path;
        unsafe {
            let pixel = &mut *self.pixels.add(at);
            let count = *pixel >> COUNT_SHIFT;
            let is_own = *pixel & PATH_BITS == path;
            // More visits of one path would be drawn on top of each other.
            if count == self.layers || (is_own && (*pixel & 0xffff) >= MAX_VISITS * VISIT) {
                return;
            }
            self.rank = count - u32::from(is_own);
            if !HIDES {
                return;
            }
            let small = &mut *self.small.add(at >> (2 * SMALL));
            if is_own {
                *pixel += VISIT;
                small.close_one(path);
            } else {
                *pixel = ((count + 1) << COUNT_SHIFT) + VISIT + path;
                if count + 1 < self.layers {
                    return;
                }
                small.open -= 1;
                self.open -= 1;
            }
            if small.is_closed(path) {
                let large = &mut *self.large(column, line);
                if small.open == 0 {
                    large.open -= 1;
                } else {
                    large.close_one(path);
                }
            }
        }
    }

    /// How many paths are in front of a way where the fewest of them are, and that pixel.
    #[inline(always)]
    unsafe fn add<const HIDES: bool>(
        &mut self,
        [from_x, from_y]: [f64; 2],
        [way_x, way_y]: [f64; 2],
    ) -> (u32, u32) {
        let (columns, lines) = (f64::from(self.columns), f64::from(self.lines));
        let steps = ceil(way_x.abs().max(way_y.abs()));
        let mut best = (NO_WAY, 0);
        if steps <= (1 << SMALL) as f64 {
            let (step_x, step_y) = (way_x / steps.max(1.0), way_y / steps.max(1.0));
            for step in 0..=steps as u32 {
                let column = from_x + step_x * f64::from(step);
                let line = from_y + step_y * f64::from(step);
                if column >= 0.0 && column < columns && line >= 0.0 && line < lines {
                    let (column, line) = (column as usize, line as usize);
                    unsafe { self.visit::<HIDES>(self.find(column, line), column, line) };
                    if self.rank < best.0 {
                        best = (self.rank, self.last);
                    }
                }
            }
            return best;
        }
        // Only the part inside.
        let (mut first, mut end) = (0.0_f64, 1.0_f64);
        for (from, way, size) in [(from_x, way_x, columns), (from_y, way_y, lines)] {
            if way == 0.0 {
                if from < 0.0 || from >= size {
                    return best;
                }
                continue;
            }
            let (left, right) = (-from / way, (size - from) / way);
            first = first.max(left.min(right));
            end = end.min(left.max(right));
        }
        if first > end {
            return best;
        }
        let (step_x, step_y) = (way_x / steps, way_y / steps);
        let (back_x, back_y) = (steps / way_x, steps / way_y);
        let last = floor(end * steps);
        let mut step = ceil(first * steps);
        let mut square = usize::MAX;
        while step <= last {
            let column = (from_x + step_x * step).max(0.0).min(columns - 1.0) as usize;
            let line = (from_y + step_y * step).max(0.0).min(lines - 1.0) as usize;
            let at = self.find(column, line);
            if at >> (2 * SMALL) != square && at as u32 != self.last {
                square = at >> (2 * SMALL);
                let size = unsafe {
                    if (*self.large(column, line)).is_closed(self.path) {
                        LARGE
                    } else if (*self.small.add(square)).is_closed(self.path) {
                        SMALL
                    } else {
                        0
                    }
                };
                if size > 0 {
                    // Nothing more of this path is visible in the square.
                    let leave = |place: usize, from: f64, way: f64, back: f64| {
                        let edge = ((place >> size) + usize::from(way >= 0.0)) << size;
                        (edge as f64 - from) * back
                    };
                    let next = leave(column, from_x, way_x, back_x)
                        .min(leave(line, from_y, way_y, back_y));
                    step = ceil(next).max(step + 1.0);
                    self.last = u32::MAX;
                    square = usize::MAX;
                    continue;
                }
            }
            unsafe { self.visit::<HIDES>(at, column, line) };
            if self.rank < best.0 {
                best = (self.rank, self.last);
            }
            step += 1.0;
        }
        best
    }

    /// The same for a way with a form. Its sides only matter when others hide its middle.
    #[inline(always)]
    unsafe fn add_form(&mut self, from: [f64; 2], way: [f64; 2], form: u8) -> (u32, u32) {
        if form < SEE_THROUGH {
            let best = unsafe { self.add::<true>(from, way) };
            if best.0 != NO_WAY || form == 0 {
                return best;
            }
        }
        unsafe { self.look(from, way, f64::from(form & !SEE_THROUGH)) }
    }

    /// The same without hiding anything.
    #[inline(never)]
    unsafe fn look(&mut self, from: [f64; 2], way: [f64; 2], side: f64) -> (u32, u32) {
        let length = sqrt(way[0] * way[0] + way[1] * way[1]);
        let [x, y] = if length > 0.0 {
            [way[0] / length, way[1] / length]
        } else {
            [1.0, 0.0]
        };
        let mut best = (NO_WAY, 0);
        let mut offset = -side;
        while offset <= side && best.0 == NO_WAY {
            self.last = u32::MAX;
            let from = [
                from[0] - x * side - y * offset,
                from[1] - y * side + x * offset,
            ];
            let way = [way[0] + 2.0 * x * side, way[1] + 2.0 * y * side];
            best = unsafe { self.add::<false>(from, way) };
            offset += 1.0;
        }
        self.last = u32::MAX;
        best
    }
}

fn sqrt(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(value)))
}

fn ceil(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_ceil(f64x2_splat(value)))
}

fn floor(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(value)))
}

/// Finds the ways of `count` rows that others do not hide. The last path is in front, and in a path the first way is.
/// Keeps the rows of these ways, and returns their number. `is_next` when the first row goes on with the path of the last
/// call, and `is_complete` when nothing follows the last row.
pub unsafe fn cull(
    pixels: &mut Pixels,
    ways: &mut Ways,
    count: usize,
    is_next: bool,
    is_complete: bool,
    kept_layers: u32,
) -> usize {
    unsafe {
        let is_start = |index: usize| *ways.rows.add(index) >= START;
        let path = |index: usize| *ways.paths.add(index) & !SKIPPED;
        ways.ranks.write_bytes(NO_WAY as u8, count);
        let mut end = count;
        while end > 0 {
            let own = path(end - 1);
            let mut first = end - 1;
            // A path can have several strokes.
            while first > 0 && (!is_start(first) || path(first - 1) == own) {
                first -= 1;
            }
            if !is_next {
                pixels.path = own % PATH_BITS + 1;
                pixels.last = u32::MAX;
            }
            for index in first..end {
                // A stroke of one point is a dot. What starts at the last row belongs to the next one.
                let next = if index + 1 < end && !is_start(index + 1) {
                    index + 1
                } else if is_start(index) && (index + 1 < count || is_complete) {
                    index
                } else {
                    continue;
                };
                if *ways.paths.add(index) >= SKIPPED {
                    continue;
                }
                let (x, y) = (*ways.x.add(index), *ways.y.add(index));
                let from = [
                    (f64::from(x.wrapping_sub(pixels.center_x) as i32) + pixels.half_width)
                        * pixels.scale,
                    (f64::from(y) - pixels.min_y) * pixels.scale,
                ];
                let way = [
                    f64::from((*ways.x.add(next)).wrapping_sub(x) as i32) * pixels.scale,
                    (f64::from(*ways.y.add(next)) - f64::from(y)) * pixels.scale,
                ];
                let form = if ways.forms.is_null() {
                    0
                } else {
                    *ways.forms.add(index)
                };
                let (rank, pixel) = pixels.add_form(from, way, form);
                if rank < kept_layers {
                    *ways.ranks.add(index) = rank as u8;
                    *ways.pixels.add(index) = pixel;
                }
            }
            end = first;
        }
        keep(ways, count)
    }
}

/// Moves the rows of the ways that stay, and the ones at their ends, to the front.
unsafe fn keep(ways: &mut Ways, count: usize) -> usize {
    let mut kept = 0;
    let mut is_open = false;
    for index in 0..count {
        unsafe {
            let row = *ways.rows.add(index);
            let rank = *ways.ranks.add(index);
            let is_way = u32::from(rank) != NO_WAY;
            let is_end = is_open && row < START;
            is_open = is_way;
            if !is_way && !is_end {
                continue;
            }
            *ways.rows.add(kept) = if is_end { row } else { row | START };
            *ways.x.add(kept) = *ways.x.add(index);
            *ways.y.add(kept) = *ways.y.add(index);
            *ways.ranks.add(kept) = rank;
            *ways.pixels.add(kept) = *ways.pixels.add(index);
            kept += 1;
        }
    }
    kept
}
