//! What every group of rows has in it, for pictures in which one line stands for many rows.
use crate::numbers::Numbers;
use core::arch::wasm32::*;

pub const GROUP: usize = 128;
/// Kinds of values that are told apart, one for all others, and one for missing values, which nobody reads.
const KINDS: usize = 16;

/// Puts four numbers for each group in place of the numbers of its rows: how many of them there are, the largest one,
/// their sum and the smallest one.
pub fn summarize(numbers: &mut Numbers, rows: usize) {
    numbers[rows..rows.next_multiple_of(GROUP)].fill(f64::NAN);
    for group in 0..rows.div_ceil(GROUP) {
        let first = unsafe { numbers.as_ptr().add(group * GROUP).cast::<v128>() };
        let mut count = i64x2_splat(0);
        // Each step waits for the last one of its turn, so there are four of them.
        let mut max = [f64x2_splat(f64::NEG_INFINITY); 4];
        let mut min = [f64x2_splat(f64::INFINITY); 4];
        let mut sum = [f64x2_splat(0.0); 4];
        for four in 0..GROUP / 8 {
            for turn in 0..4 {
                let value = unsafe { v128_load(first.add(four * 4 + turn)) };
                let is_there = f64x2_eq(value, value);
                count = i64x2_sub(count, is_there);
                sum[turn] = f64x2_add(sum[turn], v128_and(value, is_there));
                // The number that is there already stays when the other one is none.
                max[turn] = f64x2_pmax(max[turn], value);
                min[turn] = f64x2_pmin(min[turn], value);
            }
        }
        let max = f64x2_pmax(f64x2_pmax(max[0], max[1]), f64x2_pmax(max[2], max[3]));
        let min = f64x2_pmin(f64x2_pmin(min[0], min[1]), f64x2_pmin(min[2], min[3]));
        let sum = f64x2_add(f64x2_add(sum[0], sum[1]), f64x2_add(sum[2], sum[3]));
        numbers[group * 4..][..4].copy_from_slice(&[
            (i64x2_extract_lane::<0>(count) + i64x2_extract_lane::<1>(count)) as f64,
            f64x2_extract_lane::<0>(max).max(f64x2_extract_lane::<1>(max)),
            f64x2_extract_lane::<0>(sum) + f64x2_extract_lane::<1>(sum),
            f64x2_extract_lane::<0>(min).min(f64x2_extract_lane::<1>(min)),
        ]);
    }
}

/// Counts the rows of the first `kinds` kinds in every group, one byte for each kind. A table has the kind of each code.
///
/// # Safety
/// `table` has to have an entry for every code, and `out` room for all groups.
pub unsafe fn count_kinds(
    codes: *const u8,
    width: u32,
    table: *const u8,
    kinds: usize,
    rows: usize,
    out: *mut u8,
) {
    for group in 0..rows.div_ceil(GROUP) {
        let mut counts = [0u8; KINDS];
        for row in group * GROUP..rows.min((group + 1) * GROUP) {
            let kind = unsafe {
                let code = if width == 1 {
                    usize::from(*codes.add(row))
                } else {
                    usize::from(*codes.cast::<u16>().add(row))
                };
                *table.add(code)
            };
            counts[usize::from(kind) % KINDS] += 1;
        }
        for (kind, count) in counts[..kinds].iter().enumerate() {
            unsafe { *out.add(group * kinds + kind) = *count };
        }
    }
}
