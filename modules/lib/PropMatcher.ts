import { Expression } from './Expression.ts';
import { isVarRef, resolveVarRef } from './Variable.ts';

import type { ExpressionMap } from './Expression.ts';
import type { Variable } from './Variable.ts';

/**
 * A `PropMatcher` is set of rules for matching object properties.
 *
 * Used for matching OSM tags and other key-value properties against conditions.
 * Supports various comparison operators: equals, not equals, exists, regex, numeric comparisons, etc.
 *
 * Values can be `var()` references that resolve against a Map of Variables:
 * ```json5
 * { key: "highway", op: "in", value: "var(major_highway_values)" }
 * ```
 *
 * @example
 * // Match highway=motorway
 * const matcher = new PropMatcher({ key: 'highway', value: 'motorway' });
 * matcher.matches({ highway: 'motorway' });  // true
 *
 * // Match any highway tag
 * const anyHighway = new PropMatcher({ key: 'highway', op: 'exists' });
 * anyHighway.matches({ highway: 'residential' });  // true
 *
 * // Match with regex on value
 * const trunkOrPrimary = new PropMatcher({ key: 'highway', op: '~', value: '^(trunk|primary)$' });
 * trunkOrPrimary.matches({ highway: 'trunk' });  // true
 *
 * // Match with regex on key (key pattern matching)
 * const tigerKey = new PropMatcher({ key: '^tiger:', keyOp: '~' });
 * tigerKey.matches({ 'tiger:source': 'census' });  // true
 * tigerKey.matches({ highway: 'motorway' });       // false
 *
 * // Match with RegExp key (keyOp inferred as '~')
 * const tigerKey2 = new PropMatcher({ key: /^tiger:/ });
 * tigerKey2.matches({ 'tiger:source': 'census' });  // true
 *
 * // Match any of several keys (keyOp inferred as 'in')
 * const coords = new PropMatcher({ key: ['lat', 'lon', 'latitude', 'longitude'] });
 * coords.matches({ lat: '35.6' });  // true
 * coords.matches({ longitude: '139.7' });  // true
 *
 * @module
 */


/** Comparison operators for PropMatcher */
export type PropMatcherOp =
  | '='       // Exact match (default when value is provided)
  | '!='      // Not equal
  | 'exists'  // Key exists (default when no value provided)
  | '!exists' // Key does not exist
  | '~'       // Regex match
  | '!~'      // Regex does not match
  | 'in'      // Value is in array
  | '!in'     // Value is not in array
  | '>'       // Greater than (numeric)
  | '>='      // Greater than or equal (numeric)
  | '<'       // Less than (numeric)
  | '<='      // Less than or equal (numeric)
  ;


/**
 * Properties for creating a `PropMatcher`.
 */
export interface PropMatcherProps {
  /**
   * The property key(s) to match against.
   * - `string` — exact key (default) or regex pattern (when `keyOp: '~'`)
   * - `string[]` — match any of several exact keys (infers `keyOp: 'in'`)
   * - `RegExp` — regex key pattern (infers `keyOp: '~'`; normalized to source string internally)
   */
  key: string | string[] | RegExp;
  /**
   * Key matching mode (inferred from `key` type when omitted).
   * - `'='`  (default for `string`): exact key match — checks `obj[key]` directly
   * - `'in'` (default for `string[]`): list key match — checks each key in the array against `obj`
   * - `'~'`  (default for `RegExp`): regex key match — iterates all keys of `obj` and tests each against the key pattern
   */
  keyOp?: '=' | 'in' | '~';
  /**
   * Comparison operator.
   * Defaults to '=' if value is provided, 'exists' if no value.
   */
  op?: PropMatcherOp;
  /**
   * Value to compare against.
   * - `string` for exact/regex match
   * - `number` for numeric comparisons
   * - `string[]` for 'in'/'!in' operators
   * - `RegExp` for '~'/'!~' operators (or string that will be converted)
   */
  value?: string | number | string[] | RegExp;
  /**
   * Whether to allow 'no' as a valid match for 'exists' and wildcard '*' operations.
   * In OSM, `tag=no` is an anti-pattern meaning "this tag does not apply", so by
   * default (false) these values are treated as if the tag doesn't exist.
   * Set to `true` if 'no' should be treated as a legitimate value.
   */
  allowNo?: boolean;
}


