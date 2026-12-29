//! Tests over whole columns, a block of rows at a time.
//!
//! The host writes a short program and calls `run` for every block. A program
//! works on a stack of masks with one bit for each row, as in vectorized
//! database engines (Boncz et al., "MonetDB/X100: Hyper-Pipelining Query
//! Execution", CIDR 2005, https://ir.cwi.nl/pub/16497). It asks the host for a
//! column only when it needs it, so a block without a match costs nearly nothing.
#![no_std]
#![allow(static_mut_refs)]

mod count;
mod cover;
mod differences;
mod groups;
mod hide;
mod lines;
mod measure;
mod near;
mod numbers;
mod order;
mod paint;
mod path;
mod peaks;
mod picture;
mod polygon;
mod rays;
mod scan;
mod strokes;
mod summary;
mod texts;
mod touch;
mod values;

use core::arch::wasm32::*;
use core::ops::Range;

/// Rows in the largest block.
const BLOCK: usize = 32768;
const WORDS: usize = BLOCK / 32;
const SLOTS: usize = 16;
const DEPTH: usize = 16;
const RESULTS: usize = 64;
const NUMBER_DEPTH: usize = 8;

pub type Mask = [u32; WORDS];

#[repr(C, align(16))]
struct Slots([[u8; BLOCK * 8]; SLOTS]);
#[repr(C, align(16))]
struct Masks([Mask; DEPTH]);
#[repr(C, align(16))]
struct Paints(paint::Painted);
#[repr(C, align(16))]
struct NumberStack([numbers::Numbers; NUMBER_DEPTH]);

static mut COLUMNS: Slots = Slots([[0; BLOCK * 8]; SLOTS]);
static mut PAINTED: Paints = Paints([0; BLOCK]);
/// Painted values that wait for the next ones.
static mut HELD: [Paints; 2] = [const { Paints([0; BLOCK]) }; 2];
static mut NUMBERS: NumberStack = NumberStack([[0.0; BLOCK]; NUMBER_DEPTH]);
static mut MASKS: Masks = Masks([[0; WORDS]; DEPTH]);
/// Results next to the masks: a count, and then the smallest value, the largest value and the number of finite values of each measured column.
static mut FOUND: [f64; RESULTS] = [0.0; RESULTS];
static mut LOADED: u32 = 0;
/// The number of the first row of the current block.
static mut FIRST_ROW: u32 = 0;
/// The rows of the current block that the next steps still need, when these are only a few.
static mut KEPT: Kept = Kept {
    count: 0,
    rows: [0; BLOCK],
};

/// Numbers of rows. The host reads the values of these ones, unless there are none.
#[repr(C)]
struct Kept {
    count: u32,
    rows: [u32; BLOCK],
}

/// The numbers of the rows of a block, which follow each other or are in a list.
#[derive(Clone, Copy)]
pub struct RowNumbers {
    first: u32,
    list: *const u32,
}

impl RowNumbers {
    #[inline(always)]
    pub fn get(self, row: usize) -> u32 {
        if self.list.is_null() {
            return self.first + row as u32;
        }
        unsafe { *self.list.add(row) }
    }

    /// The numbers of four rows.
    #[inline(always)]
    pub fn get4(self, row: usize) -> v128 {
        if self.list.is_null() {
            return i32x4_add(u32x4_splat(self.first + row as u32), u32x4(0, 1, 2, 3));
        }
        unsafe { v128_load(self.list.add(row).cast()) }
    }
}

/// With a smaller share of the rows, looking up their values takes less time than going through all of them.
const KEPT_SHARE: usize = 3;

#[link(wasm_import_module = "host")]
unsafe extern "C" {
    /// Copies the values of the current block into a slot.
    fn load(slot: u32);
}

unsafe extern "C" {
    /// The linker places it after all memory that this module uses itself.
    static __heap_base: u8;
}

/// Where the host can write programs.
#[unsafe(no_mangle)]
pub extern "C" fn program() -> *const u8 {
    &raw const __heap_base
}

/// One step of a program.
#[repr(C)]
pub struct Op {
    code: u32,
    a: u32,
    b: u32,
    c: u32,
    min: f64,
    max: f64,
}

/// What `differences` needs next to its columns.
#[repr(C)]
struct Differences {
    missing: f64,
    part_count: u32,
    code_width: u32,
    is_forward: u32,
    is_whole: u32,
    is_grouped: u32,
}

