import { Environment, serialize } from '@marcbachmann/cel-js';
import { RapidLookupTable } from './RapidLookupTable.ts';

import type { ASTNode, ParseResult } from '@marcbachmann/cel-js';
import type { VariableValue } from './Variable.ts';


/** A use of a lookup table in an expression: `lookup(tables.road_types, source.road_type)` */
export interface ExpressionLookup {
  /** The table it names */
  table: TableID;
  /** The expression that gives the value it looks up (`source.road_type`) */
  value: string;
}

/**
 * The lookup tables that expressions read from the map `tables` (see `RapidLookupTable`): each
 * table's tags for each value, by the table's ID. A table is its `rows`, as they are.
 */
export type ExpressionTables = Map<TableID, Map<string, Record<string, string>>>;

/** A function that expressions can call, from outside them. It's given CEL's values: a map is an object, an int a bigint */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ExpressionFunction = (...args: any[]) => unknown;

/**
 * What a worker needs to make an environment (see `FormulaSystem.workerData`), in plain JSON types:
 * a worker can't be sent functions.
 */
export interface ExpressionWorkerData {
  /** The variables of the schema and the styles, by their names */
  vars: Record<VariableID, VariableValue>;
  /** The lookup tables: each one's tags for each value, by its ID */
  tables: Record<TableID, Record<string, Record<string, string>>>;
}

/** What an environment has: what its expressions can read, and the functions that come from outside them (see `Expression.environment`) */
export interface ExpressionEnvironmentOptions {
  /** The maps that its expressions can read, besides `vars` and `tables` (default `source`) */
  maps?: ExpressionMap[];
  /** The plain values that they can read (default none) */
  plainValues?: ExpressionPlainValue[];
  /**
   * Returns the lookup tables (see `RapidSystem.tableRows`): an expression reads them from the map
   * `tables`, as `lookup(tables.road_types, source.road_type)`. It's called each time an expression
   * that reads `tables` is evaluated, so a table that changes needs nothing parsed again.
   */
  tables?: () => ExpressionTables;
  /**
   * The variables of the schema and the styles, by their names (see `FormulaSystem.vars`): an
   * expression reads them from the map `vars`, as `candidate.highway in vars.path_highway_values`.
   */
  vars?: Record<VariableID, VariableValue>;
  /**
   * Functions that need something from outside the expressions, by their signatures in CEL:
   * `{ 'pastFuture(map): bool': tags => … }` (see `FormulaSystem`).
   */
  functions?: Record<string, ExpressionFunction>;
}

/**
 * What an expression is parsed in: the language, with Rapid's functions, what it can read, and what
 * is the same for every feature. Each kind of formula has one: an exclude rule or a transform rule reads
 * `source`, a match rule `source`, `tags` and `candidate`, and a filter `tags` and `geometry`
 * (see `FormulaSystem.environment`).
 */
export interface ExpressionEnvironment {
  /** The language: cel-js's environment, with Rapid's functions */
  cel: Environment;
  /** The maps that it can read, besides `vars` and `tables` */
  maps: ExpressionMap[];
  /** The plain values that it can read */
  plainValues: ExpressionPlainValue[];
  /** The variables of the schema and the styles, which it reads as `vars` */
  vars: Record<VariableID, VariableValue>;
  /** Returns the lookup tables as they are now, which it reads as `tables` */
  tables: () => ExpressionTables;
}

/**
 * A map of values that an expression reads (see `design/formula-system.md`). Which ones it can read
 * depends on the step of the dataset's flow:
 * - `source`: a feature's source fields, as its data has them (Clean, Transform, and the steps after).
 *   A value that holds JSON text is read as JSON.
 * - `tags`: the feature's tags, after the Transform step (the steps after it).
 * - `candidate`: the tags of a feature on the map that the Match step compares it with.
 */
export type ExpressionMap = 'source' | 'tags' | 'candidate';

/**
 * A plain value that an expression reads by its name, not a map:
 * - `geometry`: the feature's geometry type, `point`, `line`, `area` or `relation` (a filter, see
 *   `design/filter-system.md`).
 */
export type ExpressionPlainValue = 'geometry';

/** The values that an expression is evaluated on: each map and plain value that it reads (a map it's not given has nothing) */
export type ExpressionValues = Partial<Record<ExpressionMap, Record<string | symbol, unknown>>> &
  Partial<Record<ExpressionPlainValue, unknown>>;

/** A part of an expression: one of its top-level `&&`s or `||`s (see `Expression.conjuncts` and `disjuncts`) */
export interface ExpressionPart {
  /** The part, as it's written */
  text: string;
  /** The maps that it reads */
  reads: Set<ExpressionMap>;
}

/** What an expression gives for one feature, for showing it (see `Expression.test`) */
export interface ExpressionTest {
  /** The value it gives, or `null` if it fails */
  value: unknown;
  /** Why it fails for the feature, or couldn't be parsed; `null` if neither */
  error: string | null;
  /** Each of its top-level `&&`s, as it's written, and whether it holds. None if it has only one part. */
  parts: Array<{ text: string, holds: boolean }>;
}

