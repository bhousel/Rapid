import { AbstractSystem } from './AbstractSystem.ts';
import { Category, Field, Preset, Variable } from '../lib/index.ts';
import MiniSearch from 'minisearch';
import { utilArrayChunk, utilArrayUniq } from '../util/array.ts';
import { utilCDNPath, utilDependencyVersion } from '../util/dependencies.ts';
import { utilIterable } from '../util/iterable.ts';
import { utilRunIdleAsync, utilRunSlicesAsync } from '../util/slices.ts';
import { utilExtractValues, utilWildcardDelete } from '../util/string.ts';

import type { CategoryProps } from '../lib/Category.ts';
import type { HasLocationSet } from '@rapideditor/location-conflation';
import type { Context } from '../Context.ts';
import type { FieldProps } from '../lib/Field.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OneOrMore } from '../util/iterable.ts';
import type { OsmEntity, OsmNode, OsmTags, TagKeyValueLookup } from '../data/types.ts';
import type { PresetProps } from '../lib/Preset.ts';
import type { VariableProps, VariableValue } from '../lib/Variable.ts';
import type { Vec2 } from '../geo/types.ts';


const VERBOSE = true;        // warn about 'id-tagging-schema' features we don't support currently
const MAXRECENTS = 30;       // how many recents to store in localstorage
const MAXRECENTS_SHOW = 6;   // how many recents to show on the preset list

/**
 * A search index is built a slice at a time, in idle tasks, each slice as long as what's left of the
 * tick allows, within these many milliseconds. (Built in one go after the name-suggestion-index's
 * 41,333 presets were merged, it took 0.2 to 0.35 s, Dec 2026.)
 */
const SEARCH_SLICE_MIN_MS = 4;
const SEARCH_SLICE_MAX_MS = 12;
/** How many presets go in the search index between looks at the clock */
const SEARCH_CHECK_EVERY = 64;

/** How many presets `mergeAsync` makes between looks at the clock */
const MERGE_BATCH_PRESETS = 250;


/** Field types supported by Rapid's UI */
export type FieldType =
  | 'access' | 'address' | 'check' | 'combo' | 'cycleway' | 'defaultCheck' | 'email'
  | 'identifier' | 'lanes' | 'localized' | 'roadspeed' | 'roadheight' | 'manyCombo'
  | 'multiCombo' | 'networkCombo' | 'number' | 'onewayCheck' | 'radio' | 'restrictions'
  | 'semiCombo' | 'structureRadio' | 'tel' | 'text' | 'textarea' | 'typeCombo' | 'url'
  | 'wikidata' | 'wikipedia';


/** A search index that's being built a slice at a time */
interface SearchIndexBuild {
  /** The index (not searched until it's complete) */
  index: MiniSearch;
  /** The locale whose strings go in it */
  localeCode: LocaleCode;
  /** The presets and categories to put in it */
  items: Array<Preset | Category>;
  /** How many of them are in it so far */
  next: number;
}


/**
 * Input format for data to merge into the SchemaSystem.
 */
export interface SchemaInput {
  /** An asset identifier, e.g. 'id-tagging-schema' (required) */
  assetID: AssetID;
  /** A string version specifier, e.g. '6.13.0' */
  assetVersion?: string;
  /** Array of scoped schema input data, each must contain a scope identifier */
  scopes?: SchemaInputScope[];
  /** Custom GeoJSON features for locationSets */
  featureCollection?: GeoJSON.FeatureCollection;
}

/**
 * Input format for a single scope of schema data.
 */
export interface SchemaInputScope {
  /** Scope identifier that this input data applies to (required - defaults to 'osm') */
  scope: ScopeID;
  /** Object mapping VariableID to Variable value (or null to delete) */
  variables?: Record<VariableID, VariableValue | null>;
  /** Object mapping FieldID to Field props (or null to delete) */
  fields?: Record<FieldID, Partial<FieldProps> | null>;
  /** Object mapping PresetID to Preset props (or null to delete) */
  presets?: Record<PresetID, Partial<PresetProps> | null>;
  /** Object mapping CategoryID to Category props (or null to delete) */
  categories?: Record<CategoryID, Partial<CategoryProps> | null>;
  /** Object mapping FormulaID to a formula in CEL, where a long one can be an array of its lines (or null to delete) */
  formulas?: Record<FormulaID, string | string[] | null>;
  /** Object mapping geometry type to array of default PresetIDs/CategoryIDs */
  defaults?: Record<GeometryType, string[]>;
  /** Array of deprecation rule objects, each represented as `{ old: { … }, replace: { … } }` */
  deprecated?: DeprecationRule[];
  /** Object of keys considered discardable */
  discarded?: Record<string, true>;
}

/** The presets of an input that are made before it's merged, by their scope in the input (see `mergeAsync`) */
type MadePresets = Map<SchemaInputScope, Map<PresetID, Preset>>;

/**
 * Internal per-scope cache for loaded schema data.
 */
export interface SchemaScope {
  /** Map of VariableIDs to instantiated Variables */
  variables: Map<VariableID, Variable>;
  /** Map of FieldIDs to instantiated Fields */
  fields: Map<FieldID, Field>;
  /** Map of PresetIDs to instantiated Presets */
  presets: Map<PresetID, Preset>;
  /** Map of CategoryID to instantiated Categories */
  categories: Map<CategoryID, Category>;
  /** Map of FormulaIDs to the text of each formula (`FormulaSystem` parses them, see `FormulaSystem.get`) */
  formulas: Map<FormulaID, string>;

  /** Default Presets/Categories offered per geometry type when adding a new feature */
  defaults: Map<GeometryType, Set<PresetID | CategoryID>>;
  /** Fields with `universal: true` — shown for all features regardless of preset */
  universal: Map<FieldID, Field>;
  /** The presets that a feature of each geometry can match, by tag key and value (see `PresetMatchIndex`) */
  matchIndex: Map<GeometryType, PresetMatchIndex>;
  /** Where each preset comes among the scope's presets, to choose between two that score the same (see `matchTags`) */
  matchOrder: Map<Preset, number>;
  /** Full-text search indexes cached per locale */
  searchIndexes: Map<LocaleCode, MiniSearch>;
  /** Currently active full-text search index for the active locale (`null` until it's built) */
  currSearchIndex: MiniSearch | null;
  /** The search index being built for the active locale, a slice at a time (see `_prepareSearchIndex`) */
  searchBuild: SearchIndexBuild | null;

  /** Tag deprecation rules: `{ old: { key: value }, replace: { key: value } }` */
  deprecated: DeprecationRule[];
  /** Where to find the rules that can match a tag key (see `getDeprecatedTags`), or `null` until it's asked for */
  deprecatedIndex: DeprecationIndex | null;
  /** Keys considered discardable (stripped on upload) */
  discarded: Record<string, true>;

  /** Derived keeplist/discardlist for area detection (computed by `_schemaChanged`) */
  areaKeys: TagKeyValueLookup;
  /** Deprecated values grouped by key, for quick lookup (computed by `_schemaChanged`) */
  deprecatedValues: Record<string, string[]>;
}

/**
 * MiniSearch search result
 */
export interface SearchResult {
  id: string;
  match: Record<string, string[]>;
  queryTerms: string[];
  score: number;
  terms: string[];
  [key: string]: any;
}

/**
 * A deprecation rule describes an old tag pattern and its replacement.
 */
export interface DeprecationRule {
  /** The old tag pattern to match. Value of '*' matches any value. */
  old: Record<string, string>;
  /** Optional replacement tags */
  replace?: Record<string, string>;
}

/**
 * The presets that a feature can match, by tag key and then value (`*` for a preset that takes any value
 * of the key). A preset only matches a feature that has all of its tags, so each preset is filed under
 * one of them, the one that the fewest presets have: `brand:wikidata=Q38076`, not `amenity=fast_food`.
 * A feature then looks at a handful of presets, not at every brand of fast food.
 */
type PresetMatchIndex = Map<string, Map<string, Preset[]>>;

/**
 * The deprecation rules by tag. A rule only matches tags that have all of its `old` tags,
 * so each rule is filed under the first of them.
 */
interface DeprecationIndex {
  /** The rules that this was made from (a merge replaces them) */
  rules: DeprecationRule[];
  /** For each key, where its rules are in `rules` */
  byKey: Map<string, DeprecationKeyIndex>;
  /** Where the rules without an `old` key are in `rules`: they match any tags */
  always: number[];
}

/** The deprecation rules filed under one key (see `DeprecationIndex`), each list in the rules' order */
interface DeprecationKeyIndex {
  /** The rules for a value of the key */
  byValue: Map<string, number[]>;
  /** The rules for any value of the key (`*`) */
  anyValue: number[];
  /** All of the key's rules, for a tag with several values (`a;b`): any of them may be a rule's */
  all: number[];
}


