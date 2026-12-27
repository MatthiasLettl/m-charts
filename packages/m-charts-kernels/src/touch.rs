//! Ways of a path that touch an outline. A grid over the outline decides nearly all of them.
use crate::BLOCK;
use core::arch::wasm32::*;

const ROOM: usize = BLOCK + 8;
const WORDS: usize = BLOCK / 32 + 4;
const SHIFT: u32 = 9;
const SIZE: usize = 1 << SHIFT;
/// Cells next to a side, and cells inside. The others have the number of cells to the next one next to a side.
const EDGE: u8 = 0;
const INSIDE: u8 = 255;
const FARTHEST: u8 = 254;
/// Every cell up to a whole one away from a side is next to it. So a way can take this step more than the cells that it
/// knows, and still not go past a side unseen.
const REACH: f64 = 0.9;
/// 32-bit floats tell places up to so many cells away apart by less than `ERROR` cells.
const NARROW_CELLS: f64 = 131_072.0;
const ERROR: f32 = 0.25;
const WORLD: f64 = 4_294_967_296.0;

/// Rows of paths, and one bit for each of them. `m-map/core/touchedWays.ts` has the same layout.
#[repr(C)]
pub struct Touch {
    /// Where the origin is in the grid, about in its middle.
    center: [f64; 2],
    /// Cells per step.
    scale: [f64; 2],
    origin: [u32; 2],
    /// So many copies of the world on each side can touch the outline.
    copies: u32,
    unused: u32,
    x: [u32; ROOM],
    y: [u32; ROOM],
    /// Rows to test.
    points: [u32; WORDS],
    /// The ones with a way to the next row.
    ways: [u32; WORDS],
    /// Rows that touch the outline.
    found: [u32; WORDS],
    /// Rows next to a side that need an exact test.
    open: [u32; WORDS],
    cells: [u8; SIZE * SIZE],
}

/// Cells outside get the number of cells to the next one that is not. They start with the largest one.
pub fn measure(touch: &mut Touch) {
    // First from the start and then from the end.
    for _ in 0..2 {
        let mut above = [FARTHEST; SIZE + 2];
        for line in touch.cells.as_chunks_mut::<SIZE>().0 {
            let mut last = FARTHEST;
            for (cell, near) in line.iter_mut().zip(above.array_windows::<3>()) {
                if *cell != INSIDE {
                    *cell = near
                        .iter()
                        .fold(last, |least, &other| least.min(other))
                        .saturating_add(1)
                        .min(*cell);
                    last = *cell;
                }
            }
            above[1..=SIZE].copy_from_slice(line);
        }
        touch.cells.reverse();
    }
}

/// Finds the rows that touch the outline, with their way to the next row. For `count` rows and one that follows.
pub fn touch(touch: &mut Touch, count: usize) {
    for word in 0..count.div_ceil(32) {
        let (points, ways) = (touch.points[word], touch.ways[word]);
        let (mut found, mut open) = (0, 0);
        for group in 0..8 {
            if points >> (group * 4) & 15 != 0 {
                let (inside, unknown) = touch.look(word * 32 + group * 4, ways >> (group * 4) & 15);
                found |= inside << (group * 4);
                open |= unknown << (group * 4);
            }
        }
        found &= points;
        let mut rest = open & points;
        while rest != 0 {
            let bit = rest.isolate_lowest_one();
            rest ^= bit;
            let row = word * 32 + bit.trailing_zeros() as usize;
            let (is_inside, is_open) = touch.walk(row, row + usize::from(ways & bit != 0));
            found |= bit * u32::from(is_inside);
            open &= !(bit * u32::from(!is_open));
        }
        touch.found[word] = found;
        touch.open[word] = open & points;
    }
}

