//! Writes a color or a number for the marked rows, 32 bits each.
use crate::values::*;
use crate::{BLOCK, Mask};
use core::arch::wasm32::*;

pub type Painted = [u32; BLOCK];

/// Turns a value into a position between two colors or two numbers, and that into the result.
#[repr(C)]
pub struct Ramp {
    start: f64,
    span: f64,
    is_clamped: f64,
    /// Each part of a color starts here and changes this much.
    from: [f64; 4],
    change: [f64; 4],
    /// The smallest and largest result. Only numbers have them.
    min: f64,
    max: f64,
    is_number: f64,
}

/// Runs `write` for all marked rows, with a hint when all 32 of a word are.
#[inline(always)]
fn for_marked(rows: usize, mask: &Mask, mut word: impl FnMut(usize, u32)) {
    for (at, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if bits != 0 {
            word(at * 32, bits);
        }
    }
}

/// Keeps the old values of unmarked rows.
#[inline(always)]
unsafe fn write4(out: *mut v128, bits: u32, value: v128) {
    let lanes = u32x4(1, 2, 4, 8);
    let marked = i32x4_eq(v128_and(u32x4_splat(bits), lanes), lanes);
    unsafe { v128_store(out, v128_bitselect(value, v128_load(out), marked)) }
}

pub unsafe fn constant(value: u32, rows: usize, mask: &Mask, out: &mut Painted) {
    let value = u32x4_splat(value);
    for_marked(rows, mask, |row, bits| unsafe {
        let out = out.as_mut_ptr().add(row).cast::<v128>();
        for four in 0..8 {
            write4(out.add(four), bits >> (four * 4), value);
        }
    });
}

/// `palette` has a result for each code.
pub unsafe fn codes(
    values: *const u8,
    kind: u32,
    palette: *const u32,
    rows: usize,
    mask: &Mask,
    out: &mut Painted,
) {
    let mut paint = |code: &dyn Fn(usize) -> usize| {
        for_marked(rows, mask, |row, bits| {
            for (bit, out) in out[row..row + 32].iter_mut().enumerate() {
                if bits >> bit & 1 == 1 {
                    *out = unsafe { *palette.add(code(row + bit)) };
                }
            }
        });
    };
    if kind == U8 {
        paint(&|row| usize::from(unsafe { *values.add(row) }));
    } else {
        paint(&|row| usize::from(unsafe { *values.cast::<u16>().add(row) }));
    }
}

/// The marked rows have finite values.
pub unsafe fn ramp(
    values: *const u8,
    kind: u32,
    ramp: &Ramp,
    rows: usize,
    mask: &Mask,
    out: &mut Painted,
) {
    let values = widen(values, kind, rows, 0);
    let (zero, one) = (f64x2_splat(0.0), f64x2_splat(1.0));
    let place = |two: usize| {
        let value = unsafe { v128_load(values.cast::<v128>().add(two)) };
        let position = f64x2_div(
            f64x2_sub(value, f64x2_splat(ramp.start)),
            f64x2_splat(ramp.span),
        );
        if ramp.is_clamped == 1.0 {
            f64x2_pmax(zero, f64x2_pmin(one, position))
        } else {
            position
        }
    };
    let mix = |position: v128, part: usize| {
        let change = f64x2_mul(f64x2_splat(ramp.change[part]), position);
        f64x2_add(f64x2_splat(ramp.from[part]), change)
    };
    let number = |position: v128| {
        let value = f64x2_pmin(f64x2_splat(ramp.max), mix(position, 0));
        f32x4_demote_f64x2_zero(f64x2_pmax(f64x2_splat(ramp.min), value))
    };
    let byte = |position: v128, part: usize| {
        let rounded = f64x2_add(mix(position, part), f64x2_splat(0.5));
        // The conversion stops at zero.
        u32x4_trunc_sat_f64x2_zero(f64x2_pmin(f64x2_splat(255.0), rounded))
    };
    let color = |position: v128| {
        let high = v128_or(
            u32x4_shl(byte(position, 0), 24),
            u32x4_shl(byte(position, 1), 16),
        );
        let low = v128_or(u32x4_shl(byte(position, 2), 8), byte(position, 3));
        v128_or(high, low)
    };
    let mut paint = |result: &dyn Fn(v128) -> v128| {
        for_marked(rows, mask, |row, bits| unsafe {
            let out = out.as_mut_ptr().add(row).cast::<v128>();
            for four in 0..8 {
                let two = row / 2 + four * 2;
                let value = i64x2_shuffle::<0, 2>(result(place(two)), result(place(two + 1)));
                write4(out.add(four), bits >> (four * 4), value);
            }
        });
    };
    if ramp.is_number == 1.0 {
        paint(&number);
    } else {
        paint(&color);
    }
}
