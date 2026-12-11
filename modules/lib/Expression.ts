import { Environment, serialize } from '@marcbachmann/cel-js';

import type { ASTNode, ParseResult } from '@marcbachmann/cel-js';


/** A use of a lookup table in an expression: `lookup("road_types", road_type)` */
export interface ExpressionLookup {
  /** The table it names */
  table: TableID;
  /** The expression that gives the value it looks up (`road_type`) */
  value: string;
}

/** The functions that come from outside the expression, for `Expression.environment` */
export interface ExpressionFunctions {
  /**
   * Returns the tags of a lookup table for a value: what `lookup(table, value)` gives.
   * It throws if there's no such table.
   */
  lookup?: (table: TableID, value: unknown) => Record<string, string>;
}

/** The language that an expression is parsed in, with Rapid's functions (see `Expression.environment`) */
export type ExpressionEnvironment = Environment;


// The language that expressions are written in: CEL, with the functions that Rapid adds
// (see `design/transform.md`). It holds no state, so one is shared.
const ENVIRONMENT = new Environment({
  unlistedVariablesAreDyn: true,         // a feature's fields aren't known ahead
  homogeneousAggregateLiterals: false    // a group of tags can mix strings and numbers
});

ENVIRONMENT.registerFunction('round(double): double', (x: number) => Math.round(x));
ENVIRONMENT.registerFunction('round(double, int): double', (x: number, places: bigint) => {
  const m = 10 ** Number(places);
  return Math.round(x * m) / m;
});
ENVIRONMENT.registerFunction('round(int, int): int', (x: bigint) => x);


// Names that can't stand for a field in an expression: CEL's reserved words, the names of its
// types and namespaces (which win over a field of that name), and `fields` (see `activation`).
const RESERVED = new Set<string>([
  'as', 'break', 'const', 'continue', 'else', 'false', 'for', 'function', 'if', 'import', 'in',
  'let', 'loop', 'namespace', 'null', 'package', 'return', 'true', 'var', 'void', 'while',
  'bool', 'bytes', 'double', 'dyn', 'google', 'int', 'list', 'map', 'null_type', 'optional',
  'string', 'type', 'uint',
  'fields'
]);

// The macros that bind a variable of their own (`sources.filter(s, s.dataset == "OpenStreetMap")`)
const COMPREHENSIONS = new Set<string>(['all', 'exists', 'exists_one', 'filter', 'map']);

// The variables that each feature's source values give an expression, by the source object
const ACTIVATIONS = new WeakMap<object, Record<string, unknown>>();


/**
 * An `Expression` computes a value from a feature's source fields: the f(x) of a row of a data
 * mapping (see `RapidDataDictionary` and `design/transform.md`). It's written in CEL, which can't
 * loop or reach anything but the values it's given, so an expression someone else wrote is safe to
 * run. It's parsed once, and evaluated for each feature.
 *
 * A field is a variable (`SURFACE`), or, if its name isn't one CEL allows, an entry of `fields`
 * (`fields["addr:street"]`). A value that holds JSON text is read as JSON, so a path can go into it
 * (`names.primary`).
 *
 * `lookup("road_types", road_type)` gives the tags of a lookup table for a value (see
 * `RapidLookupTable`). It's only there in an environment that has the tables
 * (`Expression.environment`).
 */
export class Expression {

  /** The expression, as written */
  public readonly text: string;
  /** Why it couldn't be parsed, or `null` if it could */
  public readonly error: string | null;
  /** The source fields it names, sorted (a field it only reaches through a variable it makes isn't one) */
  public readonly fields: string[];
  /** The lookup tables it uses, by a constant name, in the order it uses them */
  public readonly lookups: ExpressionLookup[];

  /** The parsed expression, or `null` if it couldn't be parsed */
  protected _parsed: ParseResult | null;


  /**
   * @param text - The expression, in CEL
   * @param environment - The environment to parse it in, if not the one without outside functions
   *   (see `Expression.environment`)
   */
  public constructor(text: string, environment: ExpressionEnvironment = ENVIRONMENT) {
    this.text = text;
    this.error = null;
    this.fields = [];
    this.lookups = [];
    this._parsed = null;

    try {
      this._parsed = environment.parse(text);
      this.fields = namedFields(this._parsed.ast);
      this.lookups = namedLookups(this._parsed.ast);
    } catch (err) {
      this.error = (err instanceof Error ? err.message.split('\n')[0] : String(err)) || 'Error';
    }
  }


  /**
   * Evaluates the expression for one feature.
   * @param  source - The feature's source values (its properties), which aren't changed
   * @return The value it computes, as CEL gives it (a bigint for an int, an object for a map)
   * @throws Error if it couldn't be parsed, or fails for this feature (a field the feature doesn't have)
   */
  public evaluate(source: Record<string, unknown>): unknown {
    if (!this._parsed) {
      throw new Error(this.error ?? 'Error');
    }
    return this._parsed(Expression.activation(source));
  }


