//! The smallest and largest value of the marked rows.
use crate::values::*;
use crate::{Mask, spread4};
use core::arch::wasm32::*;

#[inline(always)]
pub fn spread2(bits: u32) -> v128 {
    let lanes = u64x2(1, 2);
    i64x2_eq(v128_and(u64x2_splat(u64::from(bits)), lanes), lanes)
}

macro_rules! define {
    ($name:ident, $float:ty, $lanes:literal, $splat:ident, $abs:ident, $lt:ident, $min:ident, $max:ident, $sub:ident, $spread:ident, $count:ty) => {
        /// Infinite values cost some more steps, so the first try is without them.
        unsafe fn $name(
            values: *const v128,
            rows: usize,
            mask: &Mask,
            has_infinite: bool,
        ) -> (f64, f64, u32) {
            let highest = $splat(<$float>::INFINITY);
            let lowest = $splat(<$float>::NEG_INFINITY);
            // Each comparison waits for the last one of its group, so there are four of them.
            let start = (highest, lowest, u32x4_splat(0));
            let (mut a, mut b, mut c, mut d) = (start, start, start, start);
            for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
                if word == 0 {
                    continue;
                }
                let is_whole = word == u32::MAX && !has_infinite;
                for index in (0..32 / $lanes).step_by(4) {
                    let add = |group: &mut (v128, v128, v128), index: usize| {
                        let value = unsafe { v128_load(values.add(at * (32 / $lanes) + index)) };
                        let mut is_used = $lt($abs(value), highest);
                        // The number that is there already stays when the other one is none.
                        let (mut low, mut high) = (value, value);
                        if !is_whole {
                            is_used = v128_and(is_used, $spread(word >> (index * $lanes)));
                            low = v128_bitselect(value, highest, is_used);
                            high = v128_bitselect(value, lowest, is_used);
                        }
                        group.0 = $min(group.0, low);
                        group.1 = $max(group.1, high);
                        group.2 = $sub(group.2, is_used);
                    };
                    add(&mut a, index);
                    add(&mut b, index + 1);
                    add(&mut c, index + 2);
                    add(&mut d, index + 3);
                }
            }
            let (mut low, mut high, mut count) = (f64::INFINITY, f64::NEG_INFINITY, 0);
            for group in [a, b, c, d] {
                let least: [$float; $lanes] = unsafe { core::mem::transmute(group.0) };
                let most: [$float; $lanes] = unsafe { core::mem::transmute(group.1) };
                let finite: [$count; $lanes] = unsafe { core::mem::transmute(group.2) };
                for lane in 0..$lanes {
                    low = low.min(f64::from(least[lane]));
                    high = high.max(f64::from(most[lane]));
                    count += finite[lane] as u32;
                }
            }
            if low == f64::NEG_INFINITY || high == f64::INFINITY {
                return unsafe { $name(values, rows, mask, true) };
            }
            (low, high, count)
        }
    };
}

define!(
    measure4,
    f32,
    4,
    f32x4_splat,
    f32x4_abs,
    f32x4_lt,
    f32x4_pmin,
    f32x4_pmax,
    i32x4_sub,
    spread4,
    u32
);
define!(
    measure2,
    f64,
    2,
    f64x2_splat,
    f64x2_abs,
    f64x2_lt,
    f64x2_pmin,
    f64x2_pmax,
    i64x2_sub,
    spread2,
    u64
);

/// Turns 16 bits into 16 lanes.
#[inline(always)]
pub fn spread16(bits: u32) -> v128 {
    let lanes = u8x16(1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128);
    let bytes = u8x16_swizzle(
        u32x4_splat(bits),
        u8x16(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1),
    );
    i8x16_eq(v128_and(bytes, lanes), lanes)
}

/// Turns the lowest eight bits into eight lanes.
#[inline(always)]
pub fn spread8(bits: u32) -> v128 {
    let lanes = u16x8(1, 2, 4, 8, 16, 32, 64, 128);
    i16x8_eq(v128_and(u16x8_splat(bits as u16), lanes), lanes)
}

macro_rules! define_integers {
    ($name:ident, $int:ty, $lanes:literal, $splat:ident, $min:ident, $max:ident, $spread:ident) => {
        /// Integers are all finite, and compare in the width of their column.
        unsafe fn $name(values: *const v128, rows: usize, mask: &Mask) -> (f64, f64, u32) {
            let highest = $splat(<$int>::MAX);
            let lowest = $splat(<$int>::MIN);
            let mut low = [highest; 2];
            let mut high = [lowest; 2];
            let mut count = 0;
            for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
                if word == 0 {
                    continue;
                }
                count += word.count_ones();
                for index in 0..32 / $lanes {
                    let value = unsafe { v128_load(values.add(at * (32 / $lanes) + index)) };
                    let group = index % 2;
                    if word == u32::MAX {
                        low[group] = $min(low[group], value);
                        high[group] = $max(high[group], value);
                    } else {
                        let is_used = $spread(word >> (index * $lanes));
                        low[group] = $min(low[group], v128_bitselect(value, highest, is_used));
                        high[group] = $max(high[group], v128_bitselect(value, lowest, is_used));
                    }
                }
            }
            if count == 0 {
                return (f64::INFINITY, f64::NEG_INFINITY, 0);
            }
            let least: [$int; $lanes] = unsafe { core::mem::transmute($min(low[0], low[1])) };
            let most: [$int; $lanes] = unsafe { core::mem::transmute($max(high[0], high[1])) };
            let (mut min, mut max) = (<$int>::MAX, <$int>::MIN);
            for lane in 0..$lanes {
                min = min.min(least[lane]);
                max = max.max(most[lane]);
            }
            (f64::from(min), f64::from(max), count)
        }
    };
}

define_integers!(
    measure_u8,
    u8,
    16,
    u8x16_splat,
    u8x16_min,
    u8x16_max,
    spread16
);
define_integers!(
    measure_i8,
    i8,
    16,
    i8x16_splat,
    i8x16_min,
    i8x16_max,
    spread16
);
define_integers!(
    measure_u16,
    u16,
    8,
    u16x8_splat,
    u16x8_min,
    u16x8_max,
    spread8
);
define_integers!(
    measure_i16,
    i16,
    8,
    i16x8_splat,
    i16x8_min,
    i16x8_max,
    spread8
);
define_integers!(
    measure_u32,
    u32,
    4,
    u32x4_splat,
    u32x4_min,
    u32x4_max,
    spread4
);
define_integers!(
    measure_i32,
    i32,
    4,
    i32x4_splat,
    i32x4_min,
    i32x4_max,
    spread4
);

/// The smallest and largest finite value, and how many values are finite.
pub unsafe fn measure(values: *const u8, kind: u32, rows: usize, mask: &Mask) -> (f64, f64, u32) {
    let at = values.cast();
    unsafe {
        match kind {
            U8 => measure_u8(at, rows, mask),
            I8 => measure_i8(at, rows, mask),
            U16 => measure_u16(at, rows, mask),
            I16 => measure_i16(at, rows, mask),
            U32 => measure_u32(at, rows, mask),
            I32 => measure_i32(at, rows, mask),
            F32 => measure4(at, rows, mask, false),
            _ => measure2(widen(values, kind, rows, 0).cast(), rows, mask, false),
        }
    }
}
