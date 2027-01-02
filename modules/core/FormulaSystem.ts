import { AbstractSystem } from './AbstractSystem.ts';
import { Expression, NO_VARS, NO_TABLES } from '../lib/Expression.ts';
import { TagFormula } from '../lib/TagFormula.ts';
import { Variable } from '../lib/Variable.ts';

import type { ConfigSection } from './ConfigSystem.ts';
import type { Context } from '../Context.ts';
import type {
  ExpressionEnvironment, ExpressionFunction, ExpressionMap, ExpressionPlainValue, ExpressionWorkerData
} from '../lib/Expression.ts';
import type { OsmTags } from '../data/types.ts';
import type { VariableValue } from '../lib/Variable.ts';


/**
 * What a formula is for, which says what it can read:
 * - `clean`: a rule of a dataset's Clean step, for features to leave out
 * - `transform`: a rule of its Transform step, which gives tags
 * - `match`: a rule of its Match step, about a feature and a candidate
 * - `tags`: a yes or no question about a feature's tags: a formula that has a name, or a map filter
 */
export type FormulaKind = 'clean' | 'transform' | 'match' | 'tags';

/**
 * How a tag says that something is of the past or the future (see `FormulaSystem.lifecycleOf`):
 * - `key`: about the whole feature, or more about a tag that has it as a value (`disused=yes`, `construction=primary`)
 * - `value`: about what the key names (`railway=abandoned`)
 * - `prefix`: about what the rest of the key names (`disused:railway=rail`)
 */
export type LifecycleForm = 'key' | 'value' | 'prefix';

/** What the formulas of a kind can read, besides the variables */
interface FormulaReads {
  /** The maps of a feature's values */
  maps: ExpressionMap[];
  /** The plain values */
  plainValues: ExpressionPlainValue[];
  /** Whether they can read the lookup tables (which turn source fields into tags) */
  hasTables: boolean;
  /**
   * Whether they can call the functions that need the main thread (`pastFuture()`, `sameKind()`).
   * An exclude rule is also evaluated in a worker (see `workerData`), which doesn't have them.
   */
  hasFunctions: boolean;
}

/**
 * Returns how a tag says that something is of the past or the future, if it does.
 * @param words - The words for that (the variable `lifecycle_words`)
 * @param key - The tag's key
 * @param value - The tag's value
 * @return How it says so, or `null` if it doesn't
 */
function lifecycleForm(words: Set<string | number>, key: string, value: string): LifecycleForm | null {
  if (value === 'no') return null;        // e.g. `disused=no`
  if (words.has(key)) return 'key';       // e.g. `construction=yes`
  if (words.has(value)) return 'value';   // e.g. `highway=construction`
  const colonIndex = key.indexOf(':');
  if (colonIndex !== -1 && words.has(key.slice(0, colonIndex))) return 'prefix';   // e.g. `disused:railway=rail`
  return null;
}

/** What each kind of formula can read */
const READS: Record<FormulaKind, FormulaReads> = {
  clean:     { maps: ['source'],                      plainValues: [],           hasTables: true,  hasFunctions: false },
  transform: { maps: ['source'],                      plainValues: [],           hasTables: true,  hasFunctions: true },
  match:     { maps: ['source', 'tags', 'candidate'], plainValues: [],           hasTables: true,  hasFunctions: true },
  tags:      { maps: ['tags'],                        plainValues: ['geometry'], hasTables: false, hasFunctions: true }
};


/**
 * `FormulaSystem` owns what formulas can read: the environment of each kind of formula, with the
 * variables of the config files, the lookup tables, and the functions that Rapid adds.
 * It also parses the formulas in those files, and gives each by its name (`get`).
 * See `design/formula-system.md`.
 *
 * It's about what a formula can say. When a formula is evaluated, on what, and what the answer means
 * is up to the systems that use it (`FilterSystem`, `ConflationSystem`, a dataset's data mapping).
 *
 * It reads the config and the lookup tables when it's asked for an environment, and waits for no other
 * system at startup. (`RapidSystem` uses it, and also has the tables.)
 *
 * Properties available:
 * - `vars`       - What the variables hold, by their names
 * - `variables`  - Those variables, for a `var()` in a style
 *
 * Methods:
 * - `get(formulaID)`     - One of the formulas in the config files
 * - `environment(kind)`  - What a kind of formula can read
 *
 * Events available:
 * - `formulachange`  Fires when a variable or a formula in the config has changed. Who keeps what a formula
 *                    answered listens to this. Who only parses them doesn't have to: `environment()` is
 *                    always up to date.
 */
export class FormulaSystem extends AbstractSystem {

