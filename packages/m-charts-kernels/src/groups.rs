//! Counts rows by cell and color, however many colors there are.
//!
//! Many rows are first split by their color, so that each thread counts other
//! colors. It does so in a small table, which it empties when it is full. What
//! the threads found is then merged cell by cell.
use crate::count::{Cells, find, for_bits};
use crate::paint::Painted;
use crate::values::widen;
use crate::{BLOCK, Mask};

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Group {
    /// The smallest value and its first row.
    first_value: f64,
    /// The color in the low half. The high half is the cell, and after `merge` the number of rows up to the end of this group.
    key: u64,
    count: u32,
    first_row: u32,
}

/// Several of these can share a table, so that one pass over the rows counts the cells of several columns.
#[repr(C)]
pub struct Groups {
    pub cells: Cells,
    /// Where the group of each hash is, counted from one. Zero means an empty place.
    slots: *mut u32,
    list: *mut Group,
    /// The number of groups in the list.
    used: *mut u32,
    /// There are two to the power of this many slots.
    bits: u32,
    /// Comes before the cells of this column.
    first_cell: u32,
}

#[inline(always)]
fn hash(key: u64, bits: u32) -> usize {
    let mixed = (key as u32) ^ ((key >> 32) as u32).wrapping_mul(0x85eb_ca6b);
    (mixed.wrapping_mul(0x9e37_79b1) >> (32 - bits)) as usize
}

impl Group {
    #[inline(always)]
    fn is_before(&self, other: &Group) -> bool {
        self.first_value < other.first_value
            || (self.first_value == other.first_value && self.first_row < other.first_row)
    }

    #[inline(always)]
    fn add(&mut self, other: &Group) {
        self.count += other.count;
        if other.is_before(self) {
            self.first_value = other.first_value;
            self.first_row = other.first_row;
        }
    }

    #[inline(always)]
    fn color(&self) -> u64 {
        self.key & 0xffff_ffff
    }

    /// Eight bits of the first value and then the first row, from the lowest ones on.
    #[inline(always)]
    fn digit(&self, at: usize) -> usize {
        if at < 4 {
            return (self.first_row >> (at * 8)) as usize & 255;
        }
        // Zero has two signs. As whole numbers, negative values would come last and the other way round.
        let bits = (self.first_value + 0.0).to_bits();
        let bits = bits ^ (((bits as i64) >> 63) as u64 | 1 << 63);
        (bits >> ((at - 4) * 8)) as usize & 255
    }
}

/// Rows whose places are looked up at once.
const BATCH_ROWS: usize = 512;

/// Adds the rows of a block, which follow each other or have `numbers`. Returns the number of groups, whose list has room for all of them.
pub unsafe fn add(
    values: *const u8,
    kind: u32,
    groups: &Groups,
    (first_row, rows): (u32, usize),
    mask: &Mask,
    colors: &Painted,
    numbers: Option<*const u32>,
) -> u32 {
    let found = unsafe { find(values, kind, &groups.cells, rows, mask) };
    let wide = widen(values, kind, rows, 0);
    let last = (1usize << groups.bits) - 1;
    let mut used = unsafe { *groups.used };
    let mut places = [0u32; BATCH_ROWS];
    for (batch, words) in mask[..rows.div_ceil(32)]
        .chunks(BATCH_ROWS / 32)
        .enumerate()
    {
        let start = batch * BATCH_ROWS;
        let key_of = |row: usize| unsafe {
            u64::from(groups.first_cell + *found.get_unchecked(row)) << 32
                | u64::from(*colors.get_unchecked(row))
        };
        // Loads that nothing waits for overlap, so the groups of all rows get into the caches at once.
        for (row, place) in places[..BATCH_ROWS.min(rows - start)]
            .iter_mut()
            .enumerate()
        {
            *place = hash(key_of(start + row), groups.bits) as u32;
        }
        let mut seen = 0;
        for &place in &places {
            seen ^= unsafe { (*groups.list.add(*groups.slots.add(place as usize) as usize)).count };
        }
        core::hint::black_box(seen);
        for (word, &bits) in words.iter().enumerate() {
            for_bits(bits, |bit| unsafe {
                let row = start + word * 32 + bit;
                if *found.get_unchecked(row) == 0 {
                    return;
                }
                let key = key_of(row);
                let value = *wide.add(row);
                let first_row = numbers.map_or(first_row + row as u32, |numbers| *numbers.add(row));
                let mut at = *places.get_unchecked(row - start) as usize;
                loop {
                    let slot = &mut *groups.slots.add(at);
                    if *slot == 0 {
                        used += 1;
                        *slot = used;
                        *groups.list.add(used as usize) = Group {
                            first_value: value,
                            key,
                            count: 1,
                            first_row,
                        };
                        return;
                    }
                    let group = &mut *groups.list.add(*slot as usize);
                    if group.key == key {
                        group.count += 1;
                        if value < group.first_value {
                            group.first_value = value;
                            group.first_row = first_row;
                        }
                        return;
                    }
                    at = (at + 1) & last;
                }
            });
        }
    }
    unsafe { *groups.used = used };
    used
}

