//! Rows inside a polygon. A grid decides nearly all of them with one lookup,
//! and only the rows in a cell with a side need the exact test.
use crate::Mask;
use crate::values::*;
use core::arch::wasm32::*;

/// The same tolerance as in `polygonGrid.ts`. Both have to give the same rows.
const SEGMENT_EPSILON: f64 = 1e-9;
const OUTLINE_LINES: f64 = 256.0;

#[repr(C)]
pub struct Polygon {
    min_x: f64,
    min_y: f64,
    /// Cells per unit.
    scale_x: f64,
    scale_y: f64,
    line_min_y: f64,
    line_height: f64,
    /// One for a cell inside, two for a cell with a side.
    cells: *const u8,
    /// The grid has two to this power cells in each direction.
    shift: u32,
    /// Where the sides of each line start, and where the last ones end.
    lines: *const u32,
    sides: *const Side,
    kind_x: u32,
    kind_y: u32,
    /// One for coordinates that 32-bit floats do not tell apart well enough.
    is_precise: u32,
    starts_at_last: u32,
}

#[repr(C)]
struct Side {
    x: f64,
    y: f64,
    last_x: f64,
    last_y: f64,
}

/// Clears the marked rows that are outside. They have to be next to the grid at most, whose first and last cells are outside.
pub unsafe fn keep(x: *const u8, y: *const u8, polygon: &Polygon, rows: usize, out: &mut Mask) {
    let last = u32x4_splat((1 << polygon.shift) - 1);
    let index = |column: v128, line: v128| {
        v128_or(
            u32x4_shl(v128_and(line, last), polygon.shift),
            v128_and(column, last),
        )
    };
    let point =
        |row: usize| unsafe { (read(x, polygon.kind_x, row), read(y, polygon.kind_y, row)) };
    unsafe {
        if polygon.is_precise == 0 {
            let place = |values: *const u8, kind: u32, room: usize, min: f64, scale: f64| {
                let values = narrow(values, kind, rows, room).cast::<v128>();
                // The sum has the rounded number in its lowest bits.
                let min = f32x4_splat((min + 0.5 / scale) as f32);
                let scale = f32x4_splat(scale as f32);
                move |four: usize| {
                    let value = f32x4_sub(v128_load(values.add(four)), min);
                    f32x4_add(f32x4_mul(value, scale), f32x4_splat(8_388_608.0))
                }
            };
            let column = place(x, polygon.kind_x, 0, polygon.min_x, polygon.scale_x);
            let line = place(y, polygon.kind_y, 1, polygon.min_y, polygon.scale_y);
            keep_cells(
                polygon,
                rows,
                out,
                |four| index(column(four), line(four)),
                point,
            );
        } else {
            let place = |values: *const u8, kind: u32, room: usize, min: f64, scale: f64| {
                let values = widen(values, kind, rows, room).cast::<v128>();
                let min = f64x2_splat(min + 0.5 / scale);
                let scale = f64x2_splat(scale);
                move |four: usize| {
                    let half = |two: usize| {
                        let value = f64x2_sub(v128_load(values.add(two)), min);
                        f64x2_add(
                            f64x2_mul(value, scale),
                            f64x2_splat(4_503_599_627_370_496.0),
                        )
                    };
                    i32x4_shuffle::<0, 2, 4, 6>(half(four * 2), half(four * 2 + 1))
                }
            };
            let column = place(x, polygon.kind_x, 0, polygon.min_x, polygon.scale_x);
            let line = place(y, polygon.kind_y, 1, polygon.min_y, polygon.scale_y);
            keep_cells(
                polygon,
                rows,
                out,
                |four| index(column(four), line(four)),
                point,
            );
        }
    }
}

/// `find` gives the cells of four rows, and `point` the place of one row.
#[inline(always)]
unsafe fn keep_cells(
    polygon: &Polygon,
    rows: usize,
    out: &mut Mask,
    find: impl Fn(usize) -> v128,
    point: impl Fn(usize) -> (f64, f64),
) {
    for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
        if *word == 0 {
            continue;
        }
        let half = |first: usize| {
            let mut found = u8x16_splat(0);
            macro_rules! look {
                ($four:literal, $a:literal, $b:literal, $c:literal, $d:literal) => {
                    let cells = find(first + $four);
                    let (low, high) = (
                        u64x2_extract_lane::<0>(cells),
                        u64x2_extract_lane::<1>(cells),
                    );
                    unsafe {
                        let cell = |index: u64| polygon.cells.add(index as u32 as usize);
                        found = v128_load8_lane::<$a>(found, cell(low));
                        found = v128_load8_lane::<$b>(found, cell(low >> 32));
                        found = v128_load8_lane::<$c>(found, cell(high));
                        found = v128_load8_lane::<$d>(found, cell(high >> 32));
                    }
                };
            }
            look!(0, 0, 1, 2, 3);
            look!(1, 4, 5, 6, 7);
            look!(2, 8, 9, 10, 11);
            look!(3, 12, 13, 14, 15);
            (
                u32::from(i8x16_bitmask(i8x16_shl(found, 7))),
                u32::from(i8x16_bitmask(i8x16_shl(found, 6))),
            )
        };
        let (low, high) = (half(at * 8), half(at * 8 + 4));
        let mut inside = low.0 | high.0 << 16;
        let mut rest = (low.1 | high.1 << 16) & *word;
        while rest != 0 {
            let row = at * 32 + rest.trailing_zeros() as usize;
            let (x, y) = point(row);
            let is_inside = unsafe { polygon.has(x, y) };
            inside |= u32::from(is_inside) << (row % 32);
            rest &= rest - 1;
        }
        *word &= inside;
    }
}

impl Polygon {
    /// The exact test, step by step the same as `createOutlineTest`.
    unsafe fn has(&self, x: f64, y: f64) -> bool {
        let line = (y - self.line_min_y) / self.line_height;
        if !(0.0..OUTLINE_LINES).contains(&line) {
            return false;
        }
        let near = unsafe {
            let first = *self.lines.add(line as usize) as usize;
            let end = *self.lines.add(line as usize + 1) as usize;
            core::slice::from_raw_parts(self.sides.add(first), end - first)
        };
        let mut is_inside = false;
        for side in near {
            let &Side {
                x: current_x,
                y: current_y,
                last_x,
                last_y,
            } = side;
            let cross = if self.starts_at_last == 1 {
                (y - last_y) * (current_x - last_x) - (x - last_x) * (current_y - last_y)
            } else {
                (y - current_y) * (last_x - current_x) - (x - current_x) * (last_y - current_y)
            };
            if cross.abs() <= SEGMENT_EPSILON
                && x >= current_x.min(last_x) - SEGMENT_EPSILON
                && x <= current_x.max(last_x) + SEGMENT_EPSILON
                && y >= current_y.min(last_y) - SEGMENT_EPSILON
                && y <= current_y.max(last_y) + SEGMENT_EPSILON
            {
                return true;
            }
            let is_crossing = (current_y > y) != (last_y > y);
            let is_left =
                x < ((last_x - current_x) * (y - current_y)) / (last_y - current_y) + current_x;
            is_inside ^= is_crossing & is_left;
        }
        is_inside
    }
}
