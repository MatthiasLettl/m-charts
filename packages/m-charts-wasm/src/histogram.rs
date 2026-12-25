//! Passes over all rows of a histogram. The columns stay in JavaScript, which
//! copies one block of rows after the other into `Block` and calls a pass.
//! This is about as fast as a copy of the whole column, without its memory.

use std::cell::RefCell;

const BLOCK_ROWS: usize = 4096;
/// The last code marks a hidden row in JavaScript.
const MAX_COLORS: usize = 255;
const COLOR_SLOTS: usize = 1024;

struct Block {
    always: [u32; BLOCK_ROWS / 32],
    base: [u32; BLOCK_ROWS / 32],
    bins: [i32; BLOCK_ROWS],
    codes: [u8; BLOCK_ROWS],
    colors: [u32; BLOCK_ROWS],
    selected: [u32; BLOCK_ROWS / 32],
    steps: [i32; BLOCK_ROWS],
    values: [f64; BLOCK_ROWS],
}

/// Which values belong to which bin, as `BinGrid` in rowPasses.ts.
#[derive(Clone, Copy, Default)]
struct Grid {
    bin_count: usize,
    first_bin: f64,
    last: f64,
    max: f64,
    min: f64,
    origin: f64,
    size: f64,
}

impl Grid {
    #[inline(always)]
    fn covers(&self, value: f64) -> bool {
        value >= self.min && value <= self.max
    }

    /// Dividing by the size, and not multiplying by its inverse, keeps values
    /// on an edge in the same bin as in TypeScript.
    /// The bin, or one of two places after the last one: for visible rows without
    /// a bin, and for all others. Without branches, since any row can be hidden.
    #[inline(always)]
    fn place(&self, value: f64) -> usize {
        let bin = ((value - self.origin) / self.size).floor() - self.first_bin;
        let is_bin = (bin >= 0.0) & (bin < self.bin_count as f64);
        // From 2^52 on, the last bits of a number are its whole part.
        let whole = (bin + 4_503_599_627_370_496.0).to_bits() as u32;
        let mut place = select(is_bin, whole, self.bin_count as u32);
        place = select(value == self.last, self.bin_count as u32 - 1, place);
        select(self.covers(value), place, self.bin_count as u32 + 1) as usize
    }
}

#[derive(Default)]
struct Passes {
    // Extent of a column.
    is_ascending: bool,
    invalid: u32,
    max: f64,
    min: f64,
    outside: u32,
    previous: f64,
    // Counts by bin and color.
    counts: Vec<u32>,
    color_count: usize,
    dropped: u32,
    first_rows: Vec<u32>,
    first_values: Vec<f64>,
    grid: Grid,
    // Different colors.
    palette: Vec<u32>,
    slots: Vec<u32>,
}

thread_local! {
    static BLOCK: RefCell<Block> = const { RefCell::new(Block {
        always: [0; BLOCK_ROWS / 32],
        base: [0; BLOCK_ROWS / 32],
        bins: [0; BLOCK_ROWS],
        codes: [0; BLOCK_ROWS],
        colors: [0; BLOCK_ROWS],
        selected: [0; BLOCK_ROWS / 32],
        steps: [0; BLOCK_ROWS],
        values: [0.0; BLOCK_ROWS],
    }) };
    static PASSES: RefCell<Passes> = RefCell::new(Passes::default());
}

#[inline(always)]
fn select(condition: bool, yes: u32, no: u32) -> u32 {
    let mask = u32::from(condition).wrapping_neg();
    (yes & mask) | (no & !mask)
}

#[inline(always)]
fn has_bit(words: &[u32], row: usize) -> bool {
    words[row / 32] >> (row % 32) & 1 != 0
}

