//! Where rays over the ground end, as `movePosition` does it for one of them.
use core::arch::wasm32::*;
use core::f64::consts::PI;

/// As in `mercator.ts`.
const EARTH_RADIUS_METERS: f64 = 6_371_008.8;
const DEGREES: f64 = PI / 180.0;
/// How close to a pole or to the line behind it, in radians, rounding errors decide on which side of the world a ray ends.
const POLE_ERROR: f64 = 1e-9;
const LINE_ERROR: f64 = 1e-12;
/// Rows go up to this longitude. Close to it, rounding errors decide as well.
const EDGE: f64 = 540.0;
const EDGE_ERROR: f64 = 1e-9;

/// `square` times the sum of one over each of these numbers: over the first one, over the next one times `square`, and so on.
macro_rules! series {
    ($square:expr; $last:literal) => {
        f64x2_mul(f64x2_splat(1.0 / $last), $square)
    };
    ($square:expr; $first:literal, $($rest:literal),+) => {
        f64x2_mul(
            f64x2_add(series!($square; $($rest),+), f64x2_splat(1.0 / $first)),
            $square,
        )
    };
}

// The Taylor series of sine, cosine and arctangent without their first terms. From -45 to 45 degrees, and for the tangent
// of up to 11.25 degrees, the terms behind them are smaller than what a 64-bit float can tell apart.

#[inline(always)]
fn sine(angle: v128, square: v128) -> v128 {
    let rest = series!(square; -6.0, 120.0, -5_040.0, 362_880.0, -39_916_800.0, 6_227_020_800.0, -1_307_674_368_000.0, 355_687_428_096_000.0);
    f64x2_add(angle, f64x2_mul(angle, rest))
}

#[inline(always)]
fn cosine(square: v128) -> v128 {
    let rest = series!(square; -2.0, 24.0, -720.0, 40_320.0, -3_628_800.0, 479_001_600.0, -87_178_291_200.0, 20_922_789_888_000.0);
    f64x2_add(f64x2_splat(1.0), rest)
}

#[inline(always)]
fn arctangent(tangent: v128) -> v128 {
    let square = f64x2_mul(tangent, tangent);
    let rest = series!(square; -3.0, 5.0, -7.0, 9.0, -11.0, 13.0, -15.0, 17.0, -19.0, 21.0);
    f64x2_add(tangent, f64x2_mul(tangent, rest))
}

/// Sine and cosine of an angle in degrees.
#[inline(always)]
fn turn(degrees: v128) -> (v128, v128) {
    let quarters = f64x2_nearest(f64x2_div(degrees, f64x2_splat(90.0)));
    // Without a rounding error, as both numbers are close to each other.
    let rest = f64x2_sub(degrees, f64x2_mul(quarters, f64x2_splat(90.0)));
    let angle = f64x2_mul(rest, f64x2_splat(DEGREES));
    let square = f64x2_mul(angle, angle);
    let (sine, cosine) = (sine(angle, square), cosine(square));
    let turns = f64x2_floor(f64x2_mul(quarters, f64x2_splat(0.25)));
    let quarter = f64x2_sub(quarters, f64x2_mul(turns, f64x2_splat(4.0)));
    let is_one = f64x2_eq(quarter, f64x2_splat(1.0));
    let is_two = f64x2_eq(quarter, f64x2_splat(2.0));
    let is_three = f64x2_eq(quarter, f64x2_splat(3.0));
    let is_odd = v128_or(is_one, is_three);
    let sign = f64x2_splat(-0.0);
    (
        v128_xor(
            v128_bitselect(cosine, sine, is_odd),
            v128_and(v128_or(is_two, is_three), sign),
        ),
        v128_xor(
            v128_bitselect(sine, cosine, is_odd),
            v128_and(v128_or(is_one, is_two), sign),
        ),
    )
}

/// The direction of a point from -180 to 180 degrees, like `Math.atan2`.
#[inline(always)]
fn direction(y: v128, x: v128) -> v128 {
    let (width, height) = (f64x2_abs(x), f64x2_abs(y));
    let is_steep = f64x2_gt(height, width);
    let short = v128_bitselect(width, height, is_steep);
    let long = v128_bitselect(height, width, is_steep);
    // The angle from the closest of 0, 22.5 and 45 degrees is at most 11.25.
    let is_middle = f64x2_gt(short, f64x2_mul(long, f64x2_splat(0.198_912_367_379_658)));
    let is_high = f64x2_gt(short, f64x2_mul(long, f64x2_splat(0.668_178_637_919_299)));
    let pick = |middle: f64, high: f64| {
        v128_bitselect(
            f64x2_splat(high),
            v128_and(is_middle, f64x2_splat(middle)),
            is_high,
        )
    };
    let tangent = pick(0.414_213_562_373_095_05, 1.0);
    let rest = f64x2_div(
        f64x2_sub(short, f64x2_mul(tangent, long)),
        f64x2_add(long, f64x2_mul(tangent, short)),
    );
    // A point without a direction.
    let rest = v128_and(rest, f64x2_ne(long, f64x2_splat(0.0)));
    let angle = f64x2_mul(arctangent(rest), f64x2_splat(1.0 / DEGREES));
    let angle = f64x2_add(pick(22.5, 45.0), angle);
    let angle = v128_bitselect(f64x2_sub(f64x2_splat(90.0), angle), angle, is_steep);
    let is_back = f64x2_lt(x, f64x2_splat(0.0));
    let angle = v128_bitselect(f64x2_sub(f64x2_splat(180.0), angle), angle, is_back);
    v128_or(angle, v128_and(y, f64x2_splat(-0.0)))
}