/** A key that the text form of a condition can say: no spaces, and none of the characters that the text form uses */
const TEXT_KEY = /^[^\s=!~<>&,(){}]+$/;
/** A key, an operator and what follows it, in the text form of a condition */
const TEXT_CONDITION = /^([^\s=!~<>&,(){}]+)\s*(!=|!~|>=|<=|=|~|>|<)\s*(.*)$/s;


/**
 * Whether a value can be written as it is in the text form of a condition.
 * @param value - The value
 * @return `true` if it's a string with none of the characters that the text form uses
 */
function isTextValue(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value === value.trim() && !/[&,(){}]/.test(value);
}


/**
 * Writes one condition as text (see `PropMatcher.conditionsToText`).
 * @param props - The condition
 * @return The text: the short form if it can say the condition, else JSON
 */
function conditionToText(props: PropMatcherProps): string {
  const asJSON = (): string => JSON.stringify(new PropMatcher(props).toJSON());

  const key = props.key;
  if (typeof key !== 'string' || !TEXT_KEY.test(key)) return asJSON();
  if ((props.keyOp && props.keyOp !== '=') || props.allowNo) return asJSON();

  const value = props.value;
  const op = props.op ?? (value === undefined ? 'exists' : '=');

  if (op === 'exists' || op === '!exists') {
    if (value !== undefined) return asJSON();
    return (op === 'exists') ? key : `!${key}`;

  } else if (op === 'in' || op === '!in') {
    const sign = (op === 'in') ? '=' : '!=';
    if (typeof value === 'string' && isVarRef(value)) return `${key}${sign}${value}`;
    if (Array.isArray(value) && value.length > 1 && value.every(isTextValue)) return `${key}${sign}${value.join(',')}`;

  } else if (op === '=' || op === '!=') {
    if (isTextValue(value)) return `${key}${op}${value}`;

  } else if (op === '~' || op === '!~') {
    const source = (value instanceof RegExp) ? value.source : value;
    const numOpen = String(source).split('(').length;
    const numClose = String(source).split(')').length;
    if (typeof source === 'string' && source !== '' && source === source.trim() && !source.includes('&') && numOpen === numClose) {
      return `${key}${op}${source}`;
    }

  } else if (typeof value === 'number' && Number.isFinite(value)) {   // > >= < <=
    return `${key}${op}${value}`;
  }

  return asJSON();
}


/**
 * Reads one condition from its short text form (see `PropMatcher.conditionsFromText`).
 * @param text - The text of one condition, trimmed
 * @return The condition
 * @throws Error if the text isn't a condition
 */
function conditionFromText(text: string): PropMatcherProps {
  if (text.startsWith('!') && TEXT_KEY.test(text.slice(1))) {
    return { key: text.slice(1), op: '!exists' };
  }
  if (TEXT_KEY.test(text)) {
    return { key: text };
  }

  const match = TEXT_CONDITION.exec(text);
  if (!match) throw new Error(`PropMatcher: can't read the condition '${text}'`);

  const key = match[1];
  const op = match[2] as PropMatcherOp;
  const rest = match[3].trim();
  if (!rest) throw new Error(`PropMatcher: the condition '${text}' has no value`);

  if (op === '=' || op === '!=') {
    if (isVarRef(rest)) {
      return { key: key, op: (op === '=') ? 'in' : '!in', value: rest };
    }
    const values = rest.split(',').map(s => s.trim());
    if (!values.every(isTextValue)) throw new Error(`PropMatcher: can't read the value of '${text}'`);
    if (values.length > 1) {
      return { key: key, op: (op === '=') ? 'in' : '!in', value: values };
    }
    return (op === '=') ? { key: key, value: values[0] } : { key: key, op: op, value: values[0] };

  } else if (op === '~' || op === '!~') {
    return new PropMatcher({ key: key, op: op, value: rest }).toJSON();   // (the constructor throws if it isn't a pattern)

  } else {   // > >= < <=
    const n = Number(rest);
    if (!Number.isFinite(n)) throw new Error(`PropMatcher: '${text}' needs a number`);
    return { key: key, op: op, value: n };
  }
}


