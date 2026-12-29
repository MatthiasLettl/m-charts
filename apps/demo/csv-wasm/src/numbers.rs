use crate::{NONE, state};

/// Plots draw with single precision, which ends soon after.
const MAX_NUMBER: f64 = 1e37;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const MAX_DECIMALS: u32 = 7;

/// Every power of ten that a double holds exactly.
const POWERS: [f64; 23] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16,
    1e17, 1e18, 1e19, 1e20, 1e21, 1e22,
];

#[derive(Clone, Copy, PartialEq)]
enum Reading {
    /// 1234.5 and 1,234.5
    Point,
    /// 1234,5 and 1.234,5
    Comma,
    Date(Date),
}

#[derive(Clone, Copy, PartialEq)]
enum Date {
    Dashes,
    Slashes,
    Dots,
    MonthFirst,
    DayFirst,
}

/// The numbers of the readings in `READINGS` of `readings.ts`, in the same order.
fn reading(index: u32) -> Option<Reading> {
    Some(match index {
        0 => Reading::Date(Date::Dashes),
        1 => Reading::Date(Date::Slashes),
        2 => Reading::Date(Date::Dots),
        3 => Reading::Date(Date::MonthFirst),
        4 => Reading::Date(Date::DayFirst),
        5 => Reading::Point,
        6 => Reading::Comma,
        _ => return None,
    })
}

enum Cell {
    Value(f64),
    /// Certainly nothing that this reading understands.
    Invalid,
    /// The page has to look at the text.
    Unusual,
}

const ZEROS: u64 = 0x3030_3030_3030_3030;

/// The number of eight digits, whose first one is in the lowest byte.
#[inline(always)]
fn read_eight(word: u64) -> Option<u32> {
    let is_digits = (word & 0xf0f0_f0f0_f0f0_f0f0)
        | ((word.wrapping_add(0x0606_0606_0606_0606) & 0xf0f0_f0f0_f0f0_f0f0) >> 4)
        == 0x3333_3333_3333_3333;
    if !is_digits {
        return None;
    }
    let pairs = (word & 0x0f0f_0f0f_0f0f_0f0f).wrapping_mul(2561) >> 8;
    let fours = (pairs & 0x00ff_00ff_00ff_00ff).wrapping_mul(6_553_601) >> 16;
    Some(((fours & 0x0000_ffff_0000_ffff).wrapping_mul(42_949_672_960_001) >> 32) as u32)
}

/// Numbers of up to eight characters after the sign, with one point at most. Reads past the end, where the input has room.
#[inline(always)]
unsafe fn read_short(digits: &[u8]) -> Option<(f64, bool)> {
    let length = digits.len();
    if length == 0 || length > 8 {
        return None;
    }
    let shift = (8 - length) * 8;
    let word = unsafe { (digits.as_ptr() as *const u64).read_unaligned() };
    let word = if shift == 0 {
        word
    } else {
        word << shift | ZEROS >> (64 - shift)
    };
    let other = word ^ 0x2e2e_2e2e_2e2e_2e2e;
    let points = other.wrapping_sub(0x0101_0101_0101_0101) & !other & 0x8080_8080_8080_8080;
    if points == 0 {
        return Some((read_eight(word)? as f64, false));
    }
    if length == 1 {
        return None;
    }
    // Moves the digits before the point over it.
    let at = points.trailing_zeros() & !7;
    let before = word & ((1 << at) - 1);
    let after = word & !(u64::MAX >> (56 - at));
    let number = read_eight(before << 8 | after | b'0' as u64)?;
    Some((number as f64 / POWERS[7 - at as usize / 8], true))
}

