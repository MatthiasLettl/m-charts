//! Lines between neighboring axes that pass near a point.
use crate::scan::narrow;
use crate::values::*;
use crate::{BLOCK, Mask};
use core::arch::wasm32::*;

/// Heights of the canvas as in `buffers.ts`. Both have to give the same places.
const MISSING: f64 = 0.04;
const BOTTOM: f64 = 0.08;
const TOP: f64 = 0.96;
const ABOVE: f64 = 0.99;
/// The same for shares of an axis: values that are not there, and those below or above the visible ones.
const MISSING_SHARE: f64 = -0.0625;
const BELOW_SHARE: f64 = -0.03125;
const ABOVE_SHARE: f64 = 1.0625;
/// The quick test is at most this many pixels off.
const MARGIN: f64 = 1e-3;

pub const AXES: usize = 3;

#[repr(C)]
#[derive(Clone, Copy)]
struct Axis {
    min: f64,
    max: f64,
    /// The column of the axis.
    slot: u32,
    kind: u32,
    /// One if all values outside of the axis lie on the two lines for them.
    is_zoomed: u32,
    unused: u32,
}

#[repr(C)]
pub struct Search {
    axes: [Axis; AXES],
    /// How far the point is right of the first and of the second axis, in pixels.
    x: [f64; AXES - 1],
    /// The height of the point as a share of the canvas.
    y: f64,
    /// Pixels between two axes, and of the canvas from its lower edge.
    width: f64,
    height: f64,
    radius: f64,
    axis_count: u32,
}

/// The nearest row, its pair of axes and the square of its distance.
pub struct Nearest {
    pub square: f64,
    pub row: u32,
    pub pair: u32,
}

impl Search {
    pub fn slots(&self) -> impl Iterator<Item = (usize, u32)> {
        let axes = self.axes[..self.axis_count as usize].iter();
        axes.map(|axis| axis.slot).enumerate()
    }
}

/// The height of a share of an axis, with a line for each kind of values outside of it.
fn height_of(share: f64) -> f64 {
    if share <= 0.0 {
        MISSING + ((share - MISSING_SHARE) / (0.0 - MISSING_SHARE)) * (BOTTOM - MISSING)
    } else if share <= 1.0 {
        BOTTOM + share * (TOP - BOTTOM)
    } else {
        TOP + ((share - 1.0) / (ABOVE_SHARE - 1.0)) * (ABOVE - TOP)
    }
}

impl Axis {
    /// The heights of two values, rounded like in `InspectionColumn`.
    #[inline(always)]
    fn places(&self, value: v128) -> v128 {
        let number = f64x2_splat;
        let span = self.max - self.min;
        let share = if span == 0.0 {
            number(0.5)
        } else {
            f64x2_div(f64x2_sub(value, number(self.min)), number(span))
        };
        let line = |start: f64, from: v128, size: f64| {
            f64x2_add(number(start), f64x2_mul(from, number(size)))
        };
        let (below, above) = if self.is_zoomed == 1 {
            (
                number(height_of(BELOW_SHARE)),
                number(height_of(ABOVE_SHARE)),
            )
        } else {
            let low = f64x2_sub(
                f64x2_max(share, number(MISSING_SHARE)),
                number(MISSING_SHARE),
            );
            let high = f64x2_sub(f64x2_min(share, number(ABOVE_SHARE)), number(1.0));
            (
                line(
                    MISSING,
                    f64x2_div(low, number(-MISSING_SHARE)),
                    BOTTOM - MISSING,
                ),
                line(TOP, f64x2_div(high, number(ABOVE_SHARE - 1.0)), ABOVE - TOP),
            )
        };
        let place = line(BOTTOM, share, TOP - BOTTOM);
        let place = v128_bitselect(below, place, f64x2_lt(share, number(0.0)));
        let place = v128_bitselect(above, place, f64x2_gt(share, number(1.0)));
        let is_there = f64x2_lt(f64x2_abs(f64x2_add(value, share)), number(f64::INFINITY));
        let place = v128_bitselect(place, number(height_of(MISSING_SHARE)), is_there);
        f64x2_promote_low_f32x4(f32x4_demote_f64x2_zero(place))
    }
}

/// The numbers of a quick test for one axis, the same in all lanes.
struct Quick {
    min: v128,
    max: v128,
    scale: v128,
    bottom: v128,
    missing: v128,
    below: v128,
    above: v128,
}

