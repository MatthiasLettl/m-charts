//! Points that others hide, from the front to the back. `m-map/core/pointCulling.ts` explains how.
use crate::path::{is_polar, to_flat};
use core::arch::wasm32::*;

const LANES: usize = 16;
/// Rows of a box, and boxes that are looked at together.
const BOX: usize = 64;
const GROUP: usize = 64;
/// Pixels to each side of a tile.
const TILE: usize = 8;
/// With more tiles than this to each side, looking at the rows of a box is quicker.
const MAX_TILES: usize = 24;

/// What a view needs. `hiddenPoints.ts` has the same layout.
#[repr(C, align(16))]
pub struct View {
    /// From steps around the origin to pixels: X, Y and W for X, for Y and for the origin.
    matrix: [f64; 9],
    /// The smallest W in front of the camera.
    near: f64,
    origin_x: u32,
    origin_y: u32,
    /// Pixels with `2 * reach` of room on all sides. Both are whole tiles.
    columns: u32,
    lines: u32,
    /// Pixels that the largest mark can reach.
    reach: u32,
    /// Pixels per step of a radius, and around every mark.
    step: f32,
    halo: f32,
    /// Of every mark.
    opacity: f32,
    /// By shape and as a share of the radius: what a mark covers in every direction, how far the pixels in there are from
    /// an edge or a seam at least, and how far it reaches.
    covers: [f32; 8],
    depths: [f32; 8],
    reaches: [f32; 8],
    /// What a mark takes from the pixels that it covers, by its opacity.
    layers: [u8; 256],
}

/// What a pixel needs until nothing shows behind it, for each power of e of the light.
const DEPTH_PER_LOG: f32 = 250.0 / 6.238_325;

/// The last `count` bytes of 16 start at `16 - count`, and the first ones at `32 - count`.
static ENDS: [u8; 48] = {
    let mut bytes = [0; 48];
    let mut at = 16;
    while at < 32 {
        bytes[at] = 0xff;
        at += 1;
    }
    bytes
};

/// Bytes before `count`, which is up to 16.
#[inline(always)]
fn first_bytes(count: usize) -> v128 {
    unsafe { v128_load(ENDS.as_ptr().add(32 - count).cast()) }
}

/// Marks the tiles with a pixel that still shows something behind it.
pub unsafe fn find_tiles(view: &View, left: *const u8, tiles: *mut u8) {
    let (columns, lines) = (view.columns as usize, view.lines as usize);
    for line in 0..lines / TILE {
        for tile in (0..columns / TILE).step_by(2) {
            let mut open = u8x16_splat(0);
            for row in 0..TILE {
                let at = (line * TILE + row) * columns + tile * TILE;
                open = v128_or(open, unsafe { v128_load(left.add(at).cast()) });
            }
            let is_closed = i64x2_eq(open, i64x2_splat(0));
            unsafe {
                let out = tiles.add(line * columns / TILE + tile);
                *out = u8::from(i64x2_extract_lane::<0>(is_closed) == 0);
                *out.add(1) = u8::from(i64x2_extract_lane::<1>(is_closed) == 0);
            }
        }
    }
}

/// Whether a mark in these pixels can show: smallest and largest X, smallest and largest Y.
#[inline(always)]
unsafe fn is_near(view: &View, tiles: *const u8, bounds: [usize; 4]) -> bool {
    let reach = view.reach as usize;
    let columns = view.columns as usize / TILE;
    let [left, right, top, bottom] = [
        (bounds[0] - reach) / TILE,
        (bounds[1] + reach) / TILE,
        (bounds[2] - reach) / TILE,
        (bounds[3] + reach) / TILE,
    ];
    let count = right - left + 1;
    let mut open = u8x16_splat(0);
    for line in top..=bottom {
        let start = unsafe { tiles.add(line * columns + left) };
        for part in (0..count).step_by(LANES) {
            let own = unsafe { v128_load(start.add(part).cast()) };
            open = v128_or(open, v128_and(own, first_bytes((count - part).min(LANES))));
        }
    }
    v128_any_true(open)
}

