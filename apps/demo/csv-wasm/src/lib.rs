//! Reads the bytes of a CSV file: finds the cells of a few thousand rows, then reads one column after the other.
//! `csvBytes.ts` lays out the memory, reads the cells that are unusual, and explains the rules.
#![no_std]

mod cells;
mod names;
mod numbers;

use core::ptr::addr_of_mut;

/// Where everything is, which `csvBytes.ts` writes here, and what the last call found.
#[repr(C)]
pub struct State {
    input: *const u8,
    /// Start and end of each cell, row after row. The start has `ESCAPED` for cells with doubled quotes.
    cells: *mut [u32; 2],
    values: *mut f64,
    others: *mut f64,
    /// Rows of the cells that the page has to read.
    rows: *mut u32,
    names: *mut names::Names,
    /// Cells per row, and how many of them are kept.
    width: u32,
    columns: u32,
    delimiter: u32,
    delimiter_length: u32,
    is_utf8: u32,

    /// Results of `find_cells`.
    end: u32,
    row_count: u32,
    long_rows: u32,
    short_rows: u32,
    skip: u32,
    is_cut: u32,

    /// Results of `read_numbers`.
    unusual_count: u32,
    unreadable: u32,
    other_unreadable: u32,
    /// The first row that two readings understand differently.
    first_difference: u32,

    /// Results of `summarize`.
    min: f64,
    max: f64,
    is_integer: u32,
    /// Digits after the point, or 8 for more than 7.
    decimals: u32,
    /// Whether single precision holds every value as it is.
    is_single: u32,
    is_stored_single: u32,
    missing: u32,
}

pub const ESCAPED: u32 = 1 << 31;
pub const NONE: u32 = u32::MAX;

static mut STATE: State = unsafe { core::mem::zeroed() };

pub fn state() -> &'static mut State {
    // One thread runs one call at a time.
    unsafe { &mut *addr_of_mut!(STATE) }
}

impl State {
    /// The text of a cell without white space around it, and its start with `ESCAPED`.
    #[inline(always)]
    unsafe fn cell(&self, row: usize, column: usize) -> (&'static [u8], bool) {
        unsafe {
            let [start, end] = *self.cells.add(row * self.columns as usize + column);
            let is_escaped = start & ESCAPED != 0;
            let start = start & !ESCAPED;
            let bytes =
                core::slice::from_raw_parts(self.input.add(start as usize), (end - start) as usize);
            (trim(bytes, self.is_utf8 != 0), is_escaped)
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn state_pointer() -> *mut State {
    addr_of_mut!(STATE)
}

/// Bytes of the white space at an end of a text, as `String.prototype.trim` knows it.
fn count_space(bytes: &[u8], is_utf8: bool, is_start: bool) -> usize {
    let pick = |count: usize| {
        if is_start {
            bytes.get(..count)
        } else {
            bytes.get(bytes.len().wrapping_sub(count)..)
        }
    };
    match (pick(1), pick(2), pick(3)) {
        (Some([b' ' | b'\t' | b'\n' | 0x0b | 0x0c | b'\r']), ..) => 1,
        (Some([0xa0]), ..) if !is_utf8 => 1,
        (_, Some([0xc2, 0xa0]), _) if is_utf8 => 2,
        (.., Some(&[a, b, c])) if is_utf8 && is_wide_space([a, b, c]) => 3,
        _ => 0,
    }
}

fn is_wide_space(bytes: [u8; 3]) -> bool {
    matches!(
        bytes,
        [0xe1, 0x9a, 0x80]
            | [0xe2, 0x80, 0x80..=0x8a | 0xa8 | 0xa9 | 0xaf]
            | [0xe2, 0x81, 0x9f]
            | [0xe3, 0x80, 0x80]
            | [0xef, 0xbb, 0xbf]
    )
}

#[inline(always)]
pub fn trim(bytes: &[u8], is_utf8: bool) -> &[u8] {
    match bytes {
        [] | [b'!'..=b'~'] | [b'!'..=b'~', .., b'!'..=b'~'] => bytes,
        _ => trim_space(bytes, is_utf8),
    }
}

#[inline(never)]
fn trim_space(mut bytes: &[u8], is_utf8: bool) -> &[u8] {
    loop {
        let start = count_space(bytes, is_utf8, true);
        bytes = &bytes[start..];
        let end = count_space(bytes, is_utf8, false);
        bytes = &bytes[..bytes.len() - end];
        if start + end == 0 {
            return bytes;
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
