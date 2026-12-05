/** The bytes of `"features"`, the FeatureCollection member whose array is split */
const FEATURES_KEY = [102, 101, 97, 116, 117, 114, 101, 115];

// The bytes that the splitter looks at
const QUOTE = 34;         // "
const BACKSLASH = 92;     // \
const OPEN_BRACE = 123;   // {
const CLOSE_BRACE = 125;  // }
const OPEN_BRACKET = 91;  // [
const CLOSE_BRACKET = 93; // ]
const COMMA = 44;         // ,


/** A batch of whole features, as the bytes of a JSON array (see `GeoJSONStreamSplitter.takeBatch`) */
export interface GeoJSONBatch {
  /** The bytes of `[feature,feature,…]`, UTF-8 */
  bytes: Uint8Array;
  /** How many features are in it */
  count: number;
}


/**
 * Splits a GeoJSON FeatureCollection into its features as its bytes arrive, a chunk at a time, without
 * making one string of the whole file (a browser can't make a string longer than about 512 MB, and
 * parsing a big file in one go is a long task). See "a GeoJSON file is read as a stream, in a worker"
 * in `design/dataset-flow.md`.
 *
 * It keeps track of how deep it is, and whether it's in a string, and finds the top-level `"features"`
 * array. Each feature's bytes are kept as they are, and `takeBatch()` gives them back as the bytes of
 * a JSON array, for `JSON.parse` (after a `TextDecoder`). Only the characters `" \ { } [ ]` matter,
 * and in UTF-8 they never occur inside a character of more than one byte, so the bytes needn't be
 * decoded first.
 *
 * A file that turns out not to be a FeatureCollection (a lone Feature or geometry) is kept whole until
 * the end, for the caller to parse as it is (`wholeBytes`). Anything in the file besides the features
 * (`crs`, `bbox`, `name`, …) is skipped.
 */
export class GeoJSONStreamSplitter {
  /** How many `{` and `[` are open (outside strings) */
  protected _depth: number;
  /** Whether the scan is in a string */
  protected _inString: boolean;
  /** Whether the last byte in the string was a backslash that escapes the next one */
  protected _escaped: boolean;
  /** Where the scan is: before the features array, in it, or after it */
  protected _state: 'before' | 'features' | 'after';
  /** The bytes of the last short string at the top level (the key before a `[` names its array) */
  protected _key: number[];
  /** Whether `_key` is being filled (a string at the top level that's still short enough) */
  protected _inKey: boolean;
  /** Whether the last top-level string was too long to be `"features"` */
  protected _keyTooLong: boolean;
  /** The bytes so far of a feature that started in an earlier chunk */
  protected _partial: Uint8Array[];
  /** Whether a feature is being read */
  protected _inFeature: boolean;
  /** The bytes of whole features, not taken yet */
  protected _ready: Uint8Array[];
  /** Every chunk, until the features array is found (to give back the whole file if it isn't) */
  protected _chunks: Uint8Array[] | null;
  /** How many features have been found */
  protected _count: number;


  public constructor() {
    this._depth = 0;
    this._inString = false;
    this._escaped = false;
    this._state = 'before';
    this._key = [];
    this._inKey = false;
    this._keyTooLong = false;
    this._partial = [];
    this._inFeature = false;
    this._ready = [];
    this._chunks = [];
    this._count = 0;
  }


  /**
   * How many whole features are waiting to be taken.
   * @return The number of features
   * @readonly
   */
  public get numReady(): number {
    return this._ready.length;
  }

  /**
   * How many features have been found so far, taken or not.
   * @return The number of features
   * @readonly
   */
  public get count(): number {
    return this._count;
  }

  /**
   * Whether the features array has been found, so the file is a FeatureCollection.
   * @return `true` once it's found
   * @readonly
   */
  public get isFeatureCollection(): boolean {
    return this._state !== 'before';
  }

  /**
   * Whether the features array has ended: no more features will come, whatever else is in the file.
   * @return `true` once it has
   * @readonly
   */
  public get isDone(): boolean {
    return this._state === 'after';
  }