/**
 * A `PropMatcher` is set of rules for matching object properties.
 * Used for matching OSM tags and other key-value properties against conditions.
 * Supports various comparison operators: equals, not equals, exists, regex, numeric comparisons, etc.
 *
 * Properties available:
 * - `key`   - The property key to match
 * - `op`    - The comparison operator
 * - `value` - The value to compare against (if applicable)
 * - `props` - The full props object
 */
export class PropMatcher {

  /** Full props object for this matcher */
  public props: PropMatcherProps;

  /** The property key(s) to match (exact string, regex pattern string, or array of exact strings) */
  public readonly key: string | string[];
  /** Key matching mode: '=' for exact, '~' for regex, 'in' for list */
  public readonly keyOp: '=' | '~' | 'in';
  /** The comparison operator */
  public readonly op: PropMatcherOp;
  /** Cached RegExp for regex operations on key (when keyOp is '~') */
  protected _keyRegex: RegExp | null = null;
  /** Cached Set for key-list lookups (when keyOp is 'in') */
  protected _keySet: Set<string> | null = null;
  /** Cached RegExp for regex operations on value */
  protected _valueRegex: RegExp | null = null;
  /** Cached Set for value-list lookups (when op is 'in' or '!in') */
  protected _valueSet: Set<string> | null = null;
  /** Raw var() reference string, if the value is a variable reference */
  protected _varRef: string | null = null;
  /** Resolved value after var() resolution — `null` means use raw props.value */
  protected _resolvedValue: string | number | string[] | RegExp | null = null;
  /** Whether to allow 'no' as a valid match for 'exists' and wildcard '*' ops */
  protected _allowNo: boolean;


  /**
   * @param props - Properties defining the match condition
   * @throws Error if `key` property is missing
   * @throws Error if regex pattern is invalid (for `~` or `!~` operators)
   */
  public constructor(props: PropMatcherProps) {
    // Validate and normalize the key
    const rawKey = props.key;
    if (rawKey instanceof RegExp) {
      this.key = rawKey.source;
      this.keyOp = props.keyOp ?? '~';
      this._keyRegex = rawKey;
    } else if (Array.isArray(rawKey)) {
      if (rawKey.length === 0) {
        throw new Error('PropMatcher: key is required');
      }
      this.key = rawKey;
      this.keyOp = props.keyOp ?? 'in';
    } else {
      if (!rawKey) {
        throw new Error('PropMatcher: key is required');
      }
      this.key = rawKey;
      this.keyOp = props.keyOp ?? '=';
    }

    // Shallow clone props, normalizing RegExp key to its source string for serialization
    this.props = { ...props };
    if (rawKey instanceof RegExp) {
      this.props.key = rawKey.source;
    }

    // Determine default operator based on whether value is provided
    if (props.op !== undefined) {
      this.op = props.op;
    } else if (props.value !== undefined) {
      this.op = '=';
    } else {
      this.op = 'exists';
    }

    // Pre-compile key regex if needed (and not already set from RegExp input)
    if (this.keyOp === '~' && !this._keyRegex) {
      try {
        this._keyRegex = new RegExp(this.key as string);
      } catch (e) {
        throw new Error(`PropMatcher: invalid key regex pattern '${this.key}'`, { cause: e });
      }
    }

    // Pre-compile key list into Set for O(1) lookups
    if (this.keyOp === 'in' && Array.isArray(this.key)) {
      this._keySet = new Set<string>(this.key);
    }

    // Pre-compile value regex if needed
    if ((this.op === '~' || this.op === '!~') && props.value !== undefined) {
      if (props.value instanceof RegExp) {
        this._valueRegex = props.value;
      } else if (typeof props.value === 'string') {
        try {
          this._valueRegex = new RegExp(props.value, 'i');  // Case-insensitive by default
        } catch (e) {
          throw new Error(`PropMatcher: invalid regex pattern '${props.value}'`, { cause: e });
        }
      }
    }

    // Pre-compile value list into Set for O(1) lookups
    // If the value is a var() reference string, defer compilation until resolveVariables() is called.
    if ((this.op === 'in' || this.op === '!in') && props.value !== undefined) {
      if (typeof props.value === 'string' && isVarRef(props.value)) {
        this._varRef = props.value;
      } else if (Array.isArray(props.value)) {
        this._valueSet = new Set<string>(props.value as string[]);
      }
    }

    // In OSM, `tag=no` is a common anti-pattern meaning "this doesn't apply".
    // By default, 'exists' and wildcard '*' treat 'no' as if the key were absent.
    this._allowNo = props.allowNo ?? false;
  }


