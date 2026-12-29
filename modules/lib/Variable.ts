import type { Context } from '../Context.ts';


/** Anything that JSON can hold */
type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };

/** What a variable can hold: anything that JSON can, but not `null` by itself, which deletes a variable */
export type VariableValue = Exclude<JSONValue, null>;


/**
 * Properties for creating a `Variable`.
 */
export interface VariableProps {
  /** Unique identifier for this variable */
  id: VariableID;
  /** The asset this variable came from */
  assetID?: AssetID;
  /** The scope that this Variable applies to (e.g. 'osm') */
  scopeID?: ScopeID;
  /** The variable's value */
  value: VariableValue;
}


/**
 * A `Variable` holds reusable data, anything that JSON can - typically lists of domain-specific strings
 * (e.g. lifecycle prefixes, highway classification values) that are referenced
 * by multiple consumers.  Unlike formulas (which are questions about a feature),
 * Variables are just named data — "sometimes a list is just a list."
 *
 * Formulas read them as `vars.major_highway_values` (see `FormulaSystem`).
 * They can also be referenced from styles and PropMatcher rules using a `var()` syntax:
 * ```json5
 * { key: "highway", op: "in", value: "var(major_highway_values)" }
 * ```
 *
 * Multiple variable references are supported and produce a flat union:
 * ```json5
 * { key: "highway", op: "in", value: "var(major_highway_values, minor_highway_values)" }
 * ```
 *
 * Formulas read every variable by its name, from the map `vars` (see `FormulaSystem.vars`):
 * `tags.highway in vars.major_highway_values`.
 *
 * For array values, Variable pre-compiles a `Set` for O(1) lookups.
 *
 * Properties available:
 * - `id`     - Unique identifier for this variable
 * - `value`  - The value stored by the variable
 * - `props`  - The full props object
 *
 * @example
 * const v = new Variable(context, {
 *   id: 'lifecycle_prefixes',
 *   value: ['abandoned', 'construction', 'demolished', 'disused', 'proposed']
 * });
 * v.value;    // ['abandoned', 'construction', 'demolished', 'disused', 'proposed']
 * v.asSet();  // Set(5) {'abandoned', 'construction', 'demolished', 'disused', 'proposed'}
 *
 * @module
 */
export class Variable {

  /** Global shared application context */
  public context: Context;
  /** Full props object for this variable */
  public props: VariableProps;

  /** Unique identifier */
  public readonly id: VariableID;

  /** Cached Set for O(1) lookups (compiled from array values) */
  protected _set: Set<string | number> | null;


  /**
   * @param context - Global shared application context
   * @param props - Properties defining the variable
   * @throws Error if `id` property is missing
   * @throws Error if `value` property is missing
   */
  public constructor(context: Context, props: Partial<VariableProps> = {}) {
    this.context = context;

    if (!props.id) {
      throw new Error('Variable: Missing id property');
    }
    if (props.value === undefined || props.value === null) {
      throw new Error('Variable: Missing value property');
    }

    // Deep clone to avoid mutations
    this.props = structuredClone(props) as VariableProps;
    this.id = props.id;
    this._set = null;
  }


  /**
   * The variable's value.
   * @return  This variable's current value
   */
  public get value(): VariableValue {
    return this.props.value;
  }


  /**
   * Returns the value as a Set for O(1) membership testing.
   * For scalar values, returns a single-element Set.
   * The Set is cached after first creation. (It's for variables that hold text or numbers.)
   * @return Set of the variable's values
   */
  public asSet(): Set<string | number> {
    if (this._set) return this._set;

    this._set = new Set<string | number>(this.asArray() as Array<string | number>);
    return this._set;
  }


  /**
   * Returns the value as a flat array.
   * For scalar values, returns a single-element array.
   * @return Array of the variable's values
   */
  public asArray(): JSONValue[] {
    const val = this.props.value;
    return Array.isArray(val) ? val : [val];
  }


  /**
   * Convert to a JSON-serializable object.
   * @return  The JSON-serializable representation of this variable
   */
  public toJSON(): VariableProps {
    return structuredClone(this.props);
  }


  /**
   * String representation for debugging.
   * @return  A human-readable string describing the variable
   */
  public toString(): string {
    const val = this.props.value;
    if (Array.isArray(val)) {
      return `Variable(${this.id}, [${val.length} items])`;
    }
    return `Variable(${this.id}, ${typeof val === 'object' ? JSON.stringify(val) : val})`;
  }
}


// ============================================================================
// var() reference resolution
// ============================================================================

/**
 * VAR_PATTERN matches `var(name)` or `var(name1, name2, ...)` reference strings.
 * The content between parens is captured as group 1.
 */
const VAR_PATTERN = /^var\((.+)\)$/;


/**
 * Tests whether a string is a `var(...)` reference.
 * @param str - The string to test
 * @return `true` if the string is a var() reference
 */
export function isVarRef(str: string): boolean {
  return VAR_PATTERN.test(str);
}


/**
 * Resolves a `var(name1, name2, ...)` reference string against a variables Map.
 * Multiple names produce a flat union of all referenced arrays.
 *
 * @param ref - The `var(...)` reference string
 * @param variables - Map of VariableID to Variable
 * @return The resolved flat array of values, or `undefined` if any reference is unresolved
 *
 * @example
 * resolveVarRef('var(major_highway_values)', variables);
 * // → ['motorway', 'trunk', 'primary', ...]
 *
 * resolveVarRef('var(major_highway_values, minor_highway_values)', variables);
 * // → ['motorway', 'trunk', ..., 'service', 'track', ...]
 */
export function resolveVarRef(
  ref: string,
  variables: Map<VariableID, Variable>
): VariableValue | undefined {
  const match = VAR_PATTERN.exec(ref);
  if (!match) return undefined;

  const names = match[1].split(',').map(s => s.trim()).filter(Boolean);
  if (names.length === 0) return undefined;

  // Single reference — return the value directly (preserves scalar vs array)
  if (names.length === 1) {
    const variable = variables.get(names[0]);
    return variable?.value;
  }

  // Multiple references — flatten all into a single array
  const result: JSONValue[] = [];
  for (const name of names) {
    const variable = variables.get(name);
    if (!variable) return undefined;  // unresolved reference

    const val = variable.value;
    if (Array.isArray(val)) {
      result.push(...val);
    } else {
      result.push(val);
    }
  }

  // Return typed array — if all numbers, return number[]; otherwise string[]
  if (result.every(v => typeof v === 'number')) {
    return result;
  }
  return result.map(String);
}