const FILL: u32 = 0;
const RANGE: u32 = 1;
const CODES: u32 = 2;
const MEMBERS: u32 = 3;
const POLYGON: u32 = 4;
const AND: u32 = 5;
const OR: u32 = 6;
const NOT: u32 = 7;
const SKIP_NONE: u32 = 8;
const SKIP_ALL: u32 = 9;
const COUNT: u32 = 10;
const MASK: u32 = 11;
const MEASURE: u32 = 12;
const FILL_PAINT: u32 = 13;
const COPY_PAINT: u32 = 14;
const PAINT: u32 = 15;
const PAINT_CODES: u32 = 16;
const PAINT_RAMP: u32 = 17;
const SWAP_PAINT: u32 = 18;
const NUMBERS_OF: u32 = 19;
const NUMBER: u32 = 20;
const STEP: u32 = 21;
const PICK: u32 = 22;
const COMPARE: u32 = 23;
const BETWEEN: u32 = 24;
const KEEP: u32 = 25;
const TO_CODES: u32 = 26;
const PAINT_CELLS: u32 = 27;
const TALLY: u32 = 28;
const ADD_CELLS: u32 = 29;
const COUNT_PLACES: u32 = 30;
const KEEP_PLACES: u32 = 31;
const FIND_PEAKS: u32 = 32;
const CHECK_ORDER: u32 = 33;
const HOLD: u32 = 34;
const FADE: u32 = 35;
const PACK_FORMS: u32 = 36;
const PAINT_NUMBERS: u32 = 37;
const LOOK_UP: u32 = 38;
const FIND_ENDS: u32 = 39;
const BITS_OF: u32 = 42;
const TO_EPOCHS: u32 = 43;
const ELAPSE: u32 = 44;
const SUBTRACT_ROWS: u32 = 45;
const SUMMARIZE: u32 = 48;
const COUNT_KINDS: u32 = 49;
const COUNT_NUMBERS: u32 = 46;
const GROUP: u32 = 47;
const PACK: u32 = 40;
const COUNT_LINES: u32 = 41;
const KEEP_NEAR: u32 = 50;
const SAVE: u32 = 51;
const RECALL: u32 = 52;
const ENCODE: u32 = 53;
const KEEP_LATEST: u32 = 54;
const KEEP_ROWS: u32 = 55;
const SPLIT_ROWS: u32 = 90;
const MOVE_VALUES: u32 = 91;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn columns() -> *const u8 {
    &raw const COLUMNS as _
}

#[unsafe(no_mangle)]
pub extern "C" fn mask() -> *const u32 {
    &raw const MASKS as _
}

#[unsafe(no_mangle)]
pub extern "C" fn painted() -> *const u32 {
    &raw const PAINTED as _
}

#[unsafe(no_mangle)]
pub extern "C" fn first() -> *mut u32 {
    &raw mut FIRST_ROW
}

#[unsafe(no_mangle)]
pub extern "C" fn kept() -> *const u32 {
    &raw const KEPT as _
}

#[unsafe(no_mangle)]
pub extern "C" fn numbers() -> *const f64 {
    &raw const NUMBERS as _
}

#[unsafe(no_mangle)]
pub extern "C" fn found() -> *const f64 {
    &raw const FOUND as _
}

fn column(slot: u32) -> *const u8 {
    unsafe {
        if LOADED & 1 << slot == 0 {
            LOADED |= 1 << slot;
            load(slot);
        }
        (&raw const COLUMNS.0[slot as usize]).cast()
    }
}

/// The numbers of the rows that the current step sees.
fn row_numbers() -> RowNumbers {
    let kept = &raw const KEPT;
    unsafe {
        RowNumbers {
            first: FIRST_ROW,
            list: if (*kept).count == 0 {
                core::ptr::null()
            } else {
                (&raw const (*kept).rows).cast()
            },
        }
    }
}

/// Leaves out the rows that the last mask does not have, when these are most of them. The next steps then see a shorter block. Returns its length.
fn keep_rows(masks: &mut [Mask], rows: usize) -> usize {
    let (last, others) = masks.split_last_mut().unwrap();
    let count = count_rows(last, rows) as usize;
    if count == 0 || count * KEPT_SHARE > rows {
        return rows;
    }
    let kept = &raw mut KEPT;
    let kept = unsafe { &mut *kept };
    let mut at = 0;
    for (word, &bits) in last[..rows.div_ceil(32)].iter().enumerate() {
        count::for_bits(bits, |bit| {
            kept.rows[at % BLOCK] = (word * 32 + bit) as u32;
            at += 1;
        });
    }
    for mask in others {
        // No row is before its new place.
        for (words, place) in kept.rows[..count].chunks(32).zip(0..) {
            let read =
                |(bit, &row): (usize, &u32)| (mask[row as usize / 32] >> (row % 32) & 1) << bit;
            mask[place] = words
                .iter()
                .enumerate()
                .map(read)
                .fold(0, |bits, bit| bits | bit);
        }
    }
    last[..count.div_ceil(32)].fill(u32::MAX);
    trim(last, count);
    unsafe {
        for row in &mut kept.rows[..count] {
            *row += FIRST_ROW;
        }
        // The columns only have the values of all rows.
        LOADED = 0;
    }
    kept.count = count as u32;
    count
}

/// Clears the bits past the last row.
fn trim(mask: &mut [u32], rows: usize) {
    if !rows.is_multiple_of(32) {
        mask[rows / 32] &= u32::MAX >> (32 - rows % 32);
    }
}

fn count_rows(mask: &Mask, rows: usize) -> u32 {
    mask[..rows.div_ceil(32)]
        .iter()
        .map(|word| word.count_ones())
        .sum()
}

