import { AbstractSystem } from './AbstractSystem.ts';
import { Category, Field, Preset } from '../lib/index.ts';
import MiniSearch from 'minisearch';
import { utilArrayChunk, utilArrayUniq } from '../util/array.ts';
import { utilIterable } from '../util/iterable.ts';
import { utilRunIdleAsync, utilRunSlicesAsync } from '../util/slices.ts';
import { utilExtractValues } from '../util/string.ts';

import type { CategoryProps } from '../lib/Category.ts';
import type { ConfigItem, ConfigSection } from './ConfigSystem.ts';
import type { HasLocationSet } from '@rapideditor/location-conflation';
import type { Context } from '../Context.ts';
import type { FieldProps } from '../lib/Field.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OneOrMore } from '../util/iterable.ts';
import type { OsmEntity, OsmNode, OsmTags, TagKeyValueLookup } from '../data/types.ts';
import type { PresetProps } from '../lib/Preset.ts';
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

/**
 * While Rapid runs, more new items than this are made a slice at a time, in idle tasks. (The
 * name-suggestion-index's 41,730 presets in one go are a task of 0.5 s on a Surface tablet, Jan 2027.)
 */
const MAKE_AT_ONCE = 500;
/** How many items are made between looks at the clock */
const MAKE_BATCH_ITEMS = 250;

/** What has to be a list in an item, if it's there */
const LIST_PROPS = ['aliases', 'fields', 'members', 'moreFields', 'terms'];

/** The config's sections that the schema is made from */
const SCHEMA_SECTIONS: ConfigSection[] = ['fields', 'presets', 'categories', 'defaults', 'deprecated', 'discarded'];
/** What the schema's answers also depend on (a formula says which ways are areas, for one) */
const FORMULA_SECTIONS: ConfigSection[] = ['variables', 'formulas'];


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


/** An item of the config that a Field, Preset or Category is made from */
type SchemaItem =
  | { section: 'fields', scopeID: ScopeID, key: FieldID, item: ConfigItem<Partial<FieldProps>> }
  | { section: 'presets', scopeID: ScopeID, key: PresetID, item: ConfigItem<Partial<PresetProps>> }
  | { section: 'categories', scopeID: ScopeID, key: CategoryID, item: ConfigItem<Partial<CategoryProps>> };

/**
 * Internal per-scope cache for loaded schema data.
 */
