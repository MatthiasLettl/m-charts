//! Where the smallest and the largest value of each group of rows are, and whether a column ascends.
use crate::measure::{spread2, spread8, spread16};
use crate::values::*;
use crate::{BLOCK, Mask, WORDS, spread4};
use core::arch::wasm32::*;

/// Rows of the smallest groups.
const GROUP: usize = 128;
/// Four groups make one of the next size, up to a whole block: 256, 64, 16, 4 and 1.
const GROUPS: usize = 341;
const NONE: u16 = u16::MAX;

/// The rows of the smallest and of the largest value of each group, counted from the start of the block. The first one
/// wins among equal values. Groups without a marked row have none.
pub type Peaks = [[u16; 2]; GROUPS];

macro_rules! define {
    ($name:ident, $is_ascending:ident, $type:ty, $lanes:literal, $highest:expr, $lowest:expr, $splat:ident, $min:ident, $max:ident, $eq:ident, $ge:ident, $all:ident, $bits:ident, $spread:ident) => {
        unsafe fn $name(values: *const $type, rows: usize, mask: &Mask, out: &mut Peaks) {
            const VECTORS: usize = GROUP / $lanes;
            let highest = $splat($highest);
            let lowest = $splat($lowest);
            for (group, peaks) in out[..BLOCK / GROUP].iter_mut().enumerate() {
                *peaks = [NONE; 2];
                let marks = &mask[group * (GROUP / 32)..][..GROUP / 32];
                if group * GROUP >= rows || marks == [0; GROUP / 32] {
                    continue;
                }
                let is_whole = marks == [u32::MAX; GROUP / 32];
                let first = unsafe { values.add(group * GROUP).cast::<v128>() };
                let used =
                    |index: usize| $spread(marks[index * $lanes / 32] >> (index * $lanes % 32));
                // Each comparison waits for the last one of its turn, so there are four of them.
                let mut low = [highest; 4];
                let mut high = [lowest; 4];
                for four in 0..VECTORS / 4 {
                    for turn in 0..4 {
                        let index = four * 4 + turn;
                        let value = unsafe { v128_load(first.add(index)) };
                        let (least, most) = if is_whole {
                            (value, value)
                        } else {
                            let is_used = used(index);
                            (
                                v128_bitselect(value, highest, is_used),
                                v128_bitselect(value, lowest, is_used),
                            )
                        };
                        // The number that is there already stays when the other one is none.
                        low[turn] = $min(low[turn], least);
                        high[turn] = $max(high[turn], most);
                    }
                }
                let low = $min($min(low[0], low[1]), $min(low[2], low[3]));
                let high = $max($max(high[0], high[1]), $max(high[2], high[3]));
                let least: [$type; $lanes] = unsafe { core::mem::transmute(low) };
                let most: [$type; $lanes] = unsafe { core::mem::transmute(high) };
                let least = least
                    .into_iter()
                    .fold($highest, |a, b| if b < a { b } else { a });
                let most = most
                    .into_iter()
                    .fold($lowest, |a, b| if b > a { b } else { a });
                let find = |wanted: v128| {
                    for index in 0..VECTORS {
                        let value = unsafe { v128_load(first.add(index)) };
                        let is_same = $eq(value, wanted);
                        if !v128_any_true(is_same) {
                            continue;
                        }
                        let is_same = if is_whole {
                            is_same
                        } else {
                            v128_and(is_same, used(index))
                        };
                        let bits = u32::from($bits(is_same));
                        if bits != 0 {
                            return (group * GROUP + index * $lanes) as u16
                                + bits.trailing_zeros() as u16;
                        }
                    }
                    NONE
                };
                *peaks = [find($splat(least)), find($splat(most))];
            }
            let mut from = 0;
            let mut count = BLOCK / GROUP;
            while count > 1 {
                for above in 0..count / 4 {
                    let mut peaks = [NONE; 2];
                    let mut found = [$highest, $lowest];
                    for [low, high] in &out[from + above * 4..][..4] {
                        if *low == NONE {
                            continue;
                        }
                        let (least, most) =
                            unsafe { (*values.add(*low as usize), *values.add(*high as usize)) };
                        if peaks[0] == NONE || least < found[0] {
                            peaks[0] = *low;
                            found[0] = least;
                        }
                        if peaks[1] == NONE || most > found[1] {
                            peaks[1] = *high;
                            found[1] = most;
                        }
                    }
                    out[from + count + above] = peaks;
                }
                from += count;
                count /= 4;
            }
        }

        /// Whether no value is smaller than the one before. A column with something that is no number does not ascend.
        unsafe fn $is_ascending(values: *const $type, rows: usize) -> bool {
            let mut row = 0;
            while row + $lanes < rows {
                let (value, next) = unsafe {
                    (
                        v128_load(values.add(row).cast()),
                        v128_load(values.add(row + 1).cast()),
                    )
                };
                if !$all($ge(next, value)) {
                    return false;
                }
                row += $lanes;
            }
            unsafe { (row + 1..rows).all(|row| *values.add(row) >= *values.add(row - 1)) }
        }
    };
}

