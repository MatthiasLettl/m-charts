//! Paths on a map: the rows that a scale needs, and the area of every 64 rows.
use crate::BLOCK;
use core::arch::wasm32::*;

/// Room for the row after the last one, and for whole groups of four.
const ROOM: usize = BLOCK + 8;
const WORDS: usize = BLOCK / 32 + 4;
const BOX: usize = 64;

/// The rows of one block, one path after the other. `m-map/core/pathBlock.ts` has the same layout.
#[repr(C, align(16))]
pub struct Paths {
    x: [u32; ROOM],
    y: [u32; ROOM],
    /// Heights in whole steps.
    z: [u32; ROOM],
    /// Rows with a position that are visible.
    active: [u32; WORDS],
    /// First rows of a path.
    starts: [u32; WORDS],
    last: Last,
    /// The rows that stay.
    rows: [u32; ROOM],
    out_x: [u32; ROOM],
    out_y: [u32; ROOM],
    boxes: [[u32; 4]; BLOCK / BOX],
}

/// The last row that stays, from one block to the next.
#[repr(C)]
#[derive(Clone, Copy)]
struct Last {
    x: u32,
    y: u32,
    z: u32,
    flags: u32,
}

const HAS_ROW: u32 = 1;
/// The next row starts a stroke.
const IS_START: u32 = 2;
/// The last row is all that its stroke has so far.
const IS_DOT: u32 = 4;
/// Marks the first row of a stroke.
const STROKE_START: u32 = 1 << 31;

/// Steps at the end of the world that are longer, see `mercator.ts`.
const POLAR_STEPS: u32 = 0x4_0000;
const POLAR_STRETCH: f64 =
    (14.0 - core::f64::consts::PI) / (2.0 * core::f64::consts::PI) * 16_384.0;

pub fn is_polar(y: u32) -> bool {
    !(POLAR_STEPS..=u32::MAX - POLAR_STEPS + 1).contains(&y)
}

/// Y on a flat map, which ends before the poles.
pub fn to_flat(y: u32) -> f64 {
    let (y, steps, end) = (f64::from(y), f64::from(POLAR_STEPS), 4_294_967_296.0);
    let north = (steps - y).max(0.0);
    let south = (y - (end - steps)).max(0.0);
    (y + (south - north) * POLAR_STRETCH).clamp(0.0, end)
}

impl Last {
    /// Whether another row is in the same square of 2^shift steps.
    fn has(&self, x: u32, y: u32, z: u32, shift: u32) -> bool {
        let stretch = |y: u32| (f64::from(y) * POLAR_STRETCH / f64::from(1u32 << shift)) as u64;
        ((x ^ self.x) | (y ^ self.y) | (z ^ self.z)) >> shift == 0
            && (!is_polar(y) || stretch(y) == stretch(self.y))
    }
}

/// Moves the lanes of a mask to the front.
const PACKED: [[u8; 16]; 16] = {
    let mut table = [[0x80; 16]; 16];
    let mut mask = 0;
    while mask < 16 {
        let (mut lane, mut out) = (0, 0);
        while lane < 4 {
            if mask >> lane & 1 == 1 {
                let mut byte = 0;
                while byte < 4 {
                    table[mask][out * 4 + byte] = (lane * 4 + byte) as u8;
                    byte += 1;
                }
                out += 1;
            }
            lane += 1;
        }
        mask += 1;
    }
    table
};

/// The four bits of a group.
#[inline(always)]
fn bits_of(words: &[u32; WORDS], group: usize) -> u32 {
    words[group / 8] >> (group % 8 * 4) & 15
}

