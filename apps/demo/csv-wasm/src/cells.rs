use crate::{ESCAPED, NONE, state, trim};

/// A longer quoted cell is more likely a stray quote. Counts like the length of a text in JavaScript.
const MAX_QUOTED_LENGTH: usize = 1_000_000;

/// Marks the delimiters and line ends in the 64 bytes around the current one. A line end behind the input stops it.
struct Marks {
    input: *const u8,
    delimiter: u8,
    block: usize,
    bits: u64,
}

impl Marks {
    #[inline(always)]
    unsafe fn load(&mut self, block: usize) {
        self.block = block;
        self.bits = unsafe { mark(self.input.add(block), self.delimiter) };
    }

    #[inline(always)]
    unsafe fn seek(&mut self, at: usize) {
        unsafe {
            if at & !63 != self.block {
                self.load(at & !63);
            }
        }
        self.bits &= u64::MAX << (at & 63);
    }

    #[inline(always)]
    unsafe fn next(&mut self) -> usize {
        while self.bits == 0 {
            unsafe { self.load(self.block + 64) };
        }
        let at = self.block + self.bits.trailing_zeros() as usize;
        self.bits &= self.bits - 1;
        at
    }
}

/// SIMD instructions are not faster here, as most cells are short, and some browsers do not have them.
#[inline(always)]
unsafe fn mark(bytes: *const u8, delimiter: u8) -> u64 {
    const ONES: u64 = 0x0101_0101_0101_0101;
    const LOW: u64 = 0x7f7f_7f7f_7f7f_7f7f;
    // The top bit of every byte that is zero.
    let zeros = |word: u64| !(((word & LOW) + LOW) | word | LOW);
    let mut bits = 0;
    for part in 0..8 {
        let word = unsafe { (bytes.add(part * 8) as *const u64).read_unaligned() };
        let found = zeros(word ^ (ONES * delimiter as u64)) | zeros(word ^ (ONES * b'\n' as u64));
        bits |= ((found >> 7).wrapping_mul(0x0102_0408_1020_4080) >> 56) << (part * 8);
    }
    bits
}

/// The length of a text in JavaScript, at least `limit` if it is longer.
fn text_length(bytes: &[u8], is_utf8: bool, limit: usize) -> usize {
    if !is_utf8 || bytes.len() < limit {
        return bytes.len();
    }
    let mut length = 0;
    for byte in bytes {
        length += usize::from(byte & 0xc0 != 0x80) + usize::from(*byte >= 0xf0);
        if length >= limit {
            break;
        }
    }
    length
}

enum Quoted {
    /// The place of the closing quote, and whether there are doubled ones before it.
    Closed(usize, bool),
    /// The input ends before it is clear.
    Cut,
    Stray,
}

#[inline(never)]
unsafe fn find_quote(
    input: *const u8,
    from: usize,
    length: usize,
    is_last: bool,
    is_utf8: bool,
) -> Quoted {
    let mut at = from;
    let mut is_escaped = false;
    let bytes = |end: usize| unsafe { core::slice::from_raw_parts(input.add(from), end - from) };
    loop {
        while at < length && unsafe { *input.add(at) } != b'"' {
            at += 1;
        }
        // Counting is slow, and hardly any text is that long.
        if at - from >= MAX_QUOTED_LENGTH
            && text_length(bytes(at), is_utf8, MAX_QUOTED_LENGTH) >= MAX_QUOTED_LENGTH
        {
            return Quoted::Stray;
        }
        if at >= length {
            return if is_last { Quoted::Stray } else { Quoted::Cut };
        }
        if at + 1 == length && !is_last {
            return Quoted::Cut;
        }
        if at + 1 == length || unsafe { *input.add(at + 1) } != b'"' {
            return Quoted::Closed(at, is_escaped);
        }
        is_escaped = true;
        at += 2;
    }
}

