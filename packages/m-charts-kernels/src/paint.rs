//! Writes a color or a number for the marked rows, 32 bits each.
use crate::BLOCK;
use crate::values::*;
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

/// Calls `word` for each word with marked rows.
#[inline(always)]
pub fn for_marked(rows: usize, mask: &[u32], mut word: impl FnMut(usize, u32)) {
    for (at, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if bits != 0 {
            word(at * 32, bits);
        }
    }
}

/// Takes turns with the bytes of two vectors, from one of the first ones on.
#[inline(always)]
fn zip8<const FIRST: usize>(a: v128, b: v128) -> v128 {
    if FIRST == 0 {
        i8x16_shuffle::<0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23>(a, b)
    } else {
        i8x16_shuffle::<8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31>(a, b)
    }
}

/// The same with 16 bits.
#[inline(always)]
fn zip16<const FIRST: usize>(a: v128, b: v128) -> v128 {
    if FIRST == 0 {
        i16x8_shuffle::<0, 8, 1, 9, 2, 10, 3, 11>(a, b)
    } else {
        i16x8_shuffle::<4, 12, 5, 13, 6, 14, 7, 15>(a, b)
    }
}

pub fn constant(value: u32, rows: usize, mask: &[u32], out: &mut Painted) {
    let value = u32x4_splat(value);
    for_marked(rows, mask, |row, bits| {
        paint4(bits, &mut out[row..row + 32], |_| value);
    });
}

/// `palette` has a result for each code.
pub unsafe fn codes(
    values: *const u8,
    kind: u32,
    palette: *const u32,
    rows: usize,
    mask: &[u32],
    out: &mut [u32],
) {
    if kind != U8 {
        let values = values.cast::<u16>();
        for_marked(rows, mask, |row, bits| {
            paint_each(bits, &mut out[row..row + 32], |bit| unsafe {
                *palette.add(usize::from(*values.add(row + bit)))
            });
        });
        return;
    }
    // One byte of the first 16 results each.
    let planes: [v128; 4] = core::array::from_fn(|byte| {
        let bytes: [u8; 16] =
            core::array::from_fn(|code| unsafe { (*palette.add(code) >> (byte * 8)) as u8 });
        unsafe { v128_load(bytes.as_ptr().cast()) }
    });
    for_marked(rows, mask, |row, bits| unsafe {
        let codes = [0, 16].map(|at| v128_load(values.add(row + at).cast()));
        if v128_any_true(v128_and(v128_or(codes[0], codes[1]), u8x16_splat(0xf0))) {
            paint_each(bits, &mut out[row..row + 32], |bit| {
                *palette.add(usize::from(*values.add(row + bit)))
            });
            return;
        }
        let mut colors = [u32x4_splat(0); 8];
        for (codes, colors) in codes.into_iter().zip(colors.as_chunks_mut::<4>().0) {
            let [a, b, c, d] = planes.map(|plane| i8x16_swizzle(plane, codes));
            let (first, second) = (zip8::<0>(a, b), zip8::<0>(c, d));
            colors[0] = zip16::<0>(first, second);
            colors[1] = zip16::<4>(first, second);
            let (first, second) = (zip8::<8>(a, b), zip8::<8>(c, d));
            colors[2] = zip16::<0>(first, second);
            colors[3] = zip16::<4>(first, second);
        }
        paint4(bits, &mut out[row..row + 32], |four| colors[four]);
    });
}

/// Writes the results of the marked rows of a word.
#[inline(always)]
fn paint_each(bits: u32, out: &mut [u32], result: impl Fn(usize) -> u32) {
    for (bit, out) in out.iter_mut().enumerate() {
        if bits >> bit & 1 == 1 {
            *out = result(bit);
        }
    }
}

/// Steps between the two colors of a ramp, which 32-bit floats can still tell apart.
const PLACES: f64 = 16_777_216.0;
/// A part of a color this close to the middle between two whole numbers needs 64-bit floats. With 32-bit ones, the step,
/// the product and the sum are each off by up to 255 / 2^25, which is less than this in total.
const UNSURE: f32 = 1.0 / 32768.0;

