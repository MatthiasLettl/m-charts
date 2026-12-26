//! Positions on a map, and their order along a Z curve.
use crate::values::*;
use crate::{BLOCK, WORDS};
use core::arch::wasm32::*;

/// Results of `project` for the rows of one block.
pub struct Places<'a> {
    pub x: &'a mut [u32; BLOCK],
    pub y: &'a mut [u32; BLOCK],
    /// Rows with a position.
    pub valid: &'a mut [u32; WORDS],
    /// Rows whose Y needs the exact formula.
    pub inexact: &'a mut [u32; BLOCK],
}

const CURVE_LATITUDE: f64 = 80.0;
const CURVE_PARTS: f64 = 4096.0;
/// The curves are at most 0.0025 steps off.
const CURVE_ERROR: f64 = 0.004;

/// Longitudes and latitudes as steps from 0 to 2^32, see `encodePositions`. Returns the number of inexact rows.
pub unsafe fn project(
    longitudes: *const f64,
    latitudes: *const f64,
    curves: *const f64,
    rows: usize,
    out: Places,
) -> usize {
    // The sum has the whole number in its lowest bits.
    let whole = f64x2_splat(6_755_399_441_055_744.0);
    let mut inexact = 0;
    out.valid[..rows.div_ceil(32)].fill(0);
    for four in 0..rows.div_ceil(4) {
        let half = |two: usize| unsafe {
            let longitude = v128_load(longitudes.add(four * 4 + two * 2).cast());
            let latitude = v128_load(latitudes.add(four * 4 + two * 2).cast());
            let is_valid = v128_and(
                f64x2_le(f64x2_abs(longitude), f64x2_splat(540.0)),
                f64x2_le(f64x2_abs(latitude), f64x2_splat(90.0)),
            );
            let x = f64x2_div(longitude, f64x2_splat(360.0));
            let x = f64x2_mul(f64x2_add(x, f64x2_splat(0.5)), f64x2_splat(4_294_967_296.0));
            let is_near = f64x2_lt(f64x2_abs(latitude), f64x2_splat(CURVE_LATITUDE));
            let place = f64x2_mul(
                f64x2_add(latitude, f64x2_splat(CURVE_LATITUDE)),
                f64x2_splat(CURVE_PARTS / (2.0 * CURVE_LATITUDE)),
            );
            let place = v128_and(place, is_near);
            let part = i32x4_trunc_sat_f64x2_zero(place);
            let share = f64x2_sub(place, f64x2_convert_low_i32x4(part));
            let first = curves.add(i32x4_extract_lane::<0>(part) as usize * 4);
            let second = curves.add(i32x4_extract_lane::<1>(part) as usize * 4);
            let (a, b) = (v128_load(first.cast()), v128_load(second.cast()));
            let (c, d) = (
                v128_load(first.add(2).cast()),
                v128_load(second.add(2).cast()),
            );
            let y = f64x2_mul(i64x2_shuffle::<1, 3>(c, d), share);
            let y = f64x2_mul(f64x2_add(y, i64x2_shuffle::<0, 2>(c, d)), share);
            let y = f64x2_mul(f64x2_add(y, i64x2_shuffle::<1, 3>(a, b)), share);
            let y = f64x2_add(y, i64x2_shuffle::<0, 2>(a, b));
            let floor = f64x2_floor(y);
            let rest = f64x2_sub(y, floor);
            // Close to a whole number the exact value can be on the other side.
            let is_exact = v128_and(
                is_near,
                v128_and(
                    f64x2_gt(rest, f64x2_splat(CURVE_ERROR)),
                    f64x2_lt(rest, f64x2_splat(1.0 - CURVE_ERROR)),
                ),
            );
            (
                v128_and(f64x2_add(f64x2_floor(x), whole), is_valid),
                v128_and(f64x2_add(floor, whole), is_valid),
                i64x2_bitmask(is_valid),
                i64x2_bitmask(v128_andnot(is_valid, is_exact)),
            )
        };
        let (low, high) = (half(0), half(1));
        unsafe {
            v128_store(out.x.as_mut_ptr().add(four * 4).cast(), join(low.0, high.0));
            v128_store(out.y.as_mut_ptr().add(four * 4).cast(), join(low.1, high.1));
        }
        let is_row = if four * 4 + 4 <= rows {
            15
        } else {
            (1 << (rows % 4)) - 1
        };
        out.valid[four / 8] |= u32::from((low.2 | high.2 << 2) & is_row) << (four % 8 * 4);
        let mut left = (low.3 | high.3 << 2) & is_row;
        while left != 0 {
            out.inexact[inexact] = four as u32 * 4 + left.trailing_zeros();
            inexact += 1;
            left &= left - 1;
        }
    }
    inexact
}

/// X, Y and the row.
pub type Record = [u32; 3];