  /**
   * Whether this matcher looks at the given key: its value can change what `matches()` returns.
   * @param key - A property key
   * @return `true` if this matcher matches on that key
   */
  public looksAt(key: string): boolean {
    if (this.keyOp === '~') return this._keyRegex!.test(key);
    if (this._keySet) return this._keySet.has(key);
    return this.key === key;
  }


  /**
   * The value to compare against.
   * Returns the resolved value (after var() resolution) if available, otherwise the raw value.
   * @return  Resolved or raw comparison value
   */
  public get value(): string | number | string[] | RegExp | undefined {
    return this._resolvedValue ?? this.props.value;
  }


  /**
   * Test if a properties object matches this matcher's conditions.
   *
   * @param obj - The object with properties to test
   * @return `true` if the object matches, `false` otherwise
   */
  public matches(obj: Record<string, unknown>): boolean {
    if (!obj || typeof obj !== 'object') {
      // For 'exists'/'!exists' on null/undefined object
      return this.op === '!exists';
    }

    // Key-pattern matching: iterate all keys and find one matching the regex
    if (this.keyOp === '~' && this._keyRegex) {
      return this._matchKeyPattern(obj);
    }

    // Key-list matching: check each candidate key
    if (this.keyOp === 'in' && Array.isArray(this.key)) {
      return this._matchKeyList(obj);
    }

    // Exact key matching
    const key = this.key as string;
    const hasKey = Object.prototype.hasOwnProperty.call(obj, key);
    const val = obj[key];

    if (this.op === 'exists') return hasKey && val !== undefined && val !== null && (this._allowNo || val !== 'no');
    if (this.op === '!exists') return !hasKey || val === undefined || val === null;

    return this._checkValueOp(val);
  }


  /**
   * Test equality match.
   * @param val - The actual value to compare against this matcher's value
   * @return  `true` if the value matches
   */
  protected _matchEquals(val: unknown): boolean {
    const expected = this.value;

    // Handle wildcard '*' - matches any truthy value
    if (expected === '*') {
      return val !== undefined && val !== null && val !== '' && (this._allowNo || val !== 'no');
    }

    // Type coercion for comparison (OSM tags are strings)
    if (typeof val === 'string' && typeof expected === 'number') {
      return val === String(expected);
    }
    if (typeof val === 'number' && typeof expected === 'string') {
      return String(val) === expected;
    }

    return val === expected;
  }


  /**
   * Test regex match.
   * @param val - The actual value to test against the compiled value regex
   * @return  `true` if the value matches the regex
   */
  protected _matchValueRegex(val: unknown): boolean {
    if (!this._valueRegex) return false;
    if (val === undefined || val === null) return false;

    const str = String(val);
    return this._valueRegex.test(str);
  }


  /**
   * Test if value is in the precompiled Set.
   * @param val - The actual value to test for set membership
   * @return  `true` if the value is in the set
   */
  protected _matchValueIn(val: unknown): boolean {
    if (!this._valueSet) return false;
    if (val === undefined || val === null) return false;

    const str = String(val);
    return this._valueSet.has(str);
  }


  /**
   * Perform numeric comparison.
   * @param actualValue - The actual value (coerced to a number if it's a numeric string)
   * @param compareFn - Comparison function applied as `compareFn(actual, expected)`
   * @return  `true` if the comparison holds
   */
  protected _compareValueNumeric(actualValue: unknown, compareFn: (a: number, b: number) => boolean): boolean {
    const expected = this.value;
    if (typeof expected !== 'number') return false;

    let actual: number;
    if (typeof actualValue === 'number') {
      actual = actualValue;
    } else if (typeof actualValue === 'string') {
      actual = parseFloat(actualValue);
      if (isNaN(actual)) return false;
    } else {
      return false;
    }

    return compareFn(actual, expected);
  }


