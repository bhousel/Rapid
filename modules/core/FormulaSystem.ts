import { AbstractSystem } from './AbstractSystem.ts';
import { Expression, NO_LISTS, NO_TABLES } from '../lib/Expression.ts';

import type { Context } from '../Context.ts';
import type {
  ExpressionEnvironment, ExpressionFunction, ExpressionMap, ExpressionPlainValue, ExpressionWorkerData
} from '../lib/Expression.ts';
import type { OsmTags } from '../data/types.ts';


/**
 * What a formula is for, which says what it can read:
 * - `clean`: a rule of a dataset's Clean step, for features to leave out
 * - `transform`: a rule of its Transform step, which gives tags
 * - `match`: a rule of its Match step, about a feature and a candidate
 * - `filter`: a map filter
 */
export type FormulaKind = 'clean' | 'transform' | 'match' | 'filter';

/** What the formulas of a kind can read, besides the schema's lists */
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

/** What each kind of formula can read */
const READS: Record<FormulaKind, FormulaReads> = {
  clean:     { maps: ['source'],                      plainValues: [],           hasTables: true,  hasFunctions: false },
  transform: { maps: ['source'],                      plainValues: [],           hasTables: true,  hasFunctions: true },
  match:     { maps: ['source', 'tags', 'candidate'], plainValues: [],           hasTables: true,  hasFunctions: true },
  filter:    { maps: ['tags'],                        plainValues: ['geometry'], hasTables: false, hasFunctions: true }
};


/**
 * `FormulaSystem` owns what formulas can read: the environment of each kind of formula, with the
 * schema's lists of values, the lookup tables, and the functions that Rapid adds.
 * See `design/formula-system.md`.
 *
 * It's about what a formula can say. When a formula is evaluated, on what, and what the answer means
 * is up to the systems that use it (`FilterSystem`, `ConflationSystem`, a dataset's data mapping).
 *
 * It reads the schema and the lookup tables when it's asked for an environment, and waits for no other
 * system at startup. (`RapidSystem` uses it, and also has the tables.)
 *
 * Properties available:
 * - `lists`  - The schema's lists of values, by their names
 *
 * Events available:
 * - `formulachange`  Fires when the schema's lists, or the formulas that come with it, have changed, and
 *                    after the schema is loaded again. Not for every `schemachange`: most don't change
 *                    these (Name Suggestion Index's presets, for one). Who keeps what a formula
 *                    answered listens to this. Who only parses them doesn't have to: `environment()` is
 *                    always up to date.
 */
export class FormulaSystem extends AbstractSystem {

  /** The functions that need something from outside the formula, by their signatures in CEL (see `registerFunction`) */
  protected _functions: Map<string, ExpressionFunction>;
  /** The environments, by the kind of formula, once they're asked for */
  protected _environments: Map<FormulaKind, ExpressionEnvironment>;

  /** The schema's lists of values (see `lists`) */
  protected _lists: Record<string, string[]>;
  /** The schema's `generation` that was last looked at */
  protected _generation: number;
  /** What formulas and their answers depend on in the schema, as JSON, to tell when it changes */
  protected _signature: string;
  /** The `_signature` that listeners know about, or `null` if they have to hear of the next one anyway */
  protected _announced: string | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'formulas';
    this.optionalDependencies = new Set<SystemID>(['rapid', 'schema']);

    this._functions = new Map<string, ExpressionFunction>();
    this._environments = new Map<FormulaKind, ExpressionEnvironment>();
    this._lists = NO_LISTS;
    this._generation = -1;
    this._signature = '';
    this._announced = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._schemaChanged = this._schemaChanged.bind(this);

    this.registerFunction('pastFuture(map): bool', (tags: OsmTags) => this.isPastFuture(tags));
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const schema = context.systems.schema;   // optional