/**
 * `SchemaSystem` maintains data and indexes of all the Categories, Presets, Fields,
 * Variables, and formulas that define how map features are identified and classified.
 * (This used to be called 'presets' or 'PresetSystem')
 *
 * This system is used to identify features in OpenStreetMap based on their tagging,
 * and to support user interface functions like searching for feature types and editing attributes.
 *
 * Key concepts:
 * - A `Field` represents a user interface component for displaying/editing a tag or tags.
 * - A `Preset` represents a set of tags that identify a feature type. A Preset can reference multiple Fields.
 * - A `Category` is a collection of Presets (e.g. "Major Roads", "Buildings", etc).
 * - A `Variable` is a named value that formulas can read,
 *   allowing shared data (e.g. lifecycle words, highway values) to be defined once.
 * - A formula is a yes or no question about a feature's tags, in CEL, used for tag classification
 *   (e.g. "is this surface paved?", "is this a major road?") and by the map filters (see `FilterSystem`).
 *   The text is kept here. `FormulaSystem` parses it and answers.
 *
 * **Scoped Architecture:**
 * Data is organized into scopes (e.g. 'osm', '*'). Each scope has its own Fields, Presets,
 * Categories, Variables, and formulas. The '*' common scope holds fallback presets that are
 * always available. Data is loaded via `merge()`, which accepts scoped input.
 *
 * **Default assets loaded at init time:**
 * 1. `id_tagging_schema` — Presets, Fields, Categories, Defaults, Deprecated, and Discarded
 *    from the [id-tagging-schema](https://github.com/openstreetmap/id-tagging-schema) project
 * 2. `rapid_config` — Variables, and formulas for tag classification and the map filters (from `data/rapid_config.json5`)
 * 3. `rapid_schema` — Rapid's customizations merged after (from `data/rapid_schema.json5`)
 *
 * Custom schema data can be merged in to supplement or override the defaults.
 *
 * For the schema definition, see: https://github.com/ideditor/schema-builder
 * For the default schema data, see: https://github.com/openstreetmap/id-tagging-schema
 *
 * Properties available:
 * - `geometryTypes`   - The supported geometry types ('point', 'vertex', 'line', 'area', 'relation')
 * - `fieldTypes`      - The supported field types (see also `ui/fields/index.js`)
 * - `defaultAssetIDs` - Default assetIDs that are loaded if no custom assets are requested
 * - `loadedAssetIDs`  - `Map<AssetID, string>` - assetIDs that have been loaded (maps to version string)
 *
 * Events available:
 * - `schemachange` - Fires on any change in the available schemas
 */
export class SchemaSystem extends AbstractSystem {

  /** The supported geometry types */
  public readonly geometryTypes: Set<GeometryType>;
  /** The supported field types */
  public readonly fieldTypes: Set<FieldType>;

  /** Set of presetIDs that the user can add (if `null`, all are normally addable) */
  public addablePresetIDs: Set<PresetID> | null;

  /** Default schema file assetIDs */
  protected _defaultAssetIDs: Set<AssetID>;
  /** Currently loaded schema file assetIDs, maps to the version string that was loaded, if known */
  protected _loadedAssetIDs: Map<AssetID, string>;
  /** Requested schema file assetIDs - optional, these can be different than the default files */
  protected _requestedAssetIDs: Set<AssetID> | null;

  /** Recently used PresetIDs, shown at the top of the preset list (null until first loaded) */
  protected _recentIDs: PresetID[] | null;

  /** Per-scope data */
  protected _scopes: Map<ScopeID, SchemaScope>;

  /** Locale code used when the current search index was built (null means not yet built) */
  protected _currLocaleCode: LocaleCode | null;

  /** Bumped on every schema change, so answers memoized from the schema know they're stale */
  protected _generation: number;
  /** Bumped when what counts as an area changes, see `areaGeneration` */
  protected _areaGeneration: number;
  /** What decided `areaGeneration` last: the area keys, formulas and variables, as JSON */
  protected _areaSignature: string;
  /** How many schema loads are in progress (what counts as an area isn't settled until they finish) */
  protected _loadingCount: number;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'schema';
    this.optionalDependencies = new Set<SystemID>(['assets', 'gfx', 'l10n', 'locations', 'scheduler', 'settings', 'urlhash']);

    this.geometryTypes = new Set<GeometryType>(['point', 'vertex', 'line', 'area', 'relation']);

    // The field types here must match the field types listed in `ui/fields/index.js`.
    // Other field types may be found in a tagging schema, but these are the ones Rapid currently supports.
    // Do not add a new field type without also adding a user interface component to support that field type.
    this.fieldTypes = new Set<FieldType>([
      'access', 'address', 'check', 'combo', 'cycleway', 'defaultCheck', 'email',
      'identifier', 'lanes', 'localized', 'roadspeed', 'roadheight', 'manyCombo',
      'multiCombo', 'networkCombo', 'number', 'onewayCheck', 'radio', 'restrictions',
      'semiCombo', 'structureRadio', 'tel', 'text', 'textarea', 'typeCombo', 'url',
      'wikidata', 'wikipedia'
    ]);

    // Set of presetIDs that the user can add (if `null`, all are normally addable)
    this.addablePresetIDs = null;

    this._scopes = new Map<ScopeID, SchemaScope>();

