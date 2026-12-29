//! Points that others hide, from the front to the back. `m-map/core/pointCulling.ts` explains how.
use crate::path::{is_polar, to_flat};
use core::arch::wasm32::*;
use core::ops::Range;

const LANES: usize = 16;
/// Rows of a box, and boxes that are looked at together.
const GROUP: usize = 64;

/// What a view needs. `hiddenPoints.ts` has the same layout.
#[repr(C, align(16))]
pub struct View {
    /// From steps around the origin to pixels: X, Y and W for X, for Y and for the origin.
    matrix: [f64; 9],
    /// The smallest W in front of the camera.
    near: f64,
    origin_x: u32,
    origin_y: u32,
    /// Pixels of the view with room on all sides, so that marks around it have all of theirs.
    columns: u32,
    lines: u32,
    /// The lines whose pixels are there. Threads share the ones of a view.
    first_line: u32,
    end_line: u32,
    /// Pixels that the largest mark can reach.
    reach: f32,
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

/// Boxes of up to 64 rows, from the front to the back.
#[repr(C)]
pub struct Boxes {
    /// Smallest X, largest X, smallest Y and largest Y of the positions.
    bounds: *const [u32; 4],
    /// Rows of each box that take part.
    counts: *const u8,
    /// Positions and looks of these rows, one box after the other. Later rows of a box are in front.
    places: *const [u32; 2],
    looks: *const [u32; 2],
    /// One bit for each of these rows, set when its mark shows.
    found: *mut u32,
    count: usize,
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

impl View {
    /// The ones of these lines whose pixels are there.
    #[inline(always)]
    fn clip(&self, first: usize, end: usize) -> Range<usize> {
        first.max(self.first_line as usize)..end.min(self.end_line as usize)
    }