/// Changes all values, four at a time.
#[inline(always)]
fn change_all(values: &mut paint::Painted, rows: usize, change: impl Fn(v128) -> v128) {
    let values = values.as_mut_ptr().cast::<v128>();
    for four in 0..rows.div_ceil(4) {
        unsafe { v128_store(values.add(four), change(v128_load(values.add(four)))) };
    }
}

/// Turns four bits into four lanes.
#[inline(always)]
fn spread4(bits: u32) -> v128 {
    let lanes = u32x4(1, 2, 4, 8);
    i32x4_eq(v128_and(u32x4_splat(bits), lanes), lanes)
}

fn is_empty(mask: &Mask, rows: usize) -> bool {
    let words = mask.as_ptr().cast::<v128>();
    (0..rows.div_ceil(128)).all(|at| unsafe { !v128_any_true(v128_load(words.add(at))) })
}

fn combine(left: &mut Mask, right: &Mask, rows: usize, op: impl Fn(u32, u32) -> u32) {
    for (word, other) in left.iter_mut().zip(right).take(rows.div_ceil(32)) {
        *word = op(*word, *other);
    }
}

/// Has to follow the last rows of a table of colored lines, see `small_table`.
///
/// # Safety
/// `table` has room for the sums of `cells` cells and the small ones behind them.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn finish_lines(table: *mut u32, cells: usize) {
    unsafe { lines::widen_table(table, cells) };
}

/// Whether at most `limit` cells of a table have lines.
///
/// # Safety
/// `table` has `cells` cells with `channels` counts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn has_few_cells(
    table: *const u32,
    cells: usize,
    channels: usize,
    limit: usize,
) -> bool {
    unsafe { lines::has_few_cells(table, cells, channels, limit) }
}

/// Adds up the lines `from` to `to` of a table, see `lines::sum`.
///
/// # Safety
/// `table` has at least `to` lines with `width` cells, and `heavy` has room for all that it can hold.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn sum_lines(
    table: *mut u32,
    width: usize,
    channels: usize,
    from: usize,
    to: usize,
    threshold: u32,
    heavy: *mut lines::Heavy,
) {
    unsafe { lines::sum(table, width, channels, from..to, threshold, &mut *heavy) };
}

/// Finds the groups of a picture where a line may show, see `lineCover.ts`.
///
/// # Safety
/// `cover` has all lists that `lineCover.ts` makes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn test_groups(cover: *mut cover::Cover) -> usize {
    unsafe { (*cover).test_groups() }
}

/// The same for the area of a line.
///
/// # Safety
/// See `test_groups`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cover_areas(
    cover: *mut cover::Cover,
    baseline: f64,
    weight: u32,
    from: usize,
    to: usize,
) -> usize {
    unsafe { (*cover).cover_areas(baseline, weight as u8, from, to) }
}

/// Finds what shows of the staged points of a line.
///
/// # Safety
/// See `test_groups`. `count` points are staged.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cover_points(cover: *mut cover::Cover, count: usize) {
    unsafe { (*cover).cover_points(count) }
}

/// Has to follow the last points of a line.
///
/// # Safety
/// See `test_groups`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn finish_line(cover: *mut cover::Cover) {
    unsafe { (*cover).finish_line() }
}

/// Rows that calculations take at a time, a multiple of 32. All that they work on then stays in the fastest caches.
const PART: usize = 1024;

/// Whether a step calculates each row on its own from the stacks of numbers and masks.
fn is_calculation(code: u32) -> bool {
    matches!(
        code,
        NUMBERS_OF
            | BITS_OF
            | LOOK_UP
            | TO_EPOCHS
            | ELAPSE
            | NUMBER
            | SAVE
            | RECALL
            | STEP
            | PICK
            | COMPARE
            | BETWEEN
            | PAINT_NUMBERS
    )
}

