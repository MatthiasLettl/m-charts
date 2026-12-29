//! Lines between two columns: their values in 16 bits for a graphics card, and how many there are in each cell of a table.
use crate::values::*;
use crate::{BLOCK, Mask, RowNumbers};
use core::arch::wasm32::*;
use core::ops::Range;

/// Positions `(value - origin) * scale + offset` along a column.
#[repr(C)]
pub struct Steps {
    origin: f64,
    scale: f64,
    offset: f64,
    /// Positions between both ends are entries of the table. The others only tell the side.
    low: f64,
    high: f64,
    above: u32,
    kind: u32,
}

/// The same numbers in all lanes, so that they stay in registers.
struct Places {
    origin: v128,
    scale: v128,
    offset: v128,
    low: v128,
    high: v128,
    above: v128,
    below: v128,
    missing: v128,
    whole: v128,
}

impl Places {
    fn new(steps: &Steps) -> Self {
        Self {
            origin: f64x2_splat(steps.origin),
            scale: f64x2_splat(steps.scale),
            offset: f64x2_splat(steps.offset),
            low: f64x2_splat(steps.low),
            high: f64x2_splat(steps.high),
            above: u32x4_splat(steps.above),
            below: once(u32x4_splat(2)),
            missing: once(f64x2_splat(1.0)),
            whole: once(f64x2_splat(4_503_599_627_370_496.0)),
        }
    }

    /// Positions of two rows, NaN for values that are not finite.
    #[inline(always)]
    fn place(&self, value: v128) -> v128 {
        let from_origin = f64x2_sub(value, self.origin);
        let position = f64x2_add(f64x2_mul(from_origin, self.scale), self.offset);
        f64x2_add(position, f64x2_mul(position, f64x2_splat(0.0)))
    }

    /// Entries of four rows: one for a missing value, two below, `above`, or a step in between.
    #[inline(always)]
    unsafe fn entries(&self, values: *const u8, kind: u32, four: usize) -> v128 {
        let place = |two: usize| {
            let position = self.place(unsafe { read2(values, kind, two) });
            // NaN is not larger than one.
            let entry = f64x2_floor(f64x2_pmax(self.missing, position));
            (
                f64x2_add(entry, self.whole),
                f64x2_lt(position, self.low),
                f64x2_gt(position, self.high),
            )
        };
        let ((a, below_a, above_a), (b, below_b, above_b)) = (place(four * 2), place(four * 2 + 1));
        let entry = v128_bitselect(self.below, join(a, b), join(below_a, below_b));
        v128_bitselect(self.above, entry, join(above_a, above_b))
    }
}

#[repr(C)]
pub struct Lines {
    a: Steps,
    b: Steps,
    /// Entries of the first column, which is the length of a line of the table.
    width: u32,
    table: *mut u32,
    /// Zero for tables with one count per cell. The others have four sums, of a column or with two of painted colors.
    pub has_colors: u32,
    /// The column with a color for each row.
    pub colors: u32,
    /// How many bits each part of a color loses beyond the 16 of its weight.
    color_shift: u32,
}

/// The values of two rows as 64-bit floats.
#[inline(always)]
unsafe fn read2(values: *const u8, kind: u32, two: usize) -> v128 {
    unsafe {
        if kind == F64 {
            v128_load(values.cast::<v128>().add(two))
        } else {
            f64x2_promote_low_f32x4(v128_load64_zero(values.cast::<u64>().add(two)))
        }
    }
}

/// Columns of other types become 64-bit floats first.
fn as_floats(values: *const u8, kind: u32, rows: usize, room: usize) -> (*const u8, u32) {
    if kind == F32 {
        (values, F32)
    } else {
        (widen(values, kind, rows, room).cast(), F64)
    }
}

/// Writes the positions as whole numbers up to 65534, two rows per word, and 65535 for values that are not finite.
/// Returns whether a position had to move to an end.
pub unsafe fn pack(values: *const u8, steps: &Steps, rows: usize, out: *mut u32) -> bool {
    let (values, kind) = as_floats(values, steps.kind, rows, 0);
    let places = Places::new(steps);
    let last = f64x2_splat(65535f64.next_down());
    let mut moved = f64x2_splat(0.0);
    let mut four = |values: *const u8, kind: u32, four: usize| {
        let mut place = |two: usize| {
            let position = places.place(unsafe { read2(values, kind, two) });
            let inside = f64x2_pmax(f64x2_splat(0.0), f64x2_pmin(last, position));
            let is_missing = f64x2_ne(position, position);
            moved = v128_or(moved, v128_xor(f64x2_ne(inside, position), is_missing));
            (inside, is_missing)
        };
        let ((low, no_low), (high, no_high)) = (place(four * 2), place(four * 2 + 1));
        let missing = v128_and(join(no_low, no_high), u32x4_splat(65535));
        v128_or(truncate(low, high), missing)
    };
    let out = out.cast::<v128>();
    for eight in 0..rows / 8 {
        let value = u16x8_narrow_i32x4(
            four(values, kind, eight * 2),
            four(values, kind, eight * 2 + 1),
        );
        unsafe { v128_store(out.add(eight), value) };
    }
    if !rows.is_multiple_of(8) {
        // What follows the last row is left from another block.
        let first = rows / 8 * 8;
        let rest: [f64; 8] = core::array::from_fn(|at| {
            if first + at < rows {
                unsafe { read(values, kind, first + at) }
            } else {
                f64::NAN
            }
        });
        let rest = rest.as_ptr().cast();
        let value = u16x8_narrow_i32x4(four(rest, F64, 0), four(rest, F64, 1));
        unsafe { v128_store(out.add(rows / 8), value) };
    }
    v128_any_true(moved)
}

