//! Writes a color or a number for the marked rows, 32 bits each.
use crate::values::*;
use crate::{BLOCK, Mask, spread4};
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
    /// One for a number, and two for a whole number.
    is_number: f64,
}

/// The closest whole numbers. Halves go up, as in JavaScript.
#[inline(always)]
pub fn round(value: v128) -> v128 {
    let up = f64x2_ceil(value);
    let is_below = f64x2_gt(f64x2_sub(up, f64x2_splat(0.5)), value);
    v128_bitselect(f64x2_sub(up, f64x2_splat(1.0)), up, is_below)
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
pub unsafe fn write4(out: *mut v128, bits: u32, value: v128) {
    unsafe { v128_store(out, v128_bitselect(value, v128_load(out), spread4(bits))) }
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
    let limit = |value: v128| {
        let value = f64x2_pmin(f64x2_splat(ramp.max), value);
        f32x4_demote_f64x2_zero(f64x2_pmax(f64x2_splat(ramp.min), value))
    };
    let number = |position: v128| limit(mix(position, 0));
    let whole_number = |position: v128| limit(round(mix(position, 0)));
    let byte = |position: v128, part: usize| {
        let rounded = f64x2_add(mix(position, part), f64x2_splat(0.5));
        f64x2_floor(f64x2_pmax(zero, f64x2_pmin(f64x2_splat(255.0), rounded)))
    };
    let color = |position: v128| {
        let add = |sum: v128, part: usize| {
            f64x2_add(f64x2_mul(sum, f64x2_splat(256.0)), byte(position, part))
        };
        let value = whole(add(add(add(byte(position, 0), 1), 2), 3));
        i32x4_shuffle::<0, 2, 0, 2>(value, value)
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
    if ramp.is_number == 2.0 {
        paint(&whole_number);
    } else if ramp.is_number == 1.0 {
        paint(&number);
    } else {
        paint(&color);
    }
}

/// Two 32-bit floats of a block as 64-bit floats.
#[inline(always)]
fn floats(bits: &Painted, two: usize) -> v128 {
    unsafe { f64x2_promote_low_f32x4(v128_load64_zero(bits.as_ptr().cast::<u64>().add(two))) }
}

/// Multiplies the last byte of each color, which is its alpha, by an opacity from zero to one. A color that has the
/// opacity in `known` already loses that first.
pub fn fade(out: &mut Painted, opacities: &Painted, known: Option<&Painted>, rows: usize) {
    let (zero, one, most) = (f64x2_splat(0.0), f64x2_splat(1.0), f64x2_splat(255.0));
    let colors = out.as_mut_ptr().cast::<v128>();
    let bytes = u32x4_splat(255);
    for four in 0..rows.div_ceil(4) {
        let color = unsafe { v128_load(colors.add(four)) };
        let alphas = v128_and(color, bytes);
        let mix = |two: usize, alpha: v128| {
            // A missing opacity becomes zero.
            let opacity = f64x2_pmin(one, f64x2_pmax(zero, floats(opacities, two)));
            let alpha = known.map_or(alpha, |known| {
                let known = floats(known, two);
                let whole = f64x2_pmin(most, f64x2_div(alpha, known));
                v128_bitselect(whole, most, f64x2_gt(known, zero))
            });
            whole(f64x2_floor(f64x2_add(
                f64x2_mul(alpha, opacity),
                f64x2_splat(0.5),
            )))
        };
        let low = mix(four * 2, f64x2_convert_low_u32x4(alphas));
        let high = mix(
            four * 2 + 1,
            f64x2_convert_low_u32x4(i64x2_shuffle::<1, 1>(alphas, alphas)),
        );
        let faded = v128_bitselect(join(low, high), color, bytes);
        unsafe { v128_store(colors.add(four), faded) };
    }
}

/// Steps of a whole turn.
const TURN: f64 = 8192.0;

/// Packs a shape of three bits, a rotation of 13 bits and the size of `out` as a half float.
pub fn pack_forms(out: &mut Painted, shapes: &Painted, rotations: &Painted, rows: usize) {
    let words = out.as_mut_ptr().cast::<v128>();
    // 2^-112 moves the exponent to the one of a half float, whose bits are then the upper ones, rounded.
    let (shift, half) = (f32x4_splat(f32::from_bits(15 << 23)), u32x4_splat(0x1000));
    for four in 0..rows.div_ceil(4) {
        let turn = |two: usize| {
            let steps = f64x2_splat(TURN / core::f64::consts::TAU);
            let place = round(f64x2_mul(floats(rotations, two), steps));
            let turns = f64x2_floor(f64x2_div(place, f64x2_splat(TURN)));
            let rest = f64x2_sub(place, f64x2_mul(turns, f64x2_splat(TURN)));
            // A rotation that is not finite counts as none.
            let is_valid = f64x2_lt(rest, f64x2_splat(TURN));
            whole(v128_and(rest, is_valid))
        };
        unsafe {
            let size = v128_load(words.add(four));
            let size = f32x4_pmin(f32x4_splat(65504.0), f32x4_pmax(f32x4_splat(0.0), size));
            let size = u32x4_shr(u32x4_add(f32x4_mul(size, shift), half), 13);
            let shape = i32x4_trunc_sat_f32x4(v128_load(shapes.as_ptr().cast::<v128>().add(four)));
            let turns = join(turn(four * 2), turn(four * 2 + 1));
            let form = v128_or(
                v128_or(u32x4_shl(size, 16), u32x4_shl(turns, 3)),
                v128_and(shape, u32x4_splat(7)),
            );
            v128_store(words.add(four), form);
        }
    }
}

/// Places of a `Codes`, a power of two.
const SLOTS: usize = 1024;

/// The code of each color, by the place that `slot` gives it or the next free one.
#[repr(C)]
pub struct Codes {
    colors: [u32; SLOTS],
    /// One more than the code, or zero for a free place.
    codes: [u32; SLOTS],
}

/// Writes the code of each color in 8 bits over the colors. Returns how many rows have a color without a code.
pub fn encode(painted: &mut Painted, codes: &Codes, rows: usize) -> u32 {
    let from = painted.as_mut_ptr();
    let to = from.cast::<u8>();
    let mut unknown = 0;
    for row in 0..rows {
        // A code is never behind the colors that are still to be read.
        let color = unsafe { *from.add(row) };
        let slot = slot(color);
        // Most colors are at their first place, which leaves nothing to guess for the processor.
        let is_first = codes.colors[slot] == color && codes.codes[slot] != 0;
        let code = if is_first {
            codes.codes[slot]
        } else {
            find(codes, color)
        };
        unknown += u32::from(code == 0);
        unsafe { *to.add(row) = code.wrapping_sub(1) as u8 };
    }
    unknown
}

fn slot(color: u32) -> usize {
    color.wrapping_mul(0x9e37_79b1) as usize >> 15 & (SLOTS - 1)
}

#[inline(never)]
fn find(Codes { codes, colors }: &Codes, color: u32) -> u32 {
    let mut slot = slot(color);
    while codes[slot] != 0 && colors[slot] != color {
        slot = (slot + 1) & (SLOTS - 1);
    }
    codes[slot]
}