/// Does steps that calculate for a part of a block. Takes and returns the heights of the stacks of masks and numbers.
unsafe fn calculate(
    ops: &[Op],
    part: Range<usize>,
    (mut depth, mut number_depth): (usize, usize),
) -> (usize, usize) {
    let rows = part.len();
    let words = part.start / 32..part.end.div_ceil(32);
    unsafe {
        let masks = &mut MASKS.0;
        let numbers = &mut NUMBERS.0;
        for op in ops {
            match op.code {
                NUMBERS_OF => {
                    let values = values::at(column(op.a), op.b, part.start);
                    values::copy(values, op.b, &mut numbers[number_depth][part.clone()]);
                    number_depth += 1;
                }
                BITS_OF => {
                    let bits = column(op.a).cast::<f64>().add(part.start);
                    let bits = core::slice::from_raw_parts(bits, rows);
                    numbers[number_depth][part.clone()].copy_from_slice(bits);
                    number_depth += 1;
                }
                LOOK_UP => {
                    let table = core::slice::from_raw_parts(op.c as *const f64, op.a as usize);
                    numbers::look_up(&mut numbers[number_depth - 1][part.clone()], table);
                }
                TO_EPOCHS => {
                    let origin = op.min.to_bits() as i64;
                    numbers::to_epochs(&mut numbers[number_depth - 1][part.clone()], origin);
                }
                ELAPSE => {
                    number_depth -= 1;
                    let (first, rest) = numbers.split_at_mut(number_depth);
                    let (is_whole, shift) = ([op.a == 1, op.b == 1], op.min.to_bits() as i64);
                    let to = &mut first[number_depth - 1][part.clone()];
                    numbers::elapse(to, &rest[0][part.clone()], is_whole, shift);
                }
                NUMBER => {
                    let out = numbers[number_depth][part.start..]
                        .as_mut_ptr()
                        .cast::<v128>();
                    (0..rows.div_ceil(2))
                        .for_each(|two| v128_store(out.add(two), f64x2_splat(op.min)));
                    number_depth += 1;
                }
                // Numbers that a program needs again wait in places that its stack does not reach.
                SAVE => {
                    let (stack, saved) = numbers.split_at_mut(op.a as usize);
                    saved[0][part.clone()].copy_from_slice(&stack[number_depth - 1][part.clone()]);
                }
                RECALL => {
                    let (stack, saved) = numbers.split_at_mut(op.a as usize);
                    stack[number_depth][part.clone()].copy_from_slice(&saved[0][part.clone()]);
                    number_depth += 1;
                }
                STEP => {
                    // The second operand is a number of its own, one for each row, or not there.
                    let is_same = op.b == 0;
                    number_depth -= usize::from(!is_same);
                    let (first, rest) = numbers.split_at_mut(number_depth);
                    let numbers = &mut first[number_depth - 1][part.start..];
                    if is_same {
                        numbers::step(op.a, numbers, &[op.min; 2], true, rows);
                    } else {
                        numbers::step(op.a, numbers, &rest[0][part.start..], false, rows);
                    }
                }
                PICK => {
                    depth -= 1;
                    number_depth -= 1;
                    let (first, rest) = numbers.split_at_mut(number_depth);
                    let numbers = &mut first[number_depth - 1][part.start..];
                    let mask = &masks[depth][words.clone()];
                    numbers::pick(numbers, &rest[0][part.start..], mask, rows);
                }
                COMPARE => {
                    number_depth -= 2;
                    let [first, second] =
                        [0, 1].map(|at| &numbers[number_depth + at][part.start..]);
                    let mask = &mut masks[depth][words.clone()];
                    numbers::compare(op.a, first, second, rows, mask);
                    trim(mask, rows);
                    depth += 1;
                }
                BETWEEN => {
                    number_depth -= 1;
                    let values = (&raw const numbers[number_depth][part.start]).cast();
                    let mask = &mut masks[depth][words.clone()];
                    scan::range(values, values::F64, op.min, op.max, rows, mask);
                    trim(mask, rows);
                    depth += 1;
                }
                // Takes the rows and a number from their stacks.
                PAINT_NUMBERS => {
                    depth -= 1;
                    number_depth -= 1;
                    let values = &numbers[number_depth][part.start..];
                    let mask = &mut masks[depth][words.clone()];
                    numbers::keep_finite(values, mask);
                    let ramp = &*(op.c as *const paint::Ramp);
                    let (values, out) = (values.as_ptr().cast(), &mut PAINTED.0[part.start..]);
                    paint::ramp(values, values::F64, ramp, rows, mask, out);
                }
                _ => unreachable(),
            }
        }
    }
    (depth, number_depth)
}