/**
 * A piece of an expression's text, and what it is, for showing it in colors (see `Expression.tokens`):
 * - `key`: a key of a map that it gives, in quotes (a tag's key: `{"highway": …}`)
 * - `field`: a key that it reads (`source.SURFACE`, `source["addr:street"]`)
 * - `map`: a map of values (`source`, `tags`, `candidate`), or a plain value (`geometry`)
 * - `function`: a function, or a macro, that it calls (`round(…)`, `.contains(…)`)
 * - `string`, `number`, `constant` (`true`, `false`, `null`), `keyword` (`in`), `name` (another name)
 * - `operator` (`==`, `&&`, `?`), `punctuation` (brackets, `,`, `.`), `comment`, `space`, `other`
 */
export interface ExpressionToken {
  text: string;
  kind: 'key' | 'field' | 'map' | 'function' | 'string' | 'number' | 'constant' | 'keyword' | 'name' |
    'operator' | 'punctuation' | 'comment' | 'space' | 'other';
}


// The language that expressions are written in: CEL, with the functions that Rapid adds
// (see `design/formula-system.md`). It holds no state, so one is shared.
const CEL = new Environment({
  unlistedVariablesAreDyn: true,         // (a name that isn't a map is found by `Expression`, see `names`)
  homogeneousAggregateLiterals: false    // a group of tags can mix strings and numbers
});

// `lookup(tables.road_types, source.road_type)`: the tags of a lookup table for a value, found by
// its text (see `RapidLookupTable.keyOf`), or none for a value the table doesn't have.
// `lookup(tables.road_types, source.road_type, {"highway": "road"})` gives the tags that come third.
CEL.registerFunction('lookup(map, dyn): map', (table: unknown, value: unknown) => tableTags(table, value) ?? {});
CEL.registerFunction('lookup(map, dyn, map): map', (table: unknown, value: unknown, otherwise: unknown) => tableTags(table, value) ?? otherwise);

CEL.registerFunction('round(double): double', (x: number) => Math.round(x));
CEL.registerFunction('round(double, int): double', (x: number, places: bigint) => {
  const m = 10 ** Number(places);
  return Math.round(x * m) / m;
});
CEL.registerFunction('round(int, int): int', (x: bigint) => x);

// `same(tags.highway, candidate.highway)`: the two values are there, and the same. A value that's a
// list (`9;11;13`, as OSM tags hold several) is the same as any of its items.
CEL.registerFunction('same(dyn, dyn): bool', (a: unknown, b: unknown) => {
  if (a === null || a === undefined || a === '' || b === null || b === undefined || b === '') return false;
  const sa = String(a);
  const sb = String(b);
  if (sa === sb) return true;
  const bs = sb.split(';').map(v => v.trim());
  return sa.split(';').some(v => bs.includes(v.trim()));
});


// Every map of values (see `ExpressionMap`)
const MAPS = new Set<string>(['source', 'tags', 'candidate']);

// Every plain value (see `ExpressionPlainValue`)
const PLAIN_VALUES = new Set<string>(['geometry']);

// The map of the variables (see `ExpressionEnvironmentOptions.vars`): the same for every feature
const VARS = 'vars';

/** No variables, for an environment where there's no schema */
export const NO_VARS: Record<VariableID, VariableValue> = Object.freeze({});

// The map of the lookup tables (see `ExpressionEnvironmentOptions.tables`): the same for every feature
const TABLES = 'tables';

/** No tables, for an environment that isn't given any */
export const NO_TABLES: ExpressionTables = new Map();

// The environment of an expression that isn't given one: it reads `source`, and has no `vars` or `tables` to name
const DEFAULT_ENVIRONMENT: ExpressionEnvironment = { cel: CEL, maps: ['source'], plainValues: [], vars: NO_VARS, tables: () => NO_TABLES };

// CEL's reserved words: a key in a path can't be one (`source.in`), so it's written in brackets (`source["in"]`)
const RESERVED = new Set<string>([
  'as', 'break', 'const', 'continue', 'else', 'false', 'for', 'function', 'if', 'import', 'in',
  'let', 'loop', 'namespace', 'null', 'package', 'return', 'true', 'var', 'void', 'while'
]);

// The names of CEL's types, which an expression can name by themselves (`type(x) == string`)
const TYPES = new Set<string>([
  'bool', 'bytes', 'double', 'dyn', 'int', 'list', 'map', 'null_type', 'optional', 'string', 'type', 'uint'
]);

// The macros that bind a variable of their own (`source.sources.filter(s, s.dataset == "OpenStreetMap")`)
const COMPREHENSIONS = new Set<string>(['all', 'exists', 'exists_one', 'filter', 'map']);

// A feature's source values, as expressions read them (see `Expression.sourceValues`), by its values' object
const SOURCE_VALUES = new WeakMap<object, Record<string, unknown>>();

// A map's values, with `null` for the keys it doesn't have that expressions have read (see `evaluate`)
const FILLED = new WeakMap<object, Record<string | symbol, unknown>>();

// The values of a map that an expression isn't given
const NO_VALUES: Record<string, unknown> = Object.freeze({}) as Record<string, unknown>;


