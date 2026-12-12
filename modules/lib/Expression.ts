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
   * Returns the tags of a lookup table for a value: what `lookup(table, value)` gives, or
   * `undefined` if the table doesn't have the value. It throws if there's no such table.
   */
  lookup?: (table: TableID, value: unknown) => Record<string, string> | undefined;
  /**
   * Named values that an expression can use, like the lists of the schema's rulesets
   * (`highway in path_highway_values`). A list is a list of strings.
   */
  constants?: Map<string, string | string[]>;
  /**
   * Returns `true` if two features are the same kind of thing: what `sameKind(source, target)`
   * gives, in a conflation rule (see `ConflationSystem`). It's handed the two maps of tags.
   */
  sameKind?: (source: unknown, target: unknown) => boolean;
}

/** The language that an expression is parsed in, with Rapid's functions (see `Expression.environment`) */
export type ExpressionEnvironment = Environment;

/**
 * What an expression's variables stand for:
 * - `fields`: a dataset's source fields (a data mapping's row). All of them are `fields`, and a value
 *   that holds JSON text is read as JSON.
 * - `tags`: a feature's tags (a condition on one feature). All of them are `tags`.
 * - `pair`: two features' tags, as the maps `source` and `target` (a conflation rule, which says
 *   whether the two are the same thing): `same(source.highway, target.highway)`.
 */
export type ExpressionMap = 'fields' | 'tags' | 'pair';

/** The two features that a conflation rule compares (see `ExpressionMap`) */
export type ExpressionSide = 'source' | 'target';

/** A part of an expression that must hold: one of its top-level `&&`s (see `Expression.conjuncts`) */
export interface ExpressionConjunct {
  /** The part, as it's written */
  text: string;
  /** Which of `source` and `target` it reads (for a `pair` expression) */
  reads: Set<ExpressionSide>;
}

/** How to parse an expression (see `Expression`'s constructor) */
export interface ExpressionOptions {
  /** The environment to parse it in, if not the one without outside functions (see `Expression.environment`) */
  environment?: ExpressionEnvironment;
  /** What its variables stand for (default `fields`) */
  map?: ExpressionMap;
}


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

// `same(source.highway, target.highway)`: the two values are there, and the same. A value that's a
// list (`9;11;13`, as OSM tags hold several) is the same as any of its items.
ENVIRONMENT.registerFunction('same(dyn, dyn): bool', (a: unknown, b: unknown) => {
  if (a === null || a === undefined || a === '' || b === null || b === undefined || b === '') return false;
  const sa = String(a);
  const sb = String(b);
  if (sa === sb) return true;
  const bs = sb.split(';').map(v => v.trim());
  return sa.split(';').some(v => bs.includes(v.trim()));
});


// Names that can't stand for a field in an expression: CEL's reserved words, the names of its
// types and namespaces (which win over a field of that name), and `fields` and `tags` (see `activation`).
const RESERVED = new Set<string>([
  'as', 'break', 'const', 'continue', 'else', 'false', 'for', 'function', 'if', 'import', 'in',
  'let', 'loop', 'namespace', 'null', 'package', 'return', 'true', 'var', 'void', 'while',
  'bool', 'bytes', 'double', 'dyn', 'google', 'int', 'list', 'map', 'null_type', 'optional',
  'string', 'type', 'uint',
  'fields', 'tags'
]);

// The macros that bind a variable of their own (`sources.filter(s, s.dataset == "OpenStreetMap")`)
const COMPREHENSIONS = new Set<string>(['all', 'exists', 'exists_one', 'filter', 'map']);

// The variables that each feature's values give an expression, by what they stand for and the values' object
const ACTIVATIONS: Record<ExpressionMap, WeakMap<object, Record<string, unknown>>> = {
  fields: new WeakMap<object, Record<string, unknown>>(),
  tags: new WeakMap<object, Record<string, unknown>>(),
  pair: new WeakMap<object, Record<string, unknown>>()   // (not used: a pair's maps are given as they are)
};


/**
 * An `Expression` computes a value from a feature's source fields: the f(x) of a row of a data
 * mapping (see `RapidDataDictionary` and `design/transform.md`). It's written in CEL, which can't
 * loop or reach anything but the values it's given, so an expression someone else wrote is safe to
 * run. It's parsed once, and evaluated for each feature.
 *
 * A field is a variable (`SURFACE`), or, if its name isn't one CEL allows, an entry of `fields`
 * (`fields["addr:street"]`). A value that holds JSON text is read as JSON, so a path can go into it
 * (`names.primary`). A field that the feature doesn't have is `null`. For an expression about tags
 * (a conflation rule's condition, `highway == "footway"`), the tags are variables in the same way,
 * and all of them are `tags` (`tags["addr:street"]`).
 *
 * `lookup("road_types", road_type)` gives the tags of a lookup table for a value (see
 * `RapidLookupTable`), and `lookup("road_types", road_type, {"highway": "road"})` gives those that
 * come third for a value the table doesn't have. It's only there in an environment that has the
 * tables (`Expression.environment`).
 */