/// Runs a program over the rows of one block. Returns how many rows the last mask marks.
///
/// # Safety
/// `ops` has to point to `op_count` steps that keep to the slots and the depth of this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn run(ops: *const Op, op_count: usize, mut rows: usize) -> u32 {
    unsafe {
        LOADED = 0;
        KEPT.count = 0;
        let ops = core::slice::from_raw_parts(ops, op_count);
        let masks = &mut MASKS.0;
        let numbers = &mut NUMBERS.0;
        let mut number_depth = 0;
        // The number of masks on the stack. The first one is the result.
        let mut depth = 0;
        let mut at = 0;
        while at < op_count {
            let count = ops[at..]
                .iter()
                .take_while(|op| is_calculation(op.code))
                .count();
            if count > 0 {
                let before = (depth, number_depth);
                for start in (0..rows).step_by(PART) {
                    let part = start..rows.min(start + PART);
                    (depth, number_depth) = calculate(&ops[at..at + count], part, before);
                }
                at += count;
                continue;
            }
            let op = &ops[at];
            at += 1;
            match op.code {
                FILL => {
                    masks[depth].fill(if op.a == 0 { 0 } else { u32::MAX });
                    trim(&mut masks[depth], rows);
                    depth += 1;
                }
                RANGE => {
                    if op.c == 1 {
                        scan::range(column(op.a), op.b, op.min, op.max, rows, &mut masks[depth]);
                    } else {
                        masks[depth].fill(if op.c == 0 { 0 } else { u32::MAX });
                    }
                    trim(&mut masks[depth], rows);
                    depth += 1;
                }
                CODES => {
                    scan::codes(
                        column(op.a),
                        op.b,
                        op.c as *const u8,
                        rows,
                        &mut masks[depth],
                    );
                    trim(&mut masks[depth], rows);
                    depth += 1;
                }
                MEMBERS => {
                    scan::members(
                        column(op.a),
                        op.b,
                        op.c as *const u32,
                        op.max,
                        rows,
                        &mut masks[depth],
                    );
                    trim(&mut masks[depth], rows);
                    depth += 1;
                }
                MASK => {
                    let words = column(op.a).cast::<u32>();
                    masks[depth][..rows.div_ceil(32)]
                        .copy_from_slice(core::slice::from_raw_parts(words, rows.div_ceil(32)));
                    trim(&mut masks[depth], rows);
                    depth += 1;
                }
                POLYGON => {
                    if !is_empty(&masks[depth - 1], rows) {
                        polygon::keep(
                            column(op.a),
                            column(op.b),
                            &*(op.c as *const polygon::Polygon),
                            rows,
                            &mut masks[depth - 1],
                        );
                    }
                }
                AND | OR => {
                    depth -= 1;
                    let (left, right) = masks.split_at_mut(depth);
                    if op.code == AND {
                        combine(&mut left[depth - 1], &right[0], rows, |a, b| a & b);
                    } else {
                        combine(&mut left[depth - 1], &right[0], rows, |a, b| a | b);
                    }
                }
                NOT => {
                    for word in masks[depth - 1][..rows.div_ceil(32)].iter_mut() {
                        *word = !*word;
                    }
                    trim(&mut masks[depth - 1], rows);
                }
                SKIP_NONE => {
                    if is_empty(&masks[depth - 1], rows) {
                        at += op.a as usize;
                        // The skipped steps would have taken so many masks from the stack.
                        depth -= op.b as usize;
                    }
                }
                SKIP_ALL => {
                    if count_rows(&masks[depth - 1], rows) as usize == rows {
                        at += op.a as usize;
                    }
                }
                KEEP_ROWS => rows = keep_rows(&mut masks[..depth], rows),
                COUNT => FOUND[0] = count_rows(&masks[depth - 1], rows) as f64,
                MEASURE => {
                    let (min, max, finite) = if is_empty(&masks[depth - 1], rows) {
                        (f64::INFINITY, f64::NEG_INFINITY, 0)
                    } else {
                        measure::measure(column(op.a), op.b, rows, &masks[depth - 1])
                    };
                    let first = op.c as usize;
                    FOUND[first] = min;
                    FOUND[first + 1] = max;
                    FOUND[first + 2] = f64::from(finite);
                }
                FILL_PAINT => change_all(&mut PAINTED.0, rows, |_| u32x4_splat(op.a)),
                COPY_PAINT => {
                    let source = core::slice::from_raw_parts(column(op.a).cast(), rows);
                    PAINTED.0[..rows].copy_from_slice(source);
                }
                SWAP_PAINT => change_all(&mut PAINTED.0, rows, |value| {
                    i8x16_shuffle::<3, 2, 1, 0, 7, 6, 5, 4, 11, 10, 9, 8, 15, 14, 13, 12>(
                        value, value,
                    )
                }),
                HOLD => {
                    HELD[op.a as usize].0[..rows].copy_from_slice(&PAINTED.0[..rows]);
                }
                FADE => {
                    let known = (op.a == 1).then_some(&HELD[1].0);
                    paint::fade(&mut PAINTED.0, &HELD[0].0, known, rows);
                }
                PACK_FORMS => {
                    paint::pack_forms(&mut PAINTED.0, &HELD[0].0, &HELD[1].0, rows);
                }
                // These take the rows from the stack.
                PAINT | PAINT_CODES | PAINT_RAMP | PAINT_CELLS | ADD_CELLS => {
                    depth -= 1;
                    let mask = &masks[depth];
                    if op.code == PAINT {
                        paint::constant(op.a, rows, mask, &mut PAINTED.0);
                    } else if !is_empty(mask, rows) {
                        let values = column(op.a);
                        if op.code == PAINT_CODES {
                            paint::codes(values, op.b, op.c as _, rows, mask, &mut PAINTED.0);
                        } else if op.code == PAINT_RAMP {
                            let ramp = &*(op.c as *const paint::Ramp);
                            for start in (0..rows).step_by(PART) {
                                let values = values::at(values, op.b, start);
                                let (mask, out) = (&mask[start / 32..], &mut PAINTED.0[start..]);
                                let rows = PART.min(rows - start);
                                paint::ramp(values, op.b, ramp, rows, mask, out);
                            }
                        } else {
                            let cells = &*(op.c as *const count::Cells);
                            let is_added = op.code == ADD_CELLS;
                            let change = (op.max as u32, op.min as u32, is_added);
                            count::paint(values, op.b, cells, change, rows, mask, &mut PAINTED.0);
                        }
                    }
                }
                TALLY => {
                    let marked = (op.max == 1.0).then(|| &masks[depth - 2]);
                    let tally = &*(op.c as *const count::Tally);
                    let classes = match tally.class_column {
                        0 => (&raw const PAINTED.0).cast(),
                        slot => column(slot - 1),
                    };
                    let rows = (row_numbers(), rows);
                    let shown = &masks[depth - 1];
                    count::tally(column(op.a), op.b, tally, rows, shown, marked, classes);
                }
                GROUP => {
                    let groups = &*(op.c as *const groups::Groups);
                    let mut numbers = row_numbers();
                    if op.max > 0.0 {
                        numbers.list = column(op.max as u32 - 1).cast();
                    }
                    let (rows, shown) = ((numbers, rows), &masks[depth - 1]);
                    let used = groups::add(column(op.a), op.b, groups, rows, shown, &PAINTED.0);
                    FOUND[0] = f64::from(used);
                }
                SPLIT_ROWS => groups::split_rows(
                    (row_numbers(), rows),
                    &masks[depth - 1],
                    &PAINTED.0,
                    op.c as _,
                ),
                MOVE_VALUES => groups::move_values(column(op.a), op.b, op.c as _),
                COUNT_NUMBERS => {
                    depth -= 1;
                    if !is_empty(&masks[depth], rows) {
                        let counts = op.c as *mut u32;
                        count::numbers(column(op.a), op.b, rows, &masks[depth], counts);
                    }
                }
                COUNT_PLACES => count::places(
                    &*(op.c as *const count::Places),
                    row_numbers(),
                    rows,
                    &masks[depth - 1],
                    &PAINTED.0,
                ),
                KEEP_PLACES => {
                    count::keep_marked(op.c as _, rows, &mut masks[depth - 1], &PAINTED.0);
                }
                KEEP_LATEST => {
                    let (counts, limit) = (op.c as *mut u8, op.a as u8);
                    count::keep_latest(counts, limit, rows, &mut masks[depth - 1], &PAINTED.0);
                }
                FIND_PEAKS => {
                    let out = &mut *(&raw mut PAINTED.0).cast();
                    peaks::find(column(op.a), op.b, rows, &mut masks[depth - 1], out);
                }
                CHECK_ORDER => {
                    FOUND[0] = f64::from(u8::from(peaks::is_ascending(column(op.a), op.b, rows)));
                }
                PACK => {
                    let steps = &*(op.c as *const lines::Steps);
                    let out = (&raw mut PAINTED.0).cast();
                    FOUND[0] = f64::from(u8::from(lines::pack(column(op.a), steps, rows, out)));
                }
                COUNT_LINES => {
                    depth -= 1;
                    if !is_empty(&masks[depth], rows) {
                        let lines = &*(op.c as *const lines::Lines);
                        let (a, b) = (column(op.a), column(op.b));
                        let colors = match lines.has_colors {
                            0 => a,
                            1 => column(lines.colors),
                            _ => (&raw const PAINTED.0).cast(),
                        };
                        let mask = &masks[depth];
                        lines::count(a, b, colors.cast(), lines, row_numbers(), rows, mask);
                    }
                }
                KEEP_NEAR => {
                    let search = &*(op.c as *const near::Search);
                    let mut nearest = near::Nearest {
                        square: f64::INFINITY,
                        row: 0,
                        pair: 0,
                    };
                    if !is_empty(&masks[depth - 1], rows) {
                        let mut columns = [core::ptr::null(); near::AXES];
                        search
                            .slots()
                            .for_each(|(axis, slot)| columns[axis] = column(slot));
                        nearest = near::keep(columns, search, rows, &mut masks[depth - 1]);
                    }
                    FOUND[1] = nearest.square;
                    FOUND[2] = f64::from(FIRST_ROW + nearest.row);
                    FOUND[3] = f64::from(nearest.pair);
                }
                // Both work on the only number and the rows of the last mask.
                FIND_ENDS | SUBTRACT_ROWS => {
                    let steps = &*(op.c as *const Differences);
                    let parts = differences::Parts {
                        codes: if steps.code_width == 0 {
                            core::ptr::null()
                        } else {
                            column(op.a)
                        },
                        count: steps.part_count as usize,
                        is_grouped: steps.is_grouped == 1,
                        width: steps.code_width,
                    };
                    let (first, rest) = numbers.split_at_mut(1);
                    let (values, ends, mask) = (&mut first[0], &mut rest[0], &masks[depth - 1]);
                    let is_forward = steps.is_forward == 1;
                    if op.code == FIND_ENDS {
                        differences::find_ends(values, ends, parts, is_forward, mask, rows);
                    } else {
                        let known =
                            core::slice::from_raw_parts(column(op.b).cast(), parts.places() * 2);
                        ends[..known.len()].copy_from_slice(known);
                        let how = differences::Subtraction {
                            is_forward,
                            is_whole: steps.is_whole == 1,
                            missing: steps.missing,
                        };
                        differences::subtract(values, ends, parts, &how, mask, rows);
                    }
                }
                SUMMARIZE => summary::summarize(&mut numbers[0], rows),
                COUNT_KINDS => {
                    let out = (&raw mut PAINTED.0).cast();
                    summary::count_kinds(column(op.a), op.b, op.c as _, op.max as usize, rows, out);
                }
                ENCODE => {
                    let codes = &*(op.c as *const paint::Codes);
                    FOUND[0] = f64::from(paint::encode(&mut PAINTED.0, codes, rows));
                }
                // Both work on the last number.
                KEEP => numbers::keep(&mut numbers[0], &masks[depth - 1], rows),
                TO_CODES => {
                    let same = numbers::to_codes(&numbers[0], op.a, rows, &mut PAINTED.0);
                    FOUND[0] = f64::from(same);
                }
                _ => unreachable(),
            }
        }
        count_rows(&masks[0], rows)
    }
}

