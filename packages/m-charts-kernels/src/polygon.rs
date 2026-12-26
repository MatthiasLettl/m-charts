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

/// Clears the marked rows that are outside.
pub unsafe fn keep(x: *const u8, y: *const u8, polygon: &Polygon, rows: usize, out: &mut Mask) {
    let last = u32x4_splat((1 << polygon.shift) - 1);
    let index = |column: v128, line: v128| {
        let line = u32x4_shl(u32x4_min(line, last), polygon.shift);
        v128_or(line, u32x4_min(column, last))
    };
    unsafe {
        if polygon.is_precise == 0 && polygon.kind_x == F32 && polygon.kind_y == F32 {
            let (x, y) = (x.cast::<f32>(), y.cast::<f32>());
            let place = |values: *const f32, four: usize, min: f64, scale: f64| {
                let value = v128_load(values.cast::<v128>().add(four));
                let from_min = f32x4_sub(value, f32x4_splat(min as f32));
                u32x4_trunc_sat_f32x4(f32x4_mul(from_min, f32x4_splat(scale as f32)))
            };
            let find = |four: usize| {
                index(
                    place(x, four, polygon.min_x, polygon.scale_x),
                    place(y, four, polygon.min_y, polygon.scale_y),
                )
            };
            let point = |row: usize| (f64::from(*x.add(row)), f64::from(*y.add(row)));
            return keep_cells(polygon, rows, out, find, point);
        }
        let x = widen(x, polygon.kind_x, rows, 0);
        let y = widen(y, polygon.kind_y, rows, 1);
        let place = |values: *const f64, four: usize, min: f64, scale: f64| {
            let half = |two: usize| {
                let value = v128_load(values.cast::<v128>().add(two));
                let from_min = f64x2_sub(value, f64x2_splat(min));
                u32x4_trunc_sat_f64x2_zero(f64x2_mul(from_min, f64x2_splat(scale)))
            };
            i64x2_shuffle::<0, 2>(half(four * 2), half(four * 2 + 1))
        };
        let find = |four: usize| {
            index(
                place(x, four, polygon.min_x, polygon.scale_x),
                place(y, four, polygon.min_y, polygon.scale_y),
            )
        };
        let point = |row: usize| (*x.add(row), *y.add(row));
        keep_cells(polygon, rows, out, find, point);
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
        let mut inside = 0;
        let mut edge = 0;
        for four in 0..8 {
            let cells = find(at * 8 + four);
            let look = |cell: u32| u32::from(unsafe { *polygon.cells.add(cell as usize) });
            let found = look(u32x4_extract_lane::<0>(cells))
                | look(u32x4_extract_lane::<1>(cells)) << 4
                | look(u32x4_extract_lane::<2>(cells)) << 8
                | look(u32x4_extract_lane::<3>(cells)) << 12;
            // Gathers the lowest bit of each group of four.
            let gather = |bits: u32| (bits & 0x1111).wrapping_mul(0x1248) >> 12 & 15;
            inside |= gather(found) << (four * 4);
            edge |= gather(found >> 1) << (four * 4);
        }
        let mut rest = edge & *word;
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