export class Expression {

  /** The expression, as written */
  public readonly text: string;
  /** Why it couldn't be parsed, or `null` if it could */
  public readonly error: string | null;
  /**
   * The source fields (or tags) it names, sorted. A field it only reaches through a variable it
   * makes isn't one, nor is a constant.
   */
  public readonly fields: string[];
  /** What its variables stand for */
  public readonly map: ExpressionMap;
  /** The lookup tables it uses, by a constant name, in the order it uses them */
  public readonly lookups: ExpressionLookup[];
  /**
   * The keys that it gives by name, sorted: the quoted keys of the maps it can give (see `resultMaps`),
   * like `name` in `{"name": names.primary}`.
   */
  public readonly keys: string[];
  /**
   * The keys of those maps that are written as a name, not in quotes (`{name: …}`), sorted. CEL reads
   * each as a variable, so the key is the value of the field of that name.
   */
  public readonly unquotedKeys: string[];
  /** The lookup tables whose tags it can give as they are (`lookup("road_types", road_type)`) */
  public readonly tablesGiven: TableID[];
  /**
   * For a `pair` expression, the tags of each feature that it reads by a constant key
   * (`source.highway`, `target["addr:street"]`), sorted. (Its `fields` are the names it uses by
   * themselves, which stand for nothing: a tag is `source.highway`, not `highway`.)
   */
  public readonly sides: Record<ExpressionSide, string[]>;

  /** The parsed expression, or `null` if it couldn't be parsed */
  protected _parsed: ParseResult | null;
  /** Whether it uses the map of all the values (`fields` or `tags`) */
  protected _usesMap: boolean;


  /**
   * @param text - The expression, in CEL
   * @param options - How to parse it
   */
  public constructor(text: string, options: ExpressionOptions = {}) {
    const environment = options.environment ?? ENVIRONMENT;
    this.text = text;
    this.error = null;
    this.fields = [];
    this.map = options.map ?? 'fields';
    this.lookups = [];
    this.keys = [];
    this.unquotedKeys = [];
    this.tablesGiven = [];
    this.sides = { source: [], target: [] };
    this._parsed = null;
    this._usesMap = false;

    try {
      this._parsed = environment.parse(text);
      const maps = (this.map === 'pair') ? ['source', 'target'] : [this.map];
      this._usesMap = (this.map !== 'pair') && usesName(this._parsed.ast, this.map);
      const named = namedFields(this._parsed.ast, maps);
      if (this.map !== 'pair') {
        named.fields = [...new Set<string>([...named.fields, ...(named.keys.get(this.map) ?? [])])].sort();
      }
      this.fields = named.fields.filter(field => !(Expression.isIdentifier(field) && environment.hasVariable(field)));   // (not a constant)
      if (this.map === 'pair') {
        this.sides = { source: named.keys.get('source') ?? [], target: named.keys.get('target') ?? [] };
      }
      this.lookups = namedLookups(this._parsed.ast);

      const given = resultMaps(this._parsed.ast);
      const keys = new Set<string>();
      const unquotedKeys = new Set<string>();
      for (const [key] of given.maps.flatMap(map => map.args as Array<[ASTNode, ASTNode]>)) {
        if (key?.op === 'value' && typeof key.args === 'string') {
          keys.add(key.args);
        } else if (key?.op === 'id') {
          unquotedKeys.add(key.args);
        }
      }
      this.keys = [...keys].sort();
      this.unquotedKeys = [...unquotedKeys].sort();
      this.tablesGiven = [...new Set<TableID>(given.tables)];
    } catch (err) {
      this.error = (err instanceof Error ? err.message.split('\n')[0] : String(err)) || 'Error';
    }
  }


