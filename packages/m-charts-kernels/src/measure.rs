//! The smallest and largest value of the marked rows.
use crate::Mask;
use crate::values::*;
use core::arch::wasm32::*;

/// Turns four bits into four lanes.
#[inline(always)]
fn spread4(bits: u32) -> v128 {
    let lanes = u32x4(1, 2, 4, 8);
    i32x4_eq(v128_and(u32x4_splat(bits), lanes), lanes)
}

#[inline(always)]
fn spread2(bits: u32) -> v128 {
    let lanes = u64x2(1, 2);
    i64x2_eq(v128_and(u64x2_splat(u64::from(bits)), lanes), lanes)
}

/// The smallest and largest finite value, and how many values are finite.
pub unsafe fn measure(values: *const u8, kind: u32, rows: usize, mask: &Mask) -> (f64, f64, u32) {
    let mask = &mask[..rows.div_ceil(32)];
    // Values that are not finite and rows without a mark become NaN, which no comparison accepts. Every other step has
    // results of its own, so that it does not wait for the one before.
    macro_rules! measure {
        ($values:expr, $steps:literal, $spread:ident, $splat:ident, $add:ident, $mul:ident, $min:ident, $max:ident, $eq:ident, $sub:ident) => {{
            let values = $values.cast::<v128>();
            let mut min = [$splat(f64::INFINITY as _); 2];
            let mut max = [$splat(f64::NEG_INFINITY as _); 2];
            let mut finite = [i32x4_splat(0); 2];
            for (at, &word) in mask.iter().enumerate() {
                if word == 0 {
                    continue;
                }
                for step in 0..$steps {
                    let value = unsafe { v128_load(values.add(at * $steps + step)) };
                    let value = $add($mul(value, $splat(0.0)), value);
                    let value = if word == u32::MAX {
                        value
                    } else {
                        v128_or(value, v128_not($spread(word >> (step * 32 / $steps))))
                    };
                    let turn = step % 2;
                    min[turn] = $min(min[turn], value);
                    max[turn] = $max(max[turn], value);
                    finite[turn] = $sub(finite[turn], $eq(value, value));
                }
            }
            (
                $min(min[0], min[1]),
                $max(max[0], max[1]),
                $sub(finite[0], $sub(i32x4_splat(0), finite[1])),
            )
        }};
    }
    if kind == F32 {
        let (min, max, finite) = measure!(
            values,
            8,
            spread4,
            f32x4_splat,
            f32x4_add,
            f32x4_mul,
            f32x4_pmin,
            f32x4_pmax,
            f32x4_eq,
            i32x4_sub
        );
        let low = f32x4_pmin(min, i32x4_shuffle::<2, 3, 0, 1>(min, min));
        let high = f32x4_pmax(max, i32x4_shuffle::<2, 3, 0, 1>(max, max));
        let pairs = i32x4_add(finite, i32x4_shuffle::<2, 3, 0, 1>(finite, finite));
        return (
            f64::from(f32x4_extract_lane::<0>(low).min(f32x4_extract_lane::<1>(low))),
            f64::from(f32x4_extract_lane::<0>(high).max(f32x4_extract_lane::<1>(high))),
            u32x4_extract_lane::<0>(pairs) + u32x4_extract_lane::<1>(pairs),
        );
    }
    let (min, max, finite) = measure!(
        widen(values, kind, rows, 0),
        16,
        spread2,
        f64x2_splat,
        f64x2_add,
        f64x2_mul,
        f64x2_pmin,
        f64x2_pmax,
        f64x2_eq,
        i64x2_sub
    );
    (
        f64x2_extract_lane::<0>(min).min(f64x2_extract_lane::<1>(min)),
        f64x2_extract_lane::<0>(max).max(f64x2_extract_lane::<1>(max)),
        (u64x2_extract_lane::<0>(finite) + u64x2_extract_lane::<1>(finite)) as u32,
    )
}