impl Touch {
    /// Looks at five places on the ways of four rows. Returns the rows that are inside at one of them, and the ones that
    /// this does not tell.
    #[inline(always)]
    fn look(&self, at: usize, ways: u32) -> (u32, u32) {
        let ways = crate::spread4(ways);
        let axis = |values: &[u32; ROOM], axis: usize| {
            let (now, next) = unsafe {
                let values = values.as_ptr().add(at);
                (v128_load(values.cast()), v128_load(values.add(1).cast()))
            };
            let scale = f32x4_splat(self.scale[axis] as f32);
            let way = v128_and(i32x4_sub(next, now), ways);
            let origin = u32x4_splat(self.origin[axis]);
            let from = i32x4_sub(now, origin);
            // Half a world or more away, which is not possible for X.
            let is_wrong = v128_or(
                v128_xor(u32x4_lt(now, origin), i32x4_shr(from, 31)),
                v128_and(v128_xor(u32x4_lt(next, now), i32x4_shr(way, 31)), ways),
            );
            let cells = |steps: v128| f32x4_mul(f32x4_convert_i32x4(steps), scale);
            (cells(from), cells(way), is_wrong)
        };
        let (from_x, way_x, _) = axis(&self.x, 0);
        let (from_y, way_y, is_wrong) = axis(&self.y, 1);
        // What another copy of the world could touch is not known either.
        let room = (WORLD * self.scale[0] - SIZE as f64).min(NARROW_CELLS) as f32;
        let is_near = |from: v128, way: v128, room: f32| {
            let far = f32x4_pmax(f32x4_abs(from), f32x4_abs(f32x4_add(from, way)));
            f32x4_lt(far, f32x4_splat(room))
        };
        let is_known = v128_andnot(
            v128_and(
                is_near(from_x, way_x, room),
                is_near(from_y, way_y, NARROW_CELLS as f32),
            ),
            is_wrong,
        );
        let from_x = f32x4_add(from_x, f32x4_splat(self.center[0] as f32));
        let from_y = f32x4_add(from_y, f32x4_splat(self.center[1] as f32));

        // Only the part in the grid. A way along its border divides zero by zero, which `pmin` and `pmax` ignore.
        let one = f32x4_splat(1.0);
        let (mut first, mut end) = (f32x4_splat(0.0), one);
        let mut step = f32x4_splat(f32::INFINITY);
        for (from, way) in [(from_x, way_x), (from_y, way_y)] {
            let inverse = f32x4_div(one, way);
            let left = f32x4_mul(f32x4_neg(from), inverse);
            let right = f32x4_mul(f32x4_sub(f32x4_splat(SIZE as f32), from), inverse);
            first = f32x4_pmax(first, f32x4_pmin(left, right));
            end = f32x4_pmin(end, f32x4_pmax(left, right));
            step = f32x4_pmin(step, f32x4_abs(inverse));
        }
        let length = f32x4_sub(end, first);
        let last = i32x4_splat(SIZE as i32 - 1);
        let cell = |share: f32| {
            let at = f32x4_add(first, f32x4_mul(length, f32x4_splat(share)));
            let place = |from: v128, way: v128| {
                let place = i32x4_trunc_sat_f32x4(f32x4_add(from, f32x4_mul(way, at)));
                i32x4_max(i32x4_min(place, last), i32x4_splat(0))
            };
            v128_or(i32x4_shl(place(from_y, way_y), SHIFT), place(from_x, way_x))
        };
        // One byte of each row.
        macro_rules! load {
            ($out:expr, $share:literal, $a:literal, $b:literal, $c:literal, $d:literal) => {{
                let cells = cell($share);
                let (low, high) = (
                    u64x2_extract_lane::<0>(cells),
                    u64x2_extract_lane::<1>(cells),
                );
                unsafe {
                    let cell = |index: u64| self.cells.as_ptr().add(index as u32 as usize);
                    let out = v128_load8_lane::<$a>($out, cell(low));
                    let out = v128_load8_lane::<$b>(out, cell(low >> 32));
                    let out = v128_load8_lane::<$c>(out, cell(high));
                    v128_load8_lane::<$d>(out, cell(high >> 32))
                }
            }};
        }
        let zero = i32x4_splat(0);
        // The middle is inside of most outlines, or so far away from them that the whole way is outside.
        let middle = load!(zero, 0.5, 0, 4, 8, 12);
        let looks = load!(middle, 0.25, 1, 5, 9, 13);
        let looks = load!(looks, 0.75, 2, 6, 10, 14);
        let has_part = f32x4_ge(length, f32x4_splat(0.0));
        let inside = v128_and(
            i32x4_ne(u8x16_eq(looks, u8x16_splat(INSIDE)), zero),
            has_part,
        );
        let free = f32x4_mul(
            f32x4_sub(f32x4_convert_i32x4(middle), f32x4_splat(ERROR)),
            step,
        );
        let is_far = f32x4_gt(free, f32x4_mul(length, f32x4_splat(0.5)));
        let is_outside = v128_andnot(v128_or(v128_not(has_part), is_far), inside);
        let bits = |lanes: v128| u32::from(i32x4_bitmask(lanes));
        (
            bits(v128_and(inside, is_known)),
            15 ^ bits(v128_and(v128_or(inside, is_outside), is_known)),
        )
    }