/**
 * An `Expression` is a formula: a little bit of code that computes a value from a feature's values,
 * such as the f(x) of a row of a data mapping (see `RapidDataDictionary` and `design/formula-system.md`).
 * It's written in CEL, which can't loop or reach anything but the values it's given, so an
 * expression someone else wrote is safe to run. It's parsed once, and evaluated for each feature.
 *
 * It reads its values from maps (see `ExpressionMap`): a source field is `source.SURFACE`, or,
 * if its name can't be a key in a path, `source["addr:street"]`. A value that holds JSON text is
 * read as JSON, so a path can go into it (`source.names.primary`). A value that the feature doesn't
 * have is `null`, and `has(source.WIDTH)` is true only for a value that's there and isn't `null` or `""`. A
 * name by itself that isn't a map, a constant or a variable that the expression makes (`SURFACE`) is
 * an error.
 *
 * The variables of the schema and the styles are in the map `vars`, and the lookup tables in the map
 * `tables`, the same for every feature: `candidate.highway in vars.path_highway_values`. They're there
 * in an environment made with `Expression.environment`. Naming a variable there isn't (`vars.nope`) is an error.
 *
 * `lookup(tables.road_types, source.road_type)` gives the tags of a lookup table for a value (see
 * `RapidLookupTable`), and `lookup(tables.road_types, source.road_type, {"highway": "road"})` gives
 * those that come third for a value the table doesn't have.
 */
export class Expression {

  /** The expression, as written */
  public readonly text: string;
  /** Why it couldn't be parsed, or `null` if it could */
  public readonly error: string | null;
  /**
   * The keys of each map that it reads by name (`source.SURFACE`, `candidate["addr:street"]`), sorted.
   * A key it only reaches through a variable it makes isn't one.
   */
  public readonly reads: Record<ExpressionMap, string[]>;
  /**
   * The maps that it reads as a whole, not only by name (`source`, `source[k]`, `"x" in source`):
   * it can read any of their values.
   */
  public readonly wholeMaps: Set<ExpressionMap>;
  /**
   * The names it uses by themselves that stand for nothing: not a map, a constant or a variable it
   * makes (`SURFACE`, where a field is `source.SURFACE`), sorted. Any is an `error`.
   */
  public readonly names: string[];
  /** Its lookups in a table that it names by a constant name (`lookup(tables.road_types, …)`), in order */
  public readonly lookups: ExpressionLookup[];
  /** The lookup tables it names by a constant name (`tables.road_types`, `tables["road-types"]`), sorted */
  public readonly tables: TableID[];
  /** The environment it was parsed in */
  public readonly environment: ExpressionEnvironment;
  /**
   * The keys that it gives by name, sorted: the quoted keys of the maps it can give (see `resultMaps`),
   * like `name` in `{"name": source.names.primary}`.
   */
  public readonly keys: string[];
  /**
   * The keys of those maps that are written as a name, not in quotes (`{name: …}`), sorted. CEL reads
   * each as a name by itself, which stands for nothing (see `names`).
   */
  public readonly unquotedKeys: string[];
  /** The lookup tables whose tags it can give as they are (`lookup(tables.road_types, source.road_type)`) */
  public readonly tablesGiven: TableID[];

  /** The parsed expression, or `null` if it couldn't be parsed */
  protected _parsed: ParseResult | null;
  /** What gives the lookup tables, if it reads `tables` (see `ExpressionEnvironmentOptions.tables`) */
  protected _tables: (() => ExpressionTables) | null;


  /**
   * @param text - The expression, in CEL
   * @param environment - The environment to parse it in: what it can read, and Rapid's functions (default: one that only reads `source`)
   */
  public constructor(text: string, environment: ExpressionEnvironment = DEFAULT_ENVIRONMENT) {
    this.text = text;
    this.error = null;
    this.reads = { source: [], tags: [], candidate: [] };
    this.wholeMaps = new Set<ExpressionMap>();
    this.names = [];
    this.lookups = [];
    this.tables = [];
    this.environment = environment;
    this.keys = [];
    this.unquotedKeys = [];
    this.tablesGiven = [];
    this._parsed = null;
    this._tables = null;

    try {
      this._parsed = environment.cel.parse(text);
      if (!hasMeansValue(this._parsed.ast)) {
        throw new Error(`Write has() with a field or a tag: has(${Expression.fieldReference('name', environment.maps[0])})`);
      }
      const named = namedFields(this._parsed.ast, environment.maps);
      this.reads = named.keys;
      this.wholeMaps = named.wholeMaps;
      const plainValues = new Set<string>(environment.plainValues);
      this.names = named.names.filter(name => !plainValues.has(name) && !TYPES.has(name) && !environment.cel.hasVariable(name));   // (not a constant)
      this.lookups = namedLookups(this._parsed.ast);
      this.tables = namedKeys(this._parsed.ast, TABLES);
      if (named.names.includes(TABLES)) {
        this._tables = environment.tables;
      }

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
      this.error = errorText(err);
      return;
    }

    // A table's name in quotes, an easy mistake: `lookup("road_types", …)`. It parses, but would fail for every feature.
    const named = this.text.includes('lookup') ? quotedTable(this.text) : undefined;
    if (named !== undefined) {
      this.error = `Write the table as ${Expression.tableReference(named)}: lookup(${Expression.tableReference(named)}, …)`;
      return;
    }

    // A name by itself that stands for nothing: a key not in quotes, a variable without `vars.`, or a field written as it was before (Dec 2026)
    const name = this.names[0];
    if (name !== undefined) {
      if (this.unquotedKeys.includes(name)) {
        this.error = `Unknown name ${name}: write the key in quotes, {"${name}": …}`;
      } else if (Object.hasOwn(environment.vars, name)) {
        this.error = `Unknown name ${name}: write ${Expression.variableReference(name)}`;
      } else {
        this.error = `Unknown name ${name}: write ${environment.maps.map(map => Expression.fieldReference(name, map)).join(' or ')}`;
      }
      return;
    }

    // A variable that there isn't: it would fail for every feature
    const unknown = namedKeys(this._parsed.ast, VARS).find(name => !Object.hasOwn(environment.vars, name));
    if (unknown !== undefined) {
      this.error = `There is no variable "${unknown}"`;
    }
  }