/// Leaves out rows in the same square of 2^shift steps as the row of their path before them. `first` is the number of
/// the first row. Returns how many rows stay.
///
/// A row that is left out is in the same square as the last one that stays. So for four rows without a gap it is enough
/// to compare each of them with the one before it.
pub unsafe fn trace(
    paths: &mut Paths,
    count: usize,
    first: u32,
    shift: u32,
    connects_gaps: bool,
) -> usize {
    let mut kept = 0;
    let mut last = paths.last;
    let rows = paths.rows.as_mut_ptr();
    let (out_x, out_y) = (paths.out_x.as_mut_ptr(), paths.out_y.as_mut_ptr());
    let splat = |last: &Last| {
        (
            u32x4_splat(last.x),
            u32x4_splat(last.y),
            u32x4_splat(last.z),
        )
    };
    // The row before a group is in the highest lane.
    let mut before = splat(&last);
    for group in 0..count.div_ceil(4) {
        let at = group * 4;
        let (active, starts) = (bits_of(&paths.active, group), bits_of(&paths.starts, group));
        let (x, y, z) = unsafe {
            let read = |values: *const u32| v128_load(values.add(at).cast());
            (
                read(paths.x.as_ptr()),
                read(paths.y.as_ptr()),
                read(paths.z.as_ptr()),
            )
        };
        let is_simple = active == 15
            && starts == 0
            && last.flags & (HAS_ROW | IS_START) == HAS_ROW
            && at + 4 <= count
            && !v128_any_true(u32x4_lt(
                i32x4_add(y, u32x4_splat(POLAR_STEPS)),
                u32x4_splat(2 * POLAR_STEPS),
            ));
        if is_simple {
            let change =
                |now: v128, before: v128| v128_xor(now, i32x4_shuffle::<3, 4, 5, 6>(before, now));
            let changes = v128_or(
                v128_or(change(x, before.0), change(y, before.1)),
                change(z, before.2),
            );
            let stays = if shift == 0 {
                15
            } else {
                u32::from(i32x4_bitmask(i32x4_ne(
                    u32x4_shr(changes, shift),
                    u32x4_splat(0),
                )))
            };
            before = (x, y, z);
            if stays == 0 {
                continue;
            }
            unsafe {
                let order = v128_load(PACKED[stays as usize].as_ptr().cast());
                let numbers = i32x4_add(u32x4_splat(first + at as u32), u32x4(0, 1, 2, 3));
                v128_store(rows.add(kept).cast(), i8x16_swizzle(numbers, order));
                v128_store(out_x.add(kept).cast(), i8x16_swizzle(x, order));
                v128_store(out_y.add(kept).cast(), i8x16_swizzle(y, order));
            }
            kept += stays.count_ones() as usize;
            let row = at + 31 - stays.leading_zeros() as usize;
            last = Last {
                x: paths.x[row],
                y: paths.y[row],
                z: paths.z[row],
                flags: HAS_ROW,
            };
            continue;
        }
        for row in at..count.min(at + 4) {
            if starts >> (row - at) & 1 == 1 {
                last.flags = IS_START;
            }
            if active >> (row - at) & 1 == 0 {
                if !connects_gaps {
                    last.flags |= IS_START;
                }
                continue;
            }
            let (x, y, z) = (paths.x[row], paths.y[row], paths.z[row]);
            let is_start = last.flags & IS_START != 0;
            // More dots in the same square would not be visible either.
            if shift > 0
                && last.flags & HAS_ROW != 0
                && (!is_start || last.flags & IS_DOT != 0)
                && last.has(x, y, z, shift)
            {
                // The dot becomes the start of a stroke that leaves the square.
                last.flags &= !IS_START;
                continue;
            }
            unsafe {
                let mark = if is_start { STROKE_START } else { 0 };
                *rows.add(kept) = (first + row as u32) | mark;
                *out_x.add(kept) = x;
                *out_y.add(kept) = y;
            }
            kept += 1;
            let flags = HAS_ROW | if is_start { IS_DOT } else { 0 };
            last = Last { x, y, z, flags };
        }
        before = splat(&last);
    }
    paths.last = last;
    kept
}

/// Smallest X, largest X, smallest Y and largest Y of every 64 rows with the way to the next row, for `count` rows and up
/// to one that follows. A way around the world has every X.
pub unsafe fn bound(paths: &mut Paths, count: usize, total: usize) {
    let word = |words: &[u32; WORDS], at: usize| {
        u64::from(words[at / 32]) | u64::from(words[at / 32 + 1]) << 32
    };
    for index in 0..count.div_ceil(BOX) {
        let from = index * BOX;
        let rows = BOX.min(total - from);
        let limit = if rows == BOX {
            u64::MAX
        } else {
            (1 << rows) - 1
        };
        let valid = word(&paths.active, from) & limit;
        // Rows with a way from the row before them.
        let ways = valid & valid << 1 & !word(&paths.starts, from);
        let mut low = u32x4_splat(u32::MAX);
        let mut high = u32x4_splat(0);
        let (mut low_y, mut high_y) = (low, high);
        let mut around = u32x4_splat(0);
        for group in 0..rows.div_ceil(4) {
            let at = from + group * 4;
            let (x, y, before) = unsafe {
                let x = v128_load(paths.x.as_ptr().add(at).cast());
                let before = if group == 0 {
                    i32x4_shuffle::<0, 0, 1, 2>(x, x)
                } else {
                    v128_load(paths.x.as_ptr().add(at - 1).cast())
                };
                (x, v128_load(paths.y.as_ptr().add(at).cast()), before)
            };
            let has = crate::spread4((valid >> (group * 4) & 15) as u32);
            let is_way = crate::spread4((ways >> (group * 4) & 15) as u32);
            low = u32x4_min(low, v128_or(x, v128_not(has)));
            high = u32x4_max(high, v128_and(x, has));
            low_y = u32x4_min(low_y, v128_or(y, v128_not(has)));
            high_y = u32x4_max(high_y, v128_and(y, has));
            let way = i32x4_sub(u32x4_max(x, before), u32x4_min(x, before));
            around = v128_or(
                around,
                v128_and(is_way, u32x4_gt(way, u32x4_splat(1 << 31))),
            );
        }
        let min = |four: v128| {
            let two = u32x4_min(four, i32x4_shuffle::<2, 3, 0, 1>(four, four));
            u32x4_extract_lane::<0>(two).min(u32x4_extract_lane::<1>(two))
        };
        let max = |four: v128| {
            let two = u32x4_max(four, i32x4_shuffle::<2, 3, 0, 1>(four, four));
            u32x4_extract_lane::<0>(two).max(u32x4_extract_lane::<1>(two))
        };
        let mut bounds = [min(low), max(high), min(low_y), max(high_y)];
        let mut is_around = v128_any_true(around);
        let next = from + BOX;
        let has = |words: &[u32; WORDS], row: usize| words[row / 32] >> (row % 32) & 1 == 1;
        if next < total
            && has(&paths.active, next)
            && has(&paths.active, next - 1)
            && !has(&paths.starts, next)
        {
            let (x, y) = (paths.x[next], paths.y[next]);
            is_around |= x.abs_diff(paths.x[next - 1]) > 1 << 31;
            bounds = [
                bounds[0].min(x),
                bounds[1].max(x),
                bounds[2].min(y),
                bounds[3].max(y),
            ];
        }
        if is_around {
            bounds[0] = 0;
            bounds[1] = u32::MAX;
        }
        paths.boxes[index] = bounds;
    }
}