/// Numbers as JavaScript reads them, without marks between thousands.
fn read_plain(text: &[u8], point: u8) -> Cell {
    let (is_negative, digits) = match text {
        [b'-', rest @ ..] => (true, rest),
        [b'+', rest @ ..] => (false, rest),
        _ => (false, text),
    };
    let (mut mantissa, mut count, mut decimals) = (0u64, 0u32, 0i32);
    let (mut has_point, mut has_digits, mut has_exponent) = (false, false, false);
    let mut exponent = 0i32;
    let mut at = 0;
    while at < digits.len() {
        let byte = digits[at];
        at += 1;
        if byte.is_ascii_digit() {
            has_digits = true;
            mantissa = mantissa.wrapping_mul(10).wrapping_add((byte - b'0') as u64);
            count += u32::from(mantissa != 0);
            decimals += i32::from(has_point);
        } else if byte == point && !has_point {
            has_point = true;
        } else if (byte == b'e' || byte == b'E') && has_digits {
            has_exponent = true;
            let sign = digits.get(at).copied();
            at += usize::from(matches!(sign, Some(b'-' | b'+')));
            let from = at;
            while at < digits.len() && digits[at].is_ascii_digit() && at - from < 6 {
                exponent = exponent * 10 + (digits[at] - b'0') as i32;
                at += 1;
            }
            if at == from || at < digits.len() {
                return Cell::Unusual;
            }
            if sign == Some(b'-') {
                exponent = -exponent;
            }
        } else {
            return Cell::Unusual;
        }
    }
    if !has_digits {
        return Cell::Unusual;
    }
    let scale = exponent - decimals;
    // Ids can have more digits than a number holds. Rounded they would be other ids.
    if !has_exponent && scale == 0 && count > 16 {
        return Cell::Invalid;
    }
    let value = if mantissa <= 1 << 53 && count <= 19 && (-22..=22).contains(&scale) {
        // Both numbers are exact, so that only one rounding is left.
        if scale < 0 {
            mantissa as f64 / POWERS[-scale as usize]
        } else {
            mantissa as f64 * POWERS[scale as usize]
        }
    } else if mantissa != 0 && count <= 19 && (-27..=0).contains(&scale) {
        divide(mantissa, -scale as u32)
    } else {
        return Cell::Unusual;
    };
    if value > MAX_SAFE_INTEGER && !has_exponent {
        return Cell::Invalid;
    }
    Cell::Value(if is_negative { -value } else { value })
}

/// The double next to `number / 10^power`. The quotient has more bits than a double, and its last bit tells whether
/// there is a rest, so that only the conversion rounds.
fn divide(number: u64, power: u32) -> f64 {
    let shift = 64 + number.leading_zeros();
    let (dividend, divisor) = ((number as u128) << shift, 5u64.pow(power) as u128);
    let quotient = dividend / divisor;
    let has_rest = quotient * divisor != dividend;
    let scale = f64::from_bits((1023 - (shift + power) as u64) << 52);
    (quotient | has_rest as u128) as f64 * scale
}

/// Numbers with marks between thousands, all of them in the right place.
fn read_grouped(text: &[u8], mark: u8, point: u8) -> Cell {
    let is_signed = matches!(text, [b'-' | b'+', ..]);
    let digits = &text[usize::from(is_signed)..];
    let whole = digits
        .iter()
        .position(|byte| *byte == point)
        .unwrap_or(digits.len());
    let first = digits[..whole]
        .iter()
        .position(|byte| *byte == mark)
        .unwrap_or(whole);
    let groups = &digits[first..whole];
    let is_grouped = (1..=3).contains(&first)
        && digits[0] != b'0'
        && groups.len().is_multiple_of(4)
        && groups
            .as_chunks::<4>()
            .0
            .iter()
            .all(|group| group[0] == mark && group[1..].iter().all(u8::is_ascii_digit));
    let decimals = digits.get(whole + 1..);
    if !digits[..first].iter().all(u8::is_ascii_digit)
        || first == 0
        || (!groups.is_empty() && !is_grouped)
        || decimals
            .is_some_and(|decimals| decimals.is_empty() || !decimals.iter().all(u8::is_ascii_digit))
    {
        return Cell::Invalid;
    }
    let mut plain = [0; 64];
    let mut length = 0;
    for byte in text.iter().filter(|byte| **byte != mark) {
        if length == plain.len() {
            return Cell::Unusual;
        }
        plain[length] = *byte;
        length += 1;
    }
    read_plain(&plain[..length], point)
}

fn read_number(text: &[u8], reading: Reading) -> Cell {
    let has = |mark: u8| text.contains(&mark);
    match reading {
        Reading::Point if has(b',') => read_grouped(text, b',', b'.'),
        Reading::Comma if has(b',') || has(b'.') => read_grouped(text, b'.', b','),
        _ => read_plain(text, b'.'),
    }
}

struct Text<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Text<'_> {
    #[inline(always)]
    fn peek(&self) -> u8 {
        if self.at < self.bytes.len() {
            self.bytes[self.at]
        } else {
            0
        }
    }

    #[inline(always)]
    fn take(&mut self, byte: u8) -> bool {
        let is_there = self.peek() == byte;
        self.at += usize::from(is_there);
        is_there
    }

    #[inline(always)]
    fn digit(&mut self) -> Option<u32> {
        let digit = self.peek().wrapping_sub(b'0');
        if digit > 9 {
            return None;
        }
        self.at += 1;
        Some(digit as u32)
    }

    #[inline(always)]
    fn two(&mut self) -> Option<u32> {
        Some(self.digit()? * 10 + self.digit()?)
    }

    #[inline(always)]
    fn one_or_two(&mut self) -> Option<u32> {
        let first = self.digit()?;
        Some(self.digit().map_or(first, |second| first * 10 + second))
    }

    #[inline(always)]
    fn spaces(&mut self) {
        while matches!(self.peek(), b' ' | b'\t') {
            self.at += 1;
        }
    }
}