/// Whether a row with a position in these bounds can show: smallest X, largest X, smallest Y and largest Y.
unsafe fn is_open(view: &View, tiles: *const u8, [min_x, max_x, min_y, max_y]: [u32; 4]) -> bool {
    let m = &view.matrix;
    let (min_x, max_x) = (
        min_x.wrapping_sub(view.origin_x) as i32,
        max_x.wrapping_sub(view.origin_x) as i32,
    );
    if max_x < min_x || is_polar(min_y) || is_polar(max_y) {
        return true;
    }
    let mut bounds = [f64::MAX, f64::MIN, f64::MAX, f64::MIN];
    for y in [min_y, max_y] {
        let y = f64::from(y) - f64::from(view.origin_y);
        for x in [min_x, max_x] {
            let x = f64::from(x);
            let w = m[2] * x + m[5] * y + m[8];
            if w < view.near {
                return true;
            }
            let column = (m[0] * x + m[3] * y + m[6]) / w;
            let line = (m[1] * x + m[4] * y + m[7]) / w;
            bounds[0] = bounds[0].min(column);
            bounds[1] = bounds[1].max(column);
            bounds[2] = bounds[2].min(line);
            bounds[3] = bounds[3].max(line);
        }
    }
    // Marks further out do not reach the view.
    let low = f64::from(view.reach);
    let left = bounds[0].max(low) as usize;
    let right = bounds[1].clamp(0.0, f64::from(view.columns) - low - 1.0) as usize;
    let top = bounds[2].max(low) as usize;
    let bottom = bounds[3].clamp(0.0, f64::from(view.lines) - low - 1.0) as usize;
    if left > right || top > bottom {
        return false;
    }
    right - left > MAX_TILES * TILE
        || bottom - top > MAX_TILES * TILE
        || unsafe { is_near(view, tiles, [left, right, top, bottom]) }
}

/// Lists the boxes that can have a row that shows. The first one has the number `first`.
pub unsafe fn find_boxes(
    view: &View,
    tiles: *const u8,
    boxes: *const [u32; 4],
    count: usize,
    first: u32,
    out: *mut u32,
) -> usize {
    let mut found = 0;
    for from in (0..count).step_by(GROUP) {
        let group =
            unsafe { core::slice::from_raw_parts(boxes.add(from), GROUP.min(count - from)) };
        let mut all = [u32::MAX, 0, u32::MAX, 0];
        for own in group {
            all = [
                all[0].min(own[0]),
                all[1].max(own[1]),
                all[2].min(own[2]),
                all[3].max(own[3]),
            ];
        }
        if !unsafe { is_open(view, tiles, all) } {
            continue;
        }
        for (at, &own) in group.iter().enumerate() {
            if unsafe { is_open(view, tiles, own) } {
                unsafe { *out.add(found) = first + (from + at) as u32 };
                found += 1;
            }
        }
    }
    found
}

/// Lists the rows of `count` boxes that can show, from the last to the first, with their pixels. `places` has X and Y of
/// all rows in a box, and `shown` one bit for each of them.
pub unsafe fn find_rows(
    view: &View,
    tiles: *const u8,
    places: *const [u32; 2],
    shown: *const u64,
    count: usize,
    out: *mut u32,
    pixels: *mut [f32; 2],
) -> usize {
    let [a, b, c, d, e, f, g, h, i] = view.matrix;
    let low = f64::from(view.reach);
    let (right, bottom) = (f64::from(view.columns) - low, f64::from(view.lines) - low);
    let mut found = 0;
    for own in (0..count).rev() {
        let mut rows = unsafe { *shown.add(own) };
        while rows != 0 {
            let row = 63 - rows.leading_zeros() as usize;
            rows ^= 1 << row;
            let [x, y] = unsafe { *places.add(own * BOX + row) };
            let x = f64::from(x.wrapping_sub(view.origin_x) as i32);
            let y = to_flat(y) - f64::from(view.origin_y);
            let w = c * x + f * y + i;
            let column = (a * x + d * y + g) / w;
            let line = (b * x + e * y + h) / w;
            let is_inside = column >= low && column < right && line >= low && line < bottom;
            if w < view.near || !is_inside {
                continue;
            }
            let (at_x, at_y) = (column as usize, line as usize);
            unsafe {
                if is_near(view, tiles, [at_x, at_x, at_y, at_y]) {
                    *out.add(found) = (own * BOX + row) as u32;
                    *pixels.add(found) = [column as f32, line as f32];
                    found += 1;
                }
            }
        }
    }
    found
}

/// Lines with a pixel whose middle is this close to a mark, and the way to each side of the mark on every line.
#[inline(always)]
fn visit_lines(
    [x, y]: [f32; 2],
    radius: f32,
    mut visit: impl FnMut(usize, f32, f32, f32) -> bool,
) -> bool {
    // The numbers are never below zero, since there is room around the view.
    for line in ceil(y - radius - 0.5)..(y + radius + 0.5) as usize {
        let height = line as f32 + 0.5 - y;
        let way = f32x4_extract_lane::<0>(f32x4_sqrt(f32x4_splat(
            (radius * radius - height * height).max(0.0),
        )));
        if visit(line, height, x - way, x + way) {
            return true;
        }
    }
    false
}