  /**
   * Evaluates the expression for one feature. A field it names that the feature doesn't have is `null`.
   * @param  source - The feature's source values (its properties, or its tags), which aren't changed
   * @return The value it computes, as CEL gives it (a bigint for an int, an object for a map)
   * @throws Error if it couldn't be parsed, or fails for this feature (a key a path names isn't there,
   *   or a value isn't of a type that a function takes)
   */
  public evaluate(source: Record<string, unknown>): unknown {
    if (!this._parsed) {
      throw new Error(this.error ?? 'Error');
    }

    const map = this.map;
    let vars = Expression.activation(source, map);

    // A tag that a feature doesn't have is null (on a copy of its tags, which keeps what else it holds).
    if (map === 'pair') {
      for (const side of ['source', 'target'] as const) {
        const tags = (vars[side] ?? {}) as Record<string, unknown>;
        const absent = this.sides[side].filter(key => !Object.hasOwn(tags, key));
        if (!absent.length && vars[side]) continue;
        const filled: Record<string, unknown> = { ...tags };
        for (const key of absent) {
          filled[key] = null;
        }
        vars = { ...vars, [side]: filled };
      }
    }

    const missing = this.fields.filter(field => !Object.hasOwn(source, field));
    if (!missing.length) return this._parsed(vars);

    // The missing fields are null: as variables, on top of the others (CEL reads them as properties),
    // and, if the expression uses the map of them all, there too (it looks there for its own entries).
    const withNulls: Record<string, unknown> = Object.create(vars);
    for (const field of missing) {
      withNulls[field] = null;
    }
    if (this._usesMap) {
      const values = { ...(vars[map] as Record<string, unknown>) };
      for (const field of missing) {
        values[field] = null;
      }
      withNulls[map] = values;
    }
    return this._parsed(withNulls);
  }


  /**
   * Returns the parts of the expression that must all hold: its top-level `&&`s, each as it's
   * written (`a && (b || c)` is `a` and `b || c`), and which features each reads. A conflation rule
   * checks a part that reads only the source once for each source feature, and one that reads only
   * the target once for each target.
   * @return The parts, in order (none if it couldn't be parsed)
   */
  public conjuncts(): ExpressionConjunct[] {
    if (!this._parsed) return [];

    const parts: ExpressionConjunct[] = [];
    const visit = (node: ASTNode): void => {
      if (node.op === '&&') {
        for (const arg of node.args as ASTNode[]) visit(arg);
        return;
      }
      const reads = new Set<ExpressionSide>();
      if (usesName(node, 'source')) reads.add('source');
      if (usesName(node, 'target')) reads.add('target');
      parts.push({ text: this.text.slice(node.start, node.end), reads: reads });
    };
    visit(this._parsed.ast);
    return parts;
  }