    /// Whether the way between two rows comes through a cell inside, and whether it only comes through one next to a side.
    fn walk(&self, row: usize, next: usize) -> (bool, bool) {
        let scale = f64x2(self.scale[0], self.scale[1]);
        let steps = f64x2(
            f64::from(self.x[row].wrapping_sub(self.origin[0]) as i32),
            f64::from(self.y[row]) - f64::from(self.origin[1]),
        );
        // The shorter way around the world.
        let way = f64x2(
            f64::from(self.x[next].wrapping_sub(self.x[row]) as i32),
            f64::from(self.y[next]) - f64::from(self.y[row]),
        );
        let from = f64x2_add(
            f64x2_mul(steps, scale),
            f64x2(self.center[0], self.center[1]),
        );
        let way = f64x2_mul(way, scale);
        let mut is_open = false;
        for copy in -(self.copies as i32)..=self.copies as i32 {
            let shift = f64::from(copy) * WORLD * self.scale[0];
            let (is_inside, is_near) = self.walk_copy(f64x2_add(from, f64x2(shift, 0.0)), way);
            if is_inside {
                return (true, false);
            }
            is_open |= is_near;
        }
        (false, is_open)
    }

    fn walk_copy(&self, from: v128, way: v128) -> (bool, bool) {
        let inverse = f64x2_div(f64x2_splat(1.0), way);
        let left = f64x2_mul(f64x2_neg(from), inverse);
        let right = f64x2_mul(f64x2_sub(f64x2_splat(SIZE as f64), from), inverse);
        let (low, high) = (f64x2_pmin(left, right), f64x2_pmax(left, right));
        let mut at = f64x2_extract_lane::<0>(low)
            .max(f64x2_extract_lane::<1>(low))
            .max(0.0);
        let end = f64x2_extract_lane::<0>(high)
            .min(f64x2_extract_lane::<1>(high))
            .min(1.0);
        let inverse = f64x2_abs(inverse);
        let step = f64x2_extract_lane::<0>(inverse).min(f64x2_extract_lane::<1>(inverse));
        let mut is_open = false;
        while at <= end {
            let cell = i32x4_trunc_sat_f64x2_zero(f64x2_add(from, f64x2_mul(way, f64x2_splat(at))));
            let index = |cell: i32| cell.clamp(0, SIZE as i32 - 1) as usize;
            let (column, line) = (i32x4_extract_lane::<0>(cell), i32x4_extract_lane::<1>(cell));
            let cell = self.cells[index(line) * SIZE + index(column)];
            if cell == INSIDE {
                return (true, false);
            }
            is_open |= cell == EDGE;
            if at == end {
                break;
            }
            at = (at + (f64::from(cell) + REACH) * step).min(end);
        }
        (false, is_open)
    }
}