  /**
   * Evaluates the expression for one feature. A value it reads by name that the feature doesn't
   * have is `null`. The values with those nulls are kept for as long as the object that holds the
   * feature's values is, for the next expression. A caller that's done with a feature after this
   * gives a copy of its values (one for all the expressions), so that nothing is kept.
   * @param  values - The feature's values: its source values (its properties), and its tags and a
   *   candidate's, for the maps the expression reads, and its plain values. They aren't changed.
   * @return The value it computes, as CEL gives it (a bigint for an int, an object for a map)
   * @throws Error if it couldn't be parsed, names a lookup table there isn't (`tables.nope`), or fails
   *   for this feature (a key a path names isn't there, or a value isn't of a type that a function takes)
   */
  public evaluate(values: ExpressionValues): unknown {
    if (!this._parsed || this.error) {
      throw new Error(this.error ?? 'Error');
    }

    const read: Record<string, unknown> = {};
    for (const map of this.environment.maps) {
      const given = values[map] ?? NO_VALUES;
      let mapValues = (map === 'source') ? Expression.sourceValues(given) : given;

      // A key it reads that the feature doesn't have is null, on a copy of the values. An expression
      // that reads only by name shares one copy for each map's values, since `null` is the same for each.
      const absent = this.reads[map].filter(key => !Object.hasOwn(mapValues, key));
      if (absent.length) {
        let filled = this.wholeMaps.has(map) ? undefined : FILLED.get(mapValues);
        if (!filled) {
          filled = { ...mapValues };
          if (!this.wholeMaps.has(map)) FILLED.set(mapValues, filled);
        }
        for (const key of absent) {
          if (this.wholeMaps.has(map)) {
            // (a key that isn't there isn't one of the map's: `tags.exists(k, …)` doesn't find it)
            Object.defineProperty(filled, key, { value: null, enumerable: false });
          } else {
            filled[key] ??= null;
          }
        }
        mapValues = filled;
      }
      read[map] = mapValues;
    }
    for (const name of this.environment.plainValues) {
      read[name] = values[name] ?? null;
    }
    if (this._tables) {
      const tables = this._tables();
      const missing = this.tables.find(tableID => !tables.has(tableID));
      if (missing !== undefined) {
        throw new Error(`There is no table "${missing}"`);
      }
      read[TABLES] = tables;
    }
    return this._parsed(read);
  }


  /**
   * Returns `true` if the expression, as a yes or no question, is a yes for a feature: it gives
   * `true`. One that couldn't be parsed, fails for the feature, or gives anything else is a no.
   * @param  values - The feature's values (see `evaluate`)
   * @return `true` if it gives `true`
   */
  public holds(values: ExpressionValues): boolean {
    if (this.error) return false;
    try {
      return this.evaluate(values) === true;
    } catch {
      return false;
    }
  }


  /**
   * Tests the expression on a feature, as a yes or no question, to show the user what it gives, or
   * why it fails, and which of its parts hold (its top-level `&&`s, see `conjuncts`). A part that
   * fails doesn't always fail the whole: `false && double("3 m") > 2.0` is `false`.
   * @param  values - The feature's values (see `evaluate`)
   * @return What it gives
   */
  public test(values: ExpressionValues): ExpressionTest {
    if (this.error) return { value: null, error: this.error, parts: [] };

    const result: ExpressionTest = { value: null, error: null, parts: [] };
    try {
      result.value = this.evaluate(values);
    } catch (err) {
      result.error = errorText(err);
    }
    const parts = this.conjuncts();
    if (parts.length > 1) {
      result.parts = parts.map(part => ({ text: part.text, holds: new Expression(part.text, this.environment).holds(values) }));
    }
    return result;
  }


  /**
   * Returns the parts of the expression that must all hold: its top-level `&&`s, each as it's
   * written (`a && (b || c)` is `a` and `b || c`), and which maps each reads. A conflation rule
   * checks a part that reads only the source feature once for each source feature, and one that
   * reads only the candidate once for each candidate.
   * @return The parts, in order (none if it couldn't be parsed)
   */
  public conjuncts(): ExpressionPart[] {
    return this._split('&&');
  }


  /**
   * Returns the parts of the expression that one of must hold: its top-level `||`s, each as it's
   * written (`a || (b && c)` is `a` and `b && c`), and which maps each reads.
   * @return The parts, in order: only the expression itself if it isn't an `||` (none if it couldn't be parsed)
   */
  public disjuncts(): ExpressionPart[] {
    return this._split('||');
  }