/// Positions of the rows of one block, from the longitudes and latitudes in the first two slots. X and Y are in the
/// memory of the first two numbers, the mask tells which rows have a position, and the painted values are the rows that
/// need the exact formula. Returns how many these are.
///
/// # Safety
/// `curves` has to point to the values of `createCurves`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn project(
    kind_x: u32,
    kind_y: u32,
    curves: *const f64,
    rows: usize,
) -> usize {
    unsafe {
        let longitudes = values::widen((&raw const COLUMNS.0[0]).cast(), kind_x, rows, 0);
        let latitudes = values::widen((&raw const COLUMNS.0[1]).cast(), kind_y, rows, 1);
        let out = order::Places {
            x: &mut *(&raw mut NUMBERS.0[0]).cast(),
            y: &mut *(&raw mut NUMBERS.0[1]).cast(),
            valid: &mut MASKS.0[0],
            inexact: &mut PAINTED.0,
        };
        order::project(longitudes, latitudes, curves, rows, out)
    }
}

/// Where the rays of one block end. Longitude, latitude, bearing and length are in the first four slots, the last one unless
/// its type is `u32::MAX`. The ends replace longitude and latitude as 64-bit floats, and a ray without an end gets no numbers.
/// Returns the number of rows in `PAINTED` whose ends need the exact formula.
///
/// # Safety
/// The slots have to be filled.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_ends(kinds: &[u32; 4], length: f64, rows: usize) -> usize {
    unsafe {
        let read = |slot: usize| {
            let values = (&raw const COLUMNS.0[slot]).cast::<u8>();
            if kinds[slot] == values::F64 {
                return values.cast::<f64>();
            }
            let wide = &mut NUMBERS.0[slot];
            values::copy(values, kinds[slot], &mut wide[..rows]);
            wide.as_ptr()
        };
        let rays = rays::Rays {
            longitudes: read(0),
            latitudes: read(1),
            bearings: read(2),
            meters: (kinds[3] != u32::MAX).then(|| read(3)),
            length,
        };
        let out = |slot: usize| (&raw mut COLUMNS.0[slot]).cast();
        rays::find_ends(&rays, rows, out(0), out(1), &mut PAINTED.0)
    }
}