  /**
   * Apply a value-side check for a single actual value.
   * Handles all ops except 'exists' and '!exists' (which are handled by the caller).
   * @param val - The actual value to check against this matcher's op and value
   * @return  `true` if the value satisfies the operation
   */
  protected _checkValueOp(val: unknown): boolean {
    switch (this.op) {
      case '=':   return this._matchEquals(val);
      case '!=':  return !this._matchEquals(val);
      case '~':   return this._matchValueRegex(val);
      case '!~':  return !this._matchValueRegex(val);
      case 'in':  return this._matchValueIn(val);
      case '!in': return !this._matchValueIn(val);
      case '>':   return this._compareValueNumeric(val, (a, b) => a > b);
      case '>=':  return this._compareValueNumeric(val, (a, b) => a >= b);
      case '<':   return this._compareValueNumeric(val, (a, b) => a < b);
      case '<=':  return this._compareValueNumeric(val, (a, b) => a <= b);
      default:    return false;
    }
  }


  /**
   * Match by key pattern: iterate all keys of the object and test each
   * against the pre-compiled key regex. For the first matching key, apply
   * the value check (op + value). For 'exists', just check that any key matches.
   * @param obj - The object (e.g. OSM tags) whose keys are tested
   * @return  `true` if the key pattern and value check are satisfied
   */
  protected _matchKeyPattern(obj: Record<string, unknown>): boolean {
    const keyRegex = this._keyRegex!;

    // For '!exists', ALL keys must not match the pattern
    if (this.op === '!exists') {
      for (const k of Object.keys(obj)) {
        if (keyRegex.test(k)) {
          const v = obj[k];
          if (v !== undefined && v !== null) return false;
        }
      }
      return true;
    }

    // For all other ops, find the first matching key and test its value
    for (const k of Object.keys(obj)) {
      if (keyRegex.test(k)) {
        const actualValue = obj[k];
        if (this.op === 'exists') {
          if (actualValue !== undefined && actualValue !== null && (this._allowNo || actualValue !== 'no')) return true;
        } else {
          if (this._checkValueOp(actualValue)) return true;
        }
      }
    }
    return false;
  }


  /**
   * Match by key list: iterate obj keys, checking each against the
   * precompiled key Set for O(1) membership tests.
   * For 'exists', returns true if any listed key exists. For '!exists',
   * returns true only if none of the listed keys exist.
   * @param obj - The object (e.g. OSM tags) whose keys are tested
   * @return  `true` if the key list and value check are satisfied
   */
  protected _matchKeyList(obj: Record<string, unknown>): boolean {
    const keySet = this._keySet!;

    // For '!exists', ALL obj keys in our key set must have null/undefined values
    if (this.op === '!exists') {
      for (const k of Object.keys(obj)) {
        if (keySet.has(k)) {
          const v = obj[k];
          if (v !== undefined && v !== null) return false;
        }
      }
      return true;
    }

    // For all other ops, find the first obj key in our key set that passes
    for (const k of Object.keys(obj)) {
      if (!keySet.has(k)) continue;
      const actualValue = obj[k];
      if (this.op === 'exists') {
        if (actualValue !== undefined && actualValue !== null && (this._allowNo || actualValue !== 'no')) return true;
      } else {
        if (this._checkValueOp(actualValue)) return true;
      }
    }
    return false;
  }


  /**
   * Create a PropMatcher from various input formats.
   *
   * @param input - PropMatcherProps, or shorthand formats
   * @return A new PropMatcher instance
   */
  public static from(input: PropMatcherProps | string): PropMatcher {
    if (typeof input === 'string') {
      // Parse simple "key=value" format
      const eqIndex = input.indexOf('=');
      if (eqIndex > 0) {
        return new PropMatcher({
          key: input.slice(0, eqIndex),
          value: input.slice(eqIndex + 1)
        });
      }
      // Just a key (existence check)
      return new PropMatcher({ key: input });
    }

    return new PropMatcher(input);
  }


