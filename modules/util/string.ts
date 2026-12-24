import diacritics from 'diacritics';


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
