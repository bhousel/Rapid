import diacritics from 'diacritics';

import type { NumberRange } from './types.ts';


/**
 * This converts a string into a "normalized" version useful for searching and comparisons.
 * (Various versions of this exist in other projects, see NSI, OCI, etc.)
 *
 * - Diacritics are normalized into as few code points as possible. ('o◌̈' -> 'ö')
 * - A few common substitutions are made ('&' -> 'and')
 * - Letters and Decimal Numbers are kept, everything else (punctuation, spaces, etc) removed
 * - Diacritics are folded into their latin form  ('ö' -> 'o')
 *
 * @see https://dev.to/tillsanders/let-s-stop-using-a-za-z-4a0m
 * @see https://stackoverflow.com/questions/4328500/how-can-i-strip-all-punctuation-from-a-string-in-javascript-using-regex
 *
 * @param str - The input string
 * @returns The normalized string
 *
 * @example
 * utilNormalizeString('Héllo Wörld!')  // returns 'helloworld'
 * utilNormalizeString('Rock & Roll')   // returns 'rockandroll'
 */
export function utilNormalizeString(str: string): string {
  if (typeof str !== 'string') return '';

  // Get diacritic marks into a consistent format, prefer them combined into fewer characters.
  // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/normalize
  str = str.normalize('NFKC');

  return diacritics.remove(
    str
      .replace(/&/g, 'and')
      .replace(/(İ|i̇)/ig, 'i')   // Turkish, for BİM, İşbank - NSI#5017, NSI#8261
      .replace(/[^\p{L}\p{Nd}]/gu, '')   // Keep Letters and Decimal Numbers only
      .toLowerCase()
  );
}


/**
 * This is used by the Preset code to extract tokens from the given string.
 * It sorts them into either the 'primary' or 'alternate' set based on the given `isPrimary` param.
 * This function also automatically checks whether removing diacritics would result in
 * a different string, and if so, adds it to the 'alternate' set.
 * The "primary" set should contain things like the preset name and similar names.
 * The "alternate" set should contain things like related terms and tag values a user might search for.
 *
 * @param str - The input string
 * @param primary - Set of 'primary' tokens
 * @param alternate - Set of 'alternate' tokens
 * @param isPrimary - Pass `true` to put the tokens into the 'primary' Set
 *
 * @example
 * const primary = new Set<string>();
 * const alternate = new Set<string>();
 * utilGatherTokens('Juan Valdes Café', primary, alternate, true);
 * // primary: Set(['juan', 'valdes', 'café'])
 * // alternate: Set(['cafe'])
 */
export function utilGatherTokens(str: string, primary: Set<string>, alternate: Set<string>, isPrimary: boolean): void {
  if (typeof str !== 'string') return;

  const spaceOrPunctuation = /[\n\r\p{Z}\p{P}]+/u;
  const tokens = str.split(spaceOrPunctuation).filter(Boolean);

  for (let s of tokens) {  // Gather tokens from the input string
    s = s.trim().toLowerCase();

    if (s.length < 2 || primary.has(s) || alternate.has(s)) continue;  // too small, or seen it before

    if (isPrimary) {
      primary.add(s);
    } else {
      alternate.add(s);
    }

    // Generate a version with the diacritics folded, e.g. 'ö' -> 'o'
    // If it differs from the original, add it as an alternate match.
    // (extra 'i' hack for Turkish, for BİM, İşbank - NSI#5017, NSI#8261)
    const s2 = diacritics.remove(s.replace(/(İ|i̇)/ig, 'i'));
    if (s2 !== s) {
      alternate.add(s2);
    }
  }
}


/**
 * This checks if a string looks like a "wildcard" string (contains '*' or '?')
 * and if so, converts it to a regular expression.
 *
 * @see https://stackoverflow.com/a/57527468/7620
 *
 * @param str - The string to check
 * @returns A regular expression, or `null` if not a wildcard string
 *
 * @example
 * utilWildcard('foo*')     // returns /^foo.*$/
 * utilWildcard('foo?bar')  // returns /^foo.bar$/
 * utilWildcard('foobar')   // returns null (no wildcards)
 */
export function utilWildcard(str: string): RegExp | null {
  if (typeof str !== 'string') return null;
  if (!(/[*?]/.test(str))) return null;   // no wildcard chars

  const wild = str
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')   // escape special regex characters
    .replace(/\*/g, '.*')                   // * match
    .replace(/\?/g, '.');                   // ? match

  return new RegExp(`^${wild}$`);
}


interface KeyedCollection {
  keys(): Iterable<string>;
  delete(key: string): unknown
};

/**
 * Delete keys from a keyed collection (Map, Set, etc.) that match a wildcard pattern ('*' or '?').
 * @param collection
 * @param pattern
 */