    return this._initPromise = super.initAsync()
      .then(() => {
        schema?.on('schemachange', this._schemaChanged);
      });
  }


  /**
   * The lists of values that the schema's variables hold (`path_highway_values` and the others, in
   * `osm_rulesets.json5`), by their names: a formula reads them as `lists.path_highway_values`. A
   * variable that isn't a list isn't one of them. It's the same object until a list changes.
   * @return The lists, which may not be changed
   * @readonly
   */
  public get lists(): Record<string, string[]> {
    this._readSchema();
    return this._lists;
  }


  /**
   * Returns the environment to parse a kind of formula in. It's the same object until something changes
   * what a parsed formula means: the lists, or a function. So who keeps parsed formulas compares
   * it, and parses them again if it's another one. A lookup table that changes needs nothing
   * parsed again.
   * @param  kind - The kind of formula
   * @return The environment
   */
  public environment(kind: FormulaKind): ExpressionEnvironment {
    const context = this.context;

    this._readSchema();

    let environment = this._environments.get(kind);
    if (!environment) {
      const reads = READS[kind];
      environment = Expression.environment({
        maps: reads.maps,
        plainValues: reads.plainValues,
        lists: this._lists,
        tables: reads.hasTables ? () => context.systems.rapid?.tableRows ?? NO_TABLES : undefined,
        functions: reads.hasFunctions ? Object.fromEntries(this._functions) : undefined
      });
      this._environments.set(kind, environment);
    }
    return environment;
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
  }


  /**
   * Returns what a worker needs to make the environment of an exclude rule (`clean`), to send along
   * with a task: a worker can't reach this system (see `VectorTileService`).
   * @param  tableIDs - The lookup tables that the rules name
   * @return The lists and those tables, in plain JSON types
   */
  public workerData(tableIDs: TableID[]): ExpressionWorkerData {
    const context = this.context;
    const rapid = context.systems.rapid;   // optional

    const result: ExpressionWorkerData = { lists: this.lists, tables: {} };
    for (const tableID of tableIDs) {
      const table = rapid?.tables.get(tableID);
      if (table) result.tables[tableID] = table.toJSON().rows;
    }
    return result;
  }


  /**
   * Whether tags say that a feature is a thing of the past or the future (`disused:railway=rail`,
   * `highway=construction`), and it's not in active use as a road, path, cycleway, etc.
   * It's what `pastFuture(tags)` gives in a formula.
   * @param  tags - The feature's OSM tags
   * @return `true` if they do
   */
  public isPastFuture(tags: OsmTags): boolean {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    const osmScope = schema?.getScope('osm');
    if (osmScope?.rulesets.get('connected_highway')?.match(tags)) return false;

    const lifecyclePrefixes = osmScope?.variables?.get('lifecycle_prefixes')?.asSet();
    if (!lifecyclePrefixes?.size) return false;

    for (const [k, v] of Object.entries(tags)) {
      // Check if bare key is a lifecycle prefix (e.g. construction=yes)
      if (lifecyclePrefixes.has(k)) return true;
      // Check if value is a lifecycle prefix (e.g. highway=construction)
      if (typeof v === 'string' && lifecyclePrefixes.has(v)) return true;

      const colonIndex = k.indexOf(':');
      if (colonIndex === -1) continue;
      // Check if key prefix is a lifecycle prefix (e.g. disused:railway=...)
      if (lifecyclePrefixes.has(k.slice(0, colonIndex))) return true;
    }

    return false;
  }


  /**
   * Reads what formulas need from the schema, if it changed since the last time. While the schema is
   * loading, what was read before stays: it's empty at first, and is then merged file by file, and a
   * formula that names a list that isn't there fails.
   */
  protected _readSchema(): void {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    if (!schema || schema.isLoading || schema.generation === this._generation) return;
    this._generation = schema.generation;

    const scope = schema.getScope('osm');
    const lists: Record<string, string[]> = {};
    for (const [variableID, variable] of scope.variables) {
      const value = variable.value;
      if (Array.isArray(value)) lists[variableID] = value.map(String);
    }

    // The formulas that come with the schema (the map filters'), and what `isPastFuture` reads
    const signature = JSON.stringify([lists, [...scope.filters], scope.rulesets.get('connected_highway')?.props ?? null]);
    if (signature === this._signature) return;
    this._signature = signature;

    if (JSON.stringify(lists) !== JSON.stringify(this._lists)) {
      this._lists = lists;
      this._environments.clear();
    }
  }


  /**
   * The schema changed (`SchemaSystem`'s `schemachange`): emits `formulachange` if what formulas read of
   * it did. (It may have been read already, if someone asked for an environment first.)
   * After a load it's always emitted: what was answered or read while the schema was empty may be wrong.
   */
  protected _schemaChanged(): void {
    const context = this.context;
    const schema = context.systems.schema!;

    if (schema.isLoading) {
      this._announced = null;
      return;
    }

    this._readSchema();
    if (this._signature !== this._announced) {
      this._announced = this._signature;
      this.emit('formulachange');
    }
  }
}