/// Days since 1970 in the Gregorian calendar, counted in years that start in March, so that the leap day comes last.
#[inline(always)]
fn count_days(year: u32, month: u32, day: u32) -> i32 {
    let year = year - u32::from(month < 3);
    let month = if month < 3 { month + 9 } else { month - 3 };
    (365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day) as i32 - 719_469
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 => {
            28 + u32::from(
                year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)),
            )
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// Dates and times, as the patterns in `readings.ts` describe them.
fn read_date(bytes: &[u8], format: Date) -> Option<Cell> {
    let mut text = Text { bytes, at: 0 };
    let mark = match format {
        Date::Dashes => b'-',
        Date::Dots => b'.',
        _ => b'/',
    };
    let is_year_first = matches!(format, Date::Dashes | Date::Slashes);
    let year_first = if is_year_first {
        text.two()? * 100 + text.two()?
    } else {
        0
    };
    if is_year_first && !text.take(mark) {
        return None;
    }
    let first = text.one_or_two()?;
    if !text.take(mark) {
        return None;
    }
    let second = text.one_or_two()?;
    let year = if is_year_first {
        year_first
    } else {
        if !text.take(mark) {
            return None;
        }
        text.two()? * 100 + text.two()?
    };
    let (month, day) = if matches!(format, Date::Dots | Date::DayFirst) {
        (second, first)
    } else {
        (first, second)
    };
    let (mut hours, mut minutes, mut seconds, mut fraction) = (0, 0, 0, 0.0);
    let mut half = 0;
    let date_end = text.at;
    while matches!(text.peek(), b'T' | b' ') {
        text.at += 1;
    }
    if text.at > date_end && text.peek().is_ascii_digit() {
        hours = text.one_or_two()?;
        if !text.take(b':') {
            return None;
        }
        minutes = text.two()?;
        if text.take(b':') {
            seconds = text.two()?;
            if text.take(b'.') {
                let from = text.at;
                let mut digits = 0u64;
                while let Some(digit) = text.digit() {
                    digits = digits.wrapping_mul(10).wrapping_add(digit as u64);
                }
                let count = text.at - from;
                if count == 0 || count > 15 {
                    return None;
                }
                fraction = digits as f64 / POWERS[count];
            }
        }
        text.spaces();
        half = text.peek() | 0x20;
        if matches!(half, b'a' | b'p') {
            text.at += 1;
            if text.peek() | 0x20 != b'm' {
                return None;
            }
            text.at += 1;
        } else {
            half = 0;
        }
    } else {
        text.at = date_end;
    }
    text.spaces();
    let mut offset = 0;
    match text.peek() {
        b'Z' => text.at += 1,
        b'U' if bytes[text.at..].starts_with(b"UTC") => text.at += 3,
        sign @ (b'+' | b'-') => {
            text.at += 1;
            let zone_hours = text.two()?;
            let has_mark = text.take(b':');
            let zone_minutes = if has_mark || text.at < bytes.len() {
                text.two()?
            } else {
                0
            };
            if zone_hours > 14 || zone_minutes > 59 {
                return Some(Cell::Invalid);
            }
            offset = (zone_hours * 60 + zone_minutes) as i32 * if sign == b'-' { -1 } else { 1 };
        }
        _ => {}
    }
    if text.at != bytes.len() {
        return None;
    }
    // Some programs write the year 1 for no date.
    if year < 100
        || !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || minutes > 59
        || seconds > 59
    {
        return Some(Cell::Invalid);
    }
    if if half == 0 {
        hours > 23
    } else {
        !(1..=12).contains(&hours)
    } {
        return Some(Cell::Invalid);
    }
    if half != 0 {
        hours = hours % 12 + if half == b'p' { 12 } else { 0 };
    }
    let minutes = count_days(year, month, day) as f64 * 1440.0 + (hours * 60 + minutes) as f64
        - offset as f64;
    Some(Cell::Value(
        (minutes * 60.0 + seconds as f64) * 1000.0 + fraction * 1000.0,
    ))
}

/// What programs write for no value. No text that starts with a digit is one.
fn is_missing(text: &[u8]) -> bool {
    match text {
        [] => true,
        [first, ..] if first.is_ascii_digit() => false,
        [b'-'] => true,
        _ if text.len() > 4 => false,
        _ => [&b"n/a"[..], b"na", b"nan", b"none", b"null"]
            .iter()
            .any(|name| text.eq_ignore_ascii_case(name)),
    }
}