  /**
   * Cuts the expression at its top-level `&&`s or `||`s.
   * @param  op - The operator to cut it at
   * @return The parts, in order (none if it couldn't be parsed)
   */
  protected _split(op: '&&' | '||'): ExpressionPart[] {
    if (!this._parsed) return [];

    // Where each piece of the text starts, to find a part's brackets by (see `withBrackets`)
    const pieces: TextPiece[] = [];
    let pos = 0;
    for (const token of Expression.tokens(this.text)) {
      pieces.push({ text: token.text, kind: token.kind, start: pos });
      pos += token.text.length;
    }

    const parts: ExpressionPart[] = [];
    const visit = (node: ASTNode): void => {
      if (node.op === op) {
        for (const arg of node.args as ASTNode[]) visit(arg);
        return;
      }
      const names = new Set<string>();
      eachNode(node, n => { if (n.op === 'id') names.add(n.args); });
      const reads = new Set<ExpressionMap>(this.environment.maps.filter(map => names.has(map)));
      const [start, end] = withBrackets(pieces, node.start, node.end);
      parts.push({ text: this.text.slice(start, end), reads: reads });
    };
    visit(this._parsed.ast);
    return parts;
  }


  /**
   * Returns an environment to parse expressions in: what they can read of a feature, and what comes
   * from outside them: Rapid's data, and the functions that need it. It always has `vars`, the
   * variables of the schema and the styles, and `tables`, the lookup tables (each empty if it isn't given).
   * @param  options - What it has
   * @return The environment
   */
  public static environment(options: ExpressionEnvironmentOptions): ExpressionEnvironment {
    const cel = CEL.clone();
    for (const [signature, fn] of Object.entries(options.functions ?? {})) {
      cel.registerFunction(signature, fn);
    }
    const vars = options.vars ?? NO_VARS;
    cel.registerConstant(VARS, 'map<string, dyn>', vars);
    cel.registerVariable(TABLES, 'map<string, map<string, map<string, string>>>');
    return {
      cel: cel,
      maps: options.maps ?? ['source'],
      plainValues: options.plainValues ?? [],
      vars: vars,
      tables: options.tables ?? (() => NO_TABLES)
    };
  }


  /**
   * Returns how an expression reads a lookup table: as a key in a path of `tables` if CEL allows
   * the name, else in brackets.
   * @param  tableID - The table's ID
   * @return The expression that gives the table, like `tables.road_types`
   */
  public static tableReference(tableID: TableID): string {
    return Expression.isIdentifier(tableID) ? `${TABLES}.${tableID}` : `${TABLES}[${JSON.stringify(tableID)}]`;
  }


  /**
   * Returns how an expression reads a variable: as a key in a path of `vars` if CEL allows the name,
   * else in brackets.
   * @param  name - The variable's name
   * @return The expression that gives its value, like `vars.path_highway_values`
   */
  public static variableReference(name: VariableID): string {
    return Expression.isIdentifier(name) ? `${VARS}.${name}` : `${VARS}[${JSON.stringify(name)}]`;
  }


  /**
   * Returns how an expression reads a value of a map: as a key in a path if CEL allows the name,
   * else in brackets.
   * @param  key - The field's name (or the tag's key)
   * @param  map - The map (default `source`)
   * @return The expression that gives its value, like `source.SURFACE` or `source["addr:street"]`
   */
  public static fieldReference(key: string, map: ExpressionMap = 'source'): string {
    return Expression.isIdentifier(key) ? `${map}.${key}` : `${map}[${JSON.stringify(key)}]`;
  }


  /**
   * Splits an expression's text into its pieces, saying what each is, to show it in colors. It
   * doesn't parse it, so it works on any text, as it's being written (a string not yet closed goes
   * to the end of its line). The pieces' texts, joined, are the text.
   * @param  text - The expression's text
   * @return Its pieces, in order
   */
  public static tokens(text: string): ExpressionToken[] {
    const PIECES: Array<[ExpressionToken['kind'], RegExp]> = [
      ['space', /\s+/y],
      ['comment', /\/\/[^\n]*/y],
      // (a raw or bytes string's `r` or `b` counts only in front of a quote: else it's a name)
      ['string', /[rRbB]{0,2}(?:"{3}[\s\S]*?(?:"{3}|$)|'{3}[\s\S]*?(?:'{3}|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)/y],
      ['number', /(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[uU]?/y],
      ['name', /[A-Za-z_][A-Za-z0-9_]*/y],
      ['operator', /[=]=|!=|<=|>=|&&|\|\||[-+*/%<>!?:]/y],
      ['punctuation', /[()[\]{},.]/y]
    ];

    // The pieces, as they're found: a name or a string is told apart below, by what's around it
    const tokens: ExpressionToken[] = [];
    let pos = 0;
    while (pos < text.length) {
      let token: ExpressionToken | null = null;
      for (const [kind, re] of PIECES) {
        re.lastIndex = pos;
        const m = re.exec(text);
        if (m?.[0]) {
          token = { text: m[0], kind: kind };
          break;
        }
      }
      token ??= { text: text.charAt(pos), kind: 'other' };
      tokens.push(token);
      pos += token.text.length;
    }

    tokens.forEach((token, i) => {
      const prev = tokens[pieceBefore(tokens, i)]?.text;
      const next = tokens[pieceAfter(tokens, i)]?.text;
      if (token.kind === 'name') {
        if (next === '(') {
          token.kind = 'function';
        } else if (prev === '.') {
          token.kind = 'field';
        } else if (token.text === 'true' || token.text === 'false' || token.text === 'null') {
          token.kind = 'constant';
        } else if (token.text === 'in') {
          token.kind = 'keyword';
        } else if (MAPS.has(token.text) || PLAIN_VALUES.has(token.text) || token.text === VARS || token.text === TABLES) {
          token.kind = 'map';
        }

      } else if (token.kind === 'string') {
        if ((prev === '{' || prev === ',') && next === ':') {
          token.kind = 'key';       // `{"highway": …}`
        } else if (prev === '[' && next === ']') {
          const target = tokens[pieceBefore(tokens, pieceBefore(tokens, i))];   // what's in front of the `[`
          if (target && ['map', 'field', 'name'].includes(target.kind)) {
            token.kind = 'field';   // `source["addr:street"]`
          }
        }
      }
    });
    return tokens;
  }