  /**
   * Returns the expression with the tags it reads as one feature's: a condition on a feature's
   * tags (`highway == "footway" && tags["addr:street"] != null`) as a condition on the source or
   * the target of a `pair` expression (`source.highway == "footway" && source["addr:street"] != null`).
   * @param  side - Which feature
   * @return The expression's text (as it was, if it couldn't be parsed)
   */
  public onSide(side: ExpressionSide): string {
    if (!this._parsed) return this.text;

    const fields = new Set<string>(this.fields);
    const edits: Array<{ start: number, end: number, text: string }> = [];
    const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;
    const visit = (val: unknown): void => {
      if (Array.isArray(val)) {
        for (const item of val) visit(item);
        return;
      }
      if (!isNode(val)) return;
      if (val.op === 'id') {
        const name = val.args as string;
        if (name === this.map) {
          edits.push({ start: val.start, end: val.end, text: side });
        } else if (fields.has(name)) {
          edits.push({ start: val.start, end: val.end, text: `${side}.${name}` });
        }
        return;
      }
      if (val.op !== 'value') visit(val.args);
    };
    visit(this._parsed.ast);

    let text = this.text;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    }
    return text;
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
      // `lookup(table, value)` gives no tags for a value the table doesn't have, and
      // `lookup(table, value, {"building": "yes"})` gives the tags that come third.
      environment.registerFunction('lookup(string, dyn): map', (table: string, value: unknown) => lookup(table, value) ?? {});
      environment.registerFunction('lookup(string, dyn, map): map', (table: string, value: unknown, otherwise: unknown) => lookup(table, value) ?? otherwise);
    }
    const sameKind = functions.sameKind;
    if (sameKind) {
      environment.registerFunction('sameKind(map, map): bool', (source: unknown, target: unknown) => sameKind(source, target));
    }
    for (const [name, value] of functions.constants ?? []) {
      if (!Expression.isIdentifier(name)) continue;
      if (Array.isArray(value)) {
        environment.registerConstant(name, 'list<string>', value);
      } else {
        environment.registerConstant(name, 'string', value);
      }
    }
    return environment;
  }


  /**
   * Returns how an expression names a field: by itself if CEL allows the name, else as an entry
   * of `fields` (or `tags`).
   * @param  field - The field's name (or the tag's key)
   * @param  map - What the expression's variables stand for (default `fields`)
   * @return The expression that gives its value, like `SURFACE` or `fields["addr:street"]`
   */
  public static fieldReference(field: string, map: ExpressionMap = 'fields'): string {
    return Expression.isIdentifier(field) ? field : `${map}[${JSON.stringify(field)}]`;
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
   * Returns the variables that a feature's values give an expression: each field, and all of them
   * as `fields` (or each tag, and all of them as `tags`). A field's value that holds JSON text (an
   * object or a list, as Overture's nested values come) is given as what it holds. They're made once
   * for each object of values (data is immutable, so its properties don't change).
   * @param  source - The feature's values
   * @param  map - What they stand for (default `fields`)
   * @return The variables
   */
  public static activation(source: Record<string, unknown>, map: ExpressionMap = 'fields'): Record<string, unknown> {
    if (map === 'pair') return source;   // (`source` and `target`, each a map of tags)

    const cache = ACTIVATIONS[map];
    let vars = cache.get(source);
    if (vars) return vars;

    // (The source object stands for `fields` itself, unless some value is read as JSON.)
    let values = source;
    if (map === 'fields') {
      for (const [k, v] of Object.entries(source)) {
        const val = (typeof v === 'string') ? readJSON(v) : v;
        if (val === v) continue;
        if (values === source) values = { ...source };
        values[k] = val;
      }
    }
    vars = { ...values, [map]: values };
    cache.set(source, vars);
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
 * Returns `true` if an expression names a variable.
 * @param  ast - The parsed expression
 * @param  name - The variable's name
 * @return `true` if it names it
 */
function usesName(ast: ASTNode, name: string): boolean {
  const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;
  const visit = (val: unknown): boolean => {
    if (Array.isArray(val)) return val.some(visit);
    if (!isNode(val)) return false;
    if (val.op === 'id') return val.args === name;
    if (val.op === 'value') return false;
    return visit(val.args);
  };
  return visit(ast);
}


/**
 * Returns the maps that an expression can give as its value, as it's written: the map it is, those
 * that either side of a `? :` gives, what `cel.bind()` gives, and the tags a `lookup()` gives for a
 * value its table doesn't have. Also the tables whose tags it gives, by a constant name.
 * @param  ast - The parsed expression
 * @return The maps' nodes, and the tables' IDs
 */
function resultMaps(ast: ASTNode): { maps: ASTNode[], tables: TableID[] } {
  const maps: ASTNode[] = [];
  const tables: TableID[] = [];

  const visit = (node: ASTNode | undefined): void => {
    if (!node) return;
    if (node.op === 'map') {
      maps.push(node);
    } else if (node.op === '?:') {
      visit(node.args[1]);
      visit(node.args[2]);
    } else if (node.op === 'rcall' && node.args[0] === 'bind' && node.args[1]?.op === 'id' && node.args[1].args === 'cel') {
      visit(node.args[2][2]);
    } else if (node.op === 'call' && node.args[0] === 'lookup') {
      const [table, , otherwise] = node.args[1];
      if (table?.op === 'value' && typeof table.args === 'string') tables.push(table.args);
      visit(otherwise);
    }
  };

  visit(ast);
  return { maps: maps, tables: tables };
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
 * Returns the fields that an expression names: its variables (other than those that its
 * comprehensions make, and the maps), and the entries of each map that it names by a constant
 * (`fields["addr:street"]`, `source.highway`).
 * @param  ast - The parsed expression
 * @param  maps - The names of the maps of values (`fields`, `tags`, or `source` and `target`)
 * @return The variables, sorted, and the entries of each map, sorted
 */
function namedFields(ast: ASTNode, maps: string[]): { fields: string[], keys: Map<string, string[]> } {
  const found = new Set<string>();
  const bound = new Set<string>();
  const keys = new Map<string, Set<string>>(maps.map(map => [map, new Set<string>()]));

  const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;
  const mapOf = (node: ASTNode): Set<string> | undefined => (node.op === 'id') ? keys.get(node.args) : undefined;

  const visit = (node: ASTNode): void => {
    if (node.op === 'id') {
      if (!keys.has(node.args)) found.add(node.args);
      return;
    }
    if (node.op === '.' && mapOf(node.args[0])) {
      mapOf(node.args[0])!.add(node.args[1]);
      return;
    }
    if (node.op === '[]' && mapOf(node.args[0]) && node.args[1].op === 'value' && typeof node.args[1].args === 'string') {
      mapOf(node.args[0])!.add(node.args[1].args);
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
  return {
    fields: [...found].filter(field => !bound.has(field)).sort(),
    keys: new Map<string, string[]>([...keys].map(([map, set]) => [map, [...set].sort()]))
  };
}