    /// Where the pixels of a line start.
    #[inline(always)]
    fn start_of(&self, line: usize) -> usize {
        (line - self.first_line as usize) * self.columns as usize
    }
}

/// Whether something still shows between the first and the last column and line.
#[inline(always)]
unsafe fn has_light(view: &View, left: *const u8, [first, last, top, bottom]: [usize; 4]) -> bool {
    for line in view.clip(top, bottom + 1) {
        for column in (first..=last).step_by(LANES) {
            let own = unsafe { v128_load(left.add(view.start_of(line) + column).cast()) };
            if v128_any_true(v128_and(own, first_bytes((last + 1 - column).min(LANES)))) {
                return true;
            }
        }
    }
    false
}

/// The part of the view where positions between these bounds can be: smallest X, largest X, smallest Y and largest Y. None
/// when they are so far outside that no mark reaches the view.
fn find_place(view: &View, [min_x, max_x, min_y, max_y]: [u32; 4]) -> Option<[f32; 4]> {
    let m = &view.matrix;
    let low = f64::from(view.reach) + 1.0;
    let (right, bottom) = (f64::from(view.columns) - low, f64::from(view.lines) - low);
    let everything = Some([low, right, low, bottom].map(|side| side as f32));
    let (min_x, max_x) = (
        min_x.wrapping_sub(view.origin_x) as i32,
        max_x.wrapping_sub(view.origin_x) as i32,
    );
    if max_x < min_x || is_polar(min_y) || is_polar(max_y) {
        return everything;
    }
    let mut bounds = [f64::MAX, f64::MIN, f64::MAX, f64::MIN];
    for y in [min_y, max_y] {
        let y = f64::from(y) - f64::from(view.origin_y);
        for x in [min_x, max_x] {
            let x = f64::from(x);
            let w = m[2] * x + m[5] * y + m[8];
            if w < view.near {
                return everything;
            }
            let column = (m[0] * x + m[3] * y + m[6]) / w;
            let line = (m[1] * x + m[4] * y + m[7]) / w;
            bounds[0] = bounds[0].min(column);
            bounds[1] = bounds[1].max(column);
            bounds[2] = bounds[2].min(line);
            bounds[3] = bounds[3].max(line);
        }
    }
    let sides = [
        bounds[0].max(low),
        bounds[1].min(right),
        bounds[2].max(low),
        bounds[3].min(bottom),
    ];
    (sides[0] <= sides[1] && sides[2] <= sides[3]).then(|| sides.map(|side| side as f32))
}

/// Lines with a pixel whose middle is this close to a place, and how far that goes to each side on every line.
#[inline(always)]
fn visit_lines(
    view: &View,
    [left, right, top, bottom]: [f32; 4],
    radius: f32,
    mut visit: impl FnMut(usize, f32, f32, f32) -> bool,
) -> bool {
    // The numbers are never below zero, since there is room around the view.
    for line in view.clip(ceil(top - radius - 0.5), (bottom + radius + 0.5) as usize) {
        let middle = line as f32 + 0.5;
        let height = middle - middle.max(top).min(bottom);
        let way = f32x4_extract_lane::<0>(f32x4_sqrt(f32x4_splat(
            (radius * radius - height * height).max(0.0),
        )));
        if visit(line, height, left - way, right + way) {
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

/// Whether something still shows this close to a place.
#[inline(always)]
unsafe fn is_visible(view: &View, left: *const u8, place: [f32; 4], radius: f32) -> bool {
    let [first, last, top, bottom] = place;
    let square = [
        ceil(first - radius - 0.5),
        (last + radius - 0.5) as usize,
        ceil(top - radius - 0.5),
        (bottom + radius - 0.5) as usize,
    ];
    // Quicker, and true for most of the hidden ones.
    if !unsafe { has_light(view, left, square) } {
        return false;
    }
    visit_lines(view, place, radius, |line, _, first, last| {
        let (from, to) = (ceil(first - 0.5), (last + 0.5) as usize);
        to > from && unsafe { has_light(view, left, [from, to - 1, line, line]) }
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
    visit_lines(
        view,
        [x, x, y, y],
        covered + 0.5,
        |line, height, first, last| {
            let (from, to) = (first as usize, (last + 0.5) as usize);
            let height = f32x4_splat(height * height);
            for part in (from..to).step_by(8) {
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
                let own = i16x8_narrow_i32x4(four(0.0), four(4.0));
                unsafe {
                    let cells: *mut u64 = left.add(view.start_of(line) + part).cast();
                    let rest = u8x16_sub_sat(v128_load64_zero(cells), u8x16_narrow_i16x8(own, own));
                    v128_store64_lane::<0>(rest, cells);
                }
            }
            false
        },
    );
}

/// Whether a mark with a position in these bounds can show. Rows that are far apart come without bounds.
unsafe fn is_open(view: &View, left: *const u8, bounds: [u32; 4]) -> bool {
    bounds[2] > bounds[3]
        || find_place(view, bounds)
            .is_some_and(|place| unsafe { is_visible(view, left, place, view.reach) })
}

/// Sets a bit for each of the boxes with these bounds where something still shows.
pub unsafe fn find_open(view: &View, left: *const u8, bounds: &[[u32; 4]], open: &mut [u64]) {
    for (bounds, open) in bounds.chunks(GROUP).zip(open) {
        *open = 0;
        let mut all = [u32::MAX, 0, u32::MAX, 0];
        for own in bounds {
            all = [
                all[0].min(own[0]),
                all[1].max(own[1]),
                all[2].min(own[2]),
                all[3].max(own[3]),
            ];
        }
        if unsafe { is_open(view, left, all) } {
            for (index, own) in bounds.iter().enumerate() {
                *open |= u64::from(unsafe { is_open(view, left, *own) }) << index;
            }
        }
    }
}

/// Marks the ones that show. `left` has what each pixel needs until nothing shows behind it. The marks of a view are the ones
/// of all its lines together, since a mark that does not show there takes nothing from them.
pub unsafe fn hide(view: &View, left: *mut u8, boxes: &Boxes) {
    let bounds = unsafe { core::slice::from_raw_parts(boxes.bounds, boxes.count) };
    let counts = unsafe { core::slice::from_raw_parts(boxes.counts, boxes.count) };
    let rows: usize = counts.iter().map(|count| usize::from(*count)).sum();
    unsafe { core::slice::from_raw_parts_mut(boxes.found, rows.div_ceil(32)) }.fill(0);
    let mut start = 0;
    for (bounds, count) in bounds.iter().zip(counts) {
        let end = start + usize::from(*count);
        unsafe { hide_rows(view, left, boxes, *bounds, start..end) };
        start = end;
    }
}

/// The same for some rows of one box.
unsafe fn hide_rows(
    view: &View,
    left: *mut u8,
    boxes: &Boxes,
    bounds: [u32; 4],
    rows: Range<usize>,
) {
    let [a, b, c, d, e, f, g, h, i] = view.matrix;
    let low = f64::from(view.reach) + 1.0;
    let (right, bottom) = (f64::from(view.columns) - low, f64::from(view.lines) - low);
    // Marks further away do not reach the lines.
    let (first, end) = (
        low.max(f64::from(view.first_line) - low),
        bottom.min(f64::from(view.end_line) + low),
    );
    for (index, mark) in rows.rev().enumerate() {
        // The marks of a small box soon hide all the others in there.
        if index % 8 == 0 && !unsafe { is_open(view, left, bounds) } {
            break;
        }
        let (place, look) = unsafe { (*boxes.places.add(mark), *boxes.looks.add(mark)) };
        let x = f64::from(place[0].wrapping_sub(view.origin_x) as i32);
        let y = to_flat(place[1]) - f64::from(view.origin_y);
        let w = c * x + f * y + i;
        let line = (b * x + e * y + h) / w;
        if w < view.near || !(line >= first && line < end) {
            continue;
        }
        let column = (a * x + d * y + g) / w;
        let [color, style] = look;
        let opacity = color >> 24;
        if !(column >= low && column < right) || opacity == 0 {
            continue;
        }
        let at @ [x, y] = [column as f32, line as f32];
        let radius = ((style & 4095) as f32 * view.step).max(1.0) + view.halo;
        let shape = (style >> 12 & 7) as usize;
        // Half a pixel more, since edges are smooth.
        if !unsafe { is_visible(view, left, [x, x, y, y], radius * view.reaches[shape] + 0.5) } {
            continue;
        }
        unsafe {
            *boxes.found.add(mark / 32) |= 1 << (mark % 32);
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
    }
}