/// Finds the cells of up to `max_rows` rows that start before `stop`, with quoted cells as in RFC 4180. The input
/// has `length` bytes, and `is_last` tells whether the file ends there.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_cells(
    from: usize,
    stop: usize,
    length: usize,
    is_last: bool,
    max_rows: u32,
) {
    let state = state();
    let (input, width, columns) = (state.input, state.width as usize, state.columns as usize);
    let is_utf8 = state.is_utf8 != 0;
    let delimiter_length = state.delimiter_length as usize;
    let delimiter = state.delimiter.to_le_bytes();
    let last_byte = delimiter[delimiter_length - 1];
    let mut marks = Marks {
        input,
        delimiter: last_byte,
        block: NONE as usize,
        bits: 0,
    };
    let mut skip = state.skip;
    let (mut rows, mut long_rows, mut short_rows, mut is_cut) = (0, 0, 0, false);
    let mut row_start = from;
    let mut cells = state.cells;
    unsafe {
        marks.seek(from);
        'rows: while row_start < stop && row_start < length && rows < max_rows {
            let mut count = 0;
            let mut start = row_start;
            // Spreadsheets write empty rows, too.
            let mut has_text = false;
            let mut has_more = false;
            loop {
                let mut at = start;
                let mut quoted = NONE as usize;
                let mut is_escaped = false;
                if *input.add(start) == b'"' && start < length {
                    match find_quote(input, start + 1, length, is_last, is_utf8) {
                        Quoted::Closed(close, has_doubled) => {
                            quoted = close;
                            is_escaped = has_doubled;
                            at = close + 1;
                            marks.seek(at);
                        }
                        Quoted::Cut => {
                            is_cut = true;
                            break 'rows;
                        }
                        Quoted::Stray => {}
                    }
                }
                let mut end = marks.next();
                let mut is_line_end = *input.add(end) == b'\n';
                while !is_line_end && delimiter_length > 1 {
                    let first = (end + 1).wrapping_sub(delimiter_length);
                    if first >= at
                        && first <= end
                        && (0..delimiter_length)
                            .all(|index| *input.add(first + index) == delimiter[index])
                    {
                        end = first;
                        break;
                    }
                    end = marks.next();
                    is_line_end = *input.add(end) == b'\n';
                }
                if end >= length {
                    if !is_last {
                        is_cut = true;
                        break 'rows;
                    }
                    end = length;
                    is_line_end = true;
                }
                let next = if is_line_end {
                    end + 1
                } else {
                    end + delimiter_length
                };
                if is_line_end && end > at && *input.add(end - 1) == b'\r' {
                    end -= 1;
                }
                // Text after the closing quote means that the quotes belong to the value.
                let is_quoted = quoted != NONE as usize
                    && (end == at
                        || trim(
                            core::slice::from_raw_parts(input.add(at), end - at),
                            is_utf8,
                        )
                        .is_empty());
                let (cell_start, cell_end) = if is_quoted {
                    (start + 1, quoted)
                } else {
                    (start, end)
                };
                has_text |= cell_end > cell_start;
                if count < columns {
                    let flag = if is_quoted && is_escaped { ESCAPED } else { 0 };
                    *cells.add(count) = [cell_start as u32 | flag, cell_end as u32];
                }
                if count >= width && !has_more {
                    let cell =
                        core::slice::from_raw_parts(input.add(cell_start), cell_end - cell_start);
                    has_more = !trim(cell, is_utf8).is_empty();
                }
                count += 1;
                start = next;
                if is_line_end {
                    break;
                }
            }
            row_start = start;
            if !has_text {
                continue;
            }
            if skip > 0 {
                skip -= 1;
            } else if has_more {
                long_rows += 1;
            } else {
                short_rows += u32::from(count < width);
                for index in count..columns {
                    *cells.add(index) = [0, 0];
                }
                cells = cells.add(columns);
                rows += 1;
            }
        }
    }
    state.end = row_start.min(length) as u32;
    state.row_count = rows;
    state.long_rows = long_rows;
    state.short_rows = short_rows;
    state.skip = skip;
    state.is_cut = u32::from(is_cut);
}