  /**
   * Writes a list of conditions as an expression in CEL about a feature's tags, that's true where
   * all of them hold, as `matchAll` would say (see `Expression`, and `design/transform.md`).
   * A tag the feature doesn't have is `null` there, so:
   * ```
   * highway=footway,path & foot!=no & !tunnel
   * tags.highway in ["footway", "path"] && tags.foot != "no" && tags.tunnel == null
   * ```
   * - A list of the schema's (`var(path_highway_values)`) is read from `lists` (`lists.path_highway_values`).
   * - A regular expression on a value ignores case, as here, by comparing in lower case (unless the
   *   pattern has an escape, which lower case could change: then case counts).
   * - A comparison of numbers reads the value as a number: `double(tags.width) > 2`.
   * @param conditions - The conditions
   * @param map - The map of tags they're about (default `tags`; a Match rule's candidate is `candidate`)
   * @return The expression. No conditions is an empty string.
   */
  public static conditionsToCEL(conditions: PropMatcherProps[], map: ExpressionMap = 'tags'): string {
    const parts = conditions.map(props => new PropMatcher(props).toCEL(map));
    if (parts.length === 1) return parts[0];
    return parts.map(part => / \|\| /.test(part) ? `(${part})` : part).join(' && ');
  }


  /**
   * Writes this condition as an expression in CEL about a feature's tags (see `conditionsToCEL`).
   * @param map - The map of tags it's about (default `tags`)
   * @return The expression
   */
  public toCEL(map: ExpressionMap = 'tags'): string {
    const op = this.op;
    const value = this.props.value;
    const allowNo = this._allowNo;
    const str = (val: unknown): string => JSON.stringify(String(val));

    // The condition on a value `r` that's there (not null)
    const onValue = (r: string): string => {
      switch (op) {
        case 'exists':
          return allowNo ? 'true' : `${r} != "no"`;
        case '=':
        case '!=': {
          const test = (value === '*')
            ? (allowNo ? `${r} != ""` : `${r} != "" && ${r} != "no"`)
            : `${r} == ${str(value instanceof RegExp ? value.source : value)}`;
          return (op === '=') ? test : `!(${test})`;
        }
        case '~':
        case '!~': {
          const source = (value instanceof RegExp) ? value.source : String(value ?? '');
          const ignoreCase = !(value instanceof RegExp) || value.flags.includes('i');
          const test = (ignoreCase && !source.includes('\\'))
            ? `${r}.lowerAscii().matches(${JSON.stringify(source.toLowerCase())})`
            : `${r}.matches(${JSON.stringify(source)})`;
          return (op === '~') ? test : `!${test}`;
        }
        case 'in':
        case '!in': {
          let test: string;
          const names = (typeof value === 'string') ? value.match(/^var\((.+)\)$/)?.[1] : undefined;
          if (names) {
            const lists = names.split(',').map(s => s.trim()).filter(Boolean);
            test = lists.map(list => `${r} in ${Expression.listReference(list)}`).join(' || ');
            if (lists.length > 1) test = `(${test})`;
          } else {
            const values = Array.isArray(value) ? value : (value === undefined ? [] : [value]);
            test = `${r} in [${values.map(str).join(', ')}]`;
          }
          return (op === 'in') ? test : `!(${test})`;
        }
        case '>':
        case '>=':
        case '<':
        case '<=':
          return (typeof value === 'number') ? `double(${r}) ${op} ${value}` : 'false';
        default:
          return 'false';
      }
    };

    // A pattern of keys: any key like it, whose value holds
    if (this.keyOp === '~') {
      const pattern = JSON.stringify(this.key as string);
      if (op === '!exists') return `!${map}.exists(k, k.matches(${pattern}))`;
      const test = onValue(`${map}[k]`);
      return `${map}.exists(k, k.matches(${pattern})${test === 'true' ? '' : ` && ${test}`})`;
    }

    // Several keys: any of them that's there, whose value holds
    if (this.keyOp === 'in' && Array.isArray(this.key)) {
      const refs = this.key.map(key => Expression.fieldReference(key, map));
      if (op === '!exists') return refs.map(r => `${r} == null`).join(' && ');
      const tests = refs.map(r => {
        const test = onValue(r);
        return (test === 'true') ? `${r} != null` : `${r} != null && ${test}`;
      });
      return (tests.length > 1) ? tests.map(test => `(${test})`).join(' || ') : tests[0];
    }

    // One key. A tag that isn't there is null, which most tests say as they should: it isn't
    // "footway", and it isn't in a list. Where null would make the test fail, it's said first.
    const r = Expression.fieldReference(this.key as string, map);
    switch (op) {
      case '!exists':
        return `${r} == null`;
      case 'exists':
        return allowNo ? `${r} != null` : `${r} != null && ${r} != "no"`;
      case '=':
        return (value === '*') ? `${r} != null && ${onValue(r)}` : onValue(r);
      case '!=':
        return (value === '*') ? `${r} == null || ${onValue(r)}` : `${r} != ${str(value instanceof RegExp ? value.source : value)}`;
      case 'in':
      case '!in':
        return onValue(r);
      case '!~':
        return `${r} == null || ${onValue(r)}`;
      default:   // `~`, and comparisons of numbers
        return `${r} != null && ${onValue(r)}`;
    }
  }