/// Longitude, latitude, bearing and maybe the length of each row.
pub struct Rays {
    pub longitudes: *const f64,
    pub latitudes: *const f64,
    pub bearings: *const f64,
    pub meters: Option<*const f64>,
    /// Of the rows without a length of their own.
    pub length: f64,
}

/// Writes longitudes and latitudes, also into the memory of the starts. A ray without a length has no end. Returns how many
/// rows are in `inexact`, which have to end on the same side of the world as `movePosition` says.
pub unsafe fn find_ends(
    rays: &Rays,
    rows: usize,
    longitudes: *mut f64,
    latitudes: *mut f64,
    inexact: &mut [u32],
) -> usize {
    let measure = |meters: v128| {
        let is_ray = f64x2_gt(meters, f64x2_splat(0.0));
        let way = f64x2_mul(meters, f64x2_splat(1.0 / (EARTH_RADIUS_METERS * DEGREES)));
        (is_ray, turn(way))
    };
    let length = f64x2_splat(rays.length);
    let same = measure(length);
    let mut count = 0;
    for two in 0..rows.div_ceil(2) {
        let read = |values: *const f64| unsafe { v128_load(values.cast::<v128>().add(two)) };
        let (is_ray, (way_sine, way_cosine)) = match rays.meters {
            None => same,
            Some(meters) => {
                let own = read(meters);
                measure(v128_bitselect(length, own, f64x2_ne(own, own)))
            }
        };
        let (start_sine, start_cosine) = turn(read(rays.latitudes));
        let (east, north) = turn(read(rays.bearings));
        let east = f64x2_mul(east, way_sine);
        let north = f64x2_mul(north, way_sine);
        let up = f64x2_sub(
            f64x2_mul(start_cosine, way_cosine),
            f64x2_mul(start_sine, north),
        );
        let y = f64x2_add(
            f64x2_mul(start_sine, way_cosine),
            f64x2_mul(start_cosine, north),
        );
        // More exact close to a pole than the arcsine of Y.
        let x = f64x2_sqrt(f64x2_add(f64x2_mul(up, up), f64x2_mul(east, east)));
        let latitude = direction(y, x);
        let longitude = f64x2_add(read(rays.longitudes), direction(east, up));
        // A ray from the last rows can end beyond the edge.
        let turns = f64x2_div(f64x2_add(longitude, f64x2_splat(180.0)), f64x2_splat(360.0));
        let near = f64x2_sub(longitude, f64x2_mul(f64x2_floor(turns), f64x2_splat(360.0)));
        let beyond = f64x2_sub(f64x2_abs(longitude), f64x2_splat(EDGE));
        let is_far = f64x2_gt(beyond, f64x2_splat(0.0));
        let is_at_edge = f64x2_lt(f64x2_abs(beyond), f64x2_splat(EDGE_ERROR));
        let longitude = v128_bitselect(near, longitude, is_far);
        let write = |out: *mut f64, value: v128| unsafe {
            let value = v128_bitselect(value, f64x2_splat(f64::NAN), is_ray);
            v128_store(out.cast::<v128>().add(two), value);
        };
        write(longitudes, longitude);
        write(latitudes, latitude);
        let is_behind = v128_and(
            f64x2_lt(up, f64x2_splat(0.0)),
            f64x2_lt(f64x2_abs(east), f64x2_splat(LINE_ERROR)),
        );
        let is_close = v128_or(is_behind, f64x2_lt(x, f64x2_splat(POLE_ERROR)));
        let is_close = v128_or(is_close, is_at_edge);
        let mut left = i64x2_bitmask(v128_and(is_close, is_ray));
        while left != 0 {
            let row = two * 2 + left.trailing_zeros() as usize;
            if row < rows {
                inexact[count] = row as u32;
                count += 1;
            }
            left &= left - 1;
        }
    }
    count
}