/// Entries that many rows of a block share. A processor that adds to the same cell again and again has to wait for itself,
/// so the cells between two such entries get several counters, which rows take in turn.
const SHARED: usize = 32;
const TURNS: usize = 8;
/// One row of this many is looked at to find them. An entry needs `SHARED_LOOKS` of these rows, and both columns together
/// need as many rows with two of them.
const LOOK_AT: usize = 32;
const LOOKS: usize = BLOCK / LOOK_AT;
const SHARED_LOOKS: u8 = (LOOKS / SHARED) as u8;
/// Longer sides of a table have no shared entries.
const SIDE: usize = 1 << 14;

struct Shared {
    /// For each entry of both columns its number, or zero.
    numbers: [[u8; SIDE]; 2],
    entries: [[u16; SHARED + 1]; 2],
    /// Four sums per cell, or one.
    counters: [u32; (SHARED + 1) * (SHARED + 1) * TURNS * 4],
}

static mut SHARED_ENTRIES: Shared = Shared {
    numbers: [[0; SIDE]; 2],
    entries: [[0; SHARED + 1]; 2],
    counters: [0; (SHARED + 1) * (SHARED + 1) * TURNS * 4],
};

impl Shared {
    /// Gives a number to each shared entry of a column. Returns one more than there are.
    fn number(&mut self, column: usize, looks: &[u16]) -> usize {
        let (numbers, entries) = (&mut self.numbers[column], &mut self.entries[column]);
        let mut count = 1;
        for &entry in looks {
            // First the numbers count the rows.
            let seen = &mut numbers[usize::from(entry)];
            *seen = seen.saturating_add(1);
            if *seen == SHARED_LOOKS && count <= SHARED {
                entries[count] = entry;
                count += 1;
            }
        }
        looks
            .iter()
            .for_each(|&entry| numbers[usize::from(entry)] = 0);
        for (number, &entry) in entries[..count].iter().enumerate().skip(1) {
            numbers[usize::from(entry)] = number as u8;
        }
        count
    }

    fn forget(&mut self, counts: [usize; 2]) {
        for (column, count) in counts.into_iter().enumerate() {
            for &entry in &self.entries[column][1..count] {
                self.numbers[column][usize::from(entry)] = 0;
            }
        }
    }
}

/// Behind the sums of colors are the same ones in 16 bits, which take half the room in the caches. They are added to the
/// others before one of them gets too large.
unsafe fn small_table(table: *mut u32, cells: usize) -> *mut u64 {
    unsafe { table.add(cells * 4).cast() }
}

#[inline(always)]
unsafe fn widen_cell(table: *mut u32, small: *mut u64, cell: usize) {
    unsafe {
        let (sums, small) = (table.cast::<v128>().add(cell), small.add(cell));
        v128_store(
            sums,
            i32x4_add(v128_load(sums), i32x4_load_extend_u16x4(small.cast())),
        );
        *small = 0;
    }
}

/// Adds all small sums to the others.
pub unsafe fn widen_table(table: *mut u32, cells: usize) {
    let small = unsafe { small_table(table, cells) };
    (0..cells).for_each(|cell| unsafe { widen_cell(table, small, cell) });
}

/// Whether at most `limit` cells of a table have lines.
pub unsafe fn has_few_cells(
    table: *const u32,
    cells: usize,
    channels: usize,
    limit: usize,
) -> bool {
    let mut count = 0;
    for start in (0..cells).step_by(1024) {
        for cell in start..cells.min(start + 1024) {
            // Alpha is the last sum of a cell.
            count += usize::from(unsafe { *table.add(cell * channels + channels - 1) } != 0);
        }
        if count > limit {
            return false;
        }
    }
    true
}

/// Cells with many lines, which stay out of the sums: the number of each one, followed by its counts.
#[repr(C)]
pub struct Heavy {
    count: u32,
    cells: [u32; MAX_HEAVY * 5],
}

