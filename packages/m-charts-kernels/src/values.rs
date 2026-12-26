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
// Everything else has 64-bit integers, which only `scan::range` can test.

/// Room for two columns as 64-bit floats.
#[repr(align(16))]
struct Wide([[f64; BLOCK]; 2]);
static mut WIDE: Wide = Wide([[0.0; BLOCK]; 2]);

/// The values as 64-bit floats, in the first or the second room when they have another type.
pub fn widen(values: *const u8, kind: u32, rows: usize, room: usize) -> *const f64 {
    if kind == F64 {
        return values.cast();
    }
    let wide = unsafe { &mut WIDE.0[room][..rows] };
    macro_rules! fill {
        ($type:ty) => {{
            let values = unsafe { core::slice::from_raw_parts(values.cast::<$type>(), rows) };
            for (wide, value) in wide.iter_mut().zip(values) {
                *wide = f64::from(*value);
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
        _ => fill!(f32),
    }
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
