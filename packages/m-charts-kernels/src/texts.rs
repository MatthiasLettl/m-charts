//! Looks for a text in many others, which follow each other in memory.
use core::arch::wasm32::*;

/// Rows with a text of `starts[row]..starts[row + 1]` bytes.
pub struct Texts {
    pub bytes: *const u8,
    pub starts: *const u32,
    pub rows: usize,
}

/// Turns the letters A to Z into small ones.
///
/// # Safety
/// There have to be 15 more bytes that may change behind the last one.
pub unsafe fn lower(bytes: *mut u8, length: usize) {
    for at in (0..length).step_by(16) {
        unsafe {
            let place = bytes.add(at).cast::<v128>();
            let value = v128_load(place);
            let is_upper = u8x16_lt(u8x16_sub(value, u8x16_splat(b'A')), u8x16_splat(26));
            v128_store(place, v128_or(value, v128_and(is_upper, u8x16_splat(32))));
        }
    }
}

/// Marks the rows whose text has the bytes of `needle` in it. Compares the first and the last of them with 16 places at
/// once, and all others only where both are right (Muła, "SIMD-friendly algorithms for substring searching", 2016,
/// <http://0x80.pl/articles/simd-strfind.html>).
///
/// # Safety
/// Behind the texts, there has to be room for 16 bytes more than `needle` has, which may not be empty.
pub unsafe fn find(texts: &Texts, needle: &[u8], mut mark: impl FnMut(usize)) {
    unsafe {
        let start_of = |row: usize| *texts.starts.add(row) as usize;
        let origin = start_of(0);
        let end = start_of(texts.rows);
        let bytes = texts.bytes.wrapping_sub(origin);
        let first = u8x16_splat(needle[0]);
        let last = u8x16_splat(needle[needle.len() - 1]);
        let mut row = 0;
        let mut at = origin;
        'blocks: while at + needle.len() <= end {
            let place = bytes.wrapping_add(at);
            let is_first = u8x16_eq(v128_load(place.cast()), first);
            let is_last = u8x16_eq(v128_load(place.add(needle.len() - 1).cast()), last);
            let mut bits = u8x16_bitmask(v128_and(is_first, is_last));
            while bits != 0 {
                let from = at + bits.trailing_zeros() as usize;
                bits &= bits - 1;
                let to = from + needle.len();
                if to > end {
                    break 'blocks;
                }
                if (1..needle.len() - 1)
                    .any(|index| *bytes.wrapping_add(from + index) != needle[index])
                {
                    continue;
                }
                while start_of(row + 1) <= from {
                    row += 1;
                }
                if to <= start_of(row + 1) {
                    mark(row);
                    // One place in each text is enough.
                    at = start_of(row + 1);
                    continue 'blocks;
                }
            }
            at += 16;
        }
    }
}
