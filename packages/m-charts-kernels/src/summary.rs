//! What every group of rows has in it, for pictures in which one line stands for many rows.
use crate::numbers::Numbers;
use core::arch::wasm32::*;

pub const GROUP: usize = 128;
/// Kinds of values that are told apart, one for all others, and one for missing values, which nobody reads.
const KINDS: usize = 16;

/// Groups that take turns, two in each vector. An addition waits for the one before it in its group.
const PAIRS: usize = 4;

/// Puts four numbers for each group in place of the numbers of its rows: how many of them there are, the largest one,
/// their sum and the smallest one. Adds one row after the other, as a loop does, since the order can change a sum.
pub fn summarize(numbers: &mut Numbers, rows: usize) {
    const ROWS: usize = PAIRS * 2 * GROUP;
    numbers[rows..rows.next_multiple_of(ROWS)].fill(f64::NAN);
    for (part, start) in (0..rows).step_by(ROWS).enumerate() {
        let mut count = [i64x2_splat(0); PAIRS];
        let mut max = [f64x2_splat(f64::NEG_INFINITY); PAIRS];
        let mut min = [f64x2_splat(f64::INFINITY); PAIRS];
        let mut sum = [f64x2_splat(0.0); PAIRS];
        let values = &numbers[start..][..ROWS];
        for row in (0..GROUP).step_by(2) {
            for pair in 0..PAIRS {
                let two = |group: usize| unsafe {
                    v128_load(values.as_ptr().add(group * GROUP + row).cast())
                };
                let (first, second) = (two(pair * 2), two(pair * 2 + 1));
                let both = [
                    i64x2_shuffle::<0, 2>(first, second),
                    i64x2_shuffle::<1, 3>(first, second),
                ];
                for value in both {
                    let is_there = f64x2_eq(value, value);
                    count[pair] = i64x2_sub(count[pair], is_there);
                    sum[pair] = f64x2_add(sum[pair], v128_and(value, is_there));
                    // The number that is there already stays when the other one is none.
                    max[pair] = f64x2_pmax(max[pair], value);
                    min[pair] = f64x2_pmin(min[pair], value);
                }
            }
        }
        for pair in 0..PAIRS {
            let count =
                f64x2_convert_low_u32x4(i32x4_shuffle::<0, 2, 0, 2>(count[pair], count[pair]));
            let out = unsafe {
                numbers
                    .as_mut_ptr()
                    .add((part * PAIRS + pair) * 8)
                    .cast::<v128>()
            };
            unsafe {
                v128_store(out, i64x2_shuffle::<0, 2>(count, max[pair]));
                v128_store(out.add(1), i64x2_shuffle::<0, 2>(sum[pair], min[pair]));
                v128_store(out.add(2), i64x2_shuffle::<1, 3>(count, max[pair]));
                v128_store(out.add(3), i64x2_shuffle::<1, 3>(sum[pair], min[pair]));
            }
        }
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
