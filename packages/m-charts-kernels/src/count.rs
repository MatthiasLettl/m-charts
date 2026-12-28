//! Sorts values into cells and counts them.
use crate::paint::{Painted, write4};
use crate::values::*;
use crate::{BLOCK, Mask, RowNumbers, spread4};
use core::arch::wasm32::*;

/// Cells between ascending `starts`. A value is in the cell of the last start that is not above it.
///
/// Rounding never changes the order of two values, so a value is above a start
/// if its position is, and only for the same position they have to be compared.
/// The host finds the positions of the starts with the same calculation. When
/// they are at most `margin` away from whole numbers, those are the cells.
/// Else a `guide` has a cell for each position that is at most `steps` too low.
/// For types of up to 16 bits, it has the cell of each value.
#[repr(C)]
pub struct Cells {
    /// Values below the first start or from the last start on are in cell zero, as are those without a number.
    first: f64,
    last: f64,
    low: f64,
    scale: f64,
    /// Zero without regular positions.
    margin: f64,
    guide: *const u32,
    /// The last position.
    end: i32,
    /// With the precision of the column, and a NaN after the last one.
    starts: *const u8,
    steps: u32,
}

/// Counts for each class of each cell, and for each cell the marked rows.
#[repr(C)]
pub struct Tally {
    pub cells: Cells,
    /// Without classes, four rows write to four tables, so that equal values do not wait for each other. Else each
    /// class of each cell has a `Place`.
    counts: *mut u32,
    /// Zero when the rows have no classes.
    classes: u32,
    marked: *mut u32,
    /// The type of the classes, and one more than the place of their column. That is zero when they are painted.
    pub class_kind: u32,
    pub class_column: u32,
}

/// All about the rows of a class in a cell, so that a row only needs one place in the memory.
#[repr(C)]
struct Place {
    /// The smallest value and its first row.
    first_value: f64,
    count: u32,
    first_row: u32,
}

/// Four values.
trait Four: Copy {
    unsafe fn read(values: *const u8, four: usize) -> Self;
    /// The whole number below the position, which can be moved a bit.
    fn place(self, cells: &Cells, change: f64) -> v128;
    fn is_inside(self, cells: &Cells) -> v128;
    /// Whether each value belongs to a cell after this one.
    unsafe fn is_after(self, cells: &Cells, cell: v128) -> v128;
}

#[derive(Clone, Copy)]
struct Floats(v128);
#[derive(Clone, Copy)]
struct Doubles(v128, v128);

impl Four for Floats {
    #[inline(always)]
    unsafe fn read(values: *const u8, four: usize) -> Self {
        Self(unsafe { v128_load(values.cast::<v128>().add(four)) })
    }

    #[inline(always)]
    fn place(self, cells: &Cells, change: f64) -> v128 {
        let distance = f32x4_sub(self.0, f32x4_splat(cells.low as f32));
        let position = f32x4_mul(distance, f32x4_splat(cells.scale as f32));
        i32x4_trunc_sat_f32x4(f32x4_add(position, f32x4_splat(change as f32)))
    }

    #[inline(always)]
    fn is_inside(self, cells: &Cells) -> v128 {
        let is_from = f32x4_ge(self.0, f32x4_splat(cells.first as f32));
        v128_and(is_from, f32x4_lt(self.0, f32x4_splat(cells.last as f32)))
    }

    #[inline(always)]
    unsafe fn is_after(self, cells: &Cells, cell: v128) -> v128 {
        f32x4_ge(self.0, unsafe { gather(cells.starts.cast(), cell) })
    }
}

impl Four for Doubles {
    #[inline(always)]
    unsafe fn read(values: *const u8, four: usize) -> Self {
        let values = values.cast::<v128>();
        unsafe {
            Self(
                v128_load(values.add(four * 2)),
                v128_load(values.add(four * 2 + 1)),
            )
        }
    }