/// The marked rows have finite values.
pub unsafe fn ramp(
    values: *const u8,
    kind: u32,
    ramp: &Ramp,
    rows: usize,
    mask: &[u32],
    out: &mut [u32],
) {
    let values = widen(values, kind, rows, 0);
    if ramp.is_number == 0.0 {
        let is_quick = ramp.is_clamped == 1.0 && (PLACES / ramp.span).is_finite();
        let has_alpha = ramp.change[3] != 0.0;
        let constants = Constants::new();
        let mut trials = Trials::new(is_quick);
        return for_marked(rows, mask, |row, bits| unsafe {
            let (values, out) = (values.add(row), &mut out[row..row + 32]);
            let is_done = trials.run(|| {
                if has_alpha {
                    quick_colors::<true>(values, ramp, &constants, bits, out)
                } else {
                    quick_colors::<false>(values, ramp, &constants, bits, out)
                }
            });
            if !is_done {
                colors(values, ramp, bits, out);
            }
        });
    }
    let (from, change) = (f64x2_splat(ramp.from[0]), f64x2_splat(ramp.change[0]));
    let (min, max) = (f64x2_splat(ramp.min), f64x2_splat(ramp.max));
    let mix = |position: v128| f64x2_add(from, f64x2_mul(change, position));
    let limit = |value: v128| f64x2_pmax(min, f64x2_pmin(max, value));
    let mut paint = |is_whole: bool| {
        for_marked(rows, mask, |row, bits| unsafe {
            let position = positions(values.add(row), ramp);
            paint4(bits, &mut out[row..row + 32], |four| {
                let two = |two: usize| {
                    let value = mix(position(two));
                    limit(if is_whole { round(value) } else { value })
                };
                demote(two(four * 2), two(four * 2 + 1))
            });
        });
    };
    if ramp.is_number == 2.0 {
        paint(true);
    } else {
        paint(false);
    }
}

/// Where two values are between the ends of a ramp.
#[inline(always)]
unsafe fn positions(values: *const f64, ramp: &Ramp) -> impl Fn(usize) -> v128 {
    let (start, span) = (f64x2_splat(ramp.start), f64x2_splat(ramp.span));
    let is_clamped = ramp.is_clamped == 1.0;
    move |two| {
        let value = unsafe { v128_load(values.cast::<v128>().add(two)) };
        let position = f64x2_div(f64x2_sub(value, start), span);
        if is_clamped {
            f64x2_pmax(f64x2_splat(0.0), f64x2_pmin(f64x2_splat(1.0), position))
        } else {
            position
        }
    }
}

/// The colors of the marked rows of a word.
#[inline(never)]
unsafe fn colors(values: *const f64, ramp: &Ramp, bits: u32, out: &mut [u32]) {
    let position = unsafe { positions(values, ramp) };
    let byte = |position: v128, part: usize| {
        let change = f64x2_mul(f64x2_splat(ramp.change[part]), position);
        let value = round(f64x2_add(f64x2_splat(ramp.from[part]), change));
        f64x2_pmax(f64x2_splat(0.0), f64x2_pmin(f64x2_splat(255.0), value))
    };
    let color = |two: usize| {
        let position = position(two);
        let add = |sum: v128, part: usize| {
            f64x2_add(f64x2_mul(sum, f64x2_splat(256.0)), byte(position, part))
        };
        whole(add(add(add(byte(position, 0), 1), 2), 3))
    };
    paint4(bits, out, |four| join(color(four * 2), color(four * 2 + 1)));
}

/// The same with positions that end at both colors and 32-bit floats. Returns whether all of them are exact.
#[inline(always)]
unsafe fn quick_colors<const HAS_ALPHA: bool>(
    values: *const f64,
    ramp: &Ramp,
    constants: &Constants,
    bits: u32,
    out: &mut [u32],
) -> bool {
    let (start, scale) = (f64x2_splat(ramp.start), f64x2_splat(PLACES / ramp.span));
    let from = ramp.from.map(|from| f32x4_splat(from as f32));
    let change = ramp
        .change
        .map(|change| f32x4_splat((change / PLACES) as f32));
    let (none, all) = (f64x2_splat(0.0), f64x2_splat(PLACES));
    let alpha = f32x4_add(from[3], constants.shift);
    let mut rest = f32x4_splat(0.0);
    paint4(bits, out, |four| {
        let steps = |two: usize| {
            let value = unsafe { v128_load(values.cast::<v128>().add(two)) };
            let steps = f64x2_mul(f64x2_sub(value, start), scale);
            f64x2_add(f64x2_pmax(none, f64x2_pmin(all, steps)), constants.whole)
        };
        let steps = f32x4_convert_i32x4(join(steps(four * 2), steps(four * 2 + 1)));
        let mut byte = |part: usize| {
            let value = f32x4_add(from[part], f32x4_mul(change[part], steps));
            constants.round(value, &mut rest)
        };
        let (a, b, c) = (byte(0), byte(1), byte(2));
        let d = if HAS_ALPHA { byte(3) } else { alpha };
        let sum = i32x4_add(
            i32x4_add(u32x4_shl(a, 24), u32x4_shl(b, 16)),
            i32x4_add(u32x4_shl(c, 8), d),
        );
        i32x4_sub(sum, constants.float)
    });
    is_sure(rest)
}