/// Moves all groups to `out`, one cell after the other. `starts` tells where each cell starts, with two more places than cells.
pub unsafe fn split(groups: &Groups, starts: &mut [u32], out: *mut Group) {
    // The first place of the list stays free, as slots count from one.
    let list = unsafe { core::slice::from_raw_parts(groups.list.add(1), *groups.used as usize) };
    starts.fill(0);
    for group in list {
        starts[(group.key >> 32) as usize + 2] += 1;
    }
    for cell in 2..starts.len() {
        starts[cell] += starts[cell - 1];
    }
    for group in list {
        let place = &mut starts[(group.key >> 32) as usize + 1];
        unsafe { *out.add(*place as usize) = *group };
        *place += 1;
    }
    unsafe {
        groups.slots.write_bytes(0, 1 << groups.bits);
        *groups.used = 0;
    }
}

/// Rows with the same color are in the same part. There are two to the power of this many.
const PART_BITS: u32 = 7;
const PARTS: usize = 1 << PART_BITS;

/// Which rows of a block have been split, and their places.
struct Moves {
    count: usize,
    rows: [u32; BLOCK],
    places: [u32; BLOCK],
}

static mut MOVES: Moves = Moves {
    count: 0,
    rows: [0; BLOCK],
    places: [0; BLOCK],
};

/// Sorts the rows of a block by the part of their color. `starts` tells where each part starts, and then where the last one ends.
/// The colors of all rows and their numbers follow, with room for a whole block each.
pub unsafe fn split_rows(
    (first_row, rows): (u32, usize),
    mask: &Mask,
    colors: &Painted,
    starts: *mut u32,
) {
    let moves = &raw mut MOVES;
    let moves = unsafe { &mut *moves };
    let colors_out = unsafe { starts.add(PARTS + 2) };
    let rows_out = unsafe { colors_out.add(BLOCK) };
    let starts = unsafe { core::slice::from_raw_parts_mut(starts, PARTS + 2) };
    starts.fill(0);
    let mut count = 0;
    for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        for_bits(bits, |bit| unsafe {
            let row = word * 32 + bit;
            // Another factor than in `hash`, so that the colors of a part do not share their slots.
            let part = colors.get_unchecked(row).wrapping_mul(0xc2b2_ae35) >> (32 - PART_BITS);
            *starts.get_unchecked_mut(part as usize + 2) += 1;
            *moves.rows.get_unchecked_mut(count) = row as u32;
            *moves.places.get_unchecked_mut(count) = part;
            count += 1;
        });
    }
    for part in 2..starts.len() {
        starts[part] += starts[part - 1];
    }
    for (&row, place) in moves.rows[..count].iter().zip(&mut moves.places) {
        unsafe {
            let next = starts.get_unchecked_mut(*place as usize + 1);
            *place = *next;
            *next += 1;
            *colors_out.add(*place as usize) = *colors.get_unchecked(row as usize);
            *rows_out.add(*place as usize) = first_row + row;
        }
    }
    moves.count = count;
}

/// Moves the values of a column to the places of the last `split_rows`.
pub unsafe fn move_values(values: *const u8, bytes: u32, out: *mut u8) {
    unsafe fn copy<T: Copy>(moves: &Moves, values: *const T, out: *mut T) {
        for (&row, &place) in moves.rows[..moves.count].iter().zip(&moves.places) {
            unsafe { *out.add(place as usize) = *values.add(row as usize) };
        }
    }
    let moves = &raw const MOVES;
    unsafe {
        let moves = &*moves;
        match bytes {
            1 => copy(moves, values, out),
            2 => copy(moves, values.cast::<u16>(), out.cast()),
            4 => copy(moves, values.cast::<u32>(), out.cast()),
            _ => copy(moves, values.cast::<u64>(), out.cast()),
        }
    }
}

const MARK_BITS: u32 = 16;
static mut MARKS: [u64; 1 << (MARK_BITS - 6)] = [0; 1 << (MARK_BITS - 6)];

static mut DIGITS: [[u32; 256]; 12] = [[0; 256]; 12];