define!(
    peaks_u8,
    ascends_u8,
    u8,
    16,
    u8::MAX,
    u8::MIN,
    u8x16_splat,
    u8x16_min,
    u8x16_max,
    u8x16_eq,
    u8x16_ge,
    u8x16_all_true,
    u8x16_bitmask,
    spread16
);
define!(
    peaks_i8,
    ascends_i8,
    i8,
    16,
    i8::MAX,
    i8::MIN,
    i8x16_splat,
    i8x16_min,
    i8x16_max,
    i8x16_eq,
    i8x16_ge,
    i8x16_all_true,
    i8x16_bitmask,
    spread16
);
define!(
    peaks_u16,
    ascends_u16,
    u16,
    8,
    u16::MAX,
    u16::MIN,
    u16x8_splat,
    u16x8_min,
    u16x8_max,
    u16x8_eq,
    u16x8_ge,
    u16x8_all_true,
    u16x8_bitmask,
    spread8
);
define!(
    peaks_i16,
    ascends_i16,
    i16,
    8,
    i16::MAX,
    i16::MIN,
    i16x8_splat,
    i16x8_min,
    i16x8_max,
    i16x8_eq,
    i16x8_ge,
    i16x8_all_true,
    i16x8_bitmask,
    spread8
);
define!(
    peaks_u32,
    ascends_u32,
    u32,
    4,
    u32::MAX,
    u32::MIN,
    u32x4_splat,
    u32x4_min,
    u32x4_max,
    u32x4_eq,
    u32x4_ge,
    u32x4_all_true,
    u32x4_bitmask,
    spread4
);
define!(
    peaks_i32,
    ascends_i32,
    i32,
    4,
    i32::MAX,
    i32::MIN,
    i32x4_splat,
    i32x4_min,
    i32x4_max,
    i32x4_eq,
    i32x4_ge,
    i32x4_all_true,
    i32x4_bitmask,
    spread4
);
define!(
    peaks_f32,
    ascends_f32,
    f32,
    4,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32x4_splat,
    f32x4_pmin,
    f32x4_pmax,
    f32x4_eq,
    f32x4_ge,
    u32x4_all_true,
    u32x4_bitmask,
    spread4
);
define!(
    peaks_f64,
    ascends_f64,
    f64,
    2,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64x2_splat,
    f64x2_pmin,
    f64x2_pmax,
    f64x2_eq,
    f64x2_ge,
    u64x2_all_true,
    u64x2_bitmask,
    spread2
);

/// The marked rows need a finite value. Clears the marks behind the last row.
pub unsafe fn find(values: *const u8, kind: u32, rows: usize, mask: &mut Mask, out: &mut Peaks) {
    mask[rows.div_ceil(32)..WORDS].fill(0);
    unsafe {
        match kind {
            U8 => peaks_u8(values, rows, mask, out),
            I8 => peaks_i8(values.cast(), rows, mask, out),
            U16 => peaks_u16(values.cast(), rows, mask, out),
            I16 => peaks_i16(values.cast(), rows, mask, out),
            U32 => peaks_u32(values.cast(), rows, mask, out),
            I32 => peaks_i32(values.cast(), rows, mask, out),
            F32 => peaks_f32(values.cast(), rows, mask, out),
            _ => peaks_f64(values.cast(), rows, mask, out),
        }
    }
}

pub unsafe fn is_ascending(values: *const u8, kind: u32, rows: usize) -> bool {
    unsafe {
        match kind {
            U8 => ascends_u8(values, rows),
            I8 => ascends_i8(values.cast(), rows),
            U16 => ascends_u16(values.cast(), rows),
            I16 => ascends_i16(values.cast(), rows),
            U32 => ascends_u32(values.cast(), rows),
            I32 => ascends_i32(values.cast(), rows),
            F32 => ascends_f32(values.cast(), rows),
            _ => ascends_f64(values.cast(), rows),
        }
    }
}