/// As `MAX_HEAVY_CELLS` in `rowKernels.ts`.
const MAX_HEAVY: usize = 1 << 16;

/// As `sumLineTable`: turns counts into sums over all entries to the lower left, for some lines of a table.
/// Cells with `threshold` lines or more are heavy.
pub unsafe fn sum(
    table: *mut u32,
    width: usize,
    channels: usize,
    lines: Range<usize>,
    threshold: u32,
    heavy: &mut Heavy,
) {
    let mut count = heavy.count as usize;
    let cells = heavy.cells.as_mut_ptr();
    for cell in lines.filter(|&line| line > 0).map(|line| line * width) {
        if channels == 1 {
            let mut run = 0u32;
            for at in cell..cell + width {
                unsafe {
                    let lines = *table.add(at);
                    if lines >= threshold && count < MAX_HEAVY {
                        *cells.add(count * 2) = at as u32;
                        *cells.add(count * 2 + 1) = lines;
                        count += 1;
                    } else {
                        run = run.wrapping_add(lines);
                    }
                    *table.add(at) = run.wrapping_add(*table.add(at - width));
                }
            }
            continue;
        }
        let table = table.cast::<v128>();
        let mut run = u32x4_splat(0);
        for at in cell..cell + width {
            unsafe {
                let sums = v128_load(table.add(at));
                if u32x4_extract_lane::<3>(sums) >= threshold && count < MAX_HEAVY {
                    *cells.add(count * 5) = at as u32;
                    v128_store(cells.add(count * 5 + 1).cast(), sums);
                    count += 1;
                } else {
                    run = i32x4_add(run, sums);
                }
                v128_store(
                    table.add(at),
                    i32x4_add(run, v128_load(table.add(at - width))),
                );
            }
        }
    }
    heavy.count = count as u32;
}

/// Adds the marked rows to their cells. `first` is the number of the first row.
pub unsafe fn count(
    a: *const u8,
    b: *const u8,
    colors: *const u32,
    lines: &Lines,
    numbers: RowNumbers,
    rows: usize,
    mask: &Mask,
) {
    let (a, kind_a) = as_floats(a, lines.a.kind, rows, 0);
    let (b, kind_b) = as_floats(b, lines.b.kind, rows, 1);
    let (places_a, places_b) = (Places::new(&lines.a), Places::new(&lines.b));
    let has_colors = lines.has_colors != 0;
    let channels = if has_colors { 4 } else { 1 };
    let width = u32x4_splat(lines.width);
    let table = lines.table;
    let small = unsafe { small_table(table, lines.width as usize * (lines.b.above as usize + 1)) };

    let shared = unsafe { &mut SHARED_ENTRIES };
    let mut counts = [1; 2];
    if (lines.a.above.max(lines.b.above) as usize) < SIDE {
        let look_count = rows / LOOK_AT;
        let look = |places: &Places, values, kind| {
            core::array::from_fn::<u16, LOOKS, _>(|at| {
                // At another place each time, as rows can repeat after a few.
                let four = (at * LOOK_AT + (at * 13) % LOOK_AT) / 4;
                if at < look_count {
                    u32x4_extract_lane::<0>(unsafe { places.entries(values, kind, four) }) as u16
                } else {
                    0
                }
            })
        };
        let looks = [look(&places_a, a, kind_a), look(&places_b, b, kind_b)];
        counts = [0, 1].map(|column| shared.number(column, &looks[column][..look_count]));
        let has_two = |at: &usize| {
            (0..2).all(|column| shared.numbers[column][usize::from(looks[column][*at])] != 0)
        };
        if (0..look_count).filter(has_two).count() < usize::from(SHARED_LOOKS) {
            shared.forget(counts);
            counts = [1; 2];
        }
    }
    let [count_a, count_b] = counts;
    let is_shared = count_a > 1;
    let counters = shared.counters.as_mut_ptr();
    // Few cells with many rows stay in the caches in any case.
    let (start, size) = match (has_colors, is_shared) {
        (false, _) => (table, 2),
        (true, true) => (table, 4),
        (true, false) => (small.cast(), 3),
    };

    let weights = Weights::new(16 + lines.color_shift, numbers);
    let mut cells = [table; 32];
    let mut entries = [[0u32; 32]; 2];
    for (at, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if bits == 0 {
            continue;
        }
        for four in 0..8 {
            unsafe {
                let column = places_a.entries(a, kind_a, at * 8 + four);
                let line = places_b.entries(b, kind_b, at * 8 + four);
                let cell = i32x4_add(i32x4_mul(line, width), column);
                let bytes = u32x4_shl(cell, size);
                let store = |out: *mut v128, value| v128_store(out.add(four), value);
                store(
                    cells.as_mut_ptr().cast(),
                    i32x4_add(bytes, u32x4_splat(start as u32)),
                );
                if is_shared {
                    store(entries[0].as_mut_ptr().cast(), column);
                    store(entries[1].as_mut_ptr().cast(), line);
                }
            }
        }
        if is_shared {
            for (row, cell) in cells.iter_mut().enumerate() {
                let number = |column: usize| unsafe {
                    let entry = entries[column][row] as usize;
                    usize::from(*shared.numbers[column].get_unchecked(entry))
                };
                let (column, line) = (number(0), number(1));
                let counter = (line * count_a + column) * TURNS + row % TURNS;
                // No branch, as the processor could not tell its way in advance.
                let own = counters.wrapping_add(counter * channels);
                *cell = if (column != 0) & (line != 0) {
                    own
                } else {
                    *cell
                };
            }
        }
        if !has_colors {
            for_each(bits, |row| unsafe { *cells[row] += 1 });
            continue;
        }
        let mut sums = [0u64; 32];
        for four in 0..8 {
            let row = at * 32 + four * 4;
            let (low, high) = weights.weigh(unsafe { v128_load(colors.add(row).cast()) }, row);
            let out = sums[four * 4..four * 4 + 4].as_mut_ptr().cast::<v128>();
            unsafe {
                v128_store(out, low);
                v128_store(out.add(1), high);
            }
        }
        if is_shared {
            for_each(bits, |row| unsafe {
                let cell = cells[row].cast::<v128>();
                let sum = i32x4_load_extend_u16x4((&raw const sums[row]).cast());
                v128_store(cell, i32x4_add(v128_load(cell), sum));
            });
            continue;
        }
        let mut seen = 0;
        for_each(bits, |row| unsafe {
            // None of the four parts gets larger than its 16 bits, so one sum is enough.
            let cell = cells[row].cast::<u64>();
            *cell += sums[row];
            seen |= *cell;
        });
        // Alpha is the largest of the four. All rows of a word add less to it than what is left with its first bit.
        if seen >> 63 == 1 {
            for_each(bits, |row| unsafe {
                let cell = cells[row].cast::<u64>();
                if *cell >> 63 == 1 {
                    widen_cell(table, small, (cell as usize - small as usize) / 8);
                }
            });
        }
    }
    if !is_shared {
        return;
    }
    for line in 1..count_b {
        for column in 1..count_a {
            let cell = u32::from(shared.entries[1][line]) * lines.width
                + u32::from(shared.entries[0][column]);
            let own = (line * count_a + column) * TURNS;
            for at in 0..TURNS * channels {
                let counter = &mut shared.counters[own * channels + at];
                unsafe { *table.add(cell as usize * channels + at % channels) += *counter };
                *counter = 0;
            }
        }
    }
    shared.forget(counts);
}