  /**
   * Scans the next chunk of the file. The splitter keeps (parts of) it until its features are taken.
   * @param chunk - The next bytes of the file
   */
  public push(chunk: Uint8Array): void {
    if (this._state === 'after' || !chunk.length) return;   // (the rest doesn't matter)
    this._chunks?.push(chunk);

    const n = chunk.length;
    let start = this._inFeature ? 0 : -1;   // where the current feature starts in this chunk
    let i = 0;

    while (i < n) {
      if (this._inString) {
        // Skip to the end of the string: the next quote that a backslash doesn't escape.
        if (this._escaped) {   // (the last chunk ended with a backslash)
          this._escaped = false;
          this._addKeyByte(chunk[i]);
          i++;
          continue;
        }
        const quote = chunk.indexOf(QUOTE, i);
        const end = (quote === -1) ? n : quote;
        let backslashes = 0;
        for (let j = end - 1; j >= i && chunk[j] === BACKSLASH; j--) backslashes++;

        if (this._inKey) {
          for (let j = i; j < end; j++) this._addKeyByte(chunk[j]);
        }

        if (quote === -1) {   // the string goes on in the next chunk
          this._escaped = (backslashes % 2 === 1);
          i = n;
        } else if (backslashes % 2 === 1) {   // an escaped quote: the string goes on
          this._addKeyByte(QUOTE);
          i = quote + 1;
        } else {
          this._inString = false;
          this._inKey = false;
          i = quote + 1;
        }
        continue;
      }

      const c = chunk[i];
      if (c === QUOTE) {
        this._inString = true;
        if (this._depth === 1 && this._state === 'before') {   // a key (or value) of the top-level object
          this._key.length = 0;
          this._keyTooLong = false;
          this._inKey = true;
        }

      } else if (c === OPEN_BRACE || c === OPEN_BRACKET) {
        if (this._state === 'before' && this._depth === 1 && c === OPEN_BRACKET && this._isFeaturesKey()) {
          this._state = 'features';
          this._chunks = null;   // (it's a FeatureCollection: the whole file won't be needed)
        } else if (this._state === 'features' && this._depth === 2 && c === OPEN_BRACE) {   // a feature starts
          this._inFeature = true;
          start = i;
        }
        this._depth++;

      } else if (c === CLOSE_BRACE || c === CLOSE_BRACKET) {
        this._depth--;
        if (this._state === 'features') {
          if (this._depth === 2 && this._inFeature) {   // a feature ends
            this._partial.push(chunk.subarray(start, i + 1));
            this._addReady();
            this._inFeature = false;
            start = -1;
          } else if (this._depth === 1) {   // the features array ends
            this._state = 'after';
            return;
          }
        }
      }
      i++;
    }

    if (this._inFeature) {   // it goes on in the next chunk
      this._partial.push(chunk.subarray(start === -1 ? 0 : start));
    }
  }


  /**
   * Takes up to `max` of the whole features found so far, as the bytes of a JSON array.
   * @param max - The most features to take (default all of them)
   * @return The batch, or `null` if there are no features to take
   */
  public takeBatch(max: number = Infinity): GeoJSONBatch | null {
    const count = Math.min(max, this._ready.length);
    if (count <= 0) return null;

    const taken = this._ready.splice(0, count);
    let size = 2 + (count - 1);   // the brackets and the commas
    for (const feature of taken) size += feature.length;

    const bytes = new Uint8Array(size);
    let offset = 0;
    bytes[offset++] = OPEN_BRACKET;
    for (let k = 0; k < count; k++) {
      if (k) bytes[offset++] = COMMA;
      bytes.set(taken[k], offset);
      offset += taken[k].length;
    }
    bytes[offset] = CLOSE_BRACKET;

    return { bytes: bytes, count: count };
  }


  /**
   * The whole file, if it turned out not to be a FeatureCollection, for the caller to parse as it is.
   * Call it after the last chunk.
   * @return The file's bytes, or `null` if it's a FeatureCollection
   */
  public wholeBytes(): Uint8Array | null {
    if (!this._chunks) return null;

    let size = 0;
    for (const chunk of this._chunks) size += chunk.length;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of this._chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  }


  /**
   * Adds a byte to the top-level string being kept, if it's still short enough to be `"features"`.
   * @param byte - The byte
   */
  protected _addKeyByte(byte: number): void {
    if (!this._inKey) return;
    if (this._key.length >= FEATURES_KEY.length) {   // too long: not the key that matters
      this._inKey = false;
      this._keyTooLong = true;
      return;
    }
    this._key.push(byte);
  }


  /**
   * Whether the last top-level string was `"features"` (the key before the `[` that just opened).
   * @return `true` if it was
   */
  protected _isFeaturesKey(): boolean {
    const key = this._key;
    if (this._keyTooLong || key.length !== FEATURES_KEY.length) return false;
    for (let k = 0; k < key.length; k++) {
      if (key[k] !== FEATURES_KEY[k]) return false;
    }
    return true;
  }


  /**
   * Moves the feature just read into `_ready`, as one array of bytes.
   */
  protected _addReady(): void {
    const parts = this._partial;
    let feature: Uint8Array;
    if (parts.length === 1) {
      feature = parts[0];
    } else {
      let size = 0;
      for (const part of parts) size += part.length;
      feature = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) {
        feature.set(part, offset);
        offset += part.length;
      }
    }
    this._partial = [];
    this._ready.push(feature);
    this._count++;
  }
}