  /**
   * Writes a list of conditions as one line of text that a person can read and change, for a
   * settings screen. All of the conditions must hold, and they're joined with `&`:
   * ```
   * highway=footway,path & foot!=no & !tunnel
   * ```
   * - `key` (there is a value), `!key` (there is none)
   * - `key=value`, `key!=value`
   * - `key=a,b,c` (one of these), `key!=a,b,c` (none of these). A list of the schema's is written
   *   the same way: `highway=var(path_highway_values)`
   * - `key~pattern`, `key!~pattern` (a regular expression)
   * - `key>1`, `key>=1`, `key<1`, `key<=1`
   *
   * A condition that this can't say (several keys, a key pattern, `allowNo`, a value with a comma
   * in it) is written as JSON, so nothing is lost. `conditionsFromText` reads all of it back.
   * @param conditions - The conditions
   * @return The text. No conditions is an empty string.
   */
  public static conditionsToText(conditions: PropMatcherProps[]): string {
    return conditions.map(conditionToText).join(' & ');
  }


  /**
   * Reads a list of conditions from the text that `conditionsToText` writes, or that a person
   * typed in that form.
   * @param text - The text
   * @return The conditions. Empty text is no conditions.
   * @throws Error if the text can't be read: a condition that isn't one, a pattern that isn't a
   *   regular expression, a comparison with something that isn't a number, or a stray `&`
   */
  public static conditionsFromText(text: string): PropMatcherProps[] {
    const conditions: PropMatcherProps[] = [];
    const n = text.length;
    let i = 0;

    const skipSpaces = (): void => {
      while (i < n && /\s/.test(text[i])) i++;
    };

    skipSpaces();
    while (i < n) {
      const start = i;

      if (text[i] === '{') {   // a condition as JSON: up to the brace that closes it
        let depth = 0;
        let inString = false;
        for (; i < n; i++) {
          const c = text[i];
          if (inString) {
            if (c === '\\') i++;
            else if (c === '"') inString = false;
          } else if (c === '"') {
            inString = true;
          } else if (c === '{') {
            depth++;
          } else if (c === '}' && --depth === 0) {
            i++;
            break;
          }
        }
        let props: PropMatcherProps;
        try {
          props = JSON.parse(text.slice(start, i));
        } catch (e) {
          throw new Error(`PropMatcher: can't read the condition '${text.slice(start, i)}'`, { cause: e });
        }
        conditions.push(new PropMatcher(props).toJSON());   // throws if it isn't a condition

      } else {   // the short form: up to the next `&` that isn't inside parentheses
        let depth = 0;
        for (; i < n; i++) {
          const c = text[i];
          if (c === '(') depth++;
          else if (c === ')') depth--;
          else if (c === '&' && depth <= 0) break;
        }
        conditions.push(conditionFromText(text.slice(start, i).trim()));
      }

      skipSpaces();
      if (i >= n) break;
      if (text[i] !== '&') throw new Error(`PropMatcher: expected '&' before '${text.slice(i)}'`);
      i++;
      skipSpaces();
      if (i >= n) throw new Error('PropMatcher: nothing follows the last \'&\'');
    }

    return conditions;
  }