/// The group with a color, or the free slot for it.
#[inline(always)]
fn look_up(groups: &[Group], slots: &[u32], bits: u32, color: u64) -> Result<usize, usize> {
    let mut slot = hash(color, bits);
    loop {
        // A mask keeps the slot inside.
        let place = unsafe { *slots.get_unchecked(slot) } as usize;
        if place == 0 {
            return Err(slot);
        }
        if groups[place - 1].key == color {
            return Ok(place - 1);
        }
        slot = (slot + 1) & (slots.len() - 1);
    }
}

/// Merges the groups with the same color. Returns their number.
fn unite(groups: &mut [Group], slots: &mut [u32], bits: u32) -> usize {
    slots.fill(0);
    let mut used = 0;
    for at in 0..groups.len() {
        let group = groups[at];
        let key = group.color();
        match look_up(groups, slots, bits, key) {
            Ok(known) => groups[known].add(&group),
            Err(slot) => {
                groups[used] = Group { key, ..group };
                used += 1;
                slots[slot] = used as u32;
            }
        }
    }
    used
}

/// Orders groups by their first value and row. Returns where they are then.
unsafe fn order(groups: *mut Group, used: usize, spare: *mut Group) -> *mut Group {
    let digits = unsafe { &mut *(&raw mut DIGITS).cast::<[[u32; 256]; 12]>() };
    let (mut from, mut to) = (groups, spare);
    let list = |from: *mut Group| unsafe { core::slice::from_raw_parts_mut(from, used) };
    digits.as_flattened_mut().fill(0);
    for group in list(from).iter() {
        for (at, counts) in digits.iter_mut().enumerate() {
            counts[group.digit(at)] += 1;
        }
    }
    for (at, places) in digits.iter_mut().enumerate() {
        // Most bytes are the same for all groups.
        if used == 0 || places[unsafe { (*from).digit(at) }] as usize == used {
            continue;
        }
        let mut next = 0;
        for place in places.iter_mut() {
            next += core::mem::replace(place, next);
        }
        for group in list(from).iter() {
            let place = &mut places[group.digit(at)];
            unsafe { *to.add(*place as usize) = *group };
            *place += 1;
        }
        (from, to) = (to, from);
    }
    from
}

/// Merges the groups of a cell with the same color and orders them by their first value and row. The first `known` ones
/// have been merged before, so they only move to make room for others. Returns the number of all.
pub unsafe fn merge(
    groups: *mut Group,
    known: usize,
    count: usize,
    spare: *mut Group,
    slots: *mut u32,
    bits: u32,
) -> usize {
    let (added, slots) = unsafe {
        let slots = core::slice::from_raw_parts_mut(slots, 1 << bits);
        let added = core::slice::from_raw_parts_mut(groups.add(known), count - known);
        (added, slots)
    };
    let used = unite(added, slots, bits);
    // Few of the known colors are among the new ones. A bit for each hash tells most of the others apart.
    let marks = unsafe { &mut *(&raw mut MARKS).cast::<[u64; 1 << (MARK_BITS - 6)]>() };
    let mark_bits = (bits + 4).clamp(6, MARK_BITS);
    marks[..(1 << mark_bits) / 64].fill(0);
    for group in &added[..used] {
        let at = hash(group.key, mark_bits);
        marks[at / 64] |= 1 << (at % 64);
    }
    let mut kept = 0;
    for at in 0..known {
        let group = unsafe { &mut *groups.add(at) };
        let mark = hash(group.color(), mark_bits);
        let is_marked = marks[mark / 64 % marks.len()] >> (mark % 64) & 1 == 1;
        if is_marked && let Ok(place) = look_up(added, slots, bits, group.color()) {
            let other = &mut added[place];
            if other.is_before(group) {
                other.count += group.count;
                continue;
            }
            group.count += other.count;
            other.count = 0;
        }
        if kept < at {
            unsafe { *groups.add(kept) = *group };
        }
        kept += 1;
    }
    let mut left = 0;
    for at in 0..used {
        if added[at].count > 0 {
            added[left] = added[at];
            left += 1;
        }
    }
    let count = kept + left;
    unsafe {
        let sorted = order(added.as_mut_ptr(), left, spare);
        if sorted != spare {
            core::ptr::copy_nonoverlapping(sorted, spare, left);
        }
        // From the end on, so that nothing is overwritten before it has moved.
        while left > 0 {
            let last = *spare.add(left - 1);
            let first = core::slice::from_raw_parts(groups, kept)
                .partition_point(|group| group.is_before(&last));
            core::ptr::copy(groups.add(first), groups.add(first + left), kept - first);
            kept = first;
            left -= 1;
            *groups.add(kept + left) = last;
        }
    }
    let mut end = 0;
    for at in 0..count {
        let group = unsafe { &mut *groups.add(at) };
        end += group.count;
        group.key = group.color() | u64::from(end) << 32;
    }
    count
}