    #[inline(always)]
    fn place(self, cells: &Cells, change: f64) -> v128 {
        let place = |value: v128| {
            let distance = f64x2_sub(value, f64x2_splat(cells.low));
            let position = f64x2_mul(distance, f64x2_splat(cells.scale));
            i32x4_trunc_sat_f64x2_zero(f64x2_add(position, f64x2_splat(change)))
        };
        i64x2_shuffle::<0, 2>(place(self.0), place(self.1))
    }

    #[inline(always)]
    fn is_inside(self, cells: &Cells) -> v128 {
        let is_inside = |value: v128| {
            let is_from = f64x2_ge(value, f64x2_splat(cells.first));
            v128_and(is_from, f64x2_lt(value, f64x2_splat(cells.last)))
        };
        join(is_inside(self.0), is_inside(self.1))
    }

    #[inline(always)]
    unsafe fn is_after(self, cells: &Cells, cell: v128) -> v128 {
        unsafe {
            let start = |at: u32| *cells.starts.cast::<f64>().add(at as usize);
            let low = f64x2(
                start(u32x4_extract_lane::<0>(cell)),
                start(u32x4_extract_lane::<1>(cell)),
            );
            let high = f64x2(
                start(u32x4_extract_lane::<2>(cell)),
                start(u32x4_extract_lane::<3>(cell)),
            );
            join(f64x2_ge(self.0, low), f64x2_ge(self.1, high))
        }
    }
}

/// Rows of a place that a tooltip shows.
const FIRST_ROWS: u32 = 5;

/// Counts for each number that a painting can give to a row, and the first and the last rows with it.
#[repr(C)]
pub struct Places {
    counts: *mut u32,
    first_rows: *mut u32,
    last_rows: *mut u32,
}

pub unsafe fn places(
    places: &Places,
    numbers: RowNumbers,
    rows: usize,
    mask: &Mask,
    painted: &Painted,
) {
    let mut add = |row: usize| unsafe {
        let place = painted[row] as usize;
        let count = *places.counts.add(place);
        *places.counts.add(place) = count + 1;
        let row = numbers.get(row);
        if count < FIRST_ROWS {
            *places
                .first_rows
                .add(place * FIRST_ROWS as usize + count as usize) = row;
        }
        *places.last_rows.add(place) = row;
    };
    for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if bits == u32::MAX {
            (word * 32..word * 32 + 32).for_each(&mut add);
            continue;
        }
        let mut rest = bits;
        while rest != 0 {
            add(word * 32 + rest.trailing_zeros() as usize);
            rest &= rest - 1;
        }
    }
}

/// Clears the rows whose number has a zero in `marks`.
pub unsafe fn keep_marked(marks: *const u32, rows: usize, mask: &mut Mask, painted: &Painted) {
    for (word, bits) in mask[..rows.div_ceil(32)].iter_mut().enumerate() {
        let mut rest = *bits;
        while rest != 0 {
            let bit = rest.trailing_zeros();
            let place = painted[word * 32 + bit as usize];
            let is_marked = unsafe { *marks.add(place as usize / 32) } >> (place % 32) & 1;
            *bits &= !((is_marked ^ 1) << bit);
            rest &= rest - 1;
        }
    }
}

/// Goes from the last row to the first, and clears those whose number has `limit` rows already. Counts all others.
pub unsafe fn keep_latest(
    counts: *mut u8,
    limit: u8,
    rows: usize,
    mask: &mut Mask,
    painted: &Painted,
) {
    for (word, bits) in mask[..rows.div_ceil(32)].iter_mut().enumerate().rev() {
        let mut rest = *bits;
        while rest != 0 {
            let bit = rest.ilog2();
            rest ^= 1 << bit;
            let count = unsafe { &mut *counts.add(painted[word * 32 + bit as usize] as usize) };
            let is_open = *count < limit;
            *count += u8::from(is_open);
            *bits &= !(u32::from(!is_open) << bit);
        }
    }
}

