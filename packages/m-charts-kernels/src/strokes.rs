//! Ways of paths that others hide, from the front to the back. `m-map/core/hiddenStrokes.ts` explains how.

use core::arch::wasm32::*;

/// The rank of a row where no visible way starts.
const NO_WAY: u32 = 255;
/// Marks the first row of a stroke.
const START: u32 = 1 << 31;
/// Marks rows whose way does not count.
const SKIPPED: u32 = 1 << 31;
const BLOCK_SHIFT: usize = 4;
/// Pixels to skip in a block where nothing more is visible.
const BLOCK_STEP: f64 = 8.0;
const VISIT: u16 = 0x4000;
const MAX_VISITS: u16 = 2 * VISIT;
const PATH_BITS: u16 = VISIT - 1;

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
    block_columns: u32,
    layers: u32,
    /// Paths in each pixel.
    counts: *mut u8,
    /// The last path in each pixel, and how often it was there.
    owners: *mut u16,
    /// Pixels of each block that have room for more paths, and of all of them.
    open: *mut u16,
    open_pixels: u32,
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
}

impl Pixels {
    #[inline(always)]
    unsafe fn visit(&mut self, column: usize, line: usize) -> (u32, u32) {
        let pixel = line * self.columns as usize + column;
        let at = pixel as u32;
        if at == self.last {
            return (self.rank, at);
        }
        self.last = at;
        unsafe {
            let (count, owner) = (&mut *self.counts.add(pixel), &mut *self.owners.add(pixel));
            let path = self.path as u16;
            if *owner & PATH_BITS == path {
                // More visits of one path would be drawn on top of each other.
                if *owner >= MAX_VISITS {
                    self.rank = NO_WAY;
                } else {
                    *owner += VISIT;
                    self.rank = u32::from(*count) - 1;
                }
            } else if u32::from(*count) == self.layers {
                self.rank = NO_WAY;
            } else {
                self.rank = u32::from(*count);
                *owner = path + VISIT;
                *count += 1;
                if u32::from(*count) == self.layers {
                    *self.block(column, line) -= 1;
                    self.open_pixels -= 1;
                }
            }
        }
        (self.rank, at)
    }

    #[inline(always)]
    unsafe fn block(&self, column: usize, line: usize) -> *mut u16 {
        unsafe {
            self.open
                .add((line >> BLOCK_SHIFT) * self.block_columns as usize + (column >> BLOCK_SHIFT))
        }
    }

    /// How many paths are in front of a way where the fewest of them are, and that pixel.
    #[inline(always)]
    unsafe fn add(&mut self, [from_x, from_y]: [f64; 2], [way_x, way_y]: [f64; 2]) -> (u32, u32) {
        let (columns, lines) = (f64::from(self.columns), f64::from(self.lines));
        let steps = ceil(way_x.abs().max(way_y.abs()));
        let mut best = (NO_WAY, 0);
        let mut keep = |own: (u32, u32)| {
            if own.0 < best.0 {
                best = own;
            }
        };
        if steps <= (1 << BLOCK_SHIFT) as f64 {
            for step in 0..=steps as u32 {
                let share = if steps == 0.0 {
                    0.0
                } else {
                    f64::from(step) / steps
                };
                let (column, line) = (from_x + way_x * share, from_y + way_y * share);
                if column >= 0.0 && column < columns && line >= 0.0 && line < lines {
                    keep(unsafe { self.visit(column as usize, line as usize) });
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
        let last = floor(end * steps);
        let mut step = ceil(first * steps);
        while step <= last {
            let column = (from_x + way_x * step / steps).max(0.0).min(columns - 1.0) as usize;
            let line = (from_y + way_y * step / steps).max(0.0).min(lines - 1.0) as usize;
            if unsafe { *self.block(column, line) } == 0 {
                self.last = u32::MAX;
                step += BLOCK_STEP;
                continue;
            }
            keep(unsafe { self.visit(column, line) });
            step += 1.0;
        }
        best
    }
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
                pixels.path = own % u32::from(PATH_BITS) + 1;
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
                let (rank, pixel) = pixels.add(from, way);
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