export function utilWildcardDelete(collection: KeyedCollection, pattern: string): void {
  if (typeof pattern !== 'string') return;

  const wildcard = utilWildcard(pattern);
  if (wildcard) {
    for (const k of collection.keys()) {
      if (wildcard.test(k)) {
        collection.delete(k);
      }
    }
  } else {
    collection.delete(pattern);
  }
}


/**
 * This extracts multiple values from a string, typically used as a URL parameter.
 * If separator is not provided, a default list of separator characters will be used.
 * Note that empty values are not filtered - caller should append `.filter(Boolean)` if you want this.
 *
 * @param s - the string to extract from
 * @param separator  - optional, the separator to use to split the values
 * @returns An array of strings
 *
 * @example
 * utilExtractValues('one,two,three')                      // returns ['one', 'two', 'three']
 * utilExtractValues('mapillary-signs|481941836449560')    // returns ['mapillary-signs', '481941836449560']
 */
export function utilExtractValues(s: string, separator?: string | RegExp): string[] {
  if (typeof s !== 'string') return [];
  if (!separator) separator = /[,/;\\|]/;
  return s.split(separator).map(s => s.trim());
}


/**
 * Returns a 53-bit hash of a string, in base 36 (up to 11 characters).
 * This is "cyrb53" (public domain, by bryc). It's fast and well distributed, and a 53-bit hash
 * has far fewer collisions than a 32-bit one when hashing many thousands of things.
 * Not for security.
 * @param str - The string to hash
 * @param seed - Optional seed, to get a different hash of the same string
 * @return The hash, in base 36
 */
export function utilHash53(str: string, seed: number = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}


/**
 * Returns a JSON string of a value, with the keys of every object sorted, so that equal values
 * always give the same string (and the same hash), whatever order their keys were written in.
 * @param value - The value
 * @return The JSON string
 */
export function utilStableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val).sort()) {
        sorted[k] = (val as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return val;
  });
}


/**
 * Turns HTML into plain text on one line, for text from elsewhere that may have markup in it.
 * It isn't a sanitizer: show the result as text, never as HTML.
 * @param html - The HTML (or text without any). It may be escaped, as ArcGIS servers' sometimes is.
 * @returns The text
 */
export function utilHtmlToText(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
  const decode = (s: string): string => s
    .replace(/&#(x[\da-f]+|\d+);/gi, (match, n) => {
      const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n);
      return (code > 0 && code <= 0x10ffff) ? String.fromCodePoint(code) : match;
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (match, name) => entities[name.toLowerCase()]);

  // (Only what looks like a tag is one: "speed < 30" isn't.)
  const strip = (s: string): string => s
    .replace(/<(script|style)\b.*?<\/\1\s*>/gis, ' ')
    .replace(/<\/?(?:br|p|div|li|ul|ol|tr|td|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, '');

  const isEscaped = !/<\/?[a-z][^>]*>/i.test(html) && /&lt;\/?[a-z]/i.test(html);
  return decode(strip(isEscaped ? decode(html) : html)).replace(/\s+/g, ' ').trim();
}


/** Calculates Levenshtein distance between two strings
 * @remarks See: https://en.wikipedia.org/wiki/Levenshtein_distance
 * First converts the strings to lowercase and replaces diacritic marks with ascii equivalents.
 * @param a
 * @param b
 * @returns levenshtein distance
 */
export function utilEditDistance(a: string, b: string): number {
  a = diacritics.remove(a.toLowerCase());
  b = diacritics.remove(b.toLowerCase());
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const matrix: number[][] = [];
  for (let i = 0; i <= b.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= a.length; j++) {
    matrix[0]![j] = j;
  }
  for (let i = 1; i <= b.length; i++) {
    const row = matrix[i]!;
    const prevRow = matrix[i - 1]!;
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        row[j] = prevRow[j - 1]!;
      } else {
        row[j] = Math.min(
          prevRow[j - 1]! + 1, // substitution
          Math.min(
            row[j - 1]! + 1, // insertion
            prevRow[j]! + 1
          )
        ); // deletion
      }
    }
  }
  return matrix[b.length]![a.length]!;
}


/** Returns hash code of a string
 * @remarks https://stackoverflow.com/questions/194846/is-there-any-kind-of-hash-code-function-in-javascript
 * https://werxltd.com/wp/2010/05/13/javascript-implementation-of-javas-string-hashcode-method/
 * @param str
 * @returns
 */
export function utilHashcode(str: string): number {
  let hash = 0;
  if (str.length === 0) return hash;

  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return hash;
}


/** A value in a query string (an array becomes a comma-separated list) */
type QsValue = string | number | boolean | Array<string | number>;