    // The default schema assets.
    // 'id_tagging_schema' is a "bundle" that combines multiple id_tagging_schema files.
    // 'rapid_schema' is Rapid's customizations to merge in after.
    this._defaultAssetIDs = new Set<AssetID>(['id_tagging_schema', 'rapid_config', 'rapid_schema']);
    this._loadedAssetIDs = new Map<AssetID, string>();
    this._requestedAssetIDs = null;
    this._recentIDs = null;
    this._currLocaleCode = null;
    this._generation = 0;
    this._areaGeneration = 0;
    this._areaSignature = '';
    this._loadingCount = 0;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._localeChanged = this._localeChanged.bind(this);
    this._schemaChanged = this._schemaChanged.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public override initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const assets = context.systems.assets;
    const l10n = context.systems.l10n;
    const locations = context.systems.locations;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    settings?.registerLocal('schema.presetRecents');

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          assets?.initAsync(),
          l10n?.initAsync(),
          locations?.initAsync(),
          settings?.initAsync(),
          urlhash?.initAsync(),
        ];
        return Promise.all(prerequisites.filter(Boolean) as Promise<void>[]);
      })
      .then(() => {
        // Setup Event Handlers..
        urlhash?.on('hashchange', this._hashChanged);
        l10n?.on('localechange', this._localeChanged);

        // If we received a subset of addable presetIDs specified in the url hash, save them.
        const presetIDs = urlhash?.initialHashParams.get('presets') || '';
        if (presetIDs) {
          const vals = utilExtractValues(presetIDs, /[,;|]/).filter(Boolean);  // allow '/' in PresetIDs
          this.addablePresetIDs = new Set<PresetID>(vals);
        }

        // If AssetSystem is available, tell it about default schema files and load them.
        // Without AssetSystem, we'll just have the fallback presets (point, line, area, relation).
        if (assets) {
          this._registerDefaultAssets();
          return this.loadSchemaAssetsAsync();
        } else {
          this.resetAll();  // Set up fallback presets
          return Promise.resolve();
        }
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public override startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return  Promise resolved when this component has completed resetting
   */
  public override resetAsync(): Promise<void> {
    // Note: We don't reset the SchemaSystem here.
    // This method is called when the user starts a new session.
    return Promise.resolve();
  }


  /**
   * Loads the preset/field schema definitions from the assets system.
   * @return Promise fulfilled when the schema assets have been loaded
   */
  public loadSchemaAssetsAsync(): Promise<void> {
    const context = this.context;
    const assets = context.systems.assets;
    const gfx = context.systems.gfx;

    // Clear out whatever was loaded before.
    // (While the assets load, what counts as an area isn't settled, see `areaGeneration`.)
    if (assets) {
      this._loadingCount++;
    }
    this.resetAll();

    // If AssetSystem is not available, we can't load schema files.
    // resetAll() has already set up the fallback presets (point, line, area, relation).
    if (!assets) {
      return Promise.resolve();
    }

    const unpause = gfx?.pause();  // block rendering

    // Load the schema files
    const which = this._requestedAssetIDs ?? this._defaultAssetIDs;
    const assetIDs = [...which];

    // Type guard, see https://stackoverflow.com/a/73913774/7620
    const isFulfilled = <T,>(p:PromiseSettledResult<T>): p is PromiseFulfilledResult<T> => p.status === 'fulfilled';
    const isRejected = <T,>(p:PromiseSettledResult<T>): p is PromiseRejectedResult => p.status === 'rejected';

    return Promise.allSettled(
      assetIDs.map(assetID => assets.loadAssetAsync(assetID))
    )
    .then(results => {
      // Determine a version for id-tagging-schema...
      // This is the version the CDN path is pinned to (see `_registerDefaultAssets`).
      // This version string is informational only.
      const idSchemaVersion = utilDependencyVersion('@openstreetmap/id-tagging-schema') ?? 'unknown';

      // Process the loaded data
      const fulfilledValues = results.filter(isFulfilled).map(p => p.value);
      for (const value of fulfilledValues as Record<string, any>[]) {
        let schemaInput: SchemaInput;

        if (value.assetID === 'id_tagging_schema') {
          // The bundle returns flat parts (fields, presets, categories, defaults, deprecated, discarded).
          // Wrap the schema parts into scoped format for merge().
          schemaInput = {
            assetID: value.assetID as AssetID,
            assetVersion: value.assetVersion ?? idSchemaVersion,
            scopes: [{
              scope: 'osm',
              fields: value.fields,
              presets: value.presets,
              categories: value.categories,
              defaults: value.defaults,
              deprecated: value.deprecated,
              discarded: value.discarded
            }],
          };
        } else {
          // Other assets (e.g. 'rapid_schema') are already in scoped format
          schemaInput = value as SchemaInput;
          if (schemaInput.assetID === 'rapid_schema') {
            schemaInput.assetVersion ||= context.version;
          }
        }
        this.merge(schemaInput);
      }

      const rejectedReasons = results.filter(isRejected).map(p => p.reason);
      for (const reason of rejectedReasons) {
        if (reason?.name === 'AbortError') continue;   // expected cancellation
        console.error(reason);   // eslint-disable-line no-console
      }
    })
    .finally(() => {
      // Shapes may have been built while the schema had no area keys, so check them all again.
      this._loadingCount--;
      if (!this._loadingCount) {
        this._updateAreaGeneration(true);
        this.emit('schemachange');
      }
      unpause?.();  // resume rendering
    });
  }


  /**
   * This puts the SchemaSystem internal data back to its initial state.
   * i.e. nothing loaded, only fallback presets.
   */
  public resetAll(): void {
    const context = this.context;

    this._loadedAssetIDs.clear();
    this._scopes.clear();
    this._currLocaleCode = null;


// HACK for demo
const settings = context.systems.settings;
this._recentIDs = [];
settings?.set('schema.presetRecents', this._recentIDs);

const gfx = context.systems.gfx as any;
gfx?.scene?.reset();  // throw it all away

    // Create the '*' common scope with geometry fallback presets.
    // Items in the common scope are always available.
    const common = this.getScope('*');

    const point = new Preset(context, {
      id: 'point', scopeID: '*', name: 'Point', tags: {}, geometry: ['point', 'vertex'], matchScore: 0.1
    });
    const line = new Preset(context, {
      id: 'line', scopeID: '*', name: 'Line', tags: {}, geometry: ['line'], matchScore: 0.1
    });
    const area = new Preset(context, {
      id: 'area', scopeID: '*', name: 'Area', tags: { area: 'yes' }, geometry: ['area'], matchScore: 0.1
    });
    const relation = new Preset(context, {
      id: 'relation', scopeID: '*', name: 'Relation', tags: {}, geometry: ['relation'], matchScore: 0.1
    });

    common.presets.set('point', point);
    common.presets.set('line', line);
    common.presets.set('area', area);
    common.presets.set('relation', relation);

    this._schemaChanged();  // this will reset the search index too
  }


  /**
   * Returns the default assetIDs. These are the schema assets that Rapid will load by default.
   * @return  Default assetIDs
   * @readonly
   */
  public get defaultAssetIDs(): Set<AssetID> {
    return this._defaultAssetIDs;
  }

  /**
   * A number that changes on every schema change (every `schemachange` event).
   * Answers memoized from the schema (preset matches, line or area) compare it to know they're stale.
   * @return  The schema generation
   * @readonly
   */
  public get generation(): number {
    return this._generation;
  }

  /**
   * Whether a load is in progress: the schema is emptied, and then its files are merged one by one.
   * @return  `true` while the schema isn't all there
   * @readonly
   */
  public get isLoading(): boolean {
    return this._loadingCount > 0;
  }

  /**
   * A number that changes when what counts as an area may have changed: the area keys, the area
   * formulas, or the variables they read. It changes only once the schema is settled, not while a
   * load is in progress (that would turn every area into a line and back), and once more after each
   * load, since shapes built during it had no area keys. `EditSystem` rebuilds the shapes of the
   * ways that flipped between line and area when it changes.
   * @return  The area generation
   * @readonly
   */
  public get areaGeneration(): number {
    return this._areaGeneration;
  }

  /**
   * Returns the loaded assetIDs, along with their version numbers if known.
   * @return  Loaded assetIDs
   * @readonly
   */
  public get loadedAssetIDs(): Map<AssetID, string> {
    return this._loadedAssetIDs;
  }

  /**
   * Allows user to request different schema asset files than what Rapid uses by default.
   *
   * If set before init time, these assets will be loaded at init time when init calls `loadSchemaAssetsAsync`.
   * You can also change this after init time, but then you'll need to call `loadSchemaAssetsAsync` again.
   *
   * The 'default' keyword is special - if found in the list, it will expand to all the default IDs.
   *
   * You can set `requestedAssetIDs` to an empty list ''.  In this case, subsequent calls to
   *   `loadSchemaAssetsAsync` will load nothing, you'll have only the fallback presets.
   * You can also pass `null` - in this case the `requestedAssetIDs` list is not used,
   *   and subsequent calls to `loadSchemaAssetsAsync` will use the `defaultAssetIDs` Set.
   * @param vals - A `string`, `Array<string>` or `Set<string>` of assetIDs to load (or `null` to disable)
   */
  public set requestedAssetIDs(vals: OneOrMore<AssetID> | null) {
    if (vals === null || vals === undefined) {
      this._requestedAssetIDs = null;
      return;
    }

    this._requestedAssetIDs = new Set<AssetID>();
    for (const assetID of utilIterable(vals)) {
      if (!assetID) continue;
      if (assetID === 'default') {
        for (const defaultID of this._defaultAssetIDs) {
          this._requestedAssetIDs.add(defaultID);
        }
      } else {
        this._requestedAssetIDs.add(assetID);
      }
    }
  }
  /** Returns the currently requested schema asset IDs, or null if using defaults.
   * @return  The requested asset IDs, or `null` when using defaults
   */
  public get requestedAssetIDs(): Set<AssetID> | null {
    return this._requestedAssetIDs;
  }


  /**
   * Accepts schema data in scoped format:
   * ```
   * {
   *   assetID: '',       // A string asset identifier, e.g. 'rapid_schema'
   *   assetVersion: '',  // A string version specifier, e.g. '1.0.0'  (defaults to 'unknown' if not present)
   *   scopes: [{
   *     scope: 'osm',        // A string identifier, which scope these declarations apply to.
   *     fields: { … },       // Object<FieldID, Partial<FieldProps>>
   *     presets: { … },      // Object<PresetID, Partial<PresetProps>>
   *     categories: { … },   // Object<CategoryID, Partial<CategoryProps>>
   *     defaults: { … },
   *     deprecated: { … },
   *     discarded: { … },
   *   }],
   *   featureCollection: { … }    // optional, for locationSets
   * }
   * ```
   *
   * When merging:
   *  - Items are processed in the order they appear.
   *  - You can't replace the fallback presets.
   *     `"point": { name: 'My Point', … },`            <-- silently ignored
   *  - New items will replace existing items that have the same `id`.
   *     `"barrier/fence": { name: 'My Fence', … },`    <-- `barrier/fence` preset replaced
   *  - If no new data supplied, this is treated as a delete.
   *     `"barrier/fence": null,`                       <-- `barrier/fence` preset deleted
   *  - Wildcard characters '*' and '?' are allowed when deleting.
   *     `"barrier/*": null,`                           <-- all `barrier/*` presets deleted
   *
   * @param  input - schema data to merge into the SchemaSystem
   * @throws  Will throw if given data does not contain a `assetID`, or if the `assetID` has already been merged
   */
  public merge(input: SchemaInput): void {
    this._mergeInput(input);
    this._schemaChanged();
  }


  /**
   * Merges schema data as `merge()` does, but makes the presets a slice at a time, in idle tasks.
   * It's for an input with very many presets, that nothing is waiting for. (`merge()` is one task of
   * 0.5 s on a Surface tablet for the name-suggestion-index's 41,730 presets, Jan 2027.)
   *
   * The presets aren't in the schema until they're all made. Then everything is merged in one last
   * task, so the indexes are rebuilt once, and there's one `schemachange` event.
   *
   * @param  input - schema data to merge into the SchemaSystem
   * @return Promise fulfilled when the data is merged, or rejected in the cases where `merge()` throws
   */
  public mergeAsync(input: SchemaInput): Promise<void> {
    const context = this.context;
    const locations = context.systems.locations;   // optional
    const scheduler = context.systems.scheduler;   // optional

    try {
      this._checkInput(input);
    } catch (err) {
      return Promise.reject(err);
    }

    const made: MadePresets = new Map<SchemaInputScope, Map<PresetID, Preset>>();
    const batches: [SchemaInputScope, [PresetID, Partial<PresetProps>][]][] = [];
    for (const inputScope of input.scopes ?? []) {
      made.set(inputScope, new Map<PresetID, Preset>());

      const entries = Object.entries(inputScope.presets ?? {})
        .filter((entry): entry is [PresetID, Partial<PresetProps>] => !!entry[1]);
      for (const batch of utilArrayChunk(entries, MERGE_BATCH_PRESETS)) {
        batches.push([inputScope, batch]);
      }
    }

    // The locationSets may use the custom features, so those go first.
    return utilRunIdleAsync(scheduler, () => this._mergeCustomFeatures(input))
      .then(() => utilRunSlicesAsync(scheduler, batches, ([inputScope, batch]) => {
        const checkLocationSets: HasLocationSet[] = [];
        for (const [presetID, props] of batch) {
          const preset = this._makePreset(input, inputScope, presetID, props);
          if (preset.props.locationSet) {
            checkLocationSets.push(preset.props);
          }
          made.get(inputScope)!.set(presetID, preset);
        }
        if (checkLocationSets.length) {
          locations?.mergeLocationSets(checkLocationSets);
        }
      }))
      .then(() => utilRunIdleAsync(scheduler, () => {
        this._mergeInput(input, made);
        this._schemaChanged();
      }));
  }


  /**
   * Checks that an input can be merged.
   * @param  input - schema data to merge
   * @throws  Will throw if given data does not contain a `assetID`, or if the `assetID` has already been merged
   */
  protected _checkInput(input: SchemaInput): void {
    const assetID = input.assetID;
    if (!assetID) {
      throw new Error('Schema missing assetID property');
    }
    if (this._loadedAssetIDs.has(assetID)) {
      throw new Error(`Schema "${assetID}" already merged`);
    }
  }


  /**
   * Merges an input's custom features into the LocationSystem, for its locationSets to use.
   * @param  input - schema data to merge
   */
  protected _mergeCustomFeatures(input: SchemaInput): void {
    const context = this.context;
    const locations = context.systems.locations;   // optional

    if (input.featureCollection && Array.isArray(input.featureCollection.features)) {
      locations?.mergeCustomGeoJSON(input.featureCollection);
    }
  }


  /**
   * Makes a Preset from the props in an input. It isn't added to the schema.
   * @param  input - schema data to merge
   * @param  inputScope - The scope of the input that has the preset
   * @param  presetID - The preset's ID
   * @param  props - The preset's props
   * @return The Preset
   */
  protected _makePreset(input: SchemaInput, inputScope: SchemaInputScope, presetID: PresetID, props: Partial<PresetProps>): Preset {
    const context = this.context;
    const assetID = input.assetID;
    const assetVersion = input.assetVersion ?? 'unknown';
    const scopeID = inputScope.scope ?? 'osm';

    // Rename icon identifiers to match the rapid spritesheet
    if (props.icon)  props.icon = props.icon.replace(/^iD-/, 'rapid-');

    // A few overrides to use better icons than the ones provided by the id-tagging-schema project
    if (presetID === 'address')                        props.icon = 'maki-circle-stroked';
    if (presetID === 'highway/turning_loop')           props.icon = 'maki-circle';
    if (props.icon === 'roentgen-needleleaved_tree')   props.icon = 'temaki-tree_needleleaved';
    if (props.icon === 'roentgen-tree')                props.icon = 'temaki-tree_broadleaved';
    // fix: FontAwesome v7 no longer has 'fas-vector-square'
    // see https://github.com/openstreetmap/id-tagging-schema/pull/1707 and previous
    if (props.icon === 'fas-vector-square')            props.icon = 'temaki-portrait_framed';

    const setProps = { ...props, id: presetID, assetID, assetVersion, scopeID } as Partial<PresetProps>;
    return new Preset(context, setProps);
  }


  /**
   * Merges an input into the schema, without rebuilding the indexes (call `_schemaChanged()` after).
   * @param  input - schema data to merge
   * @param  made - The input's presets and their locationSets, if they're ready (see `mergeAsync`)
   * @throws  Will throw if given data does not contain a `assetID`, or if the `assetID` has already been merged
   */
  protected _mergeInput(input: SchemaInput, made?: MadePresets): void {
    const context = this.context;
    const locations = context.systems.locations;

    const assetID = input.assetID;
    const assetVersion = input.assetVersion ?? 'unknown';

    this._checkInput(input);
    this._loadedAssetIDs.set(assetID, assetVersion);

    const inputScopes: SchemaInputScope[] = input.scopes ?? [];
    const checkLocationSets: HasLocationSet[] = [];

    // Process each scope
    for (const inputScope of inputScopes) {
      const scopeID = inputScope.scope ?? 'osm';

      // Get or create a data cache for this scopeID
      const scope = this.getScope(scopeID);

      // Merge Fields
      if (inputScope.fields) {
        for (const [fieldID, props] of Object.entries(inputScope.fields)) {
          const existing = scope.fields.get(fieldID);
          if (existing?.isBuiltin()) continue;  // don't override a builtin Field

          if (props) {   // add or replace
            if (!this.fieldTypes.has(props.type as FieldType)) {
              if (VERBOSE) console.warn(`"${props.type}" type not supported for ${fieldID}`);  // eslint-disable-line no-console
              continue;
            }
            const setProps = { ...props, id: fieldID, assetID, assetVersion, scopeID } as Partial<FieldProps>;
            const field = new Field(context, setProps);
            if (field.props.locationSet) {
              checkLocationSets.push(field.props);
            }
            scope.fields.set(fieldID, field);

          } else {   // remove
            utilWildcardDelete(scope.fields, fieldID);
          }
        }
      }

      // Merge Presets
      if (inputScope.presets) {
        for (const [presetID, props] of Object.entries(inputScope.presets)) {
          const existing = scope.presets.get(presetID);
          if (existing?.isBuiltin()) continue;  // don't override a builtin Preset

          if (props) {   // add or replace
            let preset = made?.get(inputScope)?.get(presetID);
            if (!preset) {
              preset = this._makePreset(input, inputScope, presetID, props);
              if (preset.props.locationSet) {
                checkLocationSets.push(preset.props);
              }
            }
            scope.presets.set(presetID, preset);

          } else {   // remove
            utilWildcardDelete(scope.presets, presetID);
          }
        }
      }

      // Merge Categories
      if (inputScope.categories) {
        for (const [categoryID, props] of Object.entries(inputScope.categories)) {
          const existing = scope.categories.get(categoryID);
          if (existing?.isBuiltin()) continue;  // don't override a builtin Category

          if (props) {   // add or replace
            // Rename icon identifiers to match the rapid spritesheet
            if (props.icon)  props.icon = props.icon.replace(/^iD-/, 'rapid-');

            const setProps = { ...props, id: categoryID, assetID, assetVersion, scopeID } as Partial<CategoryProps>;
            const category = new Category(context, setProps);
            if (category.props.locationSet) {
              checkLocationSets.push(category.props);
            }
            scope.categories.set(categoryID, category);

          } else {   // remove
            utilWildcardDelete(scope.categories, categoryID);
          }
        }
      }

      // Merge Defaults into per-scope map
      if (inputScope.defaults) {
        for (const [geometry, itemIDs] of Object.entries(inputScope.defaults)) {
          if (!this.geometryTypes.has(geometry as GeometryType)) continue;

          let defaultIDs = scope.defaults.get(geometry as GeometryType);
          if (!defaultIDs) {
            defaultIDs = new Set<PresetID | CategoryID>();
            scope.defaults.set(geometry as GeometryType, defaultIDs);
          }

          const newIDs = Array.isArray(itemIDs) ? itemIDs : [];
          for (const newID of newIDs) {
            if (!newID || this.geometryTypes.has(newID as GeometryType)) continue;  // skip if empty or fallback
            defaultIDs.add(newID);
          }
        }
      }

      // Merge Variables (before Formulas, because formulas may reference variables)
      if (inputScope.variables) {
        for (const [variableID, value] of Object.entries(inputScope.variables)) {
          if (value !== null && value !== undefined) {   // add or replace
            const varProps: Partial<VariableProps> = { id: variableID, assetID, scopeID, value };
            const variable = new Variable(context, varProps);
            scope.variables.set(variableID, variable);

          } else {   // remove
            utilWildcardDelete(scope.variables, variableID);
          }
        }
      }

      // Merge Formulas
      if (inputScope.formulas) {
        for (const [formulaID, text] of Object.entries(inputScope.formulas)) {
          if (text !== null && text !== undefined) {   // add or replace
            scope.formulas.set(formulaID, [text].flat().join('\n'));
          } else {   // remove
            utilWildcardDelete(scope.formulas, formulaID);
          }
        }
      }

      // TODO:  These just do simple overwrites right now
      // Merge deprecated
      if (inputScope.deprecated) {
        scope.deprecated = inputScope.deprecated;
      }
      // Merge discarded
      if (inputScope.discarded) {
        scope.discarded = inputScope.discarded;
      }
    }

    if (locations) {
      // Merge Custom Features
      if (!made) {
        this._mergeCustomFeatures(input);
      }

      // Resolve all locationSet features.
      if (checkLocationSets.length) {
        locations.mergeLocationSets(checkLocationSets);
      }
    }
  }


  /**
   * Get the scope data for a specific scope ID.
   * If the scope doesn't exist yet, it is created and cached automatically.
   * @param scopeID - ID of the scope to look up
   * @return The scope data
   */
  public getScope(scopeID: ScopeID): SchemaScope {
    let scope = this._scopes.get(scopeID);
    if (!scope) {
      // Doesn't exist yet - create.
      scope = {
        variables: new Map<VariableID, Variable>(),
        fields: new Map<FieldID, Field>(),
        presets: new Map<PresetID, Preset>(),
        categories: new Map<CategoryID, Category>(),
        formulas: new Map<FormulaID, string>(),
        defaults: new Map<GeometryType, Set<PresetID | CategoryID>>(),
        universal: new Map<FieldID, Field>(),

        matchIndex: new Map<GeometryType, PresetMatchIndex>(),
        matchOrder: new Map<Preset, number>(),
        searchIndexes: new Map<LocaleCode, MiniSearch>(),
        currSearchIndex: null,
        searchBuild: null,

        deprecated: [],
        deprecatedIndex: null,
        discarded: {},
        areaKeys: {},
        deprecatedValues: {}
      };

      // Initialize per-geometry caches
      for (const geometry of this.geometryTypes) {
        scope.defaults.set(geometry, new Set<PresetID | CategoryID>());
        scope.matchIndex.set(geometry, new Map<string, Map<string, Preset[]>>());
      }

      this._scopes.set(scopeID, scope);
    }
    return scope;
  }


  /**
   * Performs a full-text search across Presets and Categories for a given scope.
   * This is powered by the Minisearch library and returns a result like:
   *  {
   *    id: string;
   *    match: MatchInfo;
   *    queryTerms: string[];
   *    score: number;
   *    terms: string[];
   *    [key: string]: any;
   *  }
   * @see https://lucaong.github.io/minisearch/index.html
   *
   * @param   query - the value to search
   * @param   geometries - geometries to include in the results
   * @param   loc - `[lon,lat]` location to query, e.g. `[-74.4813, 40.7967]`
   * @param   scopeID - Scope to search in (defaults to 'osm')
   * @return  A Minisearch `SearchResult`, containing the score and information about the match
   * @throws  Will throw if the search index is not ready
   */
  public search(
    query: string = '',
    geometries: OneOrMore<GeometryType> = [],
    loc: Vec2 | null = null,
    scopeID: ScopeID = 'osm'
  ): SearchResult[] {

    const scope = this.getScope(scopeID);
    const searchIndex = this._finishSearchIndex(scope);

    if (!query) return [];   // no query

    const filterGeometries = new Set<GeometryType>(utilIterable(geometries));
    if (!filterGeometries.size) return [];  // no geometry types

    // Get diacritic marks into a consistent format, perfer them combined into fewer characters.
    // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/normalize
    query = query.normalize('NFKC');

    const context = this.context;
    const locations = context.systems.locations;
    const validHere = Array.isArray(loc) ? locations?.locationSetsAt(loc) : null;

    const _filter = (result: SearchResult): boolean => {
      const item = scope.presets.get(result.id) ?? scope.categories.get(result.id);
      if (!item) return false;
      if (!filterGeometries.isSubsetOf(item.geometries)) return false;

      if (validHere) {
        const locID = (item.props as any).locationSetID as string | undefined;
        if (locID && !validHere.has(locID)) return false;   // if !locID, item is valid everywhere
      }
      return true;
    };

    const _boostDocument = (documentID: any, term: string, stored?: Record<string, unknown>): number => {
      if (stored?.suggestion) return 0.5;            // rank suggestion presets lower than normal presets
      if (stored?.type === 'category') return 0.5;   // rank categories lower than presets
      return 1;
    };

    // Perform the search twice - once with exact matching and once with fuzzy matching.
    // We do this because:  we want exact matches to *always* beat fuzzy matches.
    // We don't want additional fuzzy matches to bump a result above an exact match.
    // For example:   query = "shop"
    //   "Shop" should be the top result.  "Shoe Shop" should never outrank it.
    //
    const exactResults = searchIndex.search(query, {
      boost: { primary: 20, alternate: 10 },
      boostDocument: _boostDocument,
      combineWith: 'AND',
      filter: _filter,
      fuzzy: false,   // no fuzzy (match strings with nearby edit distance)
      prefix: false   // no prefix (partial match beginning of a string)
    }) as SearchResult[];

    const fuzzyResults = searchIndex.search(query, {
      boost: { primary: 2, alternate: 1 },
      boostDocument: _boostDocument,
      combineWith: 'AND',
      filter: _filter,
      fuzzy: true,    // allow fuzzy (match strings with nearby edit distance)
      prefix: true,   // allow prefix (partial match beginning of a string)
      weights: {
        fuzzy: 0.2,
        prefix: 0.3
      }
    }) as SearchResult[];

    const results = new Map<string, SearchResult>();   // Map<docID, SearchResult>

    for (const hit of exactResults) {
      results.set(hit.id, hit);
    }
    for (const hit of fuzzyResults) {
      if (!results.has(hit.id)) {
        results.set(hit.id, hit);
      }
    }

    return [...results.values()];
  }


  /**
   * Find the best matching Preset for the given entity.
   * The geometry (point or vertex, line or area) comes from the graph; the match for each geometry
   * is memoized on the entity, so it answers for whichever graph asks.
   * @param   entity  - the Entity to test
   * @param   graph   - the Graph containing this Entity
   * @return  Preset that best matches
   */
  public match(entity: OsmEntity, graph: Graph): Preset | null {
    let geometry = entity.geometry(graph) as GeometryType;
    // Treat entities on addr:interpolation lines as points, not vertices - iD#3241
    if (geometry === 'vertex' && (entity as OsmNode).isOnAddressLine?.(graph)) {
      geometry = 'point';
    }

    const matches = entity.memoized<Map<GeometryType, Preset | null>>(null, 'presetMatch')
      ?? entity.memo(null, 'presetMatch', () => new Map<GeometryType, Preset | null>());
    let preset = matches.get(geometry);
    if (preset === undefined) {
      const entityExtent = graph.extent(entity);
      preset = this.matchTags(entity.tags, geometry, entityExtent?.center());
      matches.set(geometry, preset);
    }
    return preset;
  }


  /**
   * Find the best matching Preset for the given tags and geometry.
   * Uses the per-scope match index for fast lookup, and filters by location if provided.
   * @param   tags - OSM tags to match
   * @param   geometry - The geometry type of the feature
   * @param   loc - `[lon,lat]` location to query, e.g. `[-74.4813, 40.7967]`
   * @param   scopeID - Scope to match in (defaults to 'osm')
   * @return  Preset that best matches
   */
  public matchTags(tags: OsmTags, geometry: GeometryType, loc?: Vec2, scopeID: ScopeID = 'osm'): Preset | null {
    const context = this.context;
    const locations = context.systems.locations;

    const scope = this.getScope(scopeID);
    const keyIndex = scope.matchIndex.get(geometry);
    if (!keyIndex) return null;  // invalid geometry option?

    // If we care about location, gather the locationSets allowed at this location.
    // (Only when a candidate asks: few candidates are for a location.)
    let validHere: ReadonlyMap<LocationSetID, number> | null | undefined;

    let bestScore = -1;
    let bestMatch: Preset | null = null;

    for (const k in tags) {
      const valueIndex = keyIndex.get(k);
      if (!valueIndex) continue;

      // The presets with this tag, then the ones that take any value of the key
      const v = tags[k];
      for (let pass = 0; pass < 2; pass++) {
        const candidates = (pass === 0) ? valueIndex.get(v) : (v === '*') ? undefined : valueIndex.get('*');
        if (!candidates) continue;

        for (const candidate of candidates) {
          if (candidate === bestMatch) continue;
          const score = candidate.matchScore(tags);
          if (score === -1 || score < bestScore) continue;

          // Exclude candidate if it is scoped to a location not valid here
          const locID = candidate.props.locationSetID;
          if (locID) {
            if (validHere === undefined) {
              validHere = (Array.isArray(loc) ? locations?.locationSetsAt(loc) : null) ?? null;
            }
            if (validHere && !validHere.has(locID)) continue;
          }

          if (score > bestScore || this._matchesBefore(candidate, bestMatch!, tags, scope)) {
            bestScore = score;
            bestMatch = candidate;
          }
        }
      }
    }

    // If any part of an address is present, allow fallback to "Address" preset - iD#4353
    if (!bestMatch || bestMatch.isFallback()) {
      const address = keyIndex.get('addr:*')?.get('*')?.[0];
      if (address) {
        for (const k in tags) {
          if (/^addr:/.test(k)) {
            bestMatch = address;
            break;
          }
        }
      }
    }

    return bestMatch || this.getFallback(geometry, scopeID) || null;
  }


  /**
   * Chooses between two presets that match a feature with the same score: the one that comes first when
   * the feature's tags are gone through in order, looking for each at the presets with that tag, then
   * at the ones that take any value of its key, each in the presets' own order.
   * (It's the order that `matchTags` found them in when every preset was filed under each of its tags.)
   * @param   a - A preset that matches the tags
   * @param   b - Another one, with the same score
   * @param   tags - The feature's tags
   * @param   scope - The scope that the presets are in
   * @return  `true` if `a` comes before `b`
   */
  protected _matchesBefore(a: Preset, b: Preset, tags: OsmTags, scope: SchemaScope): boolean {
    for (const k in tags) {
      const aValue = Object.hasOwn(a.tags, k) ? a.tags[k] : undefined;
      const bValue = Object.hasOwn(b.tags, k) ? b.tags[k] : undefined;
      if (aValue === undefined && bValue === undefined) continue;   // neither has this tag
      if (aValue === undefined) return false;
      if (bValue === undefined) return true;

      const v = tags[k];
      if ((aValue === v) !== (bValue === v)) return aValue === v;   // one has the tag, the other takes any value
      break;
    }
    return (scope.matchOrder.get(a) ?? Infinity) < (scope.matchOrder.get(b) ?? Infinity);
  }


  /**
   * Tests whether the given entity is allowed to be rendered as a vertex.
   * @param   entity  - the Entity to test
   * @param   graph   - the Graph containing this Entity
   * @return  `true` if this entity can be a vertex, `false` if not
   */
  public allowsVertex(entity: OsmEntity, graph: Graph): boolean {
    if (entity.type !== 'node') return false;
    if (Object.keys(entity.tags).length === 0) return true;

    // address lines allow vertices to act as standalone points
    if ((entity as OsmNode).isOnAddressLine(graph)) return true;

    return entity.memo(null, 'vertexMatch', () => {
      const vertexMatch = this.matchTags(entity.tags, 'vertex');
      if (vertexMatch && !vertexMatch.isFallback()) return true;
      const pointMatch = this.matchTags(entity.tags, 'point');
      if (pointMatch && !pointMatch.isFallback()) return false;
      // allow vertices for unspecified points
      return true;
    });
  }


  /**
   * Because of the open nature of tagging, we will never have a complete
   * list of tags used in OSM, so we want it to have logic like "assume
   * that a closed way with an amenity tag is an area, unless the amenity
   * is one of these specific types". This function computes a structure
   * that allows testing of such conditions, based on the presets designated
   * as as supporting (or not supporting) the area geometry.
   *
   * The returned object L is a keeplist/discardlist of tags. A closed way
   * with a tag (k, v) is considered to be an area if `k in L && !(v in L[k])`
   * (see `Way#isArea()`). In other words, the keys of L form the keeplist,
   * and the subkeys form the discardlist.
   *
   * @param   scopeID - Scope to query (defaults to 'osm')
   * @returns  areaKeys Object
   */
  public areaKeys(scopeID: ScopeID = 'osm'): TagKeyValueLookup {
    const scope = this.getScope(scopeID);

    // The ignore list is for keys that imply lines. (We always add `area=yes` for exceptions)
    const ignore = new Set<string>(['barrier', 'highway', 'footway', 'railway', 'junction', 'type']);
    const areaKeys: TagKeyValueLookup = {};

    // ignore name-suggestion-index and deprecated presets
    const presets = [...scope.presets.values()]
      .filter(p => !p.props.suggestion && !p.props.replacement);

    // keeplist
    for (const p of presets) {
      const k = Object.keys(p.tags)[0];  // pick the first tag
      if (!k) continue;
      if (ignore.has(k)) continue;

      if (p.geometries.has('area')) {    // probably an area..
        areaKeys[k] = areaKeys[k] || {};
      }
    }

    // discardlist
    for (const p of presets) {
      if (!p.geometries.has('line')) continue;
      for (const [k, v] of Object.entries(p.addTags)) {
        // examine all addTags to get a better sense of what can be tagged on lines - iD#6800
        // probably an area... but sometimes a line.
        if (k in areaKeys && v !== '*') {
          areaKeys[k][v] = true;
        }
      }
    }

    return areaKeys;
  }


  /**
   * Returns any tag deprecations that match the given tags.
   * Checks whether the entity's tags match any known deprecated tag patterns.
   *
   * @param   tags - The tags to check for deprecations
   * @param   scopeID - Scope to query (defaults to 'osm')
   * @return  Array of deprecation rules that match the given tags
   */
  public getDeprecatedTags(tags: OsmTags, scopeID: ScopeID = 'osm'): DeprecationRule[] {
    const scope = this.getScope(scopeID);
    const results: DeprecationRule[] = [];

    // if there are no tags, none can be deprecated
    if (Object.keys(tags).length === 0) return results;

    // Only the rules about a key that the tags have can match: a few of the hundreds there are.
    let index = scope.deprecatedIndex;
    if (index?.rules !== scope.deprecated) {
      index = scope.deprecatedIndex = { rules: scope.deprecated, byKey: new Map<string, DeprecationKeyIndex>(), always: [] };
      for (let i = 0; i < index.rules.length; i++) {
        const old = index.rules[i].old;
        const firstKey = Object.keys(old)[0];
        if (firstKey === undefined) {
          index.always.push(i);
          continue;
        }
        let keyIndex = index.byKey.get(firstKey);
        if (!keyIndex) index.byKey.set(firstKey, keyIndex = { byValue: new Map<string, number[]>(), anyValue: [], all: [] });
        keyIndex.all.push(i);
        const value = old[firstKey];
        if (value === '*') {
          keyIndex.anyValue.push(i);
        } else {
          const found = keyIndex.byValue.get(value);
          if (found) {
            found.push(i);
          } else {
            keyIndex.byValue.set(value, [i]);
          }
        }
      }
    }

    let candidates: number[] | null = index.always.length ? [...index.always] : null;
    for (const key in tags) {
      const keyIndex = index.byKey.get(key);
      if (!keyIndex) continue;

      const value = tags[key];
      if (value.includes(';')) {
        (candidates ??= []).push(...keyIndex.all);
      } else {
        const found = keyIndex.byValue.get(value);
        if (found) (candidates ??= []).push(...found);
        if (keyIndex.anyValue.length) (candidates ??= []).push(...keyIndex.anyValue);
      }
    }
    if (!candidates) return results;
    candidates.sort((a, b) => a - b);   // in the rules' own order

    for (const i of candidates) {
      const d = index.rules[i];
      const oldKeys = Object.keys(d.old);
      if (d.replace) {
        const replace = d.replace;  // capture for callback
        const hasExistingValues = Object.keys(replace).some(replaceKey => {
          if (!tags[replaceKey] || d.old[replaceKey]) return false;
          const replaceValue = replace[replaceKey];
          if (replaceValue === '*') return false;
          if (replaceValue === tags[replaceKey]) return false;
          return true;
        });
        // don't flag deprecated tags if the upgrade path would overwrite existing data - iD#7843
        if (hasExistingValues) continue;
      }
      const matchesDeprecatedTags = oldKeys.every(oldKey => {
        if (!tags[oldKey]) return false;
        if (d.old[oldKey] === '*') return true;
        if (d.old[oldKey] === tags[oldKey]) return true;

        if (!tags[oldKey].includes(';')) return false;   // one value, and it isn't the rule's
        const vals = tags[oldKey].split(';').filter(Boolean);
        if (vals.length === 0) {
          return false;
        } else if (vals.length > 1) {
          return vals.includes(d.old[oldKey]);
        } else {
          if (tags[oldKey] === d.old[oldKey]) {
            if (d.replace && d.old[oldKey] === d.replace[oldKey]) {
              const replaceKeys = Object.keys(d.replace);
              return !replaceKeys.every(replaceKey => tags[replaceKey] === d.replace![replaceKey]);
            } else {
              return true;
            }
          }
        }
        return false;
      });

      if (matchesDeprecatedTags) {
        results.push(d);
      }
    }

    return results;
  }


  /**
   * Gets the fallback preset for the given geometry.
   * For most geometries we just return the Preset with that `id`, but for `vertex' we return 'point'.
   * @param   geometry - 'point', 'vertex', 'line', 'area', or 'relation'
   * @param   scopeID - Scope to query (defaults to 'osm')
   * @return  The fallback preset, or `undefined` if not found
   */
  public getFallback(geometry: GeometryType, scopeID: ScopeID = 'osm'): Preset | undefined {
    if (geometry === 'vertex') {
      geometry = 'point';
    }
    return this.getScope(scopeID).presets.get(geometry)
      ?? this.getScope('*').presets.get(geometry);
  }


  /**
   * Defaults are the Presets and Categories offered to the user when adding a new feature.
   * Each geometry type has its own set of defaults.
   * The fallback preset for the given geometry is appended to the list automatically.
   * @param   geometry
   * @param   includeRecents - `true` to start with recently used presets
   * @param   loc - WGS84 [lon,lat] where we are editing
   * @param   scopeID - Scope to query (defaults to 'osm')
   * @return  Array of Categories and Presets
   */
  public getDefaults(
    geometry: GeometryType,
    includeRecents: boolean = true,
    loc: Vec2 | null = null,
    scopeID: ScopeID = 'osm'
  ): Array<Category | Preset> {

    if (!geometry) return [];

    const context = this.context;
    const locations = context.systems.locations;
    const scope = this.getScope(scopeID);

    const results = new Map<string, Category | Preset>();   // Map<itemID, item>  (may be a Preset or a Category)

    if (includeRecents) {
      for (const preset of this.getRecents(scopeID)) {
        if (results.size < MAXRECENTS_SHOW && preset.geometries.has(geometry)) {
          results.set(preset.id, preset);
        }
      }
    }

    // If there is a set of addable presetIDs, use that instead of defaults
    if (this.addablePresetIDs instanceof Set) {
      for (const itemID of this.addablePresetIDs) {
        const item = scope.presets.get(itemID) ?? scope.categories.get(itemID);
        if (item?.geometries.has(geometry)) {
          results.set(itemID, item);
        }
      }
    } else {
      const itemIDs = scope.defaults.get(geometry);
      if (itemIDs) {
        for (const itemID of itemIDs) {
          const item = scope.presets.get(itemID) ?? scope.categories.get(itemID);
          if (item?.geometries.has(geometry)) {
            results.set(itemID, item);
          }
        }
      }
    }

    const fallback = this.getFallback(geometry, scopeID);
    if (fallback && !results.has(fallback.id)) {
      results.set(fallback.id, fallback);
    }

    let arr = [...results.values()];

    // If a location was provided, filter results to only those valid here.
    if (locations && Array.isArray(loc)) {
      const validHere = locations.locationSetsAt(loc);
      arr = arr.filter(item => {
        const locID = (item.props as any).locationSetID as string | undefined;
        return !locID || validHere.has(locID);   // if !locID, item is valid everywhere
      });
    }

    return arr;
  }


  /**
   * Returns the recently used presets.
   * If this._recentIDs is unset, try to load them from localStorage
   * @param   scopeID - Scope to query (defaults to 'osm')
   * @return  An Array of recent presets
   */
  public getRecents(scopeID: ScopeID = 'osm'): Preset[] {
    const context = this.context;
    const settings = context.systems.settings;
    const scope = this.getScope(scopeID);

    let itemIDs = this._recentIDs;
    if (!Array.isArray(itemIDs)) {  // first time, try to get them from settings
      itemIDs = settings?.get<string[]>('schema.presetRecents') ?? [];
    }

    const presets = (itemIDs ?? [])
      .map(item => {
        const id = (item as any)?.id || item;  // previously we stored preset, now we just store presetID
        return scope.presets.get(id);
      })
      .filter(Boolean) as Preset[];

    if (!this._recentIDs) {
      this._recentIDs = presets.map(item => item.id);
    }

    return presets;
  }


  /**
   * Prepends a preset to the recently used Presets array.
   * @param  preset - A preset to add
   */
  public setMostRecent(preset: Preset): void {
    if (!preset?.props?.searchable) return;

    const settings = this.context.systems.settings;

    if (!Array.isArray(this._recentIDs)) {
      this._recentIDs = [];
    }

    this._recentIDs.unshift(preset.id);   // prepend array
    this._recentIDs = utilArrayUniq(this._recentIDs).slice(0, MAXRECENTS);

    settings?.set('schema.presetRecents', this._recentIDs);
  }


  /**
   * Tell the AssetSystem where to find the default schema files.
   * This is called during initAsync before loading the assets.
   */
  protected _registerDefaultAssets(): void {
    const assets = this.context.systems.assets!;

    // Tell the AssetSystem what to load..
    const latestPath = utilCDNPath('@openstreetmap/id-tagging-schema', 'dist');
    const localPath = 'data/modules/id-tagging-schema';

    // Register id_schema as a bundle - multiple files fetched together
    assets.registerBundleAsset('id_tagging_schema', {
      categories: {
        latest: `${latestPath}/preset_categories.min.json`,
        local:  `${localPath}/preset_categories.min.json`
      },
      defaults: {
        latest: `${latestPath}/preset_defaults.min.json`,
        local:  `${localPath}/preset_defaults.min.json`
      },
      presets: {
        latest: `${latestPath}/presets.min.json`,
        local:  `${localPath}/presets.min.json`
      },
      fields: {
        latest: `${latestPath}/fields.min.json`,
        local:  `${localPath}/fields.min.json`
      },
      deprecated: {
        latest: `${latestPath}/deprecated.min.json`,
        local: `${localPath}/deprecated.min.json`
      },
      discarded: {
        latest: `${latestPath}/discarded.min.json`,
        local: `${localPath}/discarded.min.json`
      }
    });

    // 'rapid_config' = variables and formulas about OSM tags
    assets.registerAsset('rapid_config', {
      preferred: 'data/rapid_config.min.json5'
    });

    // 'rapid_schema' = customizations to merge in after the id-tagging-schema
    assets.registerAsset('rapid_schema', {
      preferred: 'data/rapid_schema.min.json5'
    });
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    // schema
    // AssetIDs to request, e.g. `schema=default,my_presets`
    const newSchema = currParams.get('schema');
    const oldSchema = prevParams.get('schema');
    if (newSchema !== oldSchema) {
      if (typeof newSchema === 'string') {
        this.requestedAssetIDs = utilExtractValues(newSchema).filter(Boolean);
      } else {
        this.requestedAssetIDs = null;
      }
      this.loadSchemaAssetsAsync();
    }
  }


  /**
   * Call this whenever the locale changes.
   * It will lock in the new locale and prepare a search index for that locale.
   * These are cached, so switching back to an already-seen locale should be fast.
   * @param  localeCode - optional new locale code (fallback to getting it from LocalizationSystem, or en-US)
   */
  protected _localeChanged(localeCode?: string): void {
    const l10n = this.context.systems.l10n;

    // Ensure that we have a current locale code.
    localeCode ||= l10n?.localeCode || 'en-US';
    this._currLocaleCode = localeCode;

    // Re-localize the Category, Preset, Field strings across all scopes.
    for (const scope of this._scopes.values()) {
      for (const field of scope.fields.values()) {
        field.setLocale(localeCode);
      }
      for (const preset of scope.presets.values()) {
        preset.setLocale(localeCode);
      }
      for (const category of scope.categories.values()) {
        category.setLocale(localeCode);
      }
    }

    this._prepareSearchIndex();
  }


  /**
   * Prepares a MiniSearch index for the current locale code, per scope.
   * These are cached, so switching back to an already-seen locale should be fast.
   * An index that isn't cached is built a slice at a time, in idle tasks (or now, without a scheduler),
   * and `search()` finishes it if it's asked for before then.
   */
  protected _prepareSearchIndex(): void {
    const context = this.context;
    const l10n = context.systems.l10n;
    const scheduler = context.systems.scheduler;   // optional

    // Ensure that we have a current locale code.
    this._currLocaleCode ||= l10n?.localeCode || 'en-US';
    const localeCode = this._currLocaleCode;

    // Prepare/switch search index for each scope
    for (const scope of this._scopes.values()) {
      scope.currSearchIndex = scope.searchIndexes.get(localeCode) ?? null;
      if (scope.currSearchIndex) {
        scope.searchBuild = null;
        continue;
      }
      if (scope.searchBuild?.localeCode === localeCode) continue;   // building it already

      this._prepareSearchIndexBuild(scope, localeCode);
      const build = scope.searchBuild!;

      if (!scheduler) {
        this._finishSearchIndex(scope);
        continue;
      }

      // Each slice adds what fits in what's left of the tick. A newer build (after a schema or
      // locale change) replaces this one, and then this one stops.
      const slice = (): void => {
        if (scope.searchBuild !== build) return;
        const ms = Math.min(SEARCH_SLICE_MAX_MS, Math.max(SEARCH_SLICE_MIN_MS, scheduler.timeRemaining()));
        const deadline = performance.now() + ms;
        while (build.next < build.items.length) {
          build.index.add(build.items[build.next++]);
          if (build.next % SEARCH_CHECK_EVERY === 0 && performance.now() >= deadline) break;
        }
        if (build.next >= build.items.length) {
          this._finishSearchIndex(scope);
        }
      };
      const go = (): Promise<void> => scheduler.schedule(slice, { priority: 'idle' })
        .then(() => (scope.searchBuild === build) ? go() : undefined);
      go().catch(() => {});   // (a reset cancels idle tasks; `search()` builds the index if it's needed)
    }
  }


  /**
   * Returns a scope's search index for the current locale, finishing it (or building it) now if it
   * isn't ready yet.
   * @param scope - The scope
   * @return The search index
   */
  protected _finishSearchIndex(scope: SchemaScope): MiniSearch {
    if (scope.currSearchIndex) return scope.currSearchIndex;

    const localeCode = this._currLocaleCode ||= this.context.systems.l10n?.localeCode || 'en-US';
    let build = scope.searchBuild;
    if (build?.localeCode !== localeCode) {   // (no build, or one for another locale)
      this._prepareSearchIndexBuild(scope, localeCode);
      build = scope.searchBuild!;
    }

    while (build.next < build.items.length) {
      build.index.add(build.items[build.next++]);
    }

    scope.searchBuild = null;
    scope.currSearchIndex = build.index;
    scope.searchIndexes.set(localeCode, build.index);
    return build.index;
  }


  /**
   * Starts a scope's search index for a locale, with nothing in it yet.
   * @param scope - The scope
   * @param localeCode - The locale whose strings go in it
   */
  protected _prepareSearchIndexBuild(scope: SchemaScope, localeCode: LocaleCode): void {
    const items: Array<Preset | Category> = [];
    for (const preset of scope.presets.values()) {
      if (preset.props.searchable) items.push(preset);
    }
    for (const category of scope.categories.values()) {
      if (category.props.searchable) items.push(category);
    }
    scope.searchBuild = { index: this._newSearchIndex(), localeCode: localeCode, items: items, next: 0 };
  }


  /**
   * Makes an empty MiniSearch full-text search index, for presets and categories.
   * @return The index
   */
  protected _newSearchIndex(): MiniSearch {
    return new MiniSearch({
      autoVacuum: false,
      idField: 'id',
      fields: ['primary', 'alternate'],
      storeFields: ['type', 'suggestion'],
      extractField: (item: any, fieldName: string) => item._currStrings[fieldName]
    });
  }


  /**
   * Called whenever the available schemas has changed.
   * This should happen after new schema data has been merged in.
   * Remove all cached data and cached fulltext search index.
   * (The new schema may have different presets with different strings)
   * This will trigger a redraw, and emit a 'schemachange' event.
   */
  protected _schemaChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;

    this._generation++;

    // Reset and rebuild per-scope derived data
    for (const scope of this._scopes.values()) {
      // Reset the Category, Preset, Field cached data
      for (const field of scope.fields.values()) {
        field.reset();
      }
      for (const preset of scope.presets.values()) {
        preset.reset();
      }
      for (const category of scope.categories.values()) {
        category.reset();
      }

      // Reset search indexes for this scope
      scope.searchIndexes.clear();
      scope.currSearchIndex = null;
      scope.searchBuild = null;

      // Gather "universal" fields
      scope.universal.clear();
      for (const field of scope.fields.values()) {
        if (field.props.universal) {
          scope.universal.set(field.id, field);
        }
      }

      this._rebuildMatchIndex(scope);
    }

    // Prepare search indexes
    this._prepareSearchIndex();

    // Compute and store derived tag lookup tables per scope
    for (const [scopeID, scope] of this._scopes) {
      scope.areaKeys = this.areaKeys(scopeID);

      // Precompute deprecated values by key for this scope
      const dvbk: Record<string, string[]> = {};
      for (const d of scope.deprecated) {
        const oldKeys = Object.keys(d.old);
        if (oldKeys.length === 1) {
          const oldKey = oldKeys[0];
          const oldValue = d.old[oldKey];
          if (oldValue !== '*') {
            if (!dvbk[oldKey]) {
              dvbk[oldKey] = [oldValue];
            } else {
              dvbk[oldKey].push(oldValue);
            }
          }
        }
      }
      scope.deprecatedValues = dvbk;
    }

    if (!this._loadingCount) {
      this._updateAreaGeneration(false);
    }

    gfx?.immediateRedraw();
    this.emit('schemachange');
  }


  /**
   * Files each of a scope's presets in its match index, under the tag of the preset that the fewest
   * presets have (see `PresetMatchIndex`).
   * @param  scope - The scope
   */
  protected _rebuildMatchIndex(scope: SchemaScope): void {
    scope.matchIndex.clear();
    scope.matchOrder.clear();
    for (const geometry of this.geometryTypes) {
      scope.matchIndex.set(geometry, new Map<string, Map<string, Preset[]>>());
    }

    // How many presets have each tag
    const counts = new Map<string, Map<string, number>>();
    for (const preset of scope.presets.values()) {
      if (preset.isFallback()) continue;   // skip these ones
      for (const k in preset.tags) {
        let valueCounts = counts.get(k);
        if (!valueCounts) counts.set(k, valueCounts = new Map<string, number>());
        const v = preset.tags[k];
        valueCounts.set(v, (valueCounts.get(v) ?? 0) + 1);
      }
    }

    for (const preset of scope.presets.values()) {
      if (preset.isFallback()) continue;   // skip these ones
      scope.matchOrder.set(preset, scope.matchOrder.size);

      // The rarest of its tags. Of two that are as rare, one with a value: every feature
      // with the key looks at the presets that take any value of it.
      let key: string | undefined;
      let value = '';
      let least = Infinity;
      for (const k in preset.tags) {
        const v = preset.tags[k];
        const count = counts.get(k)!.get(v)!;
        if (count < least || (count === least && value === '*' && v !== '*')) {
          key = k;
          value = v;
          least = count;
        }
      }
      if (key === undefined) continue;   // no tags to match by

      for (const geometry of preset.geometries) {
        const keyIndex = scope.matchIndex.get(geometry);
        if (!keyIndex) continue;
        let valueIndex = keyIndex.get(key);
        if (!valueIndex) keyIndex.set(key, valueIndex = new Map<string, Preset[]>());
        const indexed = valueIndex.get(value);
        if (indexed) {
          indexed.push(preset);
        } else {
          valueIndex.set(value, [preset]);
        }
      }
    }
  }


  /**
   * Bumps `areaGeneration` if what counts as an area changed since it was last bumped.
   * @param force - `true` to bump it anyway (after a load)
   */
  protected _updateAreaGeneration(force: boolean): void {
    const scope = this._scopes.get('osm');
    const signature = JSON.stringify([
      scope?.areaKeys ?? {},
      scope?.formulas.get('areakeys_force_true') ?? null,
      scope?.formulas.get('areakeys_force_false') ?? null,
      [...(scope?.variables.values() ?? [])].map(variable => variable.props)
    ]);

    if (force || signature !== this._areaSignature) {
      this._areaSignature = signature;
      this._areaGeneration++;
    }
  }

}