/// 0 values, 1 base mask, 2 codes, 3 colors, 4 steps, 5 always mask, 6 selected rows, 7 bins.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_block_ptr(part: u32) -> u32 {
    BLOCK.with_borrow(|block| match part {
        0 => block.values.as_ptr() as u32,
        1 => block.base.as_ptr() as u32,
        2 => block.codes.as_ptr() as u32,
        3 => block.colors.as_ptr() as u32,
        4 => block.steps.as_ptr() as u32,
        5 => block.always.as_ptr() as u32,
        6 => block.selected.as_ptr() as u32,
        _ => block.bins.as_ptr() as u32,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_measure_begin() {
    PASSES.with_borrow_mut(|passes| {
        passes.is_ascending = true;
        passes.invalid = 0;
        passes.max = f64::NEG_INFINITY;
        passes.min = f64::INFINITY;
        passes.outside = 0;
        passes.previous = f64::NEG_INFINITY;
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_measure(rows: u32, domain_min: f64, domain_max: f64) {
    BLOCK.with_borrow(|block| {
        PASSES.with_borrow_mut(|passes| {
            let (mut min, mut max) = (passes.min, passes.max);
            let mut previous = passes.previous;
            let mut falls = false;
            for &value in &block.values[..(rows as usize).min(BLOCK_ROWS)] {
                if value >= domain_min && value <= domain_max {
                    min = if value < min { value } else { min };
                    max = if value > max { value } else { max };
                    falls |= value < previous;
                    previous = value;
                } else if value.is_finite() {
                    passes.outside += 1;
                } else {
                    passes.invalid += 1;
                }
            }
            passes.is_ascending &= !falls;
            passes.max = max;
            passes.min = min;
            passes.previous = previous;
        });
    });
}

/// 0 smallest value, 1 largest value, 2 rows without a number, 3 rows outside of the domain, 4 ascending, 5 rows without a bin.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_result(index: u32) -> f64 {
    PASSES.with_borrow(|passes| match index {
        0 => passes.min,
        1 => passes.max,
        2 => passes.invalid as f64,
        3 => passes.outside as f64,
        4 => passes.is_ascending as u32 as f64,
        _ => passes.dropped as f64,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_grid(
    origin: f64,
    size: f64,
    first_bin: f64,
    bin_count: u32,
    min: f64,
    max: f64,
    last: f64,
) {
    PASSES.with_borrow_mut(|passes| {
        passes.grid = Grid {
            bin_count: (bin_count as usize).max(1),
            first_bin,
            last,
            max,
            min,
            origin,
            size,
        };
    });
}

/// Without colors, `color_count` is 0 and the first rows are not kept.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_count_begin(color_count: u32) {
    PASSES.with_borrow_mut(|passes| {
        let places = passes.grid.bin_count + 2;
        let colored = places * color_count as usize;
        passes.color_count = color_count as usize;
        passes.counts = vec![0; colored.max(places)];
        passes.first_rows = vec![0; colored];
        passes.first_values = vec![f64::INFINITY; colored];
    });
}

/// Keeps the bins only, and the number of rows without one.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_count_finish() {
    PASSES.with_borrow_mut(|passes| {
        let colors = passes.color_count.max(1);
        let cells = passes.grid.bin_count * colors;
        passes.dropped = passes.counts[cells..cells + colors].iter().sum();
        passes.counts.truncate(cells);
        passes.first_rows.truncate(cells);
        passes.first_values.truncate(cells);
    });
}

/// Hides the rows of a block that the base mask leaves out. No bin has a NaN.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_hide_rows(rows: u32) {
    BLOCK.with_borrow_mut(|block| {
        let rows = (rows as usize).min(BLOCK_ROWS);
        for (values, word) in block.values[..rows].chunks_mut(32).zip(block.base) {
            if word != u32::MAX {
                for (bit, value) in values.iter_mut().enumerate() {
                    // All bits set are a NaN. Branches would often be guessed wrong.
                    let hidden = u64::from(word >> bit & 1).wrapping_sub(1);
                    *value = f64::from_bits(value.to_bits() | hidden);
                }
            }
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_count(rows: u32, first_row: u32) {
    BLOCK.with_borrow(|block| {
        PASSES.with_borrow_mut(|passes| {
            let rows = (rows as usize).min(BLOCK_ROWS);
            let grid = passes.grid;
            if passes.color_count == 0 {
                for &value in &block.values[..rows] {
                    if let Some(count) = passes.counts.get_mut(grid.place(value)) {
                        *count += 1;
                    }
                }
                return;
            }
            for (row, (&value, &code)) in block.values[..rows].iter().zip(&block.codes).enumerate()
            {
                let cell = grid.place(value) * passes.color_count + code as usize;
                if let Some(count) = passes.counts.get_mut(cell) {
                    *count += 1;
                    // Colors stack in the order of their first value.
                    if value < passes.first_values[cell] {
                        passes.first_values[cell] = value;
                        passes.first_rows[cell] = first_row + row as u32;
                    }
                }
            }
        });
    });
}

/// Writes the bin of each row, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_assign(rows: u32) {
    BLOCK.with_borrow_mut(|block| {
        let grid = PASSES.with_borrow(|passes| passes.grid);
        let bin_count = grid.bin_count as u32;
        let rows = (rows as usize).min(BLOCK_ROWS);
        for (bin, &value) in block.bins[..rows].iter_mut().zip(&block.values) {
            let place = grid.place(value) as u32;
            *bin = select(place < bin_count, place, u32::MAX) as i32;
        }
    });
}

/// Counts for a tile: one row of `width` cells for the rows that always count,
/// and one after it for each step. The last channel counts selected rows. Rows
/// that do not count go to one more cell at the end.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_tile_begin(width: u32, step_count: u32) {
    PASSES.with_borrow_mut(|passes| {
        passes.counts = vec![0; width as usize * (step_count as usize + 1) + 1];
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_tile(
    rows: u32,
    width: u32,
    offset: u32,
    channel_count: u32,
    has_codes: u32,
    has_selection: u32,
) {
    BLOCK.with_borrow(|block| {
        PASSES.with_borrow_mut(|passes| {
            let grid = passes.grid;
            let nowhere = passes.counts.len() as u32 - 1;
            let mut add = |cell: u32| {
                if let Some(count) = passes.counts.get_mut(cell as usize) {
                    *count += 1;
                }
            };
            for row in 0..(rows as usize).min(BLOCK_ROWS) {
                let always = has_bit(&block.always, row);
                let step = block.steps[row];
                let is_dragged = has_bit(&block.base, row) & (step >= 0);
                let place = grid.place(block.values[row]) as u32;
                let is_counted = (always | is_dragged) & (place < grid.bin_count as u32);
                let first = select(always, 0, step.wrapping_add(1) as u32)
                    .wrapping_mul(width)
                    .wrapping_add(offset + place * channel_count);
                let code = if has_codes == 0 { 0 } else { block.codes[row] };
                add(select(is_counted, first.wrapping_add(code.into()), nowhere));
                if has_selection != 0 {
                    let is_selected = is_counted & has_bit(&block.selected, row);
                    add(select(
                        is_selected,
                        first.wrapping_add(channel_count - 1),
                        nowhere,
                    ));
                }
            }
        });
    });
}

/// Turns the counts of the steps into running sums.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_tile_finish(width: u32) {
    PASSES.with_borrow_mut(|passes| {
        let width = width as usize;
        passes.counts.pop();
        for cell in width * 2..passes.counts.len() {
            passes.counts[cell] += passes.counts[cell - width];
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_colors_begin() {
    PASSES.with_borrow_mut(|passes| {
        passes.palette = Vec::with_capacity(MAX_COLORS);
        passes.slots = vec![0; COLOR_SLOTS];
    });
}

/// Replaces the colors of a block by their place in the palette. Returns 0 when there are too many.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_colors(rows: u32) -> u32 {
    BLOCK.with_borrow_mut(|block| {
        PASSES.with_borrow_mut(|passes| {
            let rows = (rows as usize).min(BLOCK_ROWS);
            for (code, &color) in block.codes[..rows].iter_mut().zip(&block.colors) {
                let mut slot = (color.wrapping_mul(0x9e37_79b1) >> 22) as usize;
                *code = loop {
                    // Slots hold the code plus one.
                    let entry = passes.slots[slot];
                    if entry == 0 {
                        if passes.palette.len() == MAX_COLORS {
                            return 0;
                        }
                        passes.palette.push(color);
                        passes.slots[slot] = passes.palette.len() as u32;
                        break (passes.palette.len() - 1) as u8;
                    }
                    if passes.palette[entry as usize - 1] == color {
                        break (entry - 1) as u8;
                    }
                    slot = (slot + 1) % COLOR_SLOTS;
                };
            }
            1
        })
    })
}

/// 0 counts, 1 first rows, 2 first values, 3 palette.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_list_ptr(list: u32) -> u32 {
    PASSES.with_borrow(|passes| match list {
        0 => passes.counts.as_ptr() as u32,
        1 => passes.first_rows.as_ptr() as u32,
        2 => passes.first_values.as_ptr() as u32,
        _ => passes.palette.as_ptr() as u32,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn histogram_list_len(list: u32) -> u32 {
    PASSES.with_borrow(|passes| match list {
        0 => passes.counts.len() as u32,
        1 => passes.first_rows.len() as u32,
        2 => passes.first_values.len() as u32,
        _ => passes.palette.len() as u32,
    })
}

/// Memory of the last pass. Its results are copied by then.
#[unsafe(no_mangle)]
pub extern "C" fn histogram_release() {
    PASSES.with_borrow_mut(|passes| *passes = Passes::default());
}
