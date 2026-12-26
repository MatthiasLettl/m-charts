//! The smallest and largest value of the marked rows.
use crate::values::*;
use crate::{Mask, spread4};
use core::arch::wasm32::*;

#[inline(always)]
fn spread2(bits: u32) -> v128 {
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

#[inline(always)]
fn spread8(bits: u32) -> v128 {
    let lanes = u16x8(1, 2, 4, 8, 16, 32, 64, 128);
    i16x8_eq(v128_and(u16x8_splat(bits as u16), lanes), lanes)
}

#[inline(always)]
fn spread16(bits: u32) -> v128 {
    let bits = u16x8_splat(bits as u16);
    let bits = i8x16_shuffle::<0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1>(bits, bits);
    let lanes = u64x2_splat(0x8040_2010_0804_0201);
    i8x16_eq(v128_and(bits, lanes), lanes)
}

macro_rules! define_whole {
    ($name:ident, $type:ty, $lanes:literal, $splat:ident, $min:ident, $max:ident, $spread:ident) => {
        /// Whole numbers keep their type, so that as many of them as possible fit into one step.
        unsafe fn $name(values: *const v128, rows: usize, mask: &Mask) -> (f64, f64, u32) {
            let (highest, lowest) = ($splat(<$type>::MAX), $splat(<$type>::MIN));
            let (mut a, mut b) = ((highest, lowest), (highest, lowest));
            let mut count = 0;
            for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
                if word == 0 {
                    continue;
                }
                count += word.count_ones();
                for index in (0..32 / $lanes).step_by(2) {
                    let add = |group: &mut (v128, v128), index: usize| {
                        let value = unsafe { v128_load(values.add(at * (32 / $lanes) + index)) };
                        let (mut low, mut high) = (value, value);
                        if word != u32::MAX {
                            let is_used = $spread(word >> (index * $lanes));
                            low = v128_bitselect(value, highest, is_used);
                            high = v128_bitselect(value, lowest, is_used);
                        }
                        *group = ($min(group.0, low), $max(group.1, high));
                    };
                    add(&mut a, index);
                    add(&mut b, index + 1);
                }
            }
            if count == 0 {
                return (f64::INFINITY, f64::NEG_INFINITY, 0);
            }
            let least: [$type; $lanes] = unsafe { core::mem::transmute($min(a.0, b.0)) };
            let most: [$type; $lanes] = unsafe { core::mem::transmute($max(a.1, b.1)) };
            let low = least
                .iter()
                .fold(<$type>::MAX, |low, value| low.min(*value));
            let high = most
                .iter()
                .fold(<$type>::MIN, |high, value| high.max(*value));
            (f64::from(low), f64::from(high), count)
        }
    };
}

define_whole!(
    measure_u8,
    u8,
    16,
    u8x16_splat,
    u8x16_min,
    u8x16_max,
    spread16
);
define_whole!(
    measure_i8,
    i8,
    16,
    i8x16_splat,
    i8x16_min,
    i8x16_max,
    spread16
);
define_whole!(
    measure_u16,
    u16,
    8,
    u16x8_splat,
    u16x8_min,
    u16x8_max,
    spread8
);
define_whole!(
    measure_i16,
    i16,
    8,
    i16x8_splat,
    i16x8_min,
    i16x8_max,
    spread8
);
define_whole!(
    measure_u32,
    u32,
    4,
    u32x4_splat,
    u32x4_min,
    u32x4_max,
    spread4
);
define_whole!(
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
    let values = values.cast::<v128>();
    unsafe {
        match kind {
            U8 => measure_u8(values, rows, mask),
            I8 => measure_i8(values, rows, mask),
            U16 => measure_u16(values, rows, mask),
            I16 => measure_i16(values, rows, mask),
            U32 => measure_u32(values, rows, mask),
            I32 => measure_i32(values, rows, mask),
            F32 => measure4(values, rows, mask, false),
            _ => measure2(values, rows, mask, false),
        }
    }
}
