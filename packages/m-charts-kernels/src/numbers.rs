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
pub const LOG: u32 = 6;
pub const LOG10: u32 = 7;
pub const EXP: u32 = 8;
pub const ADD: u32 = 9;
pub const SUBTRACT: u32 = 10;
pub const MULTIPLY: u32 = 11;
pub const DIVIDE: u32 = 12;
pub const MAX: u32 = 13;
pub const MIN: u32 = 14;
pub const POWER: u32 = 15;
pub const MODULO: u32 = 16;
// Everything else is the second number where the first one is missing.

#[link(wasm_import_module = "host")]
unsafe extern "C" {
    // The functions of the browser, so that a kernel has the same results as its scripts.
    safe fn log(value: f64) -> f64;
    safe fn log10(value: f64) -> f64;
    safe fn exp(value: f64) -> f64;
    safe fn pow(base: f64, exponent: f64) -> f64;
}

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
    // One row at a time, with both values finite.
    macro_rules! each {
        ($apply:expr) => {
            for (row, number) in numbers[..rows].iter_mut().enumerate() {
                let second = if is_same { other[0] } else { other[row] };
                *number = if number.is_finite() && second.is_finite() {
                    $apply(*number, second)
                } else {
                    f64::NAN
                };
            }
        };
    }
    match code {
        LOG => return each!(|value, _| log(value)),
        LOG10 => return each!(|value, _| log10(value)),
        EXP => return each!(|value, _| exp(value)),
        POWER => return each!(pow),
        MODULO => return each!(|a: f64, b: f64| a % b),
        _ => {}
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

/// Takes each number as a place in a table. All that is no place of it gets no value.
pub fn look_up(numbers: &mut Numbers, table: &[f64], rows: usize) {
    for number in numbers[..rows].iter_mut() {
        let place = *number as u32;
        *number = match table.get(place as usize) {
            Some(value) if f64::from(place) == *number => *value,
            _ => f64::NAN,
        };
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

/// Nanoseconds since 1970 from whole numbers that count from `origin`.
pub fn to_epochs(numbers: &mut Numbers, origin: i64, rows: usize) {
    for number in numbers[..rows].iter_mut() {
        *number = if number.is_finite() {
            // Rounds once, as a conversion of the exact time does.
            match origin.checked_add(*number as i64) {
                Some(epoch) if number.abs() < 9e18 => epoch as f64,
                _ => (i128::from(origin) + *number as i128) as f64,
            }
        } else {
            f64::NAN
        };
    }
}

/// The time from one number to another one plus `shift`. Either of them can have the bits of a 64-bit integer.
pub fn elapse(to: &mut Numbers, from: &Numbers, is_whole: [bool; 2], shift: i64, rows: usize) {
    let read = |value: f64, is_whole: bool| {
        if is_whole {
            i128::from(value.to_bits() as i64)
        } else {
            value as i128
        }
    };
    for (to, from) in to[..rows].iter_mut().zip(from) {
        *to = match is_whole {
            [true, true] if shift == 0 => {
                let (a, b) = (to.to_bits() as i64, from.to_bits() as i64);
                match a.checked_sub(b) {
                    Some(time) => time as f64,
                    None => (i128::from(a) - i128::from(b)) as f64,
                }
            }
            // No time is minus zero.
            [false, false] if shift == 0 => *to - finite_number(*from) + 0.0,
            _ if !is_whole[0] && !to.is_finite() || !is_whole[1] && !from.is_finite() => f64::NAN,
            _ => (read(*to, is_whole[0]) - read(*from, is_whole[1]) + i128::from(shift)) as f64,
        };
    }
}

fn finite_number(value: f64) -> f64 {
    if value.is_finite() { value } else { f64::NAN }
}