#[inline(always)]
fn ceil(value: f32) -> usize {
    let whole = value as usize;
    whole + usize::from(whole as f32 != value)
}

/// Whether a mark shows something in one of the pixels that it reaches.
#[inline(always)]
unsafe fn is_visible(view: &View, left: *const u8, at: [f32; 2], radius: f32) -> bool {
    visit_lines(at, radius, |line, _, first, last| {
        let (from, to) = (ceil(first - 0.5), (last + 0.5) as usize);
        let mut open = u8x16_splat(0);
        for part in (from..to).step_by(LANES) {
            unsafe {
                let own = v128_load(left.add(line * view.columns as usize + part).cast());
                open = v128_or(open, v128_and(own, first_bytes((to - part).min(LANES))));
            }
        }
        v128_any_true(open)
    })
}

/// Takes the light of a mark from its pixels. `full` is for the ones that it covers completely. Edges are smooth, so
/// the ones around them get a part of it, up to `most`.
#[inline(always)]
unsafe fn cover(
    view: &View,
    left: *mut u8,
    [x, y]: [f32; 2],
    covered: f32,
    most: f32,
    opacity: f32,
    full: u8,
) {
    let (end, most, full) = (
        f32x4_splat(covered + 0.5),
        f32x4_splat(most.min(1.0)),
        f32x4_splat(full.into()),
    );
    let (one, opacity) = (f32x4_splat(1.0), f32x4_splat(opacity));
    visit_lines([x, y], covered + 0.5, |line, height, first, last| {
        let (from, to) = (first as usize, (last + 0.5) as usize);
        let height = f32x4_splat(height * height);
        for part in (from..to).step_by(LANES) {
            let start = part as f32 + 0.5 - x;
            let four = |lane: f32| {
                let way = f32x4_add(f32x4_splat(start + lane), f32x4(0.0, 1.0, 2.0, 3.0));
                let distance = f32x4_sqrt(f32x4_add(f32x4_mul(way, way), height));
                let share =
                    f32x4_pmin(most, f32x4_pmax(f32x4_splat(0.0), f32x4_sub(end, distance)));
                // The first parts of the logarithm, which are less than all of it.
                let alpha = f32x4_mul(share, opacity);
                let square = f32x4_mul(alpha, alpha);
                let depth = f32x4_add(
                    f32x4_add(alpha, f32x4_mul(square, f32x4_splat(0.5))),
                    f32x4_mul(f32x4_mul(square, alpha), f32x4_splat(1.0 / 3.0)),
                );
                let part = f32x4_mul(depth, f32x4_splat(DEPTH_PER_LOG));
                i32x4_trunc_sat_f32x4(v128_bitselect(full, part, f32x4_ge(share, one)))
            };
            let own = u8x16_narrow_i16x8(
                i16x8_narrow_i32x4(four(0.0), four(4.0)),
                i16x8_narrow_i32x4(four(8.0), four(12.0)),
            );
            unsafe {
                let cells = left.add(line * view.columns as usize + part).cast();
                v128_store(cells, u8x16_sub_sat(v128_load(cells), own));
            }
        }
        false
    });
}

/// Goes through marks from the front to the back, and lists the ones that show. `left` has what each pixel needs until
/// nothing shows behind it, and `looks` the color and the style of each mark.
pub unsafe fn hide(
    view: &View,
    left: *mut u8,
    pixels: *const [f32; 2],
    looks: *const [u32; 2],
    count: usize,
    out: *mut u32,
) -> usize {
    let mut found = 0;
    for mark in 0..count {
        let (at, [color, style]) = unsafe { (*pixels.add(mark), *looks.add(mark)) };
        let radius = ((style & 4095) as f32 * view.step).max(1.0) + view.halo;
        let shape = (style >> 12 & 7) as usize;
        let opacity = color >> 24;
        // Half a pixel more, since edges are smooth.
        let reach = radius * view.reaches[shape] + 0.5;
        if opacity == 0 || !unsafe { is_visible(view, left, at, reach) } {
            continue;
        }
        unsafe {
            *out.add(found) = mark as u32;
            cover(
                view,
                left,
                at,
                radius * view.covers[shape],
                radius * view.depths[shape] + 0.5,
                opacity as f32 / 255.0 * view.opacity,
                view.layers[opacity as usize],
            );
        }
        found += 1;
    }
    found
}