#[inline(always)]
fn read(text: &[u8], reading: Reading) -> Cell {
    match reading {
        Reading::Date(format) => read_date(text, format).unwrap_or(Cell::Unusual),
        _ => read_number(text, reading),
    }
}

#[inline(always)]
fn count_unreadable(cell: Cell, unreadable: &mut u32) -> f64 {
    match cell {
        Cell::Value(value) if value.abs() <= MAX_NUMBER => value,
        _ => {
            *unreadable += 1;
            f64::NAN
        }
    }
}

/// Reads a column in one or two ways. Cells that only the page can read end up in `rows`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn read_numbers(column: usize, first: u32, second: u32) {
    let state = state();
    let Some(first) = reading(first) else { return };
    let second = reading(second);
    let is_date = matches!(first, Reading::Date(_));
    let (mut unusual, mut unreadable, mut other_unreadable, mut first_difference) = (0, 0, 0, NONE);
    unsafe {
        for row in 0..state.row_count as usize {
            let (text, _) = state.cell(row, column);
            let is_negative = matches!(text, [b'-', ..]);
            if !is_date
                && let Some((value, has_point)) = read_short(&text[usize::from(is_negative)..])
                && !(has_point && (second.is_some() || first == Reading::Comma))
            {
                let value = if is_negative { -value } else { value };
                *state.values.add(row) = value;
                *state.others.add(row) = value;
                continue;
            }
            if is_missing(text) {
                *state.values.add(row) = f64::NAN;
                *state.others.add(row) = f64::NAN;
                continue;
            }
            let value = read(text, first);
            let other = if let Some(second) = second {
                read(text, second)
            } else {
                Cell::Invalid
            };
            if matches!(value, Cell::Unusual) || matches!(other, Cell::Unusual) {
                *state.rows.add(unusual as usize) = row as u32;
                unusual += 1;
                continue;
            }
            let value = count_unreadable(value, &mut unreadable);
            *state.values.add(row) = value;
            if second.is_some() {
                let other = count_unreadable(other, &mut other_unreadable);
                *state.others.add(row) = other;
                if first_difference == NONE
                    && value.to_bits() != other.to_bits()
                    && !(value.is_nan() && other.is_nan())
                {
                    first_difference = row as u32;
                }
            }
        }
    }
    state.unusual_count = unusual;
    state.unreadable = unreadable;
    state.other_unreadable = other_unreadable;
    state.first_difference = first_difference;
}

/// Finds up to `max` rows with a value, starting at `from`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn find_known(column: usize, from: usize, max: usize) -> usize {
    let state = state();
    let mut count = 0;
    unsafe {
        for row in from..state.row_count as usize {
            if count == max {
                break;
            }
            if !is_missing(state.cell(row, column).0) {
                *state.rows.add(count) = row as u32;
                count += 1;
            }
        }
    }
    count
}

/// Without a sign. From here on every double is a whole number.
const ALL_WHOLE: f64 = 4_503_599_627_370_496.0;

/// The nearest whole number of a positive one.
#[inline(always)]
fn round(value: f64) -> f64 {
    let rounded = (value + ALL_WHOLE) - ALL_WHOLE;
    if value < ALL_WHOLE { rounded } else { value }
}

/// What decides how to store numbers. Makes them single precision in place if that keeps every digit.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn summarize(values: *mut f64, count: usize) {
    let state = state();
    let numbers = unsafe { core::slice::from_raw_parts_mut(values, count) };
    let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut is_integer, mut is_single, mut missing) = (true, true, 0);
    for value in numbers.iter().copied() {
        min = if value < min { value } else { min };
        max = if value > max { value } else { max };
        let is_missing = value.is_nan();
        missing += u32::from(is_missing);
        is_integer &= round(value.abs()) == value.abs() || is_missing;
        is_single &= value as f32 as f64 == value || is_missing;
    }
    let mut decimals = 0;
    if !is_integer {
        for value in numbers.iter().copied() {
            let value = value.abs();
            while !value.is_nan()
                && decimals <= MAX_DECIMALS
                && round(value * POWERS[decimals as usize]) / POWERS[decimals as usize] != value
            {
                decimals += 1;
            }
        }
    }
    let size = min.abs().max(max.abs());
    let fits = min > max
        || is_single
        || if is_integer {
            size <= 16_777_216.0
        } else {
            decimals <= MAX_DECIMALS && size * POWERS[decimals as usize] <= 8_388_608.0
        };
    if fits {
        let singles = values as *mut f32;
        for index in 0..count {
            unsafe { *singles.add(index) = *values.add(index) as f32 };
        }
    }
    state.min = min;
    state.max = max;
    state.is_integer = u32::from(is_integer);
    state.decimals = decimals;
    state.is_single = u32::from(is_single);
    state.is_stored_single = u32::from(fits);
    state.missing = missing;
}