/// What the color of a row adds to the four sums of a cell, in 16 bits each: its parts times its alpha, and that.
struct Weights {
    shift: u32,
    numbers: RowNumbers,
    byte: v128,
    one: v128,
    spread: v128,
}

impl Weights {
    fn new(shift: u32, numbers: RowNumbers) -> Self {
        Self {
            shift,
            numbers,
            byte: once(u32x4_splat(255)),
            one: once(u32x4_splat(1)),
            spread: once(u32x4_splat(0x9e37_79b1)),
        }
    }

    /// Two times two of the four rows from `row` on.
    #[inline(always)]
    fn weigh(&self, color: v128, row: usize) -> (v128, v128) {
        let alpha = u32x4_shr(color, 24);
        let weight = i32x4_add(i32x4_add(u32x4_shl(alpha, 8), alpha), self.one);
        // As in `countColoredLines`: every row rounds at another place.
        let place = i32x4_mul(self.numbers.get4(row), self.spread);
        let place = u32x4_shl(u32x4_shr(place, 40 - self.shift), 8);
        let add = |part: v128| {
            let sum = i32x4_add(i32x4_mul(part, weight), place);
            u32x4_shr(sum, self.shift)
        };
        let part = |shift: u32| add(v128_and(u32x4_shr(color, shift), self.byte));
        let pair = |first: v128, second: v128| {
            let pair = v128_or(first, u32x4_shl(second, 16));
            // A row without a color adds nothing.
            v128_andnot(pair, i32x4_eq(alpha, i32x4_splat(0)))
        };
        let (first, second) = (pair(part(0), part(8)), pair(part(16), add(self.byte)));
        (
            i32x4_shuffle::<0, 4, 1, 5>(first, second),
            i32x4_shuffle::<2, 6, 3, 7>(first, second),
        )
    }
}

/// Calls `run` for each of the marked rows of a word.
#[inline(always)]
fn for_each(mut bits: u32, mut run: impl FnMut(usize)) {
    if bits == u32::MAX {
        (0..32).for_each(run);
        return;
    }
    while bits != 0 {
        run(bits.trailing_zeros() as usize);
        bits &= bits - 1;
    }
}
