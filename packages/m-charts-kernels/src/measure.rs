//! The smallest and largest value of the marked rows.
use crate::Mask;
use crate::values::*;
use core::arch::wasm32::*;

/// Turns four bits into four lanes.
#[inline(always)]
fn spread4(bits: u32) -> v128 {
    let lanes = u32x4(1, 2, 4, 8);
    i32x4_eq(v128_and(u32x4_splat(bits), lanes), lanes)
}

#[inline(always)]
fn spread2(bits: u32) -> v128 {
    let lanes = u64x2(1, 2);
    i64x2_eq(v128_and(u64x2_splat(u64::from(bits)), lanes), lanes)
}

/// The smallest and largest finite value, and how many values are finite.
pub unsafe fn measure(values: *const u8, kind: u32, rows: usize, mask: &Mask) -> (f64, f64, u32) {
    if kind == F32 {
        let infinity = f32x4_splat(f32::INFINITY);
        let mut min = infinity;
        let mut max = f32x4_neg(infinity);
        let mut finite = i32x4_splat(0);
        for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
            if word == 0 {
                continue;
            }
            for four in 0..8 {
                let value = unsafe { v128_load(values.cast::<v128>().add(at * 8 + four)) };
                let is_finite = f32x4_lt(f32x4_abs(value), infinity);
                let is_used = v128_and(is_finite, spread4(word >> (four * 4)));
                min = f32x4_pmin(min, v128_bitselect(value, infinity, is_used));
                max = f32x4_pmax(max, v128_bitselect(value, f32x4_neg(infinity), is_used));
                finite = i32x4_sub(finite, is_used);
            }
        }
        let low = f32x4_pmin(min, i32x4_shuffle::<2, 3, 0, 1>(min, min));
        let high = f32x4_pmax(max, i32x4_shuffle::<2, 3, 0, 1>(max, max));
        let pairs = i32x4_add(finite, i32x4_shuffle::<2, 3, 0, 1>(finite, finite));
        return (
            f64::from(f32x4_extract_lane::<0>(low).min(f32x4_extract_lane::<1>(low))),
            f64::from(f32x4_extract_lane::<0>(high).max(f32x4_extract_lane::<1>(high))),
            u32x4_extract_lane::<0>(pairs) + u32x4_extract_lane::<1>(pairs),
        );
    }
    let values = widen(values, kind, rows, 0);
    let infinity = f64x2_splat(f64::INFINITY);
    let mut min = infinity;
    let mut max = f64x2_neg(infinity);
    let mut finite = i64x2_splat(0);
    for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if word == 0 {
            continue;
        }
        for two in 0..16 {
            let value = unsafe { v128_load(values.cast::<v128>().add(at * 16 + two)) };
            let is_finite = f64x2_lt(f64x2_abs(value), infinity);
            let is_used = v128_and(is_finite, spread2(word >> (two * 2)));
            min = f64x2_pmin(min, v128_bitselect(value, infinity, is_used));
            max = f64x2_pmax(max, v128_bitselect(value, f64x2_neg(infinity), is_used));
            finite = i64x2_sub(finite, is_used);
        }
    }
    (
        f64x2_extract_lane::<0>(min).min(f64x2_extract_lane::<1>(min)),
        f64x2_extract_lane::<0>(max).max(f64x2_extract_lane::<1>(max)),
        (u64x2_extract_lane::<0>(finite) + u64x2_extract_lane::<1>(finite)) as u32,
    )
}