#[inline(always)]
unsafe fn gather(from: *const u32, at: v128) -> v128 {
    unsafe {
        let value = v128_load32_zero(from.add(u32x4_extract_lane::<0>(at) as usize));
        let value = v128_load32_lane::<1>(value, from.add(u32x4_extract_lane::<1>(at) as usize));
        let value = v128_load32_lane::<2>(value, from.add(u32x4_extract_lane::<2>(at) as usize));
        v128_load32_lane::<3>(value, from.add(u32x4_extract_lane::<3>(at) as usize))
    }
}

unsafe fn find_words<T: Four>(
    values: *const u8,
    cells: &Cells,
    words: impl Iterator<Item = usize>,
    out: *mut v128,
) {
    // Position zero is only for cell zero.
    let place = |value: T, change: f64| {
        let place = value.place(cells, change);
        i32x4_max(i32x4_splat(1), i32x4_min(i32x4_splat(cells.end), place))
    };
    let is_regular = cells.margin > 0.0;
    for word in words {
        let fours = word * 8..word * 8 + 8;
        unsafe {
            if is_regular {
                let mut is_close = u32x4_splat(0);
                for four in fours.clone() {
                    let value = T::read(values, four);
                    let cell = place(value, -cells.margin);
                    is_close = v128_or(is_close, v128_xor(cell, place(value, cells.margin)));
                    v128_store(out.add(four), v128_and(cell, value.is_inside(cells)));
                }
                if !v128_any_true(is_close) {
                    continue;
                }
            }
            for four in fours {
                let value = T::read(values, four);
                let mut cell = place(value, -cells.margin);
                if !is_regular {
                    cell = gather(cells.guide, cell);
                }
                for _ in 0..cells.steps {
                    cell = i32x4_sub(cell, value.is_after(cells, cell));
                }
                v128_store(out.add(four), v128_and(cell, value.is_inside(cells)));
            }
        }
    }
}

#[repr(C, align(16))]
struct Found(Painted);
static mut FOUND: Found = Found([0; BLOCK]);

/// Finds the cells of the rows that belong to each word of a mask. Skips words without a row.
pub unsafe fn find(
    values: *const u8,
    kind: u32,
    cells: &Cells,
    rows: usize,
    mask: &Mask,
) -> &'static mut Painted {
    let out = unsafe { &mut FOUND.0 };
    let words = mask[..rows.div_ceil(32)].iter().enumerate();
    let words = words.filter(|(_, bits)| **bits != 0).map(|(at, _)| at);
    macro_rules! table {
        ($type:ty) => {
            for word in words {
                for row in word * 32..word * 32 + 32 {
                    unsafe {
                        let value = *values.cast::<$type>().add(row);
                        let index = i32::from(value) - i32::from(<$type>::MIN);
                        out[row] = *cells.guide.add(index as usize);
                    }
                }
            }
        };
    }
    match kind {
        U8 => table!(u8),
        I8 => table!(i8),
        U16 => table!(u16),
        I16 => table!(i16),
        F32 => unsafe { find_words::<Floats>(values, cells, words, out.as_mut_ptr().cast()) },
        _ => {
            let values = widen(values, kind, rows, 0).cast();
            unsafe { find_words::<Doubles>(values, cells, words, out.as_mut_ptr().cast()) }
        }
    }
    out
}

/// Writes the cell of each marked row times a factor and counted from `first`, or adds that.
pub unsafe fn paint(
    values: *const u8,
    kind: u32,
    cells: &Cells,
    (factor, first, is_added): (u32, u32, bool),
    rows: usize,
    mask: &Mask,
    out: &mut Painted,
) {
    let found = unsafe { find(values, kind, cells, rows, mask) }
        .as_ptr()
        .cast::<v128>();
    let out = out.as_mut_ptr().cast::<v128>();
    let (factor, first) = (u32x4_splat(factor), u32x4_splat(first));
    let kept = u32x4_splat(if is_added { u32::MAX } else { 0 });
    for (at, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        for four in 0..8 {
            unsafe {
                let out = out.add(at * 8 + four);
                let cell = i32x4_mul(v128_load(found.add(at * 8 + four)), factor);
                let change = i32x4_add(cell, first);
                let value = i32x4_add(change, v128_and(v128_load(out), kept));
                write4(out, bits >> (four * 4), value);
            }
        }
    }
}