  /** The functions that need something from outside the formula, by their signatures in CEL (see `registerFunction`) */
  protected _functions: Map<string, ExpressionFunction>;
  /** The environments, by the kind of formula, once they're asked for */
  protected _environments: Map<FormulaKind, ExpressionEnvironment>;

  /** The config's formulas, parsed, once they're asked for (see `get`) */
  protected _formulas: Map<FormulaID, TagFormula>;

  /** What the variables hold, by their names (see `vars`) */
  protected _vars: Record<VariableID, VariableValue>;
  /** The variables that count, by their names (see `variables`) */
  protected _variables: Map<VariableID, Variable>;
  /** The text of the config's formulas, as it was last read */
  protected _texts: Map<FormulaID, string>;
  /** The config's `generation` that was last read */
  protected _configGeneration: number;
  /** What formulas and their answers depend on, as JSON, to tell when it changes */
  protected _signature: string;
  /** The `_signature` that listeners know about */
  protected _announced: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'formulas';
    this.optionalDependencies = new Set<SystemID>(['config', 'rapid']);

    this._functions = new Map<string, ExpressionFunction>();
    this._environments = new Map<FormulaKind, ExpressionEnvironment>();
    this._formulas = new Map<FormulaID, TagFormula>();
    this._vars = NO_VARS;
    this._variables = new Map<VariableID, Variable>();
    this._texts = new Map<FormulaID, string>();
    this._configGeneration = -1;
    this._signature = '';
    this._announced = '';

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._configChanged = this._configChanged.bind(this);

    this.registerFunction('pastFuture(map): bool', (tags: OsmTags) => this.isPastFuture(tags));
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const config = context.systems.config;   // optional