export interface SchemaScope {
  /** Map of FieldIDs to instantiated Fields */
  fields: Map<FieldID, Field>;
  /** Map of PresetIDs to instantiated Presets */
  presets: Map<PresetID, Preset>;
  /** Map of CategoryID to instantiated Categories */
  categories: Map<CategoryID, Category>;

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
  /** The rules that this was made from (a change to the schema replaces them) */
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
 * `SchemaSystem` maintains data and indexes of all the Categories, Presets and Fields
 * that define how map features are identified and classified.
 * (This used to be called 'presets' or 'PresetSystem')
 *
 * This system is used to identify features in OpenStreetMap based on their tagging,
 * and to support user interface functions like searching for feature types and editing attributes.
 *
 * Key concepts:
 * - A `Field` represents a user interface component for displaying/editing a tag or tags.
 * - A `Preset` represents a set of tags that identify a feature type. A Preset can reference multiple Fields.
 * - A `Category` is a collection of Presets (e.g. "Major Roads", "Buildings", etc).
 *
 * **Scoped Architecture:**
 * Data is organized into scopes (e.g. 'osm', '*'). Each scope has its own Fields, Presets and
 * Categories. The '*' common scope holds fallback presets that are always available.
 *
 * All of it is made from the `fields`, `presets`, `categories`, `defaults`, `deprecated` and `discarded`
 * of the config files, which `ConfigSystem` loads and merges: the
 * [id-tagging-schema](https://github.com/openstreetmap/id-tagging-schema) project's, then Rapid's
 * customizations (`data/rapid_schema.json5`), then any others. To add to the schema, call `config.merge()`.
 * (The variables and formulas in those files are `FormulaSystem`'s.)
 *
 * For the schema definition, see: https://github.com/ideditor/schema-builder
 * For the default schema data, see: https://github.com/openstreetmap/id-tagging-schema
 *
 * Properties available:
 * - `geometryTypes` - The supported geometry types ('point', 'vertex', 'line', 'area', 'relation')
 * - `fieldTypes`    - The supported field types (see also `ui/fields/index.js`)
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

  /** The presets that are always there: point, line, area and relation */
  protected _fallbacks: Map<PresetID, Preset>;
  /** What was made from each item of the config, so that an item that didn't change isn't made again (`null`: it can't be used) */
  protected _made: WeakMap<ConfigItem, Field | Preset | Category | null>;
  /** The sections of the config that changed, and aren't in the schema yet */
  protected _changedSections: Set<ConfigSection>;
  /** The newest update from the config, while it's being made a slice at a time */
  protected _updating: Promise<void> | null;

  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'schema';
    this.optionalDependencies = new Set<SystemID>(['config', 'gfx', 'l10n', 'locations', 'scheduler', 'settings', 'urlhash']);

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

    this._recentIDs = null;
    this._currLocaleCode = null;
    this._generation = 0;
    this._areaGeneration = 0;
    this._areaSignature = '';

    this._fallbacks = new Map<PresetID, Preset>();
    this._made = new WeakMap<ConfigItem, Field | Preset | Category | null>();
    this._changedSections = new Set<ConfigSection>();
    this._updating = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._configChanged = this._configChanged.bind(this);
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
    const config = context.systems.config;
    const l10n = context.systems.l10n;
    const locations = context.systems.locations;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    settings?.registerLocal('schema.presetRecents');

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          config?.loadedAsync(),
          l10n?.initAsync(),
          locations?.initAsync(),
          settings?.initAsync(),
          urlhash?.initAsync(),
        ];
        return Promise.all(prerequisites.filter(Boolean) as Promise<void>[]);
      })
      .then(() => {
        // Setup Event Handlers..
        config?.on('configchange', this._configChanged);
        l10n?.on('localechange', this._localeChanged);

        // If we received a subset of addable presetIDs specified in the url hash, save them.
        const presetIDs = urlhash?.initialHashParams.get('presets') || '';
        if (presetIDs) {
          const vals = utilExtractValues(presetIDs, /[,;|]/).filter(Boolean);  // allow '/' in PresetIDs
          this.addablePresetIDs = new Set<PresetID>(vals);
        }

        // Without ConfigSystem, we'll just have the fallback presets (point, line, area, relation).
        this._resetAll();
        this._configChanged(new Set<ConfigSection>([...SCHEMA_SECTIONS, ...FORMULA_SECTIONS]));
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
   * This puts the SchemaSystem internal data back to its initial state.
   * i.e. nothing loaded, only fallback presets.
   */
  protected _resetAll(): void {
    const context = this.context;

    this._scopes.clear();
    this._currLocaleCode = null;


// HACK for demo
const settings = context.systems.settings;
this._recentIDs = [];
settings?.set('schema.presetRecents', this._recentIDs);

    // The '*' common scope has the geometry fallback presets.
    // Items in the common scope are always available.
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

    this._fallbacks.set('point', point);
    this._fallbacks.set('line', line);
    this._fallbacks.set('area', area);
    this._fallbacks.set('relation', relation);

    this.getScope('*').presets = new Map<PresetID, Preset>(this._fallbacks);
    this._rebuildIndexes();
    this._schemaChanged();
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
   * A number that changes when what counts as an area may have changed: the area keys, the area
   * formulas, or the variables they read. `EditSystem` rebuilds the shapes of the ways that flipped
   * between line and area when it changes.
   * @return  The area generation
   * @readonly
   */
  public get areaGeneration(): number {
    return this._areaGeneration;
  }


  /**
   * Waits until everything that's in the config now is in the schema. That's at once, unless there's so much
   * of it that it's being made a slice at a time.
   * @return  Promise resolved when the schema is up to date
   */
  public updatedAsync(): Promise<void> {
    const updating = this._updating;
    if (!updating) return Promise.resolve();
    return updating.then(() => this.updatedAsync());   // (a newer change may have taken its place)
  }


  /**
   * The config changed (`configchange`): makes what's new, and puts it in the schema. What's there stays in
   * use until all of it is made. Then it changes in one task, so the indexes are rebuilt once, and there's
   * one `schemachange` event.
   *
   * At startup, and for a small change, that happens now. A big change while Rapid runs is made a slice at a
   * time, in idle tasks: nothing is waiting for it.
   *
   * @param  sections - The sections of the config that changed
   */
  protected _configChanged(sections: Set<ConfigSection>): void {
    const context = this.context;
    const scheduler = context.systems.scheduler;   // optional

    for (const section of [...SCHEMA_SECTIONS, ...FORMULA_SECTIONS]) {
      if (sections.has(section)) this._changedSections.add(section);
    }
    if (!this._changedSections.size) return;

    const toMake = this._itemsToMake();
    if (!this._started || !scheduler || toMake.length <= MAKE_AT_ONCE) {
      this._updating = null;    // (an older update that's still being made is part of this one)
      this._makeItems(toMake);
      this._applyConfig();
      return;
    }

    // A newer change takes the place of this one. What this one has made by then is kept.
    const isNewest = (): boolean => this._updating === updating;
    const batches = utilArrayChunk(toMake, MAKE_BATCH_ITEMS);
    const updating = utilRunSlicesAsync(scheduler, batches, batch => { if (isNewest()) this._makeItems(batch); })
      .then(() => utilRunIdleAsync(scheduler, () => {
        if (!isNewest()) return;
        this._updating = null;
        this._applyConfig();
      }));
    this._updating = updating;
  }


  /**
   * Finds the items of the config that changed, and that nothing has been made from yet.
   * @return  The items
   */
  protected _itemsToMake(): SchemaItem[] {
    const context = this.context;
    const config = context.systems.config;   // optional

    const toMake: SchemaItem[] = [];
    for (const scopeID of config?.scopeIDs ?? []) {
      for (const section of ['fields', 'presets', 'categories'] as const) {
        if (!this._changedSections.has(section)) continue;
        for (const [key, item] of config!.items(scopeID, section)) {
          if (!this._made.has(item)) toMake.push({ section, scopeID, key, item } as SchemaItem);
        }
      }
    }
    return toMake;
  }


  /**
   * Makes the Fields, Presets and Categories for some items of the config. They aren't added to the schema.
   * An item that can't be used is skipped, with a warning.
   * @param  items - The items
   */
  protected _makeItems(items: SchemaItem[]): void {
    const context = this.context;
    const locations = context.systems.locations;   // optional

    const checkLocationSets: HasLocationSet[] = [];
    for (const schemaItem of items) {
      let made: Field | Preset | Category | null = null;
      try {
        made = this._makeItem(schemaItem);
      } catch (err) {
        console.warn(`SchemaSystem: skipping ${schemaItem.section} "${schemaItem.key}":`, err);  // eslint-disable-line no-console
      }
      this._made.set(schemaItem.item, made);
      if (made?.props.locationSet) {
        checkLocationSets.push(made.props as HasLocationSet);
      }
    }

    // Resolve all locationSet features.
    if (checkLocationSets.length) {
      locations?.mergeLocationSets(checkLocationSets);
    }
  }


  /**
   * Makes the Field, Preset or Category for an item of the config.
   * @param  schemaItem - The item
   * @return What was made, or `null` for a type of field that isn't supported
   * @throws Error if the item isn't in the right format
   */
  protected _makeItem(schemaItem: SchemaItem): Field | Preset | Category | null {
    const context = this.context;
    const { section, scopeID, key, item } = schemaItem;
    const source = { id: key, assetID: item.assetID, assetVersion: item.assetVersion, scopeID };

    // Anyone can write a config file. These would only fail later, when the whole schema is in use.
    const given = item.props as Record<string, unknown>;
    for (const prop of LIST_PROPS) {
      if (given[prop] && !Array.isArray(given[prop])) throw new Error(`"${prop}" should be a list`);
    }
    if (given.name && typeof given.name !== 'string') throw new Error('"name" should be text');
    if (given.tags && typeof given.tags !== 'object') throw new Error('"tags" should be an object');

    if (section === 'fields') {
      const type = item.props.type;
      if (!this.fieldTypes.has(type as FieldType)) {
        if (VERBOSE) console.warn(`"${type}" type not supported for ${key}`);  // eslint-disable-line no-console
        return null;
      }
      return new Field(context, { ...item.props, ...source });
    }

    const setProps: Partial<CategoryProps | PresetProps> = { ...item.props, ...source };

    // Rename icon identifiers to match the rapid spritesheet
    if (setProps.icon)  setProps.icon = setProps.icon.replace(/^iD-/, 'rapid-');

    if (section === 'categories') {
      return new Category(context, setProps as Partial<CategoryProps>);
    }

    // A few overrides to use better icons than the ones provided by the id-tagging-schema project
    if (key === 'address')                                setProps.icon = 'maki-circle-stroked';
    if (key === 'highway/turning_loop')                   setProps.icon = 'maki-circle';
    if (setProps.icon === 'roentgen-needleleaved_tree')   setProps.icon = 'temaki-tree_needleleaved';
    if (setProps.icon === 'roentgen-tree')                setProps.icon = 'temaki-tree_broadleaved';
    // fix: FontAwesome v7 no longer has 'fas-vector-square'
    // see https://github.com/openstreetmap/id-tagging-schema/pull/1707 and previous
    if (setProps.icon === 'fas-vector-square')            setProps.icon = 'temaki-portrait_framed';

    return new Preset(context, setProps as Partial<PresetProps>);
  }


  /**
   * Puts what changed in the config into the schema. What's made from its items has to be there already.
   */
  protected _applyConfig(): void {
    const context = this.context;
    const config = context.systems.config;   // optional

    const changed = this._changedSections;
    this._changedSections = new Set<ConfigSection>();

    for (const scopeID of new Set<ScopeID>([...this._scopes.keys(), ...(config?.scopeIDs ?? [])])) {
      const scope = this.getScope(scopeID);

      // Gathers what was made from the items of a section, in the config's order
      const gather = <T>(section: 'fields' | 'presets' | 'categories', into: Map<string, T>): Map<string, T> => {
        for (const [key, item] of config?.items(scopeID, section) ?? []) {
          const made = this._made.get(item) as T | null | undefined;
          if (made && !into.has(key)) into.set(key, made);   // (you can't replace the fallback presets)
        }
        return into;
      };

      if (changed.has('fields')) {
        scope.fields = gather('fields', new Map<FieldID, Field>());
      }
      if (changed.has('presets')) {
        scope.presets = gather('presets', new Map<PresetID, Preset>(scopeID === '*' ? this._fallbacks : []));
      }
      if (changed.has('categories')) {
        scope.categories = gather('categories', new Map<CategoryID, Category>());
      }
      if (changed.has('defaults')) {
        for (const geometry of this.geometryTypes) {
          const itemIDs = config?.items(scopeID, 'defaults').get(geometry)?.props;
          const defaultIDs = (Array.isArray(itemIDs) ? itemIDs : [])
            .filter(itemID => itemID && !this.geometryTypes.has(itemID as GeometryType));  // skip if empty or fallback
          scope.defaults.set(geometry, new Set<PresetID | CategoryID>(defaultIDs));
        }
      }
      if (changed.has('deprecated')) {
        scope.deprecated = [...(config?.items(scopeID, 'deprecated').values() ?? [])]
          .map(item => item.props)
          .filter(rule => !!rule?.old);
      }
      if (changed.has('discarded')) {
        scope.discarded = {};
        for (const key of config?.items(scopeID, 'discarded').keys() ?? []) {
          scope.discarded[key] = true;
        }
      }
    }

    if (SCHEMA_SECTIONS.some(section => changed.has(section))) {
      this._rebuildIndexes();
    }
    this._schemaChanged();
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
        fields: new Map<FieldID, Field>(),
        presets: new Map<PresetID, Preset>(),
        categories: new Map<CategoryID, Category>(),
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
   * Call this after the fields, presets, categories, defaults or deprecations have changed.
   * Remove all cached data and cached fulltext search index.
   * (The new schema may have different presets with different strings)
   */
  protected _rebuildIndexes(): void {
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
  }


  /**
   * Called whenever the schema has changed, or the variables and formulas that its answers depend on.
   * This will trigger a redraw, and emit a 'schemachange' event.
   */
  protected _schemaChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;

    this._generation++;
    this._updateAreaGeneration();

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
   */
  protected _updateAreaGeneration(): void {
    const context = this.context;
    const config = context.systems.config;   // optional

    const scope = this._scopes.get('osm');
    const signature = JSON.stringify([
      scope?.areaKeys ?? {},
      ['osm', '*'].map(scopeID => [
        config?.items(scopeID, 'formulas').get('areakeys_force_true')?.props ?? null,
        config?.items(scopeID, 'formulas').get('areakeys_force_false')?.props ?? null,
        [...(config?.items(scopeID, 'variables') ?? [])].map(([variableID, item]) => [variableID, item.props])
      ])
    ]);

    if (signature !== this._areaSignature) {
      this._areaSignature = signature;
      this._areaGeneration++;
    }
  }

}