/** Transforms object into Query string
 * @param obj
 * @param noencode
 * @returns query string
 */
export function utilQsString(obj: Record<string, QsValue>, noencode: boolean = false): string {
  // encode everything except special characters used in certain hash parameters:
  // "/" in map states, ":", ",", {" and "}" in background
  function softEncode(s: string) {
    return encodeURIComponent(s).replace(/(%2F|%3A|%2C|%7B|%7D)/g, decodeURIComponent);
  }

  return Object.entries(obj)
    .sort(([a], [b]) => {
      // If param starts with "map", order it before other params, rapid-sdk#265
      const aIsMap = /^map/.test(a);
      const bIsMap = /^map/.test(b);
      return (aIsMap && !bIsMap) ? -1 : (bIsMap && !aIsMap) ? 1 : a.localeCompare(b);
    })
    .map(([key, val]) => {
      return (
        encodeURIComponent(key) +
        '=' +
        (noencode ? softEncode(String(val)) : encodeURIComponent(String(val)))
      );
    })
    .join('&');
}


/** Transforms query string into object
 * @param str
 * @returns object
 */
export function utilStringQs(str: string): Record<string, string> {
  let i = 0; // advance past any leading '?' or '#' characters
  while (i < str.length && (str[i] === '?' || str[i] === '#')) i++;
  str = str.slice(i);

  return str.split('&').reduce<Record<string, string>>((obj, pair) => {
    const parts = pair.split('=');
    if (parts.length === 2) {
      obj[parts[0]!] = decodeURIComponent(parts[1]!);
    }
    return obj;
  }, {});
}


/**
 * Reads a tag value that holds numbers, or ranges of them, as `level` does.
 * Values are separated by `;` (or `,`), and a range has a `-` between its ends, which may be negative.
 * What isn't a number is left out.
 *
 * @param s - the string to read
 * @returns The ranges as `[min, max]`, in the order given (a single number is a range of one), or none
 *
 * @example
 * utilNumberRanges('2')         // returns [[2, 2]]
 * utilNumberRanges('0;0.5')     // returns [[0, 0], [0.5, 0.5]]
 * utilNumberRanges('-2-32')     // returns [[-2, 32]]
 * utilNumberRanges('-3--1;P2')  // returns [[-3, -1]]
 */
export function utilNumberRanges(s: string | undefined): NumberRange[] {
  const ranges: NumberRange[] = [];
  for (const part of (s ?? '').split(/[;,]/)) {
    const match = part.trim().match(/^\+?(-?\d+(?:\.\d+)?)(?:\s*[-–]\s*(-?\d+(?:\.\d+)?))?$/);
    if (!match) continue;
    const a = +match[1];
    const b = (match[2] === undefined) ? a : +match[2];
    ranges.push([Math.min(a, b), Math.max(a, b)]);
  }
  return ranges;
}


/** Returns the length of `str` in unicode characters
 * @remarks `String.length()` since a single unicode character can be composed of multiple JavaScript UTF-16 code units
 * @param str target string
 * @returns length
 */
export function utilUnicodeCharsCount(str: string): number {
  // Native ES2015 implementations of `Array.from` split strings into unicode characters
  return Array.from(str).length;
}


/** Returns a new string representing `str` cut from its start to `limit`
 * @remarks Note that this runs the risk of splitting graphemes
 * @param str target string
 * @param limit length in unicode characters
 * @returns
 */
export function utilUnicodeCharsTruncated(str: string, limit: number): string {
  return Array.from(str).slice(0, limit).join('');
}


/** Returns version of `str` with all runs of special characters replaced by `_`
 * @remarks Suitable for HTML ids, classes, selectors, etc.
 * @param str
 * @returns
 */
export function utilSafeString(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}


/** Returns string based on `val` that is highly unlikely to collide with an id used previously or that's present elsewhere in the document
 * @remarks Useful for preventing browser-provided autofills or when embedding on pages with unknown elements
 * @param val
 * @returns
 */
export function utilUniqueString(val: string): string {
  return 'rapideditor-' + utilSafeString(val.toString()) + '-' + new Date().getTime().toString();
}


// Returns a comparator function for sorting strings alphabetically in ascending order,
// regardless of case or diacritics.
// If supported, will use the browser's language sensitive string comparison, see:
// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Collator/Collator
export function utilSortString(locale = 'en'): (x: string, y: string) => number {
  if (typeof Intl === 'object' && 'Collator' in Intl) {
    return new Intl.Collator(locale, { sensitivity: 'base', numeric: true }).compare;
  } else {
    return (a, b) => {
      a = diacritics.remove(a.toLowerCase());
      b = diacritics.remove(b.toLowerCase());
      return a < b ? -1 : a > b ? 1 : 0;
    };
  }
}
