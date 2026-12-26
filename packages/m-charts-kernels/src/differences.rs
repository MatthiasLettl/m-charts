//! The difference between a value and the one of the row before or after it that belongs to the same part.
use crate::Mask;
use crate::numbers::Numbers;

/// Which part each row belongs to. All of them belong to one without codes.
#[derive(Clone, Copy)]
pub struct Parts {
    pub codes: *const u8,
    /// Bytes for each code, or none.
    pub width: u32,
    pub count: usize,
    /// The rows of a part follow each other, so that only the last one of all rows matters.
    pub is_grouped: bool,
}

impl Parts {
    #[inline(always)]
    unsafe fn of(self, row: usize) -> usize {
        unsafe {
            match self.width {
                0 => 0,
                1 => usize::from(*self.codes.add(row)),
                2 => usize::from(*self.codes.cast::<u16>().add(row)),
                _ => *self.codes.cast::<u32>().add(row) as usize,
            }
        }
    }

    /// Where the value of a part is, and the mark next to it.
    #[inline(always)]
    fn place(self, part: usize) -> (usize, usize, f64) {
        let place = if self.is_grouped { 0 } else { part };
        (place, self.places() + place, part as f64 + 1.0)
    }

    pub fn places(self) -> usize {
        if self.is_grouped { 1 } else { self.count }
    }
}

/// Calls `visit` for the marked rows in ascending or descending order until it returns false.
#[inline(always)]
fn visit_rows(mask: &Mask, rows: usize, descends: bool, mut visit: impl FnMut(usize) -> bool) {
    let words = rows.div_ceil(32);
    for index in 0..words {
        let word = if descends { words - 1 - index } else { index };
        let mut bits = mask[word];
        while bits != 0 {
            let bit = if descends {
                31 - bits.leading_zeros()
            } else {
                bits.trailing_zeros()
            };
            bits ^= 1 << bit;
            if !visit(word * 32 + bit as usize) {
                return;
            }
        }
    }
}

/// Leaves the value of the last marked row of each part, or of the first one when `is_forward`. Then follow the marks
/// of these parts, which are their numbers from one on, and zero for a part without such a row.
///
/// # Safety
/// The codes have to be below the number of parts.
pub unsafe fn find_ends(
    numbers: &mut Numbers,
    ends: &mut Numbers,
    parts: Parts,
    is_forward: bool,
    mask: &Mask,
    rows: usize,
) {
    let count = parts.places();
    ends[..count * 2].fill(0.0);
    let mut missing = count;
    visit_rows(mask, rows, !is_forward, |row| {
        let (place, marked, mark) = parts.place(unsafe { parts.of(row) });
        if ends[marked] == 0.0 {
            ends[place] = numbers[row];
            ends[marked] = mark;
            missing -= 1;
        }
        missing > 0
    });
    numbers[..count * 2].copy_from_slice(&ends[..count * 2]);
}

/// How to subtract.
pub struct Subtraction {
    pub is_forward: bool,
    /// The numbers have the bits of 64-bit integers.
    pub is_whole: bool,
    /// The result for a marked row without another one or without a value.
    pub missing: f64,
}

/// Puts the difference in place of each value. `known` starts with what `find_ends` found in the rows before the block,
/// or after it.
///
/// # Safety
/// The codes have to be below the number of parts.
pub unsafe fn subtract(
    numbers: &mut Numbers,
    known: &mut Numbers,
    parts: Parts,
    how: &Subtraction,
    mask: &Mask,
    rows: usize,
) {
    visit_rows(mask, rows, how.is_forward, |row| {
        let (place, marked, mark) = parts.place(unsafe { parts.of(row) });
        let (value, other) = (numbers[row], known[place]);
        let (later, earlier) = if how.is_forward {
            (other, value)
        } else {
            (value, other)
        };
        let difference = if known[marked] != mark {
            f64::NAN
        } else if how.is_whole {
            let (later, earlier) = (later.to_bits() as i64, earlier.to_bits() as i64);
            match later.checked_sub(earlier) {
                Some(time) => time as f64,
                None => (i128::from(later) - i128::from(earlier)) as f64,
            }
        } else {
            later - earlier
        };
        known[place] = value;
        known[marked] = mark;
        numbers[row] = if difference.is_finite() {
            difference
        } else {
            how.missing
        };
        true
    });
    for (word, bits) in mask[..rows.div_ceil(32)].iter().enumerate() {
        if *bits != u32::MAX {
            for (bit, number) in numbers[word * 32..word * 32 + 32].iter_mut().enumerate() {
                if bits >> bit & 1 == 0 {
                    *number = f64::NAN;
                }
            }
        }
    }
}