  /**
   * Returns an expression's text with a lookup table renamed: each `tables.old` (or
   * `tables["old"]`) becomes `tables.new` (or `tables["new"]`, for a name that can't be a key in a
   * path). It doesn't parse the text, so it works on a rule that's still being written.
   * @param  text - The expression's text
   * @param  oldID - The table's ID
   * @param  newID - Its new ID
   * @return The text, with the table renamed (the same text if it doesn't name the table)
   */
  public static renameTables(text: string, oldID: TableID, newID: TableID): string {
    const tokens = Expression.tokens(text);
    const renamed = Expression.tableReference(newID).slice(TABLES.length);   // `.new` or `["new"]`

    tokens.forEach((token, i) => {
      if (token.kind !== 'map' || token.text !== TABLES) return;
      const after = pieceAfter(tokens, i);
      const key = tokens[pieceAfter(tokens, after)];
      if (tokens[after]?.text === '.' && key?.kind === 'field' && key.text === oldID) {
        tokens[after].text = '';
        key.text = renamed;
      } else if (tokens[after]?.text === '[' && key?.kind === 'field' && stringText(key.text) === oldID) {
        const close = pieceAfter(tokens, pieceAfter(tokens, after));
        if (tokens[close]?.text !== ']') return;
        tokens[after].text = '';
        tokens[close].text = '';
        key.text = renamed;
      }
    });
    return tokens.map(token => token.text).join('');
  }


  /**
   * Returns `true` if a name can be a key in a path (`source.SURFACE`, `source.names.primary`).
   * Another needs brackets (`source["addr:street"]`, `names["en-US"]`).
   * @param  name - The name
   * @return `true` if it can
   */
  public static isIdentifier(name: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.has(name);
  }


  /**
   * Returns a feature's source values as expressions read them (`source`): a value that holds JSON
   * text (an object or a list, as Overture's nested values come) is what it holds. They're made once
   * for each object of values (data is immutable, so its properties don't change).
   * @param  properties - The feature's source values
   * @return The values (the same object, if none holds JSON)
   */
  public static sourceValues(properties: Record<string | symbol, unknown>): Record<string, unknown> {
    let values = SOURCE_VALUES.get(properties);
    if (values) return values;

    values = properties as Record<string, unknown>;
    for (const [k, v] of Object.entries(properties)) {
      const val = (typeof v === 'string') ? readJSON(v) : v;
      if (val === v) continue;
      if (values === properties) values = { ...properties } as Record<string, unknown>;
      values[k] = val;
    }
    SOURCE_VALUES.set(properties, values);
    return values;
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


/** A piece of an expression's text (see `Expression.tokens`), and where it starts */
interface TextPiece {
  text: string;
  kind: ExpressionToken['kind'];
  start: number;
}


/**
 * Returns why an expression couldn't be parsed or evaluated, in one line. (cel-js's messages go on to
 * show where in the text it was.)
 * @param  err - What was thrown
 * @return The error's message
 */
function errorText(err: unknown): string {
  return (err instanceof Error ? err.message.split('\n')[0] : String(err)) || 'Error';
}


/**
 * Returns `true` if a piece of an expression's text says nothing: a space or a comment.
 * @param  piece - The piece
 * @return `true` if it does
 */
function isBlank(piece: ExpressionToken): boolean {
  return piece.kind === 'space' || piece.kind === 'comment';
}


/**
 * Returns which piece of an expression's text comes before one, skipping spaces and comments.
 * @param  pieces - The pieces of the text
 * @param  i - The index of the piece
 * @return The index of the piece before it, or -1 if there's none
 */
function pieceBefore(pieces: ExpressionToken[], i: number): number {
  while (--i >= 0 && isBlank(pieces[i]));
  return i;
}


/**
 * Returns which piece of an expression's text comes after one, skipping spaces and comments.
 * @param  pieces - The pieces of the text
 * @param  i - The index of the piece
 * @return The index of the piece after it, or the number of pieces if there's none
 */
function pieceAfter(pieces: ExpressionToken[], i: number): number {
  while (++i < pieces.length && isBlank(pieces[i]));
  return i;
}


/**
 * Returns where a part of an expression starts and ends, with its own brackets. The parser's
 * positions leave out a bracket around a part's first or last operand: `!(a == b)` ends before
 * its `)`, and `(a) || (b)` starts after its `(`, so the text between them can't be parsed.
 * A bracket that the part opens and doesn't close is closed, and the other way round.
 * @param  pieces - The pieces of the whole expression's text
 * @param  start - Where the parser says the part starts
 * @param  end - Where the parser says it ends
 * @return Where it starts and ends
 */
function withBrackets(pieces: TextPiece[], start: number, end: number): [number, number] {
  const OPEN = new Set<string>(['(', '[', '{']);
  const CLOSE = new Set<string>([')', ']', '}']);

  let first = pieces.findIndex(piece => piece.start >= start);
  let last = pieces.findLastIndex(piece => piece.start < end);
  if (first === -1 || last < first) return [start, end];

  let unopened = 0;
  let unclosed = 0;
  for (let i = first; i <= last; i++) {
    const piece = pieces[i];
    if (piece.kind !== 'punctuation') continue;
    if (OPEN.has(piece.text)) {
      unclosed++;
    } else if (CLOSE.has(piece.text)) {
      if (unclosed) unclosed--; else unopened++;
    }
  }

  for (; unclosed; unclosed--) {
    const i = pieceAfter(pieces, last);
    if (!CLOSE.has(pieces[i]?.text)) break;
    last = i;
  }
  for (; unopened; unopened--) {
    const i = pieceBefore(pieces, first);
    if (!OPEN.has(pieces[i]?.text)) break;
    first = i;
  }
  return [pieces[first].start, pieces[last].start + pieces[last].text.length];
}


/**
 * Returns the tags of a lookup table for a value, as `lookup()` finds them: by the value's text
 * (see `RapidLookupTable.keyOf`).
 * @param  table - The table's rows (a `Map`, or a map written in the expression)
 * @param  value - The value
 * @return The tags, or `undefined` if the table doesn't have the value
 */
function tableTags(table: unknown, value: unknown): unknown {
  const key = RapidLookupTable.keyOf(value);
  if (key === undefined) return undefined;
  if (table instanceof Map) return table.get(key);
  if (table && typeof table === 'object' && Object.hasOwn(table, key)) return (table as Record<string, unknown>)[key];
  return undefined;
}


/**
 * Returns the text of a string token, without its quotes.
 * @param  text - The token's text, in quotes
 * @return The text, or `undefined` if it isn't a whole string
 */
function stringText(text: string): string | undefined {
  if (/^"(?:\\.|[^"\\])*"$/.test(text)) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return undefined;
    }
  }
  return /^'[^'\\]*'$/.test(text) ? text.slice(1, -1) : undefined;
}


