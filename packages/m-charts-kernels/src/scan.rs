//! Tests about one column.
use crate::Mask;
use crate::values::*;
use core::arch::wasm32::*;

/// The smallest and largest 32-bit floats of a range, which has exactly the same 32-bit floats.
pub fn narrow(min: f64, max: f64) -> (f32, f32) {
    let (mut low, mut high) = (min as f32, max as f32);
    if f64::from(low) < min {
        low = low.next_up();
    }
    if f64::from(high) > max {
        high = high.next_down();
    }
    (low, high)
}

/// Marks 32 rows at a time from tests of four lanes.
#[inline(always)]
pub fn write4(rows: usize, out: &mut [u32], test: impl Fn(usize) -> v128) {
    for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
        let i = at * 8;
        *word = pack(test(i), test(i + 1), test(i + 2), test(i + 3))
            | pack(test(i + 4), test(i + 5), test(i + 6), test(i + 7)) << 16;
    }
}

/// The integers of a range that a type can hold, or none.
macro_rules! limits {
    ($type:ty, $min:expr, $max:expr) => {{
        // The conversion rounds towards zero and stops at the ends of the type.
        let mut low = $min as $type;
        let mut high = $max as $type;
        let is_empty = $min > f64::from(<$type>::MAX) || $max < f64::from(<$type>::MIN);
        let is_low = f64::from(low) < $min;
        let is_high = f64::from(high) > $max;
        if is_empty || (is_low && low == <$type>::MAX) || (is_high && high == <$type>::MIN) {
            None
        } else {
            low += <$type>::from(is_low);
            high -= <$type>::from(is_high);
            if low > high { None } else { Some((low, high)) }
        }
    }};
}

/// Rows from `min` to `max`, both included. A column of 64-bit integers has them in the bits of the numbers.
pub unsafe fn range(
    values: *const u8,
    kind: u32,
    min: f64,
    max: f64,
    rows: usize,
    out: &mut [u32],
) {
    let at = values.cast::<v128>();
    let read = |index: usize| unsafe { v128_load(at.add(index)) };
    macro_rules! bytes {
        ($type:ty, $splat:ident, $ge:ident, $le:ident) => {
            match limits!($type, min, max) {
                None => out.fill(0),
                Some((low, high)) => {
                    let (low, high) = ($splat(low), $splat(high));
                    let test = |index: usize| {
                        let value = read(index);
                        u32::from(i8x16_bitmask(v128_and($ge(value, low), $le(value, high))))
                    };
                    for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
                        *word = test(at * 2) | test(at * 2 + 1) << 16;
                    }
                }
            }
        };
    }
    macro_rules! shorts {
        ($type:ty, $splat:ident, $ge:ident, $le:ident) => {
            match limits!($type, min, max) {
                None => out.fill(0),
                Some((low, high)) => {
                    let (low, high) = ($splat(low), $splat(high));
                    let test = |index: usize| {
                        let value = read(index);
                        v128_and($ge(value, low), $le(value, high))
                    };
                    for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
                        let i = at * 4;
                        *word = u32::from(i8x16_bitmask(i8x16_narrow_i16x8(test(i), test(i + 1))))
                            | u32::from(i8x16_bitmask(i8x16_narrow_i16x8(
                                test(i + 2),
                                test(i + 3),
                            ))) << 16;
                    }
                }
            }
        };
    }
    macro_rules! words {
        ($type:ty, $splat:ident, $ge:ident, $le:ident) => {
            match limits!($type, min, max) {
                None => out.fill(0),
                Some((low, high)) => {
                    let (low, high) = ($splat(low), $splat(high));
                    write4(rows, out, |index| {
                        let value = read(index);
                        v128_and($ge(value, low), $le(value, high))
                    });
                }
            }
        };
    }
    match kind {
        U8 => bytes!(u8, u8x16_splat, u8x16_ge, u8x16_le),
        I8 => bytes!(i8, i8x16_splat, i8x16_ge, i8x16_le),
        U16 => shorts!(u16, u16x8_splat, u16x8_ge, u16x8_le),
        I16 => shorts!(i16, i16x8_splat, i16x8_ge, i16x8_le),
        U32 => words!(u32, u32x4_splat, u32x4_ge, u32x4_le),
        I32 => words!(i32, i32x4_splat, i32x4_ge, i32x4_le),
        F32 => {
            let (low, high) = narrow(min, max);
            let (low, high) = (f32x4_splat(low), f32x4_splat(high));
            write4(rows, out, |index| {
                let value = read(index);
                v128_and(f32x4_ge(value, low), f32x4_le(value, high))
            });
        }
        F64 => {
            let (low, high) = (f64x2_splat(min), f64x2_splat(max));
            let test = |index: usize| {
                let value = read(index);
                v128_and(f64x2_ge(value, low), f64x2_le(value, high))
            };
            write4(rows, out, |index| {
                join(test(index * 2), test(index * 2 + 1))
            });
        }
        _ => {
            let (low, high) = (
                i64x2_splat(min.to_bits() as i64),
                i64x2_splat(max.to_bits() as i64),
            );
            let test = |index: usize| {
                let value = read(index);
                v128_and(i64x2_ge(value, low), i64x2_le(value, high))
            };
            write4(rows, out, |index| {
                join(test(index * 2), test(index * 2 + 1))
            });
        }
    }
}