    return this._initPromise = super.initAsync()
      .then(() => {
        config?.on('configchange', this._configChanged);
      });
  }


  /**
   * What the variables hold, by their names: `path_highway_values` and the others, in `rapid_config.json5`.
   * A formula reads them as `vars.path_highway_values`. If two have the same name, one in the `osm` scope
   * counts over one in `*`, and then the later config file's over the earlier's.
   * It's the same object until one changes.
   * @return What each variable holds, which may not be changed
   * @readonly
   */
  public get vars(): Record<VariableID, VariableValue> {
    this._read();
    return this._vars;
  }


  /**
   * The variables that `vars` has the values of, for a `var()` in a style (see `StyleSystem`).
   * It's the same object until one changes.
   * @return The variables, by their names
   * @readonly
   */
  public get variables(): Map<VariableID, Variable> {
    this._read();
    return this._variables;
  }


  /**
   * Returns the environment to parse a kind of formula in. It's the same object until something changes
   * what a parsed formula means: a variable, or a function. So who keeps parsed formulas compares
   * it, and parses them again if it's another one. A lookup table that changes needs nothing
   * parsed again.
   * @param  kind - The kind of formula
   * @return The environment
   */
  public environment(kind: FormulaKind): ExpressionEnvironment {
    const context = this.context;

    this._read();

    let environment = this._environments.get(kind);
    if (!environment) {
      const reads = READS[kind];
      environment = Expression.environment({
        maps: reads.maps,
        plainValues: reads.plainValues,
        vars: this._vars,
        tables: reads.hasTables ? () => context.systems.rapid?.tableRows ?? NO_TABLES : undefined,
        functions: reads.hasFunctions ? Object.fromEntries(this._functions) : undefined
      });
      this._environments.set(kind, environment);
    }
    return environment;
  }


  /**
   * Returns one of the config's formulas (the `formulas` in `rapid_config.json5`), parsed. It's the same object until
   * the formula changes, or something that it reads.
   * ```ts
   * formulas.get('path_highway')?.matches(way.tags);
   * ```
   * @param  formulaID - The formula
   * @return The formula, or `undefined` if there isn't one
   */
  public get(formulaID: FormulaID): TagFormula | undefined {
    this._read();

    let formula = this._formulas.get(formulaID);
    if (!formula) {
      const text = this._texts.get(formulaID);
      if (text === undefined) return undefined;

      formula = new TagFormula(text, this.environment('tags'));
      this._formulas.set(formulaID, formula);
      if (formula.error) {
        console.error(`Couldn't read the formula ${formulaID}:  ${formula.error}`);  // eslint-disable-line no-console
      }
    }
    return formula;
  }


  /**
   * Adds a function that formulas can call, for a system that knows something they don't. Call this in
   * `initAsync()`: a formula that was parsed before doesn't have the function.
   * ```ts
   * formulas.registerFunction('sameKind(map, map): bool', (source, candidate) => …);
   * ```
   * @param signature - The function's signature, in CEL
   * @param fn - The function
   */
  public registerFunction(signature: string, fn: ExpressionFunction): void {
    if (this._functions.get(signature) === fn) return;

    this._functions.set(signature, fn);
    this._environments.clear();
    this._formulas.clear();
  }


  /**
   * Returns what a worker needs to make the environment of an exclude rule (`clean`), to send along
   * with a task: a worker can't reach this system (see `VectorTileService`).
   * @param  tableIDs - The lookup tables that the rules name
   * @return The variables and those tables, in plain JSON types
   */
  public workerData(tableIDs: TableID[]): ExpressionWorkerData {
    const context = this.context;
    const rapid = context.systems.rapid;   // optional

    const result: ExpressionWorkerData = { vars: this.vars, tables: {} };
    for (const tableID of tableIDs) {
      const table = rapid?.tables.get(tableID);
      if (table) result.tables[tableID] = table.toJSON().rows;
    }
    return result;
  }


  /**
   * Returns how a tag says that something is of the past or the future, if it does. The words for that are in
   * the variable `lifecycle_words`. A tag with the value `no` doesn't (`disused=no`).
   * @param  key - The tag's key
   * @param  value - The tag's value
   * @return How it says so, or `null` if it doesn't, or if there's no value
   */
  public lifecycleOf(key: string, value: string | undefined): LifecycleForm | null {
    const words = this.variables.get('lifecycle_words')?.asSet();
    if (!words || value === undefined) return null;
    return lifecycleForm(words, key, value);
  }


  /**
   * Removes the prefix from a tag's key that says that it's about the past or the future, if it has
   * one (`disused:railway` is `railway`).
   * @param  key - The tag's key
   * @return The key without it, or the key as it is
   */
  public removeLifecyclePrefix(key: string): string {
    const colonIndex = key.indexOf(':');
    if (colonIndex === -1) return key;

    const words = this.variables.get('lifecycle_words')?.asSet();
    return words?.has(key.slice(0, colonIndex)) ? key.slice(colonIndex + 1) : key;
  }


  /**
   * Whether tags say that a feature is a thing of the past or the future (`disused:railway=rail`,
   * `highway=construction`), and it's not in active use as a road, path, cycleway, etc.
   * It's what `pastFuture(tags)` gives in a formula.
   * @param  tags - The feature's OSM tags
   * @return `true` if they do
   */
  public isPastFuture(tags: OsmTags): boolean {
    if (this.get('connected_highway')?.matches(tags)) return false;

    const words = this._variables.get('lifecycle_words')?.asSet();
    if (!words?.size) return false;

    for (const [k, v] of Object.entries(tags)) {
      if (lifecycleForm(words, k, v)) return true;
    }
    return false;
  }


  /**
   * Reads what formulas need from the config, if it changed since the last time.
   */
  protected _read(): void {
    const context = this.context;
    const config = context.systems.config;   // optional

    // (This is asked each time a formula is, a million times as a busy place loads. So the usual answer
    // comes first, and nothing is made to give it.)
    if (!config || config.generation === this._configGeneration) return;
    this._configGeneration = config.generation;

    // Of two variables (or formulas) with the same name, the one in the `osm` scope counts
    const vars: Record<VariableID, VariableValue> = {};
    const texts = new Map<FormulaID, string>();
    for (const scopeID of ['*', 'osm']) {
      for (const [variableID, item] of config.items(scopeID, 'variables')) {
        vars[variableID] = item.props;
      }
      for (const [formulaID, item] of config.items(scopeID, 'formulas')) {
        texts.set(formulaID, [item.props].flat().join('\n'));
      }
    }

    if (JSON.stringify(vars) !== JSON.stringify(this._vars)) {
      this._vars = vars;
      this._variables = new Map<VariableID, Variable>(
        Object.entries(vars).map(([variableID, value]) => [variableID, new Variable(context, { id: variableID, value })])
      );
      this._environments.clear();
    }

    const signature = JSON.stringify([vars, [...texts]]);
    if (signature !== this._signature) {
      this._signature = signature;
      this._texts = texts;
      this._formulas.clear();
    }
  }


  /**
   * The config changed (`configchange`): emits `formulachange` if what formulas read of it did.
   * (It may have been read already, if someone asked for an environment first.)
   * @param sections - The sections of the config that changed
   */
  protected _configChanged(sections: Set<ConfigSection>): void {
    if (!sections.has('variables') && !sections.has('formulas')) return;

    this._read();
    if (this._signature !== this._announced) {
      this._announced = this._signature;
      this.emit('formulachange');
    }
  }
}
