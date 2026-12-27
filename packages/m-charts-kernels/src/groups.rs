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

#[repr(C)]
pub struct Groups {
    pub cells: Cells,
    slots: *mut Group,
    /// The table has two to the power of this many places.
    bits: u32,
    used: u32,
}

#[inline(always)]
fn hash(key: u64, bits: u32) -> usize {
    let mixed = (key as u32) ^ ((key >> 32) as u32).wrapping_mul(0x85eb_ca6b);
    (mixed.wrapping_mul(0x9e37_79b1) >> (32 - bits)) as usize
}

impl Group {
    #[inline(always)]
    fn add(&mut self, other: &Group) {
        self.count += other.count;
        if other.first_value < self.first_value
            || (other.first_value == self.first_value && other.first_row < self.first_row)
        {
            self.first_value = other.first_value;
            self.first_row = other.first_row;
        }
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
    groups: &mut Groups,
    (first_row, rows): (u32, usize),
    mask: &Mask,
    colors: &Painted,
) -> u32 {
    let found = unsafe { find(values, kind, &groups.cells, rows, mask) };
    let wide = widen(values, kind, rows, 0);
    let last = (1usize << groups.bits) - 1;
    for (word, &bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        for_bits(bits, |bit| unsafe {
            let row = word * 32 + bit;
            let cell = *found.get_unchecked(row);
            if cell == 0 {
                return;
            }
            let key = u64::from(cell) << 32 | u64::from(*colors.get_unchecked(row));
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
                    groups.used += 1;
                    return;
                }
                at = (at + 1) & last;
            }
        });
    }
    groups.used
}

/// Moves all groups to `out`, one cell after the other. `starts` tells where each cell starts, with two more places than cells.
pub unsafe fn split(groups: &mut Groups, starts: &mut [u32], out: *mut Group) {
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
    groups.used = 0;
}

static mut DIGITS: [[u32; 256]; 12] = [[0; 256]; 12];

/// Merges the groups of a cell with the same color and orders them by their first value and row. Returns their number.
pub unsafe fn merge(
    groups: *mut Group,
    count: usize,
    spare: *mut Group,
    slots: *mut u32,
    bits: u32,
) -> usize {
    let (slots, digits) = unsafe {
        let digits = &mut *(&raw mut DIGITS).cast::<[[u32; 256]; 12]>();
        (core::slice::from_raw_parts_mut(slots, 1 << bits), digits)
    };
    slots.fill(0);
    let mut used = 0;
    for at in 0..count {
        let group = unsafe { *groups.add(at) };
        let color = group.key & 0xffff_ffff;
        let mut slot = hash(color, bits);
        loop {
            if slots[slot] == 0 {
                unsafe {
                    *groups.add(used) = Group {
                        key: color,
                        ..group
                    }
                };
                used += 1;
                slots[slot] = used as u32;
                break;
            }
            let known = unsafe { &mut *groups.add(slots[slot] as usize - 1) };
            if known.key == color {
                known.add(&group);
                break;
            }
            slot = (slot + 1) & (slots.len() - 1);
        }
    }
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
    let mut end = 0;
    for (at, group) in list(from).iter().enumerate() {
        end += group.count;
        let key = group.key | u64::from(end) << 32;
        unsafe { *groups.add(at) = Group { key, ..*group } };
    }
    used
}