/**
 * Returns the table that an expression names by itself in quotes, by mistake:
 * `lookup("road_types", …)`, where it should be `lookup(tables.road_types, …)`.
 * @param  text - The expression's text
 * @return The table's ID, or `undefined` if it names none that way
 */
function quotedTable(text: string): TableID | undefined {
  const tokens = Expression.tokens(text).filter(token => !isBlank(token));
  for (let i = 0; i < tokens.length - 2; i++) {
    if (tokens[i].kind === 'function' && tokens[i].text === 'lookup' && tokens[i + 1].text === '(') {
      const named = (tokens[i + 2].kind === 'string') ? stringText(tokens[i + 2].text) : undefined;
      if (named !== undefined) return named;
    }
  }
  return undefined;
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
      const tableID = keyOf(table, TABLES);
      if (tableID !== undefined) tables.push(tableID);
      visit(otherwise);
    }
  };

  visit(ast);
  return { maps: maps, tables: tables };
}


/**
 * Returns the key of a map that a node names by a constant name: `road_types` in `tables.road_types`
 * and `tables["road_types"]`.
 * @param  node - The node
 * @param  map - The map's name
 * @return The key, or `undefined` if the node isn't one of those
 */
function keyOf(node: ASTNode | undefined, map: string): string | undefined {
  if (node?.op !== '.' && node?.op !== '[]') return undefined;
  const [obj, key] = node.args as [ASTNode | undefined, unknown];
  if (obj?.op !== 'id' || obj.args !== map) return undefined;
  if (node.op === '.' && typeof key === 'string') return key;
  if (node.op === '[]' && (key as ASTNode)?.op === 'value' && typeof (key as ASTNode).args === 'string') return (key as ASTNode).args as string;
  return undefined;
}


/**
 * Returns the keys of a map that an expression names by a constant name, wherever it names them.
 * @param  ast - The parsed expression
 * @param  map - The map's name: `tables` or `vars`
 * @return The keys (the IDs of the tables, or the variables), sorted
 */
function namedKeys(ast: ASTNode, map: string): string[] {
  const found = new Set<string>();
  eachNode(ast, node => {
    const key = keyOf(node, map);
    if (key !== undefined) found.add(key);
  });
  return [...found].sort();
}


/**
 * Returns the lookups in a table that an expression names by a constant name, and the expression
 * that gives the value it looks up in each.
 * @param  ast - The parsed expression
 * @return The uses of tables, in the order they're found
 */
function namedLookups(ast: ASTNode): ExpressionLookup[] {
  const found: ExpressionLookup[] = [];
  eachNode(ast, node => {
    if (node.op !== 'call' || node.args[0] !== 'lookup') return;
    const [table, value] = node.args[1];
    const tableID = keyOf(table, TABLES);
    if (tableID !== undefined && value) {
      found.push({ table: tableID, value: serialize(value) });
    }
  });
  return found;
}


/**
 * Makes each `has()` of an expression mean that there's a value: it's there, and isn't `null` or empty
 * text. In CEL, `has(source.WIDTH)` is true when the map has the key, whatever its value; but an
 * expression gets `null` for every key it reads that a feature doesn't have (see `evaluate`), so `has()`
 * would always be true. CEL's also takes only a path, and not `has(tags["addr:street"])`.
 * (cel-js doesn't let `has()` be registered again, so its macro is changed in place.)
 * @param  ast - The parsed expression
 * @return `true` if each is given a field or a key (`source.WIDTH`, `tags["addr:street"]`), not something else
 */