/// Appends the valid rows. Returns how many there are.
pub unsafe fn pack(
    x: &[u32; BLOCK],
    y: &[u32; BLOCK],
    valid: &[u32],
    first: u32,
    out: *mut Record,
) -> usize {
    let mut count = 0;
    for (at, &word) in valid.iter().enumerate() {
        let mut add = |row: usize| unsafe {
            *out.add(count) = [x[row], y[row], first + row as u32];
            count += 1;
        };
        if word == u32::MAX {
            for row in at * 32..at * 32 + 32 {
                add(row);
            }
        } else {
            let mut bits = word;
            while bits != 0 {
                add(at * 32 + bits.trailing_zeros() as usize);
                bits &= bits - 1;
            }
        }
    }
    count
}

/// Squares that split the area of all rows.
#[repr(C)]
pub struct Grid {
    min_x: u32,
    min_y: u32,
    shift_x: u32,
    shift_y: u32,
}

/// Puts a zero in front of each of the lower 16 bits.
#[inline(always)]
fn spread(value: v128) -> v128 {
    let step = |bits: v128, by: u32, mask: u32| {
        v128_and(v128_or(bits, u32x4_shl(bits, by)), u32x4_splat(mask))
    };
    let bits = v128_and(value, u32x4_splat(0xffff));
    let bits = step(bits, 8, 0x00ff_00ff);
    let bits = step(bits, 4, 0x0f0f_0f0f);
    let bits = step(bits, 2, 0x3333_3333);
    step(bits, 1, 0x5555_5555)
}

/// The numbers of the squares of four rows along the curve.
#[inline(always)]
unsafe fn find_squares(records: *const Record, grid: &Grid) -> v128 {
    unsafe {
        let at = records.cast::<v128>();
        let (a, b, c) = (v128_load(at), v128_load(at.add(1)), v128_load(at.add(2)));
        let x = i32x4_shuffle::<0, 1, 2, 5>(i32x4_shuffle::<0, 3, 6, 6>(a, b), c);
        let y = i32x4_shuffle::<0, 1, 2, 6>(i32x4_shuffle::<1, 4, 7, 7>(a, b), c);
        let x = u32x4_shr(i32x4_sub(x, u32x4_splat(grid.min_x)), grid.shift_x);
        let y = u32x4_shr(i32x4_sub(y, u32x4_splat(grid.min_y)), grid.shift_y);
        v128_or(spread(x), u32x4_shl(spread(y), 1))
    }
}

pub const DIGIT: usize = 2048;
const DIGIT_BITS: u32 = 11;

/// Moves the records into parts by 11 bits of their square from `shift` on, in the same order within each part.
/// Both `from` and `squares` need room for three more.
pub unsafe fn split(
    from: *const Record,
    count: usize,
    grid: &Grid,
    shift: u32,
    squares: *mut u32,
    out: *mut Record,
    starts: &mut [u32; DIGIT + 1],
) {
    unsafe {
        starts.fill(0);
        for at in (0..count).step_by(4) {
            v128_store(
                squares.add(at).cast(),
                v128_and(
                    u32x4_shr(find_squares(from.add(at), grid), shift),
                    u32x4_splat(DIGIT as u32 - 1),
                ),
            );
        }
        let squares = core::slice::from_raw_parts(squares, count);
        for &part in squares {
            *starts.get_unchecked_mut(part as usize + 1) += 1;
        }
        for part in 0..DIGIT {
            starts[part + 1] += starts[part];
        }
        let mut next = *starts;
        for (at, &part) in squares.iter().enumerate() {
            let target = next.get_unchecked_mut(part as usize);
            *out.add(*target as usize) = *from.add(at);
            *target += 1;
        }
    }
}

/// Sorts the records by the lowest `bits` of their square, and equal ones by their place. Afterwards
/// the lower half of each entry of the result is a place. `from` and `entries` need room for three more.
pub unsafe fn sort(
    from: *const Record,
    count: usize,
    grid: &Grid,
    bits: u32,
    entries: *mut u64,
    other: *mut u64,
    counts: &mut [[u32; DIGIT]; 3],
) -> *mut u64 {
    unsafe {
        let passes = bits.div_ceil(DIGIT_BITS) as usize;
        let mask = if bits == 32 {
            u32::MAX
        } else {
            (1 << bits) - 1
        };
        counts.as_flattened_mut().fill(0);
        for at in (0..count).step_by(4) {
            let squares = v128_and(find_squares(from.add(at), grid), u32x4_splat(mask));
            let places = i32x4_add(u32x4_splat(at as u32), u32x4(0, 1, 2, 3));
            let out = entries.add(at).cast::<v128>();
            v128_store(out, i32x4_shuffle::<0, 4, 1, 5>(places, squares));
            v128_store(out.add(1), i32x4_shuffle::<2, 6, 3, 7>(places, squares));
        }
        let digit_of = |entry: u64, pass: usize| {
            (entry >> (32 + pass as u32 * DIGIT_BITS)) as usize & (DIGIT - 1)
        };
        for at in 0..count {
            let entry = *entries.add(at);
            for (pass, counts) in counts[..passes].iter_mut().enumerate() {
                *counts.get_unchecked_mut(digit_of(entry, pass)) += 1;
            }
        }
        let (mut entries, mut other) = (entries, other);
        for (pass, counts) in counts[..passes].iter_mut().enumerate() {
            // Nothing moves when all rows have the same digit.
            if counts[digit_of(*entries, pass)] as usize == count {
                continue;
            }
            let mut sum = 0;
            for next in counts.iter_mut() {
                sum += core::mem::replace(next, sum);
            }
            for at in 0..count {
                let entry = *entries.add(at);
                let next = counts.get_unchecked_mut(digit_of(entry, pass));
                *other.add(*next as usize) = entry;
                *next += 1;
            }
            core::mem::swap(&mut entries, &mut other);
        }
        entries
    }
}