/// Roundings with 32-bit floats, which can miss the closest whole number where a value is close to the middle.
struct Constants {
    shift: v128,
    float: v128,
    whole: v128,
}

impl Constants {
    /// From here on, the last bits of a 32-bit float are a whole number.
    const SHIFT: f32 = 12_582_912.0;

    #[inline(always)]
    fn new() -> Self {
        let float = Self::SHIFT.to_bits();
        Self {
            shift: once(f32x4_splat(Self::SHIFT)),
            // What the lower two parts of a color keep of the bits that make them a float. The others are shifted out.
            float: once(u32x4_splat((float << 8).wrapping_add(float))),
            whole: once(f64x2_splat(4_503_599_627_370_496.0)),
        }
    }

    /// The closest whole number in the last byte. `rest` keeps the largest square of the way to it.
    #[inline(always)]
    fn round(&self, value: v128, rest: &mut v128) -> v128 {
        let bits = f32x4_add(value, self.shift);
        let away = f32x4_sub(value, f32x4_sub(bits, self.shift));
        *rest = f32x4_pmax(*rest, f32x4_mul(away, away));
        bits
    }
}

/// Whether all roundings are the ones of the exact values.
#[inline(always)]
fn is_sure(rest: v128) -> bool {
    const LIMIT: f32 = 0.5 - UNSURE;
    !v128_any_true(f32x4_gt(rest, f32x4_splat(LIMIT * LIMIT)))
}

/// Tries the quick way for each word of rows, unless it fails too often.
struct Trials(i32);

impl Trials {
    const MOST: i32 = 32;

    fn new(is_quick: bool) -> Self {
        Self(if is_quick { Self::MOST } else { 0 })
    }

    #[inline(always)]
    fn run(&mut self, way: impl FnOnce() -> bool) -> bool {
        if self.0 <= 0 {
            return false;
        }
        let is_done = way();
        self.0 = if is_done {
            Self::MOST.min(self.0 + 1)
        } else {
            self.0 - Self::MOST / 4
        };
        is_done
    }
}

/// Writes the results of four rows at a time where the bits of a word mark them.
#[inline(always)]
fn paint4(bits: u32, out: &mut [u32], mut result: impl FnMut(usize) -> v128) {
    change4(bits, out, |four, _| result(four));
}

/// The same with results that depend on the old values.
#[inline(always)]
pub fn change4(bits: u32, out: &mut [u32], mut result: impl FnMut(usize, v128) -> v128) {
    let out = out[..32].as_mut_ptr().cast::<v128>();
    // The first bits of the lanes are the marks of the last four rows, and then of the four before them.
    let mut marks = i32x4_mul(u32x4_splat(bits), u32x4(8, 4, 2, 1));
    for four in (0..8).rev() {
        unsafe {
            let old = v128_load(out.add(four));
            let value = v128_bitselect(result(four, old), old, i32x4_shr(marks, 31));
            v128_store(out.add(four), value);
        }
        marks = i32x4_shl(marks, 4);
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
    let constants = Constants::new();
    let (bytes, one) = (once(u32x4_splat(255)), once(f32x4_splat(1.0)));
    let mut trials = Trials::new(known.is_none());
    for row in (0..rows).step_by(32) {
        let is_done = trials.run(|| {
            let colors = out[row..row + 32].as_mut_ptr().cast::<v128>();
            let opacities = opacities[row..row + 32].as_ptr().cast::<v128>();
            let mut rest = f32x4_splat(0.0);
            let faded: [v128; 8] = core::array::from_fn(|four| unsafe {
                let color = v128_load(colors.add(four));
                // A missing opacity becomes zero.
                let opacity = f32x4_pmax(f32x4_splat(0.0), v128_load(opacities.add(four)));
                let alpha = f32x4_convert_i32x4(v128_and(color, bytes));
                let faded = f32x4_mul(alpha, f32x4_pmin(one, opacity));
                v128_bitselect(constants.round(faded, &mut rest), color, bytes)
            });
            let is_sure = is_sure(rest);
            if is_sure {
                for (four, value) in faded.into_iter().enumerate() {
                    unsafe { v128_store(colors.add(four), value) };
                }
            }
            is_sure
        });
        if !is_done {
            fade_word(out, opacities, known, row);
        }
    }
}

/// The exact results for 32 rows.
#[inline(never)]
fn fade_word(out: &mut Painted, opacities: &Painted, known: Option<&Painted>, row: usize) {
    let (zero, one, most) = (f64x2_splat(0.0), f64x2_splat(1.0), f64x2_splat(255.0));
    let colors = out.as_mut_ptr().cast::<v128>();
    let bytes = u32x4_splat(255);
    for four in row / 4..row / 4 + 8 {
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
            whole(round(f64x2_mul(alpha, opacity)))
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
