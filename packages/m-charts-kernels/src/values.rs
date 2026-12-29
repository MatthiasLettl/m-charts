//! The types a column can have, and how to read each of them as numbers.
use crate::BLOCK;
use core::arch::wasm32::*;

pub const U8: u32 = 0;
pub const I8: u32 = 1;
pub const U16: u32 = 2;
pub const I16: u32 = 3;
pub const U32: u32 = 4;
pub const I32: u32 = 5;
pub const F32: u32 = 6;
pub const F64: u32 = 7;
/// Only `scan::range` and `copy` can read them.
pub const I64: u32 = 8;

/// Room for two columns as 64-bit floats.
#[repr(align(16))]
struct Wide([[f64; BLOCK]; 2]);
static mut WIDE: Wide = Wide([[0.0; BLOCK]; 2]);

/// Where the values start from a row on.
pub fn at(values: *const u8, kind: u32, row: usize) -> *const u8 {
    let size = match kind {
        U8 | I8 => 1,
        U16 | I16 => 2,
        U32 | I32 | F32 => 4,
        _ => 8,
    };
    values.wrapping_add(row * size)
}

/// The value of one row.
pub unsafe fn read(values: *const u8, kind: u32, row: usize) -> f64 {
    macro_rules! at {
        ($type:ty) => {
            f64::from(unsafe { *values.cast::<$type>().add(row) })
        };
    }
    match kind {
        U8 => at!(u8),
        I8 => at!(i8),
        U16 => at!(u16),
        I16 => at!(i16),
        U32 => at!(u32),
        I32 => at!(i32),
        F32 => at!(f32),
        _ => at!(f64),
    }
}

/// The values as 32-bit floats, in the first or the second room when they have another type.
pub fn narrow(values: *const u8, kind: u32, rows: usize, room: usize) -> *const f32 {
    if kind == F32 {
        return values.cast();
    }
    let wide = widen(values, kind, rows, room);
    let out = (&raw mut WIDE).cast::<[f64; BLOCK]>();
    unsafe {
        // Never past the 64-bit floats that are still to be read.
        let out = out.add(room).cast::<f32>();
        for four in 0..rows.div_ceil(4) {
            let read = |two: usize| v128_load(wide.cast::<v128>().add(two));
            let value = demote(read(four * 2), read(four * 2 + 1));
            v128_store(out.cast::<v128>().add(four), value);
        }
        out
    }
}

/// Writes the values as 64-bit floats.
pub fn copy(values: *const u8, kind: u32, out: &mut [f64]) {
    macro_rules! fill {
        ($type:ty) => {{
            let values = unsafe { core::slice::from_raw_parts(values.cast::<$type>(), out.len()) };
            for (out, value) in out.iter_mut().zip(values) {
                *out = f64::from(*value);
            }
        }};
    }
    match kind {
        U8 => fill!(u8),
        I8 => fill!(i8),
        U16 => fill!(u16),
        I16 => fill!(i16),
        U32 => fill!(u32),
        I32 => fill!(i32),
        F32 => {
            let (values, to) = (values.cast::<u64>(), out.as_mut_ptr().cast::<v128>());
            for two in 0..out.len() / 2 {
                unsafe {
                    let value = f64x2_promote_low_f32x4(v128_load64_zero(values.add(two)));
                    v128_store(to.add(two), value);
                }
            }
            if let Some(row) = out.len().checked_sub(1) {
                out[row] = f64::from(unsafe { *values.cast::<f32>().add(row) });
            }
        }
        I64 => {
            let values = unsafe { core::slice::from_raw_parts(values.cast::<i64>(), out.len()) };
            for (out, value) in out.iter_mut().zip(values) {
                *out = *value as f64;
            }
        }
        _ => fill!(f64),
    }
}

/// The values as 64-bit floats, in the first or the second room when they have another type.
pub fn widen(values: *const u8, kind: u32, rows: usize, room: usize) -> *const f64 {
    if kind == F64 {
        return values.cast();
    }
    let wide = unsafe { &mut WIDE.0[room][..rows] };
    copy(values, kind, wide);
    wide.as_ptr()
}

/// One bit for each of 16 rows, from four masks of four lanes.
#[inline(always)]
pub fn pack(a: v128, b: v128, c: v128, d: v128) -> u32 {
    u32::from(i8x16_bitmask(i8x16_narrow_i16x8(
        i16x8_narrow_i32x4(a, b),
        i16x8_narrow_i32x4(c, d),
    )))
}

/// Four lanes from two masks of two lanes.
#[inline(always)]
pub fn join(low: v128, high: v128) -> v128 {
    i32x4_shuffle::<0, 2, 4, 6>(low, high)
}

/// Keeps a constant of a loop in a register. The compiler would make it again at each use, which is several steps on
/// processors from Intel and AMD.
#[inline(always)]
pub fn once(constant: v128) -> v128 {
    unsafe { core::ptr::read_volatile(&constant) }
}

/// Four 32-bit floats from two times two 64-bit ones.
#[inline(always)]
pub fn demote(low: v128, high: v128) -> v128 {
    let (low, high) = (f32x4_demote_f64x2_zero(low), f32x4_demote_f64x2_zero(high));
    // The compiler would do two conversions that are only put side by side one number at a time. So this adds the bits,
    // which are all zero in the other half.
    i64x2_add(low, i64x2_shuffle::<1, 0>(high, high))
}

/// Whole numbers from zero to 2^32 in the lower half of each lane.
#[inline(always)]
pub fn whole(value: v128) -> v128 {
    // From 2^52 on, the last bits of a float are a whole number. The compiler does the conversion that WebAssembly has
    // for this one number at a time.
    f64x2_add(value, f64x2_splat(4_503_599_627_370_496.0))
}

/// Four numbers from zero on without their fractions.
#[inline(always)]
pub fn truncate(low: v128, high: v128) -> v128 {
    join(whole(f64x2_floor(low)), whole(f64x2_floor(high)))
}