  /**
   * Test if ALL matchers in an array match the given object.
   * This implements AND logic for multiple conditions.
   *
   * @param matchers - Array of PropMatchers
   * @param obj - Object to test
   * @return `true` if all matchers match
   */
  public static matchAll(matchers: PropMatcher[], obj: Record<string, unknown>): boolean {
    return matchers.every(m => m.matches(obj));
  }


  /**
   * Test if ANY matcher in an array matches the given object.
   * This implements OR logic for multiple conditions.
   *
   * @param matchers - Array of PropMatchers
   * @param obj - Object to test
   * @return `true` if any matcher matches
   */
  public static matchAny(matchers: PropMatcher[], obj: Record<string, unknown>): boolean {
    return matchers.some(m => m.matches(obj));
  }


  /**
   * Whether this matcher has an unresolved `var()` reference.
   * @return `true` if the value contains a `var(...)` reference that hasn't been resolved
   */
  public get hasVarRef(): boolean {
    return this._varRef !== null;
  }


  /**
   * Resolve any `var()` reference in this matcher's value against the given variables Map.
   * If the value is not a var() reference, this is a no-op.
   *
   * After resolution, `_valueSet` is compiled from the resolved array values.
   *
   * @param variables - Map of VariableID to Variable instances
   */
  public resolveVariables(variables: Map<VariableID, Variable>): void {
    if (!this._varRef) return;

    const resolved = resolveVarRef(this._varRef, variables);
    if (resolved === undefined) return;  // unresolved — leave as-is

    // Store resolved value separately — raw props.value is never mutated
    if (Array.isArray(resolved)) {
      const strValues = resolved.map(String);
      this._resolvedValue = strValues;
      this._valueSet = new Set<string>(strValues);
    } else {
      this._resolvedValue = String(resolved);
      this._valueSet = new Set<string>([String(resolved)]);
    }
  }


  /**
   * Reset compiled caches so this matcher can be re-resolved.
   * Called when variables change (e.g. on schema reload).
   * Only affects matchers that have var() references.
   */
  public reset(): void {
    if (!this._varRef) return;
    this._resolvedValue = null;
    this._valueSet = null;
    // _varRef is preserved — it holds the raw reference for re-resolution
  }


  /**
   * Convert to a JSON-serializable object.
   * @return  A plain object representation suitable for JSON serialization
   */
  public toJSON(): PropMatcherProps {
    const result: PropMatcherProps = { key: this.key };

    // Only include keyOp if it's not the inferred default
    const defaultKeyOp = Array.isArray(this.key) ? 'in' : '=';
    if (this.keyOp !== defaultKeyOp) {
      result.keyOp = this.keyOp;
    }

    // Only include op if it's not the default
    const defaultOp = this.props.value !== undefined ? '=' : 'exists';
    if (this.op !== defaultOp) {
      result.op = this.op;
    }

    // Include allowNo only when it's true (non-default)
    if (this._allowNo) {
      result.allowNo = true;
    }

    // Include value if present (convert RegExp to string, preserve var() refs)
    if (this._varRef) {
      result.value = this._varRef;
    } else if (this.props.value !== undefined) {
      if (this.props.value instanceof RegExp) {
        result.value = this.props.value.source;
      } else {
        result.value = this.props.value;
      }
    }

    return result;
  }


  /**
   * String representation for debugging.
   * @return  A human-readable string describing the matcher
   */
  public toString(): string {
    const value = this.value;
    let keyStr: string;
    if (this.keyOp === '~') {
      keyStr = `/${this.key}/`;
    } else if (Array.isArray(this.key)) {
      keyStr = `(${this.key.join(', ')})`;
    } else {
      keyStr = this.key;
    }

    if (this.op === 'exists') {
      return `[${keyStr}]`;
    }
    if (this.op === '!exists') {
      return `[!${keyStr}]`;
    }
    if (value instanceof RegExp) {
      return `[${keyStr}${this.op}/${value.source}/]`;
    }
    if (Array.isArray(value)) {
      return `[${keyStr} ${this.op} (${value.join(', ')})]`;
    }
    return `[${keyStr}${this.op}${value}]`;
  }
}