/// Rows whose code is in a set.
///
/// For one byte per row the set is a table of two times 16 bytes: the low half
/// of a code picks a byte, the high half a bit in it. That looks up 16 codes at
/// once (Muła, "SIMD-ized faster parse of IPv4 addresses" and "SIMD byte
/// lookup", http://0x80.pl/notesen/2018-10-18-simd-byte-lookup.html).
/// For two bytes per row it has a bit for each code.
pub unsafe fn codes(values: *const u8, kind: u32, set: *const u8, rows: usize, out: &mut Mask) {
    unsafe {
        if kind == U8 {
            let (first, second) = (v128_load(set.cast()), v128_load(set.add(16).cast()));
            let bits = u8x16(1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128);
            let test = |index: usize| {
                let code = v128_load(values.cast::<v128>().add(index));
                let low = v128_and(code, u8x16_splat(15));
                let set = v128_bitselect(
                    i8x16_swizzle(second, low),
                    i8x16_swizzle(first, low),
                    i8x16_shr(code, 7),
                );
                let bit = i8x16_swizzle(bits, u8x16_shr(code, 4));
                u32::from(i8x16_bitmask(i8x16_eq(v128_and(set, bit), bit)))
            };
            for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
                *word = test(at * 2) | test(at * 2 + 1) << 16;
            }
        } else {
            let (codes, set) = (values.cast::<u16>(), set.cast::<u32>());
            for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
                let mut bits = 0;
                for row in 0..32 {
                    let code = u32::from(*codes.add(at * 32 + row));
                    bits |= (*set.add(code as usize / 32) >> (code % 32) & 1) << row;
                }
                *word = bits;
            }
        }
    }
}

/// Rows whose value is an integer from zero on with a bit in `set`, which has `size` bits.
pub unsafe fn members(
    values: *const u8,
    kind: u32,
    set: *const u32,
    size: f64,
    rows: usize,
    out: &mut Mask,
) {
    let values = widen(values, kind, rows, 0);
    for (at, word) in out[..rows.div_ceil(32)].iter_mut().enumerate() {
        let mut bits = 0;
        for row in 0..32.min(rows - at * 32) {
            let number = unsafe { *values.add(at * 32 + row) };
            if number >= 0.0 && number < size {
                let id = number as u32;
                let is_member = unsafe { *set.add(id as usize / 32) } >> (id % 32) & 1;
                bits |= (is_member & u32::from(f64::from(id) == number)) << row;
            }
        }
        *word = bits;
    }
}
