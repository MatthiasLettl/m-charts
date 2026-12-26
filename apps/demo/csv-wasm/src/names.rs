use crate::{ESCAPED, state};

/// More than a plot can name. `readTableFile.ts` has the exact limit.
const MAX_NAMES: usize = 24_000;
const SLOTS: usize = 1 << 15;

#[repr(C)]
struct Name {
    start: u32,
    end: u32,
    hash: u32,
    count: u32,
}

/// The different texts of one column in one part, in the order in which they appear.
#[repr(C)]
pub struct Names {
    count: u32,
    is_full: u32,
    names: [Name; MAX_NAMES],
    /// Places in `names`, counting from 1.
    slots: [u16; SLOTS],
}

#[unsafe(no_mangle)]
pub extern "C" fn names_size() -> usize {
    size_of::<Names>()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn clear_names(index: usize) {
    unsafe {
        let names = &mut *state().names.add(index);
        names.count = 0;
        names.is_full = 0;
        names.slots.fill(0);
    }
}

#[inline(always)]
fn hash(bytes: &[u8]) -> u32 {
    const FACTOR: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut hash = bytes.len() as u64;
    let (parts, rest) = bytes.as_chunks::<8>();
    for part in parts {
        hash = (hash ^ u64::from_le_bytes(*part)).wrapping_mul(FACTOR);
        hash ^= hash >> 29;
    }
    let mut word = 0;
    for byte in rest {
        word = word << 8 | *byte as u64;
    }
    hash = (hash ^ word).wrapping_mul(FACTOR);
    (hash >> 32) as u32
}

/// Writes the number of the text of each cell into the values, as 16 bits. Among names "NA" can be an answer, so only
/// empty cells are empty.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn read_names(column: usize, index: usize) {
    let state = state();
    unsafe {
        let names = &mut *state.names.add(index);
        let codes = state.values as *mut u16;
        for row in 0..state.row_count as usize {
            let (text, is_escaped) = state.cell(row, column);
            let hash = hash(text);
            let mut slot = hash as usize % SLOTS;
            let code = loop {
                let place = names.slots[slot] as usize;
                if place == 0 {
                    let count = names.count as usize;
                    if count == MAX_NAMES {
                        names.is_full = 1;
                        return;
                    }
                    let start = text.as_ptr().offset_from(state.input) as u32;
                    let flag = if is_escaped { ESCAPED } else { 0 };
                    names.names[count] = Name {
                        start: start | flag,
                        end: start + text.len() as u32,
                        hash,
                        count: 0,
                    };
                    names.count += 1;
                    names.slots[slot] = names.count as u16;
                    break count;
                }
                let name = &names.names[place - 1];
                let start = name.start & !ESCAPED;
                if name.hash == hash
                    && (name.start & ESCAPED != 0) == is_escaped
                    && core::slice::from_raw_parts(
                        state.input.add(start as usize),
                        (name.end - start) as usize,
                    ) == text
                {
                    break place - 1;
                }
                slot = (slot + 1) % SLOTS;
            };
            names.names[code].count += 1;
            *codes.add(row) = code as u16;
        }
    }
}
