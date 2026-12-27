//! Counts rows by cell and color, however many colors there are.
//!
//! Each thread counts in a small table and empties it when it is full. What
//! the threads found is then merged cell by cell.
use crate::Mask;
use crate::count::{Cells, find, for_bits};
use crate::paint::Painted;
use crate::values::widen;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Group {
    /// The smallest value and its first row.
    first_value: f64,
    /// The color in the low half. The high half is the cell in a table, where zero means an empty place, and after
    /// `merge` the number of rows up to the end of this group.
    key: u64,
    count: u32,
    first_row: u32,
}

/// Several of these can share a table, so that one pass over the rows counts the cells of several columns.
#[repr(C)]
pub struct Groups {
    pub cells: Cells,
    slots: *mut Group,
    /// How many places of the table are in use.
    used: *mut u32,
    /// The table has two to the power of this many places.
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

/// Adds the rows of a block. Returns how many places of the table are in use, which has room for all of them.
pub unsafe fn add(
    values: *const u8,
    kind: u32,
    groups: &Groups,
    (first_row, rows): (u32, usize),
    mask: &Mask,
    colors: &Painted,
) -> u32 {
    let found = unsafe { find(values, kind, &groups.cells, rows, mask) };
    let wide = widen(values, kind, rows, 0);
    let last = (1usize << groups.bits) - 1;
    let mut used = unsafe { *groups.used };
    for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        for_bits(bits, |bit| unsafe {
            let row = word * 32 + bit;
            let cell = *found.get_unchecked(row);
            if cell == 0 {
                return;
            }
            let key = u64::from(groups.first_cell + cell) << 32 | u64::from(*colors.get_unchecked(row));
            let value = *wide.add(row);
            let first_row = first_row + row as u32;
            let mut at = hash(key, groups.bits);
            loop {
                let group = &mut *groups.slots.add(at);
                if group.key == key {
                    group.count += 1;
                    if value < group.first_value {
                        group.first_value = value;
                        group.first_row = first_row;
                    }
                    return;
                }
                if group.key >> 32 == 0 {
                    *group = Group {
                        first_value: value,
                        key,
                        count: 1,
                        first_row,
                    };
                    used += 1;
                    return;
                }
                at = (at + 1) & last;
            }
        });
    }
    unsafe { *groups.used = used };
    used
}

/// Moves all groups to `out`, one cell after the other. `starts` tells where each cell starts, with two more places than cells.
pub unsafe fn split(groups: &Groups, starts: &mut [u32], out: *mut Group) {
    let slots = unsafe { core::slice::from_raw_parts_mut(groups.slots, 1 << groups.bits) };
    let cell_of = |group: &Group| (group.key >> 32) as usize;
    starts.fill(0);
    for cell in slots.iter().map(cell_of) {
        starts[cell + 2] += u32::from(cell > 0);
    }
    for cell in 2..starts.len() {
        starts[cell] += starts[cell - 1];
    }
    for group in slots {
        let cell = cell_of(group);
        if cell > 0 {
            unsafe { *out.add(starts[cell + 1] as usize) = *group };
            starts[cell + 1] += 1;
            group.key = 0;
        }
    }
    unsafe { *groups.used = 0 };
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