  /**
   * Returns the tables that the expression uses, by a constant name.
   * @return The tables' IDs, each once
   */
  public get tables(): TableID[] {
    return [...new Set<TableID>(this.lookups.map(lookup => lookup.table))];
  }


  /**
   * Returns an environment to parse expressions in, with the functions that come from outside
   * them: those that need Rapid's data, like the lookup tables.
   * @param  functions - The outside functions
   * @return The environment
   */
  public static environment(functions: ExpressionFunctions): ExpressionEnvironment {
    const environment = ENVIRONMENT.clone();
    const lookup = functions.lookup;
    if (lookup) {
      environment.registerFunction('lookup(string, dyn): map', (table: string, value: unknown) => lookup(table, value));
    }
    return environment;
  }


  /**
   * Returns how an expression names a field: by itself if CEL allows the name, else as an entry
   * of `fields`.
   * @param  field - The field's name
   * @return The expression that gives its value, like `SURFACE` or `fields["addr:street"]`
   */
  public static fieldReference(field: string): string {
    return Expression.isIdentifier(field) ? field : `fields[${JSON.stringify(field)}]`;
  }


  /**
   * Returns `true` if a name can stand by itself in an expression: as a field (`SURFACE`), or as the
   * key in a path (`names.primary`). Another needs brackets (`fields["addr:street"]`, `names["en-US"]`).
   * @param  name - The name
   * @return `true` if it can
   */
  public static isIdentifier(name: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name);
  }


  /**
   * Returns the variables that a feature's source values give an expression: each field, and all
   * of them as `fields`. A value that holds JSON text (an object or a list, as Overture's nested
   * values come) is given as what it holds. They're made once for each source object (data is
   * immutable, so its properties don't change).
   * @param  source - The feature's source values
   * @return The variables
   */
  public static activation(source: Record<string, unknown>): Record<string, unknown> {
    let vars = ACTIVATIONS.get(source);
    if (vars) return vars;

    // (The source object stands for `fields` itself, unless some value is read as JSON.)
    let values = source;
    for (const [k, v] of Object.entries(source)) {
      const val = (typeof v === 'string') ? readJSON(v) : v;
      if (val === v) continue;
      if (values === source) values = { ...source };
      values[k] = val;
    }
    vars = { ...values, fields: values };
    ACTIVATIONS.set(source, vars);
    return vars;
  }
}


/**
 * Returns what a value holds, if it's JSON text for an object or a list, else the value.
 * @param  value - A source value
 * @return The object or list it holds, or the value as it is
 */
function readJSON(value: string): unknown {
  const c = value.charAt(0);
  if (c !== '{' && c !== '[') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}


/**
 * Returns the lookup tables that an expression uses by a constant name, and the expression that
 * gives the value it looks up in each.
 * @param  ast - The parsed expression
 * @return The uses of tables, in the order they're found
 */
function namedLookups(ast: ASTNode): ExpressionLookup[] {
  const found: ExpressionLookup[] = [];
  const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;

  const visit = (val: unknown): void => {
    if (Array.isArray(val)) {
      for (const item of val) visit(item);
      return;
    }
    if (!isNode(val)) return;

    if (val.op === 'call' && val.args[0] === 'lookup') {
      const [table, value] = val.args[1];
      if (table?.op === 'value' && typeof table.args === 'string' && value) {
        found.push({ table: table.args, value: serialize(value) });
      }
    }
    if (val.op !== 'value' && val.op !== 'id') visit(val.args);
  };

  visit(ast);
  return found;
}


/**
 * Returns the source fields that an expression names: its variables (other than those that its
 * comprehensions make), and the entries of `fields` it names by a constant.
 * @param  ast - The parsed expression
 * @return The fields, sorted
 */
function namedFields(ast: ASTNode): string[] {
  const found = new Set<string>();
  const bound = new Set<string>();

  const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;
  const isFieldsID = (node: ASTNode): boolean => node.op === 'id' && node.args === 'fields';

  const visit = (node: ASTNode): void => {
    if (node.op === 'id') {
      if (node.args !== 'fields') found.add(node.args);
      return;
    }
    if (node.op === '.' && isFieldsID(node.args[0])) {
      found.add(node.args[1]);
      return;
    }
    if (node.op === '[]' && isFieldsID(node.args[0]) && node.args[1].op === 'value' && typeof node.args[1].args === 'string') {
      found.add(node.args[1].args);
      return;
    }
    if (node.op === 'rcall' && COMPREHENSIONS.has(node.args[0])) {
      const first = node.args[2][0];
      if (first?.op === 'id') bound.add(first.args);
    }
    if (node.op === 'value') return;

    const args: unknown = node.args;
    for (const arg of (Array.isArray(args) ? args : [args])) {
      if (isNode(arg)) {
        visit(arg);
      } else if (Array.isArray(arg)) {
        for (const item of arg) {
          if (isNode(item)) {
            visit(item);
          } else if (Array.isArray(item)) {   // a map's entries: [key, value]
            for (const part of item) if (isNode(part)) visit(part);
          }
        }
      }
    }
  };

  visit(ast);
  return [...found].filter(field => !bound.has(field)).sort();
}