/// The same as in `mixBits.ts`. The highest bit picks one of two rows.
#[inline(always)]
fn pick(pair: u32) -> usize {
    let bits = (pair ^ pair >> 16).wrapping_mul(0x85eb_ca6b);
    let bits = (bits ^ bits >> 13).wrapping_mul(0xc2b2_ae35);
    ((bits ^ bits >> 16) >> 31) as usize
}

pub const MAX_SAMPLE_STEPS: usize = 30;

/// Where the rows of a sorted part go.
#[repr(C)]
pub struct Samples {
    /// Rows of each sample, from all of them to the coarsest one.
    sizes: [u32; MAX_SAMPLE_STEPS + 1],
    /// How often the coarsest one leaves out every second row.
    steps: u32,
    /// For each step the first position in the final order and the number of rows. The coarsest sample is the last one.
    runs: [[u32; 2]; MAX_SAMPLE_STEPS + 1],
}

/// Tells the rows of each sample from the ones of the next coarser one, see `SampleWriter`. `first` is the place of the
/// first entry among all sorted rows. Writes the rows and positions of one step after the other, and the bounds of all
/// blocks of 64 positions that they are in.
#[allow(clippy::too_many_arguments)]
pub unsafe fn sample(
    records: *const Record,
    entries: *mut u64,
    count: usize,
    first: u32,
    samples: &mut Samples,
    rows: *mut u32,
    places: *mut [u32; 2],
    blocks: *mut [u32; 4],
) {
    unsafe {
        let mut done = 0;
        let mut block = blocks;
        let mut start = first;
        let mut left = count;
        let write = |entry: u64, at: usize| {
            let [x, y, row] = *records.add(entry as u32 as usize);
            *rows.add(at) = row;
            *places.add(at) = [x, y];
        };
        let steps = samples.steps as usize;
        for step in 0..=steps {
            let from = done;
            let mut position = start;
            if step == steps {
                for at in 0..left {
                    write(*entries.add(at), done + at);
                }
                done += left;
            } else {
                let end = start + left as u32;
                let mut next = start / 2;
                position = samples.sizes[step + 1] + next;
                let (mut read, mut kept) = (0, 0);
                // Two rows are a pair. The other row of the first or the last one can be in another part, or there is none.
                if start % 2 == 1 && left > 0 {
                    if pick(next) == 1 {
                        position += 1;
                        kept = 1;
                    } else {
                        next += 1;
                        write(*entries, done);
                        done += 1;
                    }
                    read = 1;
                }
                for pair in start.div_ceil(2)..end / 2 {
                    let two = entries.add(read);
                    let picked = pick(pair);
                    let (entry, other) = (*two.add(picked), *two.add(1 - picked));
                    read += 2;
                    *entries.add(kept) = entry;
                    kept += 1;
                    write(other, done);
                    done += 1;
                }
                if read < left {
                    let entry = *entries.add(read);
                    if end == samples.sizes[step] || pick(end / 2) == 0 {
                        *entries.add(kept) = entry;
                        kept += 1;
                    } else {
                        write(entry, done);
                        done += 1;
                    }
                }
                start = next;
                left = kept;
            }
            samples.runs[step] = [position, (done - from) as u32];
            if done > from {
                block = measure(places.add(from), done - from, position as usize, block);
            }
        }
    }
}

/// Smallest X, largest X, smallest Y and largest Y of the blocks of 64 positions, whose first one is at `position`.
unsafe fn measure(
    places: *const [u32; 2],
    count: usize,
    position: usize,
    mut out: *mut [u32; 4],
) -> *mut [u32; 4] {
    let mut at = 0;
    while at < count {
        let end = count.min(at + 64 - (position + at) % 64);
        let mut low = u32x4_splat(u32::MAX);
        let mut high = u32x4_splat(0);
        unsafe {
            while at + 2 <= end {
                let two = v128_load(places.add(at).cast());
                low = u32x4_min(low, two);
                high = u32x4_max(high, two);
                at += 2;
            }
            if at < end {
                let one = v128_load64_splat(places.add(at).cast());
                low = u32x4_min(low, one);
                high = u32x4_max(high, one);
                at += 1;
            }
            let low = u32x4_min(low, i32x4_shuffle::<2, 3, 0, 1>(low, low));
            let high = u32x4_max(high, i32x4_shuffle::<2, 3, 0, 1>(high, high));
            v128_store(out.cast(), i32x4_shuffle::<0, 4, 1, 5>(low, high));
            out = out.add(1);
        }
    }
    out
}