function hasMeansValue(ast: ASTNode): boolean {
  // (the parts of cel-js that its `has()` uses: see `createHasExpander` in its lib/macros.js)
  interface Macro {
    args: ASTNode[];
    typeCheck: (checker: { check: (node: ASTNode, ctx: unknown) => unknown, getType: (name: string) => unknown }, macro: Macro, ctx: unknown) => unknown;
    evaluate: (evaluator: { run: (node: ASTNode, ctx: unknown) => unknown }, macro: Macro, ctx: unknown) => unknown;
  }

  let isValid = true;
  eachNode(ast, node => {
    if (node.op !== 'call' || (node.args as unknown[])[0] !== 'has') return;
    const macro = (node as unknown as { meta?: { macro?: Macro } }).meta?.macro;
    if (!macro) return;

    let root = macro.args[0];
    while (root.op === '.' || root.op === '[]') {
      root = (root.args as ASTNode[])[0];
    }
    if (root.op !== 'id' || root === macro.args[0]) {
      isValid = false;
    }

    macro.typeCheck = (checker, m, ctx) => {
      checker.check(m.args[0], ctx);
      return checker.getType('bool');
    };
    macro.evaluate = (evaluator, m, ctx) => {
      try {
        const value = evaluator.run(m.args[0], ctx);
        return value !== null && value !== undefined && value !== '';
      } catch {
        return false;   // something on the way to it isn't there (`source.names.primary`)
      }
    };
  });
  return isValid;
}


/**
 * Calls a function for each node of a parsed expression, its own first.
 * @param  ast - The parsed expression
 * @param  fn - The function
 */
function eachNode(ast: ASTNode, fn: (node: ASTNode) => void): void {
  const isNode = (val: unknown): val is ASTNode => !!val && typeof val === 'object' && 'op' in val;
  const visit = (val: unknown): void => {
    if (Array.isArray(val)) {
      for (const item of val) visit(item);   // (a call's arguments, a map's entries: [key, value])
      return;
    }
    if (!isNode(val)) return;
    fn(val);
    if (val.op !== 'value' && val.op !== 'id') visit(val.args);
  };
  visit(ast);
}


/**
 * Returns the names that an expression uses by themselves, other than those that its
 * comprehensions and `cel.bind()` make (and the `cel` of `cel.bind()`).
 * @param  ast - The parsed expression
 * @return Each use of a name, as its node, in the order they're found
 */
function freeNames(ast: ASTNode): ASTNode[] {
  const bound = new Set<string>();
  const skip = new Set<ASTNode>();
  const ids: ASTNode[] = [];

  eachNode(ast, node => {
    if (node.op === 'id') {
      ids.push(node);
    } else if (node.op === 'rcall') {
      const [name, receiver, args] = node.args as [string, ASTNode, ASTNode[]];
      const isBind = (name === 'bind' && receiver?.op === 'id' && receiver.args === 'cel');
      if (isBind) skip.add(receiver);
      if ((isBind || COMPREHENSIONS.has(name)) && args?.[0]?.op === 'id') bound.add(args[0].args);
    }
  });
  return ids.filter(node => !skip.has(node) && !bound.has(node.args as string));
}


/**
 * Returns what an expression reads: the keys of each of its maps that it names by a constant
 * (`source.SURFACE`, `candidate["addr:street"]`), the maps it reads as a whole, and the other names it
 * uses by themselves (see `freeNames`).
 * @param  ast - The parsed expression
 * @param  maps - The maps that it can read
 * @return The keys of each map, sorted; the maps read as a whole; and the other names, sorted
 */
function namedFields(ast: ASTNode, maps: ExpressionMap[]): { keys: Record<ExpressionMap, string[]>, wholeMaps: Set<ExpressionMap>, names: string[] } {
  // The names that a path or brackets go into, and the key they name
  const keyed = new Map<ASTNode, string>();
  eachNode(ast, node => {
    if (node.op !== '.' && node.op !== '[]') return;
    const [obj, key] = node.args as [ASTNode | undefined, unknown];
    if (obj?.op !== 'id') return;
    if (node.op === '.' && typeof key === 'string') {
      keyed.set(obj, key);
    } else if (node.op === '[]' && (key as ASTNode)?.op === 'value' && typeof (key as ASTNode).args === 'string') {
      keyed.set(obj, (key as ASTNode).args as string);
    }
  });

  const keys: Record<ExpressionMap, Set<string>> = { source: new Set<string>(), tags: new Set<string>(), candidate: new Set<string>() };
  const wholeMaps = new Set<ExpressionMap>();
  const names = new Set<string>();
  for (const node of freeNames(ast)) {
    const name = node.args as string;
    const map = maps.find(m => m === name);
    if (!map) {
      names.add(name);
      continue;
    }
    const key = keyed.get(node);
    if (key !== undefined) {
      keys[map].add(key);
    } else {
      wholeMaps.add(map);
    }
  }

  return {
    keys: { source: [...keys.source].sort(), tags: [...keys.tags].sort(), candidate: [...keys.candidate].sort() },
    wholeMaps: wholeMaps,
    names: [...names].sort()
  };
}