/// Appends the rows of a block that the mask marks. X and Y are where `project` puts them. Returns their number.
///
/// # Safety
/// `out` needs room for all rows.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pack(rows: usize, first: u32, out: *mut order::Record) -> usize {
    unsafe {
        let x = &*(&raw const NUMBERS.0[0]).cast();
        let y = &*(&raw const NUMBERS.0[1]).cast();
        order::pack(x, y, &MASKS.0[0][..rows.div_ceil(32)], first, out)
    }
}

/// See `order::split`.
///
/// # Safety
/// The caller gives each array the room that `order::split` needs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn split(
    from: *const order::Record,
    count: usize,
    grid: *const order::Grid,
    shift: u32,
    squares: *mut u32,
    out: *mut order::Record,
    starts: *mut [u32; order::DIGIT + 1],
) {
    unsafe { order::split(from, count, &*grid, shift, squares, out, &mut *starts) }
}

/// Sorts records and puts them into their samples, see `order::sort` and `order::sample`.
///
/// # Safety
/// The caller gives each array the room that these functions need.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sort(
    from: *const order::Record,
    count: usize,
    grid: *const order::Grid,
    bits: u32,
    entries: *mut u64,
    counts: *mut [[u32; order::DIGIT]; 3],
    first: u32,
    samples: *mut order::Samples,
    rows: *mut u32,
    places: *mut [u32; 2],
    blocks: *mut [u32; 4],
) {
    unsafe {
        let other = entries.add(count + 3);
        let sorted = order::sort(from, count, &*grid, bits, entries, other, &mut *counts);
        order::sample(
            from,
            sorted,
            count,
            first,
            &mut *samples,
            rows,
            places,
            blocks,
        );
    }
}

/// See `path::trace`.
///
/// # Safety
/// `paths` has to point to a whole `path::Paths`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn trace(
    paths: *mut path::Paths,
    count: usize,
    first: u32,
    shift: u32,
    connects_gaps: u32,
) -> usize {
    unsafe { path::trace(&mut *paths, count, first, shift, connects_gaps == 1) }
}