/// Counts how often each number of 8 or 16 bits occurs.
pub unsafe fn numbers(values: *const u8, kind: u32, rows: usize, mask: &Mask, counts: *mut u32) {
    macro_rules! count {
        ($type:ty, $sign:literal) => {
            for (at, &word) in mask[..rows.div_ceil(32)].iter().enumerate() {
                if word == 0 {
                    continue;
                }
                let is_whole = word == u32::MAX;
                for row in 0..32 {
                    unsafe {
                        let value = *values.cast::<$type>().add(at * 32 + row) ^ $sign;
                        let step = if is_whole { 1 } else { word >> row & 1 };
                        *counts.add(value as usize) += step;
                    }
                }
            }
        };
    }
    match kind {
        U8 => count!(u8, 0),
        I8 => count!(u8, 0x80),
        U16 => count!(u16, 0),
        _ => count!(u16, 0x8000),
    }
}

/// `marked` are the rows to count once more.
pub unsafe fn tally(
    values: *const u8,
    kind: u32,
    tally: &Tally,
    (numbers, rows): (RowNumbers, usize),
    mask: &Mask,
    marked: Option<&Mask>,
    classes: *const u8,
) {
    unsafe {
        let found = find(values, kind, &tally.cells, rows, mask);
        if let Some(marked) = marked {
            for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
                for_bits(marked[word] & bits, |bit| {
                    *tally.marked.add(found[word * 32 + bit] as usize) += 1;
                });
            }
        }
        if tally.classes == 0 {
            count_cells(found, rows, mask, tally.counts);
            return;
        }
        let wide = widen(values, kind, rows, 0);
        let places = tally.counts.cast::<Place>();
        macro_rules! count {
            ($type:ty) => {
                for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
                    for_bits(bits, |bit| {
                        let row = word * 32 + bit;
                        let class = *classes.cast::<$type>().add(row) as usize;
                        let cell = *found.get_unchecked(row) as usize;
                        let place = &mut *places.add(cell * tally.classes as usize + class);
                        let value = *wide.add(row);
                        // Colors stack in the order of their first value.
                        if value < place.first_value || place.count == 0 {
                            place.first_value = value;
                            place.first_row = numbers.get(row);
                        }
                        place.count += 1;
                    });
                }
            };
        }
        match tally.class_kind {
            U8 => count!(u8),
            _ => count!(u32),
        }
    }
}

#[inline(always)]
pub fn for_bits(bits: u32, mut run: impl FnMut(usize)) {
    if bits == u32::MAX {
        (0..32).for_each(run);
        return;
    }
    let mut rest = bits;
    while rest != 0 {
        run(rest.trailing_zeros() as usize);
        rest &= rest - 1;
    }
}

unsafe fn count_cells(found: &mut Painted, rows: usize, mask: &Mask, counts: *mut u32) {
    for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if bits == 0 {
            continue;
        }
        let found = found[word * 32..word * 32 + 32].as_mut_ptr();
        unsafe {
            if bits != u32::MAX {
                // Cell zero takes the hidden rows.
                let found = found.cast::<v128>();
                for four in 0..8 {
                    let cell = v128_and(v128_load(found.add(four)), spread4(bits >> (four * 4)));
                    v128_store(found.add(four), cell);
                }
            }
            let pairs = found.cast::<u64>();
            for two in 0..8 {
                let (a, b) = (*pairs.add(two * 2), *pairs.add(two * 2 + 1));
                *counts.add(a as u32 as usize * 4) += 1;
                *counts.add((a >> 32) as usize * 4 + 1) += 1;
                *counts.add(b as u32 as usize * 4 + 2) += 1;
                *counts.add((b >> 32) as usize * 4 + 3) += 1;
            }
        }
    }
}