/// The quick test for one size of floats: `quick` prepares an axis, and `far` marks the rows of these lanes without a line near the point.
macro_rules! quick_test {
    ($quick:ident, $far:ident, $float:ty, $splat:ident, $sub:ident, $mul:ident, $add:ident, $abs:ident, $lt:ident, $gt:ident) => {
        fn $quick(axis: &Axis) -> Quick {
            let is_flat = axis.max <= axis.min;
            // Only the exact test knows the places of these values. No distance is larger than one that is no number.
            let outside = |share| {
                if axis.is_zoomed == 1 && !is_flat {
                    height_of(share)
                } else {
                    f64::NAN
                }
            };
            let scale = (TOP - BOTTOM) / (axis.max - axis.min);
            let scale = if is_flat || scale == f64::INFINITY {
                f64::NAN
            } else {
                scale
            };
            let (min, max) = <$float>::limits(axis.min, axis.max);
            Quick {
                min: $splat(min),
                max: $splat(max),
                scale: $splat(scale as $float),
                bottom: $splat(BOTTOM as $float),
                missing: $splat(height_of(MISSING_SHARE) as $float),
                below: $splat(outside(BELOW_SHARE) as $float),
                above: $splat(outside(ABOVE_SHARE) as $float),
            }
        }

        #[inline(always)]
        unsafe fn $far(
            axes: &[Quick],
            values: &[*const u8; AXES],
            at: usize,
            shares: &[[f64; 2]; AXES - 1],
            y: f64,
            reach: f64,
        ) -> v128 {
            let place = |axis: usize| {
                let quick = &axes[axis];
                let value = unsafe { v128_load(values[axis].cast::<v128>().add(at)) };
                let place = $add($mul($sub(value, quick.min), quick.scale), quick.bottom);
                let place = v128_bitselect(quick.below, place, $lt(value, quick.min));
                let place = v128_bitselect(quick.above, place, $gt(value, quick.max));
                let is_finite = $lt($abs(value), $splat(<$float>::INFINITY));
                v128_bitselect(place, quick.missing, is_finite)
            };
            let mut left = place(0);
            let mut far = u32x4_splat(u32::MAX);
            for (pair, share) in shares[..axes.len() - 1].iter().enumerate() {
                let right = place(pair + 1);
                let height = $add(
                    $mul(left, $splat(share[0] as $float)),
                    $mul(right, $splat(share[1] as $float)),
                );
                let above = $abs($sub(height, $splat(y as $float)));
                far = v128_and(far, $gt(above, $splat(reach as $float)));
                left = right;
            }
            far
        }
    };
}

trait Limits: Sized {
    /// Numbers of this type that have the same ones of it between them.
    fn limits(min: f64, max: f64) -> (Self, Self);
}

impl Limits for f32 {
    fn limits(min: f64, max: f64) -> (Self, Self) {
        narrow(min, max)
    }
}

impl Limits for f64 {
    fn limits(min: f64, max: f64) -> (Self, Self) {
        (min, max)
    }
}

quick_test!(
    quick4,
    far4,
    f32,
    f32x4_splat,
    f32x4_sub,
    f32x4_mul,
    f32x4_add,
    f32x4_abs,
    f32x4_lt,
    f32x4_gt
);
quick_test!(
    quick2,
    far2,
    f64,
    f64x2_splat,
    f64x2_sub,
    f64x2_mul,
    f64x2_add,
    f64x2_abs,
    f64x2_lt,
    f64x2_gt
);

