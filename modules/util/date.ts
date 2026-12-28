import type { NumberRange } from './types.ts';

/** A value that can be converted to a Date: Date object, numeric timestamp, or date string */
export type DateLike = Date | number | string;


/**
 * Accepts a date, a numeric timestamp, or a string that looks like a Date.
 * This does a bit of work to try to treat strings as ISO dates.
 * (Without it, string dates might be interpreted in the time zone of the user).
 *
 * @param val - The Date-like value to convert
 * @returns A valid Date, or `null` if input couldn't be turned into a Date
 *
 * @example
 * utilDate(new Date())           // returns the Date object
 * utilDate(1704067200000)        // returns Date from timestamp
 * utilDate('2024-01-01')         // returns Date, treated as UTC
 * utilDate('invalid')            // returns null
 */
export function utilDate(val: Nullable<DateLike>): Date | null {
  let d: Date | undefined;

  if (val instanceof Date) {
    d = val;

  } else if (typeof val === 'number') {  // treat as a timestamp
    d = new Date(val);

  } else if (typeof val === 'string' && val !== '') {
    let s = val;
    if (/^\d{4}/.test(s)) {    // starts with 4 digits..
      if (!(/([+-]\d{2}:\d{2}|Z)$/i).test(s)) {  // if it doesn't already end in a timezone
        s += 'Z';    // append Z to treat the string as a UTC date
      }
    }
    d = new Date(s);
  }

  return (d && isFinite(d.getTime())) ? d : null;    // valid date, or null
}


/**
 * Returns a date string as ISO short format, for example 'YYYY-MM-DD'.
 * Accepts a date, a numeric timestamp, or a string that looks like a Date.
 *
 * @param val - The Date-like value to convert to a date string
 * @returns Date string in 'YYYY-MM-DD' format, or empty string if invalid input
 *
 * @example
 * utilDateString(new Date('2024-01-15'))  // returns '2024-01-15'
 * utilDateString(1704067200000)           // returns '2024-01-01'
 * utilDateString('invalid')               // returns ''
 */
export function utilDateString(val: Nullable<DateLike>): string {
  const d = utilDate(val);
  if (!d) return '';

  return d.toISOString().split('T')[0];  // Return the date part of the ISO string
}


/**
 * Returns the span of days that a date can mean, as people write dates in `start_date` and `end_date`.
 * It's for comparing: each day is a number that reads as YYYYMMDD, and an open side is infinite.
 * - ISO dates of any precision, with years before 1 CE: `1939`, `1939-09`, `1939-09-01`, `-0479`
 * - What OSM has for approximate dates: `~1855`, `1860s`, `C18`, `mid C17..late C17`, `before 1855`, `480 BC`
 * - Extended Date/Time Format (EDTF), as far as it's used: `18XX`, `1970~/1999~`, `/1950`
 * - Anything else that has one year in it: that year (`July 2023`, `27.10.1971`)
 *
 * An approximate date means the date it gives, and "early", "mid" and "late" are left out.
 *
 * @see https://wiki.openstreetmap.org/wiki/Key:start_date#Formatting
 * @see https://www.loc.gov/standards/datetime/
 *
 * @param val - The text to read
 * @returns The first and last day, or `null` if it can't be read
 *
 * @example
 * utilDateRange('1939-09')       // returns [19390901, 19390931]   (every month has 31 days here)
 * utilDateRange('1860s')         // returns [18600101, 18691231]
 * utilDateRange('480 BC')        // returns [-4789899, -4788769]   (the year -479)
 * utilDateRange('before 1855')   // returns [-Infinity, 18550101]
 * utilDateRange('unknown')       // returns null
 */
export function utilDateRange(val: Nullable<string>): NumberRange | null {
  const s = (val ?? '').toLowerCase()
    .replace(/[~?%[\]{}]/g, '')                    // approximate, uncertain, one of a set
    .replace(/\b(early|mid|late)[\s-]+/g, '')
    .replace(/\bc(irca|a)?\.?\s*(?=\d{3})/g, '')    // "c. 1973", not "C19"
    .replace(/^\.\.\/|\/\.\.$/, '/')              // EDTF has "../1950" for an open side
    .trim();

  // before, after
  const oneSided = s.match(/^(before|after)\s+(.+)$/);
  if (oneSided) {
    const range = utilDateRange(oneSided[2]);
    if (!range) return null;
    return (oneSided[1] === 'before') ? [-Infinity, range[0]] : [range[0], Infinity];
  }

  // from one date to another, either side can be left open
  const sides = s.match(/^\d{4}\s*[-–]\s*\d{4}$/) ? s.split(/[-–]/) : s.split(/\.{2,}|\/|;/);
  if (sides.length === 2 && sides.some(side => side.trim())) {
    const [from, to] = sides.map(side => utilDateRange(side));
    const isReadable = (from || !sides[0].trim()) && (to || !sides[1].trim());
    if (isReadable) {
      const first = from?.[0] ?? -Infinity;
      const last = to?.[1] ?? Infinity;
      return (first <= last) ? [first, last] : [to![0], from![1]];   // (backwards)
    }
  }

  const years = (first: number, last: number): NumberRange => [first * 10000 + 101, last * 10000 + 1231];

  // YYYY, YYYY-MM, YYYY-MM-DD
  const iso = s.match(/^(-?\d{3,4}|-\d{5,6})(?:-(\d{1,2}|xx))?(?:-(\d{1,2}|xx))?(?:t.*)?$/);
  if (iso) {
    const [year, month, day] = [+iso[1], +iso[2], +iso[3]];   // (NaN if there is none, or "xx")
    if (!(month >= 1 && month <= 12)) return years(year, year);
    const days = (day >= 1 && day <= 31) ? [day, day] : [1, 31];
    return [year * 10000 + month * 100 + days[0], year * 10000 + month * 100 + days[1]];
  }

  // 480 BC (there's no year 0: 1 BC is the ISO year 0000)
  const era = s.match(/^(\d{1,4})\s*(bce?|ce|ad)$/);
  if (era) {
    const year = era[2].startsWith('b') ? 1 - +era[1] : +era[1];
    return years(year, year);
  }

  // 1860s, 186X, 18XX
  const digits = s.match(/^(?:(\d{3})0s|(\d{1,3})(x+))$/);
  if (digits && (digits[1] || digits[2].length + digits[3].length === 4)) {
    const size = digits[1] ? 10 : 10 ** digits[3].length;
    const first = +(digits[1] ?? digits[2]) * size;
    return years(first, first + size - 1);
  }

  // C18, 18th century
  const century = s.match(/^(?:c(\d{1,2})|(\d{1,2})(?:st|nd|rd|th) century)$/);
  if (century) {
    const last = +(century[1] ?? century[2]) * 100;
    return years(last - 100, last - 1);
  }

  const found = s.match(/(?<!\d)[12]\d{3}(?!\d)/g);
  return (found?.length === 1) ? years(+found[0], +found[0]) : null;
}
