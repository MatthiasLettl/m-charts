//! Calculations with whole columns as 64-bit floats. A value that is not finite is missing.
use crate::paint::{Painted, round};
use crate::scan::write4;
use crate::values::*;
use crate::{BLOCK, Mask};
use core::arch::wasm32::*;

pub type Numbers = [f64; BLOCK];

pub const ABS: u32 = 0;
pub const CEIL: u32 = 1;
pub const FLOOR: u32 = 2;
pub const NEGATE: u32 = 3;
pub const ROUND: u32 = 4;
pub const SQRT: u32 = 5;
pub const ADD: u32 = 6;
pub const SUBTRACT: u32 = 7;
pub const MULTIPLY: u32 = 8;
pub const DIVIDE: u32 = 9;
pub const MAX: u32 = 10;
pub const MIN: u32 = 11;
// Everything else is the second number where the first one is missing.

/// Not a number for every value that is not finite.
#[inline(always)]
fn finite(value: v128) -> v128 {
    f64x2_add(f64x2_mul(value, f64x2_splat(0.0)), value)
}

#[inline(always)]
fn is_finite(value: v128) -> v128 {
    f64x2_lt(f64x2_abs(value), f64x2_splat(f64::INFINITY))
}

fn lanes(numbers: &Numbers) -> *const v128 {
    numbers.as_ptr().cast()
}

/// Every bit of a mask as one lane, for the two rows from `two * 2` on.
#[inline(always)]
fn is_marked(mask: &Mask, two: usize) -> v128 {
    let bits = u64::from(mask[two / 16] >> (two % 16 * 2));
    let lanes = u64x2(1, 2);
    i64x2_eq(v128_and(u64x2_splat(bits), lanes), lanes)
}

/// One operation with the numbers and, from `ADD` on, the ones of `other`. That has only two numbers when `is_same`.
pub fn step(code: u32, numbers: &mut Numbers, other: &[f64], is_same: bool, rows: usize) {
    let out = numbers.as_mut_ptr().cast::<v128>();
    let count = rows.div_ceil(2);
    macro_rules! one {
        ($apply:expr) => {
            for two in 0..count {
                unsafe { v128_store(out.add(two), $apply(finite(v128_load(out.add(two))))) }
            }
        };
    }
    let other = other.as_ptr().cast::<v128>();
    let stride = usize::from(!is_same);
    macro_rules! two {
        ($apply:expr) => {
            for two in 0..count {
                unsafe {
                    let value = $apply(v128_load(out.add(two)), v128_load(other.add(two * stride)));
                    v128_store(out.add(two), value);
                }
            }
        };
    }
    match code {
        ABS => one!(f64x2_abs),
        CEIL => one!(f64x2_ceil),
        FLOOR => one!(f64x2_floor),
        NEGATE => one!(f64x2_neg),
        ROUND => one!(round),
        SQRT => one!(f64x2_sqrt),
        ADD => two!(f64x2_add),
        SUBTRACT => two!(f64x2_sub),
        MULTIPLY => two!(f64x2_mul),
        DIVIDE => two!(|a, b| f64x2_div(a, finite(b))),
        MAX => two!(|a, b| f64x2_max(finite(a), finite(b))),
        MIN => two!(|a, b| f64x2_min(finite(a), finite(b))),
        _ => two!(|a, b| v128_bitselect(a, b, is_finite(a))),
    }
}

/// Puts the numbers of the marked rows in place of the first ones.
pub fn pick(numbers: &mut Numbers, other: &Numbers, mask: &Mask, rows: usize) {
    let (out, other) = (numbers.as_mut_ptr().cast::<v128>(), lanes(other));
    for two in 0..rows.div_ceil(2) {
        unsafe {
            let (value, other) = (v128_load(out.add(two)), v128_load(other.add(two)));
            v128_store(
                out.add(two),
                v128_bitselect(other, value, is_marked(mask, two)),
            );
        }
    }
}

/// Leaves only the marks of rows with a finite number.
pub fn keep_finite(numbers: &Numbers, mask: &mut Mask, rows: usize) {
    let numbers = lanes(numbers);
    for (at, word) in mask[..rows.div_ceil(32)].iter_mut().enumerate() {
        if *word != 0 {
            let two = |place: usize| unsafe { is_finite(v128_load(numbers.add(at * 16 + place))) };
            let half = |place: usize| {
                let four = |place: usize| join(two(place), two(place + 1));
                pack(
                    four(place),
                    four(place + 2),
                    four(place + 4),
                    four(place + 6),
                )
            };
            *word &= half(0) | half(8) << 16;
        }
    }
}

/// Leaves only the finite numbers of the marked rows.
pub fn keep(numbers: &mut Numbers, mask: &Mask, rows: usize) {
    let out = numbers.as_mut_ptr().cast::<v128>();
    for two in 0..rows.div_ceil(2) {
        unsafe {
            let value = finite(v128_load(out.add(two)));
            let missing = f64x2_splat(f64::NAN);
            v128_store(
                out.add(two),
                v128_bitselect(value, missing, is_marked(mask, two)),
            );
        }
    }
}

/// Marks the rows where the first number is less (1), equal (2) or greater (4) than the second one, or several of these.
pub fn compare(code: u32, first: &Numbers, second: &Numbers, rows: usize, out: &mut Mask) {
    let (first, second) = (lanes(first), lanes(second));
    let [less, equal, greater] =
        [1, 2, 4].map(|bit| i32x4_splat(if code & bit == 0 { 0 } else { -1 }));
    write4(rows, out, |four| {
        let half = |two: usize| unsafe {
            let (a, b) = (
                finite(v128_load(first.add(two))),
                finite(v128_load(second.add(two))),
            );
            let is_less = v128_and(f64x2_lt(a, b), less);
            let is_equal = v128_and(f64x2_eq(a, b), equal);
            v128_or(
                v128_or(is_less, is_equal),
                v128_and(f64x2_gt(a, b), greater),
            )
        };
        join(half(four * 2), half(four * 2 + 1))
    });
}

/// Writes the numbers as integers of one or two bytes. Returns how many of them stay the same.
pub fn to_codes(numbers: &Numbers, kind: u32, rows: usize, out: &mut Painted) -> u32 {
    let mut same = 0;
    macro_rules! fill {
        ($type:ty) => {{
            let out = out.as_mut_ptr().cast::<$type>();
            for (row, number) in numbers[..rows].iter().enumerate() {
                let code = *number as $type;
                same += u32::from(f64::from(code) == *number);
                unsafe { *out.add(row) = code };
            }
        }};
    }
    if kind == U8 {
        fill!(u8)
    } else {
        fill!(u16)
    }
    same
}