/// See `path::bound`.
///
/// # Safety
/// `paths` has to point to a whole `path::Paths`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bound(paths: *mut path::Paths, count: usize, total: usize) {
    unsafe { path::bound(&mut *paths, count, total) }
}

/// See `groups::split`.
///
/// # Safety
/// `groups` has to be the table of a program, and `out` needs room for all of its groups.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn split_groups(
    groups: *const groups::Groups,
    starts: *mut u32,
    start_count: usize,
    out: *mut groups::Group,
) {
    unsafe {
        let starts = core::slice::from_raw_parts_mut(starts, start_count);
        groups::split(&*groups, starts, out);
    }
}

/// See `groups::merge`.
///
/// # Safety
/// `spare` needs room for all but the `known` groups, and `slots` more places than those.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn merge_groups(
    groups: *mut groups::Group,
    known: usize,
    count: usize,
    spare: *mut groups::Group,
    slots: *mut u32,
    bits: u32,
) -> usize {
    unsafe { groups::merge(groups, known, count, spare, slots, bits) }
}

/// See `hide::find_open`.
///
/// # Safety
/// `view` has to point to a whole `hide::View`, `left` to one byte for each pixel of the lines in there and 16 more, and
/// `bounds` to `count` boxes with room for a bit of each of them in `open`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_open(
    view: *const hide::View,
    left: *const u8,
    bounds: *const [u32; 4],
    count: usize,
    open: *mut u64,
) {
    let bounds = unsafe { core::slice::from_raw_parts(bounds, count) };
    let open = unsafe { core::slice::from_raw_parts_mut(open, count.div_ceil(64)) };
    unsafe { hide::find_open(&*view, left, bounds, open) }
}

/// See `hide::hide`.
///
/// # Safety
/// The same as for `find_open`, and `boxes` has to point to a whole `hide::Boxes`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hide(view: *const hide::View, left: *mut u8, boxes: *const hide::Boxes) {
    unsafe { hide::hide(&*view, left, &*boxes) }
}

/// See `strokes::cull`.
///
/// # Safety
/// `pixels` and `ways` have to point to a whole `strokes::Pixels` and `strokes::Ways`, with room for `count` rows.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cull(
    pixels: *mut strokes::Pixels,
    ways: *mut strokes::Ways,
    count: usize,
    is_next: u32,
    is_complete: u32,
    kept_layers: u32,
) -> usize {
    unsafe {
        strokes::cull(
            &mut *pixels,
            &mut *ways,
            count,
            is_next == 1,
            is_complete == 1,
            kept_layers,
        )
    }
}

/// See `touch::measure`.
///
/// # Safety
/// `ways` has to point to a whole `touch::Touch`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn measure_touch(ways: *mut touch::Touch) {
    unsafe { touch::measure(&mut *ways) }
}

/// See `touch::touch`.
///
/// # Safety
/// `ways` has to point to a whole `touch::Touch`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn touch(ways: *mut touch::Touch, count: usize) {
    unsafe { touch::touch(&mut *ways, count) }
}

/// Marks rows from `first` on, see `texts::find`.
///
/// # Safety
/// The caller gives the texts the room that `texts::find` and `texts::lower` need, and `out` a bit for each row.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn find_texts(
    bytes: *mut u8,
    starts: *const u32,
    first: usize,
    rows: usize,
    needle: *const u8,
    needle_length: usize,
    ignores_case: u32,
    out: *mut u32,
) {
    unsafe {
        let texts = texts::Texts {
            bytes,
            starts: starts.add(first),
            rows,
        };
        if ignores_case != 0 {
            texts::lower(bytes, (*texts.starts.add(rows) - *texts.starts) as usize);
        }
        let needle = core::slice::from_raw_parts(needle, needle_length);
        texts::find(&texts, needle, |row| {
            *out.add((first + row) / 32) |= 1 << ((first + row) % 32);
        });
    }
}

/// Reads the lines through one row of cells, see `picture::cells`.
///
/// # Safety
/// `view` has the room that `linePainter.ts` gives it, here and in the functions below.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn line_cells(view: &picture::View, row: usize) {
    unsafe { picture::cells(view, row) }
}

/// Draws one half of a picture of lines, see `picture::half`.
///
/// # Safety
/// See `line_cells`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn line_half(view: &picture::View) {
    unsafe { picture::half(view) }
}

/// Adds single lines to a picture, see `picture::strokes`.
///
/// # Safety
/// See `line_cells`. `strokes` points to `count` lines.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn line_strokes(
    view: &picture::View,
    strokes: *const picture::Stroke,
    count: usize,
) {
    unsafe { picture::strokes(view, core::slice::from_raw_parts(strokes, count)) }
}

/// Colors a picture of lines by their shares, see `picture::means`.
///
/// # Safety
/// See `line_cells`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn line_means(view: &picture::View) {
    unsafe { picture::means(view) }
}