/// Leaves only the marks of rows with a line within the radius, and returns the first one of the nearest rows.
pub unsafe fn keep(
    columns: [*const u8; AXES],
    search: &Search,
    rows: usize,
    mask: &mut Mask,
) -> Nearest {
    let axes = &search.axes[..search.axis_count as usize];
    let &Search {
        x,
        y,
        width,
        height,
        radius,
        ..
    } = search;
    // How far the places of 32-bit floats can be off, as a share of the canvas.
    let blur = |axis: &Axis| {
        let span = axis.max - axis.min;
        // 32 bits also have no room for such a large span, or for the scale of such a small one.
        let is_extreme =
            !(span as f32).is_finite() || ((TOP - BOTTOM) / span) as f32 == f32::INFINITY;
        match axis.kind {
            U32 | I32 | F64 => f64::INFINITY,
            _ if is_extreme => f64::INFINITY,
            _ => axis.min.abs().max(axis.max.abs()) / span * f64::from(f32::EPSILON) * 2.0,
        }
    };
    let blur = axes.iter().map(blur).fold(0.0, f64::max);
    let is_narrow = blur * height < 1.0;
    let quick = search.axes.map(|axis| {
        if is_narrow {
            quick4(&axis)
        } else {
            quick2(&axis)
        }
    });
    // A line with a rise of `h` is as far away as its height above the point times `w / sqrt(w * w + h * h)`.
    let square = f64x2_splat(width * width + height * height);
    let steepest = f64x2_extract_lane::<0>(f64x2_sqrt(square)) / width;
    let reach = (radius * steepest + MARGIN) / height + if is_narrow { blur * 2.0 } else { 0.0 };
    let shares = x.map(|x| [1.0 - x / width, x / width]);
    let mut room = [[0.0f64; 32]; AXES];
    let maybe = unsafe { &mut MAYBE };
    let mut count = 0;
    for (at, word) in mask[..rows.div_ceil(32)].iter_mut().enumerate() {
        if *word == 0 {
            continue;
        }
        let start = at * 32;
        let mut values = [core::ptr::null(); AXES];
        for (axis, room) in room[..axes.len()].iter_mut().enumerate() {
            values[axis] = read_word(columns[axis], axes[axis].kind, start, is_narrow, room);
        }
        let quick = &quick[..axes.len()];
        let far = if is_narrow {
            write_word(|at| unsafe { far4(quick, &values, at, &shares, y, reach) })
        } else {
            write_word(|at| unsafe {
                let far = |at: usize| far2(quick, &values, at, &shares, y, reach);
                join(far(at * 2), far(at * 2 + 1))
            })
        };
        let mut bits = *word & !far;
        *word = 0;
        while bits != 0 {
            maybe[count] = (start + bits.trailing_zeros() as usize) as u16;
            count += 1;
            bits &= bits - 1;
        }
    }

    // The exact test without a branch, as no processor could tell its way in advance.
    let mut nearest = Nearest {
        square: f64::INFINITY,
        row: 0,
        pair: 0,
    };
    let number = f64x2_splat;
    for two in maybe[..count].chunks(2) {
        let rows = [two[0], two[two.len() - 1]].map(usize::from);
        let place = |axis: usize| unsafe {
            let [first, second] = rows.map(|row| read(columns[axis], axes[axis].kind, row));
            axes[axis].places(f64x2(first, second))
        };
        let mut left = place(0);
        let mut found = 0;
        for (pair, &x) in x[..axes.len() - 1].iter().enumerate() {
            let right = place(pair + 1);
            let over = f64x2_mul(f64x2_sub(number(y), left), number(height));
            let rise = f64x2_mul(f64x2_sub(right, left), number(height));
            let along = f64x2_add(number(x * width), f64x2_mul(over, rise));
            let length = f64x2_add(number(width * width), f64x2_mul(rise, rise));
            let share = f64x2_max(
                number(0.0),
                f64x2_min(number(1.0), f64x2_div(along, length)),
            );
            let miss_x = f64x2_sub(number(x), f64x2_mul(share, number(width)));
            let miss_y = f64x2_sub(over, f64x2_mul(share, rise));
            let square = f64x2_add(f64x2_mul(miss_x, miss_x), f64x2_mul(miss_y, miss_y));
            found |= i64x2_bitmask(f64x2_le(square, number(radius * radius)));
            if v128_any_true(f64x2_le(square, number(nearest.square))) {
                let squares = [
                    f64x2_extract_lane::<0>(square),
                    f64x2_extract_lane::<1>(square),
                ];
                for (row, square) in rows.into_iter().zip(squares) {
                    let is_first = square == nearest.square && (row as u32) < nearest.row;
                    if (square < nearest.square || is_first) && square <= radius * radius {
                        nearest = Nearest {
                            square,
                            row: row as u32,
                            pair: pair as u32,
                        };
                    }
                }
            }
            left = right;
        }
        for (at, row) in rows.into_iter().enumerate() {
            mask[row / 32] |= u32::from(found >> at & 1) << (row % 32);
        }
    }
    nearest
}

/// Rows that only the exact test can decide.
static mut MAYBE: [u16; BLOCK] = [0; BLOCK];

/// Bytes of a value of each type.
const SIZES: [usize; 8] = [1, 1, 2, 2, 4, 4, 4, 8];

/// 32 rows from tests of four lanes.
#[inline(always)]
fn write_word(test: impl Fn(usize) -> v128) -> u32 {
    let half = |at: usize| pack(test(at), test(at + 1), test(at + 2), test(at + 3));
    half(0) | half(4) << 16
}

/// The 32 rows of a word as floats, which are only copied for another type. Also reads what follows the last row.
#[inline(always)]
fn read_word(
    values: *const u8,
    kind: u32,
    start: usize,
    is_narrow: bool,
    room: &mut [f64; 32],
) -> *const u8 {
    if kind == if is_narrow { F32 } else { F64 } {
        return unsafe { values.add(start * if is_narrow { 4 } else { 8 }) };
    }
    let from = unsafe { values.add(start * SIZES[kind as usize]) };
    if is_narrow {
        macro_rules! fill {
            ($type:ty) => {
                for row in 0..32 {
                    unsafe {
                        *room.as_mut_ptr().cast::<f32>().add(row) =
                            f32::from(*from.cast::<$type>().add(row))
                    }
                }
            };
        }
        match kind {
            U8 => fill!(u8),
            I8 => fill!(i8),
            U16 => fill!(u16),
            _ => fill!(i16),
        }
    } else {
        copy(from, kind, room);
    }
    room.as_ptr().cast()
}
