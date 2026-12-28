import { AbstractSystem } from './AbstractSystem.ts';
import { Expression, NO_LISTS } from '../lib/Expression.ts';
import { FilterFormula } from '../lib/FilterFormula.ts';
import { utilArrayUnion } from '../util/array.ts';
import { utilDateRange } from '../util/date.ts';
import { utilExtractValues } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { Difference } from '../lib/Difference.ts';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { FilterFormulaValues } from '../lib/FilterFormula.ts';
import type { Graph } from '../lib/Graph.ts';
import type { NumberRange } from '../util/types.ts';
import type { OsmEntity, OsmRelation, OsmTags, OsmWay } from '../data/index.ts';


// The filters that come with Rapid, in the order they're listed. What each matches is in the schema (the
// `filters` in `osm_rulesets.json5`), and what it's called is in `core.yaml`.
const BUILTIN_IDS: FilterID[] = [
  'points', 'traffic_roads', 'service_roads', 'paths', 'buildings', 'building_parts', 'indoor', 'landuse',
  'boundaries', 'water', 'rail', 'pistes', 'aerialways', 'power', 'past_future', 'others'
];

// "Everything Else" has no formula: it matches what no other filter does. It's listed last.
const CATCHALL_ID: FilterID = 'others';

// The filters that are off until the user says otherwise, as `filters.disabledFilters` has them
const DEFAULT_DISABLED = 'boundaries';

/** What hides a feature that's outside the range of levels or layers to show, where a filter's ID says which filter does */
const RANGE_ID: FilterID = 'level_layer';
/** The same for a feature that's outside the range of dates */
const DATES_ID: FilterID = 'dates';

/**
 * What a range is of:
 * - `height`: `level` and `layer` as one (see `OsmEntity.heightRanges`)
 * - `level`: the floors of a building
 * - `layer`: what's above or below what
 */
export type RangeID = 'height' | 'level' | 'layer';

/** What a range that hides something is of: a `RangeID`, or dates */
type ActiveRangeID = RangeID | 'date';

/** Whether there's one range for `level` and `layer` together, or one for each */
export type RangeMode = 'combined' | 'separate';

/** A range of levels or layers to show: `null` for an end that's open ("any") */
export interface FilterRange {
  min: number | null;
  max: number | null;
}

/** A range of dates to show, as the user wrote them: `null` for an end that's open ("any") */
export interface DateRange {
  min: string | null;
  max: string | null;
}

/** Where and when a feature is, as far as its tags say */
interface EntityRanges {
  height: NumberRange[];
  /** `null` if it doesn't say what floors it's on */
  level: NumberRange[] | null;
  layer: NumberRange[];
  /** Whether it has a `level` tag (or `repeat_on`), and a `layer` tag */
  hasLevel: boolean;
  hasLayer: boolean;
  /** When it existed, or `null` if it has no dates */
  date: NumberRange[] | null;
}

/** Single filter stat */
interface FilterStat {
  enabled: boolean;
  count: number;
}

/** Stats collected for all filters, keyed by filterID */
type FilterStats = Record<string, FilterStat>;

/** Cached data for an entity */
interface EntityCache {
  /** Parent ways (of a vertex) or parent relations (of anything else) */
  parents: OsmEntity[] | null;
  /** The filters that the entity matched */
  matches: Set<FilterID> | null;
  /** The filter that hides the entity, or `null` if it's shown. Only valid for `hiddenVersion`. */
  hidden: FilterID | null;
  /** The `_hiddenVersion` that `hidden` was worked out for (-1 if not yet) */
  hiddenVersion: number;
  /** Where and when the entity is, or `null` if that wasn't asked yet */
  ranges: EntityRanges | null;
}

/** A preset-like object for isHiddenPreset */
interface PresetLike {
  tags?: OsmTags;
  setTags: (tags: OsmTags, geometry: GeometryType) => OsmTags;
}

/** A filter, in plain JSON types: what the user sees, and can change */
export interface FilterProps {
  /** The filter's ID, like `traffic_roads`. One that the user adds is made from its name, and stays as it is */
  id: FilterID;
  /** What it's called */
  name: string;
  /** What it's for: its tooltip in the list of filters */
  description: string;
  /** Its formula, in CEL: which features belong to it (see `FilterFormula`). `null` for "Everything Else", which has none */
  formula: string | null;
  /** `true` = shown, `false` = hidden */
  enabled: boolean;
  /** `true` if it comes with Rapid, `false` if the user added it */
  isBuiltin: boolean;
  /** When the user added it (ms since epoch): their filters are listed in this order. (0 if it comes with Rapid) */
  createdAt: number;
}

/**
 * A filter, in the `DatabaseSystem` `filters` store.
 * For one that comes with Rapid, `null` says that the user didn't change it, so it follows this
 * version of Rapid (and the user's language).
 */
export interface FilterRecord {
  id: FilterID;
  name: string | null;
  description: string | null;
  formula: string | null;
  /** Whether it's on. (For one that comes with Rapid, that's in the setting `filters.disabledFilters`, which syncs) */
  enabled?: boolean;
  /** `true` for one that comes with Rapid that the user deleted, so it isn't added again */
  isDeleted?: boolean;
  createdAt: number;
  /** When the record was last written (ms since epoch) */
  updatedAt: number;
}

/**
 * A filter with a formula, enabled state, and count.
 */
class Filter {
  /** The filter's ID */
  public id: FilterID;
  /** Whether it comes with Rapid */
  public isBuiltin: boolean;
  /** What the user calls it, or `null` for Rapid's own name */
  public name: string | null;
  /** What it's for, in the user's words, or `null` for Rapid's own description */
  public description: string | null;
  /** The formula that the user wrote, or `null` for Rapid's own */
  public userFormula: string | null;
  /** What it matches: what this formula, the user's or Rapid's, gives `true` for (see `_readFormulas`) */
  public formula: FilterFormula;
  /** true = shown, false = hidden */
  public enabled: boolean;
  /** When the user added it (ms since epoch) */
  public createdAt: number;

  /**
   * @param filterID - The filter's ID
   * @param environment - The environment to parse its formula in
   */
  public constructor(filterID: FilterID, environment: ExpressionEnvironment) {
    this.id = filterID;
    this.isBuiltin = BUILTIN_IDS.includes(filterID);
    this.name = null;
    this.description = null;
    this.userFormula = null;
    this.formula = new FilterFormula('', environment);   // (an empty one matches nothing)
    this.enabled = true;
    this.createdAt = 0;
  }
}


/**
 * `FilterSystem` maintains matching and filtering rules.
 * Each `Filter` is basically a formula that gives true if an entity matches (see `FilterFormula`).
 * The code in here is relatively "hot", as it gets run against every entity.
 * See `design/filter-system.md` for how it works, what it costs, and where it's heading.
 *
 * The user can change or delete any filter, and add their own. They're all kept in the
 * `DatabaseSystem` `filters` store, in this browser only. The ones that come with Rapid are put there
 * the first time, and get their formulas from the schema (`filters` in `osm_rulesets.json5`) until the
 * user changes them.
 *
 * A filter that's off hides everything it matches, whatever else that matches.
 *
 * Besides the filters there's a range of levels and layers to show (`setRange`). It hides what's outside
 * it, whatever the filters say. It's for the place the user is working on, so it isn't saved.
 * A range of dates (`setDateRange`) does the same for what didn't exist then.
 *
 * Events available:
 * - `filterchange`   Fires whenever user changes the enabled/disabled filters, a filter itself, or the
 *                    ranges of levels and layers, and of dates
 */
export class FilterSystem extends AbstractSystem {

  /** Map of filterID to Filter, in the order they're listed (see `_sortFilters`) */
  protected _filters: Map<FilterID, Filter>;
  /** Set of filterIDs to hide */
  protected _hidden: Set<FilterID>;
  /** Set of entityIDs to force visible */
  protected _forceVisible: Set<EntityID>;
  /**
   * What's known about each entity: its parents, the filters it matched, and whether it's hidden.
   * Keyed by the entity itself (an edited entity is a new object), so entries go away with their entity.
   */
  protected _cache: WeakMap<OsmEntity, EntityCache>;
  /** Counts the changes to `_hidden`, so a cached "is it hidden" answer is only used for the same hidden filters */
  protected _hiddenVersion: number;
  /** The saved disabled filters, as this system last read or saved them (to tell a sync from its own save) */
  protected _knownSaved: string;
  /** The environment that the formulas are parsed in, and the schema's lists it was made with */
  protected _environment: { lists: Record<string, string[]>, environment: ExpressionEnvironment } | null;
  /** The range to show of each kind (see `RangeID`) */
  protected _ranges: Map<RangeID, FilterRange>;
  /** Whether `level` and `layer` have one range or two */
  protected _rangeMode: RangeMode;
  /** The range of dates to show */
  protected _dateRange: DateRange;
  /** The ranges that hide something, worked out by `_filterChanged()` */
  protected _activeRanges: Map<ActiveRangeID, FilterRange>;
  /** The entities in the scene that are hidden, and what hides each (without the vertices that have no interesting tags) */
  protected _sceneHidden: Map<EntityID, FilterID>;
  /** Number of those that each filter or range hides */
  protected _sceneCounts: Map<FilterID, number>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'filters';
    this.requiredDependencies = new Set<SystemID>(['editor']);
    this.optionalDependencies = new Set<SystemID>(['database', 'gfx', 'l10n', 'schema', 'settings', 'urlhash']);

    this._filters = new Map<FilterID, Filter>();
    this._hidden = new Set<FilterID>();
    this._forceVisible = new Set<EntityID>();
    this._cache = new WeakMap<OsmEntity, EntityCache>();
    this._hiddenVersion = 0;
    this._knownSaved = '';
    this._environment = null;
    this._ranges = new Map<RangeID, FilterRange>();
    this._rangeMode = 'combined';
    this._dateRange = { min: null, max: null };
    this._activeRanges = new Map<ActiveRangeID, FilterRange>();
    this._sceneHidden = new Map<EntityID, FilterID>();
    this._sceneCounts = new Map<FilterID, number>();

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._filterChanged = this._filterChanged.bind(this);
    this._settingsChanged = this._settingsChanged.bind(this);
    this._merged = this._merged.bind(this);
    this._schemaChanged = this._schemaChanged.bind(this);
    this._stagingChanged = this._stagingChanged.bind(this);

    for (const filterID of BUILTIN_IDS) {
      this._filters.set(filterID, new Filter(filterID, this.environment));
    }
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const database = context.systems.database;
    const editor = context.systems.editor!;
    const schema = context.systems.schema;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Settings that follow the user to other browsers
    settings?.registerSync(['filters.disabledFilters', 'filters.rangeMode']);

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [ database?.initAsync(), settings?.initAsync(), urlhash?.initAsync() ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        // What's matched for an entity can change when data arrives (a relation gains members)
        // and when it's edited: forget it then.
        editor.on('merge', this._merged);
        editor.on('stagingchange', this._stagingChanged);
        schema?.on('schemachange', this._schemaChanged);
        this._rangeMode = (settings?.get('filters.rangeMode') === 'separate') ? 'separate' : 'combined';
        return this._readFiltersAsync();
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    const context = this.context;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Take filter values from urlhash first, settings second.
    // A link's filters override the settings without being saved (see `_filterChanged`).
    const urlHidden = urlhash?.initialHashParams.get('disable_features');
    const toHide = urlHidden !== undefined ? utilExtractValues(urlHidden).filter(Boolean) : this._readDisabledFilters();
    for (const filterID of toHide) {
      const filter = this._filters.get(filterID);
      if (filter?.isBuiltin) {
        filter.enabled = false;
      }
    }
    this._filterChanged();
    this._started = true;

    settings?.on('settingschange', this._settingsChanged);

    return this._startPromise = super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    this._cache = new WeakMap<OsmEntity, EntityCache>();
    this._forceVisible.clear();
    return Promise.resolve();
  }


  /**
   * The IDs of all registered filters.
   * @return Array of all registered filter IDs
   */
  public get keys(): string[] {
    return [...this._filters.keys()];
  }


  /**
   * The environment that the formulas are parsed in: with the schema's lists, as `lists`, and
   * `pastFuture()`. It's made again when the lists change. (There are no lookup tables: a formula
   * that names one matches nothing.)
   * @return The environment
   * @readonly
   */
  public get environment(): ExpressionEnvironment {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    const lists = schema?.lists ?? NO_LISTS;
    if (this._environment?.lists !== lists) {
      const environment = Expression.environment({
        lists: lists,
        pastFuture: tags => this._isPastFuture(tags as OsmTags)
      });
      this._environment = { lists: lists, environment: environment };
    }
    return this._environment.environment;
  }


  /**
   * Returns what to call a filter: the user's name for it, else Rapid's, localized.
   * @param filterID - FilterID to name
   * @return The filter's name
   */
  public displayName(filterID: FilterID): string {
    const filter = this._filters.get(filterID);
    return filter?.name || this._builtinText(filterID, 'description') || filter?.formula.expression.text || filterID;
  }


  /**
   * Returns a filter as the user sees it.
   * @param filterID - FilterID to look up
   * @return The filter's properties, or `null` if there's no such filter
   */
  public getFilter(filterID: FilterID): FilterProps | null {
    const filter = this._filters.get(filterID);
    if (!filter) return null;

    return {
      id: filterID,
      name: filter.name ?? this._builtinText(filterID, 'description'),
      description: filter.description ?? this._builtinText(filterID, 'tooltip'),
      formula: (filterID === CATCHALL_ID) ? null : filter.formula.expression.text,
      enabled: filter.enabled,
      isBuiltin: filter.isBuiltin,
      createdAt: filter.createdAt
    };
  }


  /**
   * Saves a filter: a new one, or changes to the one with its ID. It's written to the
   * `DatabaseSystem` `filters` store (if available).
   * @param props - The filter's properties. One that's left out stays as it was (or gets a default,
   *   for a new filter: an ID made from its name, no description or formula, and enabled).
   * @return Promise resolved with the filter's ID when the filter has been written
   * @throws Error if the ID is that of one of Rapid's filters that the user deleted
   */
  public async saveFilterAsync(props: Partial<Omit<FilterProps, 'isBuiltin'>>): Promise<FilterID> {
    const filterID = props.id ?? this._newFilterID(props.name ?? '');

    let filter = this._filters.get(filterID);
    if (!filter) {
      filter = new Filter(filterID, this.environment);
      if (filter.isBuiltin) {
        throw new Error(`FilterSystem: ${filterID} was deleted, use restoreDefaultsAsync`);
      }
      filter.name = '';
      filter.description = '';
      filter.userFormula = '';
      filter.createdAt = Date.now();
      this._filters.set(filterID, filter);
    }

    // What's the same as Rapid's own isn't a change: it goes on following Rapid
    const changed = (value: string, builtin: string): string | null => {
      return (filter.isBuiltin && value === builtin) ? null : value;
    };
    if (typeof props.name === 'string') {
      filter.name = changed(props.name, this._builtinText(filterID, 'description')) || (filter.isBuiltin ? null : '');
    }
    if (typeof props.description === 'string') {
      filter.description = changed(props.description, this._builtinText(filterID, 'tooltip'));
    }
    if (typeof props.formula === 'string' && filterID !== CATCHALL_ID) {
      filter.userFormula = changed(props.formula, this._builtinFormula(filterID));
    }
    if (typeof props.createdAt === 'number' && !filter.isBuiltin) {
      filter.createdAt = props.createdAt;
    }
    const didToggle = (typeof props.enabled === 'boolean' && filter.enabled !== props.enabled);
    if (didToggle) {
      filter.enabled = props.enabled!;
    }

    const before = filter.formula.expression.text;
    this._readFormula(filter);
    if (filter.formula.expression.text !== before) {
      this._forgetMatches();
    }
    this._sortFilters();
    this._filterChanged(didToggle && filter.isBuiltin ? [filterID] : []);
    await this._writeFilterAsync(filterID);
    return filterID;
  }


  /**
   * Deletes a filter. (`restoreDefaultsAsync` brings back one that comes with Rapid.)
   * @param filterID - FilterID to delete
   * @return Promise resolved when the filter has been deleted from `DatabaseSystem`
   */
  public async deleteFilterAsync(filterID: FilterID): Promise<void> {
    if (!this._filters.delete(filterID)) return;

    this._forgetMatches();
    this._filterChanged();
    await this._writeFilterAsync(filterID);
  }


  /**
   * Puts the filters that come with Rapid back as they were at first: the deleted ones are back, and
   * the user's changes to them are gone. The filters that the user added stay as they are.
   * @return Promise resolved when the filters have been written
   */
  public async restoreDefaultsAsync(): Promise<void> {
    const disabledIDs = utilExtractValues(DEFAULT_DISABLED);
    for (const filterID of BUILTIN_IDS) {
      const filter = new Filter(filterID, this.environment);
      filter.enabled = !disabledIDs.includes(filterID);
      this._readFormula(filter);
      this._filters.set(filterID, filter);
    }

    this._sortFilters();
    this._forgetMatches();
    this._filterChanged(BUILTIN_IDS);
    await Promise.all(BUILTIN_IDS.map(filterID => this._writeFilterAsync(filterID)));
  }


  /**
   * The set of filters that are currently hiding features from the map.
   * @return Set of hidden FilterIDs
   */
  public get hidden(): Set<FilterID> {
    return this._hidden;
  }


  /**
   * Whether the given filter is currently enabled.
   * @param filterID - FilterID to check
   * @return `true` if the filter is enabled, `false` otherwise
   */
  public isEnabled(filterID: FilterID): boolean {
    const filter = this._filters.get(filterID);
    return filter?.enabled ?? false;
  }


  /**
   * Enables the given filter
   * @param filterID - FilterID to enable
   */
  public enable(filterID: FilterID): void {
    const filter = this._filters.get(filterID);
    if (filter && !filter.enabled) {
      filter.enabled = true;
      this._filterChanged([filterID]);
    }
  }


  /**
   * Enables all filters
   */
  public enableAll(): void {
    let didChange = false;
    for (const filter of this._filters.values()) {
      if (!filter.enabled) {
        didChange = true;
        filter.enabled = true;
      }
    }
    if (didChange) {
      this._filterChanged([...this._filters.keys()]);
    }
  }


  /**
   * Disables the given filter
   * @param filterID - FilterID to disable
   */
  public disable(filterID: FilterID): void {
    const filter = this._filters.get(filterID);
    if (filter?.enabled) {
      filter.enabled = false;
      this._filterChanged([filterID]);
    }
  }


  /**
   * Disables all filters
   */
  public disableAll(): void {
    let didChange = false;
    for (const filter of this._filters.values()) {
      if (filter.enabled) {
        didChange = true;
        filter.enabled = false;
      }
    }
    if (didChange) {
      this._filterChanged([...this._filters.keys()]);
    }
  }


  /**
   * Toggles the given filter between enabled/disabled states
   * @param filterID - Filter ID to toggle
   */
  public toggle(filterID: FilterID): void {
    const filter = this._filters.get(filterID);
    if (!filter) return;

    filter.enabled = !filter.enabled;
    this._filterChanged([filterID]);
  }


  /**
   * Whether `level` and `layer` have one range together (`combined`) or one each (`separate`).
   * @return The mode
   */
  public get rangeMode(): RangeMode {
    return this._rangeMode;
  }
  /**
   * Changes whether `level` and `layer` have one range or two. What was set for levels stays set.
   * @param mode - The new mode
   */
  public set rangeMode(mode: RangeMode) {
    if (mode === this._rangeMode) return;

    const context = this.context;
    const settings = context.systems.settings;

    const [fromID, toID]: RangeID[] = (mode === 'separate') ? ['height', 'level'] : ['level', 'height'];
    const range = this.getRange(fromID);
    this._ranges.clear();
    this._ranges.set(toID, range);
    this._rangeMode = mode;
    settings?.set('filters.rangeMode', mode);
    this._filterChanged();
  }


  /**
   * The ranges that there are in the current mode, set or not.
   * @return Their IDs, in the order they're listed
   */
  public get rangeIDs(): RangeID[] {
    return (this._rangeMode === 'separate') ? ['level', 'layer'] : ['height'];
  }


  /**
   * The ranges that hide something: the ones where the user set an end.
   * @return Their IDs, in the order they're listed
   */
  public get activeRangeIDs(): RangeID[] {
    return this.rangeIDs.filter(rangeID => this._activeRanges.has(rangeID));
  }


  /**
   * Number of features in the scene that the ranges of levels and layers hide, counted as `getStats()` does for the filters.
   * @return The count
   */
  public get rangeCount(): number {
    return this._sceneCounts.get(RANGE_ID) ?? 0;
  }


  /**
   * Returns the range that's shown.
   * @param rangeID - Which range
   * @return The range (`null` for an end that's open)
   */
  public getRange(rangeID: RangeID): FilterRange {
    const range = this._ranges.get(rangeID);
    return { min: range?.min ?? null, max: range?.max ?? null };
  }


  /**
   * Returns a range as a short text, without words: `2`, `0 – 2`, `≥ 1`, `≤ 2`.
   * @param rangeID - Which range
   * @return The text, or an empty string if the range is open
   */
  public displayRange(rangeID: RangeID): string {
    const { min, max } = this.getRange(rangeID);
    const text = (val: number | null): string | null => val?.toString().replace('-', '\u2212') ?? null;   // (a minus sign, not a hyphen)
    return this._displayEnds(text(min), text(max));
  }


  /**
   * Returns the range of dates as a short text, without words: `1939`, `1939 – 1945-05`, `≥ 1939`, `≤ 1945`.
   * @return The text, or an empty string if the range is open
   */
  public displayDateRange(): string {
    const { min, max } = this._dateRange;
    return this._displayEnds(min, max);
  }


  /**
   * Writes a range as a short text.
   * @param min - The start, or `null` if it's open
   * @param max - The end, or `null` if it's open
   * @return The text, or an empty string if both are open
   */
  protected _displayEnds(min: string | null, max: string | null): string {
    if (min !== null && max !== null) return (min === max) ? min : `${min} – ${max}`;
    if (min !== null) return `≥ ${min}`;
    if (max !== null) return `≤ ${max}`;
    return '';
  }


  /**
   * Changes the range that's shown. If the ends cross, the one that wasn't given moves along.
   * @param rangeID - Which range
   * @param range - The ends to change (`null` to open one)
   */
  public setRange(rangeID: RangeID, range: Partial<FilterRange>): void {
    const before = this.getRange(rangeID);
    const after = { ...before, ...range };
    if (after.min !== null && after.max !== null && after.min > after.max) {
      if (range.min !== undefined && range.max !== undefined) {
        [after.min, after.max] = [after.max, after.min];
      } else if (range.min !== undefined) {
        after.max = after.min;
      } else {
        after.min = after.max;
      }
    }
    if (after.min === before.min && after.max === before.max) return;

    this._ranges.set(rangeID, after);
    this._filterChanged();
  }


  /**
   * Moves a range up or down a floor. One that isn't set starts at the ground, 0. It stops at whole
   * numbers, and at the fractions between them that something in the view is on (a mezzanine, at 0.5).
   * @param rangeID - Which range
   * @param direction - 1 for up, -1 for down
   */
  public stepRange(rangeID: RangeID, direction: 1 | -1): void {
    const { min, max } = this.getRange(rangeID);
    const from = (direction > 0) ? (max ?? min) : (min ?? max);
    if (from === null) {
      this.setRange(rangeID, { min: 0, max: 0 });
      return;
    }

    const move = this._nextStop(rangeID, from, direction) - from;
    const moved = (val: number | null): number | null => {
      return (val === null) ? null : Math.round((val + move) * 1000) / 1000;   // (0.1 + 0.2)
    };
    this.setRange(rangeID, { min: moved(min), max: moved(max) });
  }


  /**
   * Opens every range, so that all levels and layers are shown.
   */
  public clearRanges(): void {
    if (!this.activeRangeIDs.length) return;
    this._ranges.clear();
    this._filterChanged();
  }


  /**
   * Returns the tags that a new feature starts with, so that it's on the level the user is working on:
   * the level or layer that's shown, if that's only one, and it isn't the ground (which goes without saying).
   * One range for both gives it a `level`.
   * @return The tags, if any
   */
  public newFeatureTags(): OsmTags {
    const tags: OsmTags = {};
    for (const rangeID of this.activeRangeIDs) {
      const { min, max } = this.getRange(rangeID);
      if (min === null || min !== max || min === 0) continue;
      tags[rangeID === 'layer' ? 'layer' : 'level'] = min.toString();
    }
    return tags;
  }


  /**
   * The range of dates that's shown.
   * @return The range, as the user wrote it (`null` for an end that's open)
   */
  public get dateRange(): DateRange {
    return { ...this._dateRange };
  }


  /**
   * Number of features in the scene that the range of dates hides, counted as `getStats()` does for the filters.
   * @return The count
   */
  public get dateCount(): number {
    return this._sceneCounts.get(DATES_ID) ?? 0;
  }


  /**
   * Changes the range of dates that's shown: what existed at some time in it. If the ends cross, the one
   * that wasn't given moves along. One that can't be read as a date isn't changed.
   * @param range - The ends to change, as text (see `utilDateRange`), `null` or empty to open one
   */
  public setDateRange(range: Partial<DateRange>): void {
    const before = this._dateRange;
    const after = { ...before };
    for (const end of ['min', 'max'] as const) {
      const text = range[end];
      if (text === undefined) continue;
      const trimmed = text?.trim() || null;
      if (trimmed === null || utilDateRange(trimmed)) {
        after[end] = trimmed;
      }
    }

    const { min, max } = this._readDates(after);
    if (min !== null && max !== null && min > max) {
      if (range.min !== undefined && range.max !== undefined) {
        [after.min, after.max] = [after.max, after.min];
      } else if (range.min !== undefined) {
        after.max = after.min;
      } else {
        after.min = after.max;
      }
    }
    if (after.min === before.min && after.max === before.max) return;

    this._dateRange = after;
    this._filterChanged();
  }


  /**
   * Reads a range of dates: from the first day that its start can mean, to the last that its end can.
   * @param range - The range, as text
   * @return The range, as numbers to compare (see `utilDateRange`)
   */
  protected _readDates(range: DateRange): FilterRange {
    return {
      min: utilDateRange(range.min)?.[0] ?? null,
      max: utilDateRange(range.max)?.[1] ?? null
    };
  }


  /**
   * Finds where the next step up or down goes (see `stepRange`).
   * @param rangeID - Which range
   * @param from - The number to step from
   * @param direction - 1 for up, -1 for down
   * @return The next number
   */
  protected _nextStop(rangeID: RangeID, from: number, direction: 1 | -1): number {
    const context = this.context;
    const editor = context.systems.editor!;
    const graph = editor.staging.graph;

    let stop = (direction > 0) ? Math.floor(from) + 1 : Math.ceil(from) - 1;
    for (const entity of editor.intersects(graph)) {
      const own = this._rangesOf(entity);
      if (!own.hasLevel && !own.hasLayer) continue;    // (only tags have fractions)
      for (const range of (own[rangeID] ?? [])) {
        for (const val of range) {
          if (direction > 0 ? (val > from && val < stop) : (val < from && val > stop)) {
            stop = val;
          }
        }
      }
    }
    return stop;
  }


// stats are gathered by `filterScene()` and `filterEntity()` now
//
//  /**
//   * resetStats
//   * Resets all stats and emits a `filterchange` event
//   */
//  resetStats() {
//    for (const filter of this._filters.values()) {
//      filter.count = 0;
//    }
//    this.emit('filterchange');
//  }

//  /**
//   * gatherStats
//   * Gathers all filter stats for the given scene
//   * @param   {Array<Entity>  d - Array of entities to test
//   * @param   {Graph}         graph
//   */
//  gatherStats(d, graph) {
//    const types = utilArrayGroupBy(d, 'type');
//    const entities = [].concat(types.relation || [], types.way || [], types.node || []);
//
//    for (const filter of this._filters.values()) {   // reset stats
//      filter.count = 0;
//    }
//
//    for (const entity of entities) {
//      const geometry = entity.geometry(graph);
//      const matchedKeys = Object.keys(this.getMatches(entity, graph, geometry));
//      for (const filterID of matchedKeys) {
//        const filter = this._filters.get(filterID);
//        filter.count++;
//      }
//    }
//  }


  /**
   * This returns stats about which filters are currently enabled,
   *  and how many entities in the scene are filtered.
   * @return  Result object
   */
  public getStats(): FilterStats {
    const result: FilterStats = {};
    for (const [filterID, filter] of this._filters) {
      result[filterID] = {
        enabled: filter.enabled,
        count:   this._sceneCounts.get(filterID) ?? 0
      };
    }
    return result;
  }


  /**
   * Clears the cache of entity matches for the given entities
   * @param entities - Entities to clear cache
   */
  public clear(entities: OsmEntity[]): void {
    for (const entity of entities) {
      this.clearEntity(entity);
    }
  }


  /**
   * OSM data arrived and was merged (`EditSystem`'s `merge`): what's matched for it, and for what it
   * reshaped, is forgotten.
   * @param entityIDs - What arrived, if that's known
   */
  protected _merged(entityIDs?: Iterable<EntityID>): void {
    const context = this.context;
    const editor = context.systems.editor!;

    if (!entityIDs) return;
    const graph = editor.staging.graph!;
    for (const entityID of entityIDs) {
      const entity = graph.hasEntity(entityID);
      if (entity) {
        this.clearEntity(entity);
      }
    }
  }


  /**
   * An edit changed staging (`EditSystem`'s `stagingchange`): what's matched for everything it
   * affects is forgotten.
   * @param difference - What the edit changed
   */
  protected _stagingChanged(difference: Difference): void {
    for (const entity of difference.complete().values()) {
      if (entity) {      // may be undefined if entity was deleted
        this.clearEntity(entity);
      }
    }
  }


  /**
   * Clears the cache of entity matches for a single entity
   * @param entity - Entity to clear
   */
  public clearEntity(entity: OsmEntity): void {
    this._cache.delete(entity);
  }


  /**
   * Forgets what every entity matched: a filter's formula changed, or what the filters match by did.
   */
  protected _forgetMatches(): void {
    this._cache = new WeakMap<OsmEntity, EntityCache>();
  }


  /**
   * The schema changed (`SchemaSystem`'s `schemachange`), and with it the formulas and lists that the
   * filters match by. (`MapSystem` draws the map again.)
   */
  protected _schemaChanged(): void {
    this._readFormulas();
    this._forgetMatches();
  }


  /**
   * Parses the filters' formulas again, with the schema's formulas and lists as they are now.
   */
  protected _readFormulas(): void {
    for (const filter of this._filters.values()) {
      this._readFormula(filter);
    }
  }


  /**
   * Parses a filter's formula: the user's, else Rapid's own. (Without one, it matches nothing.)
   * @param filter - The filter
   */
  protected _readFormula(filter: Filter): void {
    const text = filter.userFormula ?? this._builtinFormula(filter.id);
    filter.formula = new FilterFormula(text, this.environment);
    if (filter.userFormula === null && text && filter.formula.error) {
      console.error(`Couldn't read the formula of the filter ${filter.id}:  ${filter.formula.error}`);  // eslint-disable-line no-console
    }
  }


  /**
   * Returns the formula that a filter comes with, from the schema.
   * @param filterID - The filter
   * @return The formula, or an empty string if there's none
   */
  protected _builtinFormula(filterID: FilterID): string {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    if (!BUILTIN_IDS.includes(filterID) || filterID === CATCHALL_ID) return '';
    return schema?.getScope('osm').filters.get(filterID)?.formula ?? '';
  }


  /**
   * Returns the name or description that a filter comes with, localized.
   * @param filterID - The filter
   * @param key - Which of its strings in `core.yaml`: `description` is its name, and `tooltip` its description
   * @return The text, or an empty string if there's none (it's a filter that the user added)
   */
  protected _builtinText(filterID: FilterID, key: 'description' | 'tooltip'): string {
    const context = this.context;
    const l10n = context.systems.l10n;   // optional

    if (!BUILTIN_IDS.includes(filterID)) return '';
    return l10n?.t(`filters.${filterID}.${key}`) ?? '';
  }


  /**
   * Makes an ID for a new filter from its name: "Big trees" is `big_trees`. If that's taken, by one
   * of the user's filters or one that comes with Rapid (deleted or not), it gets a number.
   * @param name - The filter's name
   * @return The ID
   */
  protected _newFilterID(name: string): FilterID {
    const slug = name.normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')   // (any language's letters)
      .replace(/^_+|_+$/g, '') || 'filter';

    let filterID = slug;
    for (let i = 2; this._filters.has(filterID) || BUILTIN_IDS.includes(filterID) || [RANGE_ID, DATES_ID].includes(filterID); i++) {
      filterID = `${slug}_${i}`;
    }
    return filterID;
  }


  /**
   * Puts the filters in the order they're listed: the ones that come with Rapid, then the user's in
   * the order they were added, then "Everything Else".
   */
  protected _sortFilters(): void {
    const rank = (filter: Filter): number => {
      if (filter.id === CATCHALL_ID) return BUILTIN_IDS.length + 1;
      return filter.isBuiltin ? BUILTIN_IDS.indexOf(filter.id) : BUILTIN_IDS.length;
    };
    const filters = [...this._filters.values()].sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
    this._filters = new Map<FilterID, Filter>(filters.map(filter => [filter.id, filter]));
  }


  /**
   * Returns `true` if an entity is one that the filters are tried on.
   * @param entity - The Entity to test
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return `false` if it matches no filter, whatever its tags
   */
  public canMatch(entity: OsmEntity, geometry: GeometryType): boolean {
    // a vertex is only tried if it has tags that say something
    // (otherwise it's hidden based on whatever filters its parent ways have matched)
    if (geometry === 'vertex') return entity.hasInterestingTags();
    // most relations don't have a geometry worth checking
    // (note that multipolygons are considered 'area' geometry not 'relation')
    if (geometry === 'relation' && entity.tags.type !== 'boundary') return false;
    return true;
  }


  /**
   * Matches a single entity against the filters
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return A Set containing the matched filterIDs
   */
  public getMatches(entity: OsmEntity, graph: Graph, geometry: GeometryType): Set<FilterID> {
    // skip - these match nothing
    if (!this.canMatch(entity, geometry)) return new Set();

    const cached = this._cached(entity);
    if (cached.matches) {    // done already
      return cached.matches;
    }

    // If this entity has parents, make sure the parents are matched first.
    // see iD#2548, iD#2887
    // (A vertex matches by its own tags only.)
    const parents = (geometry === 'vertex') ? [] : (cached.parents || this.getParents(entity, graph, geometry));
    if (parents.length) {
      for (const parent of parents) {
        const pmatches = this._cache.get(parent)?.matches;
        if (pmatches) continue;  // parent matching was done already
        this.getMatches(parent, graph, parent.geometry(graph) as GeometryType);  // recurse up
      }
    }

    let matches = this._matchFormulas(entity.tags, geometry);

    // Nothing better matched it (a vertex goes with its ways)
    if (!matches.size && geometry !== 'vertex') {
      // Handle situations where a way should match whatever its parent relation matched.
      // - hasn't matched other 'interesting' filters AND
      //   - belongs only to a single multipolygon relation  OR
      //   - belongs only to boundary relations
      // see iD#2548, iD#2887
      let pmatches: Set<FilterID> | null | undefined;
      if (entity.type === 'way' && (
        (parents.length === 1 && (parents[0] as OsmRelation).isMultipolygon?.()) ||
        (parents.length > 0 && parents.every(parent => parent.tags.type === 'boundary'))
      )) {
        pmatches = this._cache.get(parents[0])?.matches;
      }

      if (pmatches?.size) {
        matches = new Set(pmatches);  // copy
      } else if (this._filters.has(CATCHALL_ID)) {
        matches.add(CATCHALL_ID);
      }
    }

    cached.matches = matches;
    return matches;
  }


  /**
   * Returns the filters whose formula matches a feature, by its own tags and geometry.
   * @param tags - The feature's tags
   * @param geometry - The feature's geometry
   * @return A Set containing the matched filterIDs (never "Everything Else", which has no formula)
   */
  protected _matchFormulas(tags: OsmTags, geometry: GeometryType): Set<FilterID> {
    const matches = new Set<FilterID>();
    const values: FilterFormulaValues = { tags: { ...tags }, geometry: geometry };
    for (const [filterID, filter] of this._filters) {
      if (filter.formula.matches(values)) {
        matches.add(filterID);
      }
    }
    return matches;
  }


  /**
   * Returns parentWays of vertexes or parentRelations of other geometry types
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return An array of parent entities
   */
  public getParents(entity: OsmEntity, graph: Graph, geometry: GeometryType): OsmEntity[] {
    if (geometry === 'point') return [];

    const cached = this._cached(entity);
    if (!cached.parents) {
      let parents: OsmEntity[];
      if (geometry === 'vertex') {
        parents = graph.parentWays(entity);
      } else {   // 'line', 'area', 'relation'
        parents = graph.parentRelations(entity);
      }
      cached.parents = parents;
    }

    return cached.parents;
  }


  /**
   * Checks whether a given preset would be hidden by the current filtering rules
   * @param preset - The Preset to test
   * @param geometry - geometry of the Preset ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Preset to be hidden, or `null`
   */
  public isHiddenPreset(preset: PresetLike, geometry: GeometryType): FilterID | null {
    if (!this._hidden.size) return null;
    if (!preset.tags) return null;

    const tags = preset.setTags({}, geometry);
    if (geometry === 'vertex' && !Object.keys(tags).length) return null;   // (not tried, see `canMatch`)

    const matches = this._matchFormulas(tags, geometry);
    if (!matches.size && geometry !== 'vertex') {
      matches.add(CATCHALL_ID);
    }
    for (const filterID of matches) {
      if (this._hidden.has(filterID)) return filterID;
    }
    return null;
  }


  /**
   * Whether anything can be hidden now: a filter is off, or a range is set.
   * @return `true` if so
   */
  protected get _isFiltering(): boolean {
    return this._hidden.size > 0 || this._activeRanges.size > 0;
  }


  /**
   * Checks whether a given Entity would be hidden by the current filtering rules.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden (`level_layer` if it's outside the
   *   range of levels and layers, `dates` if it's outside the range of dates), or `null`
   */
  public isHiddenFeature(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    if (this._forceVisible.has(entity.id)) return null;
    return this._isOutOfRange(entity, graph, geometry, this._activeRanges) ?? this._isHiddenByFilter(entity, graph, geometry);
  }


  /**
   * Checks whether a filter that's off hides a given Entity.
   * Important note:  In OSM a feature can be several things, so there might be multiple matches.
   * A filter that's hidden hides everything it matched, so the feature is hidden if _any_ of them is.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  protected _isHiddenByFilter(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    if (!this._hidden.size) return null;
    if (!entity.version) return null;

    // skip - these match nothing
    if (!this.canMatch(entity, geometry)) return null;

    // The answer follows from what the entity matched and which filters are hidden, so it's kept
    // with the matches until either changes. (Vertices ask this of each parent way, on every pass.)
    const cached = this._cached(entity);
    if (cached.hiddenVersion === this._hiddenVersion) {    // done already
      return cached.hidden;
    }

    let hidden: FilterID | null = null;
    for (const filterID of this.getMatches(entity, graph, geometry)) {
      if (this._hidden.has(filterID)) {
        hidden = filterID;   // keep the first one
        break;
      }
    }

    cached.hidden = hidden;
    cached.hiddenVersion = this._hiddenVersion;
    return hidden;
  }


  /**
   * Checks whether a given Entity (not a vertex) is outside the ranges of levels and layers, or of dates, to show.
   * - One that doesn't say what floor it's on isn't hidden by the range for `level` alone.
   * - A new one is only hidden by a `level` or `layer` tag of its own. Without one, the user just
   *   drew it, and it would seem to be lost.
   * - One without dates is never hidden by the range of dates.
   * - The outline of a multipolygon or a boundary, without tags of its own, goes with the relation.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'area', 'relation')
   * @param ranges - The ranges to test
   * @return What hides it (`level_layer` or `dates`), or `null` if it's in all of them
   */
  protected _isOutOfRange(entity: OsmEntity, graph: Graph, geometry: GeometryType, ranges: Map<ActiveRangeID, FilterRange>): FilterID | null {
    if (!ranges.size) return null;
    if (!this.canMatch(entity, geometry)) return null;

    const own = this._rangesOf(entity);
    const isNew = !entity.version;
    if (!isNew && entity.type === 'way' && !entity.hasInterestingTags()) {
      const parents = this.getParents(entity, graph, geometry)
        .filter(parent => (parent as OsmRelation).isMultipolygon() || parent.tags.type === 'boundary');
      if (parents.length) {
        const answers = parents.map(parent => this._isOutOfRange(parent, graph, parent.geometry(graph) as GeometryType, ranges));
        return answers.every(Boolean) ? answers[0] : null;
      }
    }

    for (const [rangeID, range] of ranges) {
      if (rangeID !== 'date' && isNew && !own.hasLevel && !own.hasLayer) continue;
      const values = own[rangeID];
      if (values && !this._isInRange(values, range)) {
        return (rangeID === 'date') ? DATES_ID : RANGE_ID;
      }
    }
    return null;
  }


  /**
   * Whether any of a feature's levels, layers or dates is in a range.
   * @param values - The feature's levels, layers or dates
   * @param range - The range
   * @return `true` if one of them is, if only in part
   */
  protected _isInRange(values: NumberRange[], range: FilterRange): boolean {
    return values.some(([min, max]) => (range.max === null || min <= range.max) && (range.min === null || max >= range.min));
  }


  /**
   * Returns where and when an entity is, as far as its tags say. (It's kept until the entity is cleared.)
   * @param entity - The Entity to look up
   * @return Its levels, layers and dates
   */
  protected _rangesOf(entity: OsmEntity): EntityRanges {
    const cached = this._cached(entity);
    if (!cached.ranges) {
      const level = entity.levelRanges();
      const date = entity.dateRange();
      cached.ranges = {
        height: entity.heightRanges(),
        level: level,
        layer: entity.layerRanges(),
        hasLevel: !!level,
        hasLayer: !!entity.tags.layer,
        date: date && [date]
      };
    }
    return cached.ranges;
  }


  /**
   * Checks whether a given vertex would be hidden by the current filtering rules.
   * If a filter matches its tags, that decides: one that's hidden hides it, and one that's shown
   * shows it, even if its ways are hidden. Otherwise it's hidden with its ways.
   * (The filters that come with Rapid match no vertex, unless the user changes them.)
   * The same goes for a range of levels or layers, if the vertex has a `level` or `layer` of its own: an elevator
   * is shown on each of its floors, and an entrance on the first floor isn't shown with the ground.
   * And for a range of dates, if it has dates of its own.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenVertex(entity: OsmEntity, graph: Graph): FilterID | null {
    if (!this._isFiltering) return null;
    if (this._forceVisible.has(entity.id)) return null;

    // What it doesn't answer itself, its ways do
    let ranges = this._activeRanges;
    if (ranges.size) {
      const own = this._rangesOf(entity);
      const others = new Map<ActiveRangeID, FilterRange>();
      for (const [rangeID, range] of ranges) {
        const isOwn = (rangeID === 'date') ? !!own.date :
          (rangeID !== 'layer' && own.hasLevel) || (rangeID !== 'level' && own.hasLayer);
        if (!isOwn) {
          others.set(rangeID, range);
        } else if (!this._isInRange(own[rangeID]!, range)) {
          return (rangeID === 'date') ? DATES_ID : RANGE_ID;
        }
      }
      ranges = others;
    }

    let isShown = !entity.version || !this._hidden.size;    // by the filters
    if (!isShown) {
      for (const filterID of this.getMatches(entity, graph, 'vertex')) {
        if (this._hidden.has(filterID)) return filterID;
        isShown = true;
      }
    }
    return this._areWaysHidden(entity, graph, ranges, !isShown);
  }


  /**
   * Checks whether a given vertex would be hidden because of the ways it's on, whatever its own tags.
   * We only consider it hidden if _all_ of its parent ways are hidden.
   * (The map asks this about the vertices of a line that's selected or hovered: it shows them all.)
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenWithWays(entity: OsmEntity, graph: Graph): FilterID | null {
    if (!this._isFiltering) return null;
    if (this._forceVisible.has(entity.id)) return null;

    return this._areWaysHidden(entity, graph, this._activeRanges, !!entity.version);
  }


  /**
   * Checks whether all the ways that a vertex is on are hidden, by what the vertex goes by.
   * @param entity - The vertex
   * @param graph - Graph
   * @param ranges - The ranges that its ways answer for it
   * @param byFilters - Whether it's hidden with ways that a filter hides
   * @return What hides the first of its ways, or `null` if one is shown (or there are none)
   */
  protected _areWaysHidden(entity: OsmEntity, graph: Graph, ranges: Map<ActiveRangeID, FilterRange>, byFilters: boolean): FilterID | null {
    if (!ranges.size && !byFilters) return null;

    let hidden: FilterID | null = null;
    for (const parent of this.getParents(entity, graph, 'vertex')) {
      if (this._forceVisible.has(parent.id)) return null;

      const geometry = parent.geometry(graph) as GeometryType;
      const parentHidden = this._isOutOfRange(parent, graph, geometry, ranges) ??
        (byFilters ? this._isHiddenByFilter(parent, graph, geometry) : null);
      if (!parentHidden) return null;   // parent is not hidden
      hidden ??= parentHidden;          // keep the first one
    }
    return hidden;
  }


  /**
   * Checks whether a given entity is connected to a feature that is hidden
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return true/false
   */
  public hasHiddenConnections(entity: OsmEntity, graph: Graph): boolean {
    if (!this._isFiltering) return false;

    let childNodes: OsmEntity[];
    let connections: OsmEntity[];
    if (entity.type === 'midpoint') {
      childNodes = [graph.entity((entity as any).edge[0]), graph.entity((entity as any).edge[1])];
      connections = [];
    } else {
      childNodes = (entity as any).nodes ? graph.childNodes(entity as OsmWay) : [];
      connections = this.getParents(entity, graph, entity.geometry(graph) as GeometryType);
    }

    // Gather other parentWays connected to this entity's childnodes..
    for (const child of childNodes) {
      const parents = graph.parentWays(child);
      connections = utilArrayUnion(connections, parents);
    }

    return connections.some(other => this.isHidden(other, graph, other.geometry(graph) as GeometryType));
  }


  /**
   * Checks whether a given entity is hidden
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHidden(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    if (!this._isFiltering) return null;

    if (geometry === 'vertex') {
      return this.isHiddenVertex(entity, graph);
    } else {
      return this.isHiddenFeature(entity, graph, geometry);
    }
  }


  /**
   * Returns a result Array containing the non-hidden entities.
   * This function also gathers the stats about how many entities are
   * being filtered by the enabled filter rules.
   * It's for a pass over the whole scene. What changes in the scene after that goes through
   * `filterEntity()` and `leaveScene()`, so that the stats stay right.
   * @param entities - the Entities to test
   * @param graph - Graph
   * @return Array of non-hidden entities
   */
  public filterScene(entities: OsmEntity[], graph: Graph): OsmEntity[] {
    this._sceneHidden.clear();
    this._sceneCounts.clear();

    if (!this._isFiltering) return entities;  // no filters enabled

    const results: OsmEntity[] = [];
    for (const entity of entities) {
      const geometry = entity.geometry(graph) as GeometryType;
      if (!this.filterEntity(entity, graph, geometry)) {
        results.push(entity);
      }
    }

    return results;
  }


  /**
   * Checks whether an entity in the scene is hidden, as `isHidden()` does, and counts it for the stats.
   * It can be asked again whenever the entity may have changed: it's counted once.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public filterEntity(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    const filterID = this.isHidden(entity, graph, geometry);

    // don't count uninteresting vertices
    const isCounted = filterID && (geometry !== 'vertex' || entity.hasInterestingTags());
    this._countHidden(entity.id, isCounted ? filterID : null);
    return filterID;
  }


  /**
   * Stops counting an entity for the stats: it was deleted, or it's not in view anymore.
   * @param entityID - The entity
   */
  public leaveScene(entityID: EntityID): void {
    this._countHidden(entityID, null);
  }


  /**
   * Whether an entity is counted as hidden in the scene.
   * @param entityID - The entity
   * @return `true` if it is
   */
  public isHiddenInScene(entityID: EntityID): boolean {
    return this._sceneHidden.has(entityID);
  }


  /**
   * The entities in the scene that are hidden, as far as they're counted for the stats.
   * @return Their IDs (a copy)
   */
  public get sceneHiddenIDs(): EntityID[] {
    return [...this._sceneHidden.keys()];
  }


  /**
   * Remembers what hides an entity in the scene, and keeps the counts.
   * @param entityID - The entity
   * @param filterID - What hides it, or `null` if nothing does
   */
  protected _countHidden(entityID: EntityID, filterID: FilterID | null): void {
    const before = this._sceneHidden.get(entityID) ?? null;
    if (before === filterID) return;

    const counts = this._sceneCounts;
    if (before) {
      counts.set(before, counts.get(before)! - 1);
    }
    if (filterID) {
      counts.set(filterID, (counts.get(filterID) ?? 0) + 1);
      this._sceneHidden.set(entityID, filterID);
    } else {
      this._sceneHidden.delete(entityID);
    }
  }


  /**
   * Adds the given entityIDs to the `_forceVisible` Set
   * This is usually done temporarily so that users can see stuff as they edit
   * that might otherwise be hidden
   * @param entityIDs - Array of Entity ids
   */
  public forceVisible(entityIDs: EntityID[]): void {
    const context = this.context;
    const editor = context.systems.editor;
    const gfx = context.systems.gfx;     // optional

    const before = this._forceVisible;
    this._forceVisible = new Set<EntityID>();

    if (!editor) return;
    const graph = editor.staging.graph!;

    for (const entityID of entityIDs) {
      this._forceVisible.add(entityID);

      const entity = graph.hasEntity(entityID) as any;
      if (entity?.type === 'relation') {  // include relation members (one level deep)
        for (const member of entity.members) {
          this._forceVisible.add(member.id);
        }
      }
    }

    // Tell the map which entities this shows, or lets be hidden again, and their nodes with them.
    // (Only if a filter hides anything: otherwise this changes nothing on the map.)
    const scene = gfx?.scene;
    if (!scene || !this._isFiltering) return;

    const changedIDs = new Set<EntityID>();
    for (const [ids, others] of [[before, this._forceVisible], [this._forceVisible, before]]) {
      for (const entityID of ids) {
        if (others.has(entityID)) continue;
        changedIDs.add(entityID);
        const entity = graph.hasEntity(entityID);
        if (entity?.type === 'way') {
          for (const nodeID of (entity as OsmWay).nodes) {
            changedIDs.add(nodeID);
          }
        }
      }
    }
    if (changedIDs.size) {
      scene.dataChanged('osm', [...changedIDs]);   // (and asks for a frame)
    }
  }


  /**
   * Returns what's known about an entity, starting an empty record if there isn't one.
   * @param entity - The Entity to look up
   * @return The entity's cached data
   */
  protected _cached(entity: OsmEntity): EntityCache {
    let cached = this._cache.get(entity);
    if (!cached) {
      cached = { parents: null, matches: null, hidden: null, hiddenVersion: -1, ranges: null };
      this._cache.set(entity, cached);
    }
    return cached;
  }


  /**
   * Respond to any changes appearing in the url hash.
   * Filters the user puts in the url override the settings, without being saved.
   * (When `disable_features` goes away, the filters stay as they are.)
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    const urlhash = this.context.systems.urlhash;

    // disable_features
    // (Not if it was dropped since, by a change made while the same url was being read)
    const newDisable = currParams.get('disable_features');
    const oldDisable = prevParams.get('disable_features');
    if (newDisable !== undefined && newDisable !== oldDisable && urlhash?.getParam('disable_features') === newDisable) {
      const vals = utilExtractValues(newDisable).filter(Boolean);
      const toDisableIDs = new Set<FilterID>(vals);

      let didChange = false;
      for (const [filterID, filter] of this._filters) {
        if (!filter.isBuiltin) continue;   // (a link says nothing about the user's own filters)
        if (filter.enabled && toDisableIDs.has(filterID)) {
          filter.enabled = false;
          didChange = true;
        } else if (!filter.enabled && !toDisableIDs.has(filterID)) {
          filter.enabled = true;
          didChange = true;
        }
      }

      if (didChange) {
        this._filterChanged();
      }
    }
  }


  /**
   * Reads the disabled filterIDs from settings, which hide boundaries by default.
   * @return Array of disabled filterIDs
   */
  protected _readDisabledFilters(): FilterID[] {
    const settings = this.context.systems.settings;
    const toHide = settings?.get('filters.disabledFilters') ?? DEFAULT_DISABLED;
    this._knownSaved = toHide;
    return utilExtractValues(toHide).filter(Boolean);
  }


  /**
   * Called when settings change. A sync may have brought the disabled filters from another
   * browser; take them, so that the next toggle doesn't send this browser's old list back.
   * While a link's `disable_features` is in the url, it wins.  This system's own saves are skipped:
   * after a link's filters leave the url, the map may still show some of them, which aren't saved.
   */
  protected _settingsChanged(): void {
    const settings = this.context.systems.settings;
    const urlhash = this.context.systems.urlhash;

    if (urlhash?.hasParam('disable_features')) return;
    if ((settings?.get('filters.disabledFilters') ?? DEFAULT_DISABLED) === this._knownSaved) return;

    const toHide = new Set<FilterID>(this._readDisabledFilters());
    let didChange = false;
    for (const [filterID, filter] of this._filters) {
      if (!filter.isBuiltin) continue;   // (kept in `DatabaseSystem`)
      const enabled = !toHide.has(filterID);
      if (filter.enabled !== enabled) {
        filter.enabled = enabled;
        didChange = true;
      }
    }

    if (didChange) {
      this._filterChanged();
    }
  }


  /**
   * Reads the filters from the `DatabaseSystem` `filters` store, and puts the ones that come with Rapid
   * there if they aren't yet (the first time, or when a new version of Rapid has more of them).
   * Without `DatabaseSystem` there are only Rapid's own. Errors are logged; those are there anyway.
   * @return Promise resolved when the filters have been read
   */
  protected async _readFiltersAsync(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional

    if (database) {
      try {
        const missingIDs = new Set<FilterID>(BUILTIN_IDS);
        for (const record of await database.getAll<FilterRecord>('filters')) {
          missingIDs.delete(record.id);

          const isBuiltin = BUILTIN_IDS.includes(record.id);
          if (record.isDeleted) {
            this._filters.delete(record.id);
            continue;
          } else if (!isBuiltin && typeof record.formula !== 'string') {
            continue;   // it came with another version of Rapid
          }

          const filter = this._filters.get(record.id) ?? new Filter(record.id, this.environment);
          filter.name = record.name;
          filter.description = record.description;
          filter.userFormula = record.formula;
          filter.createdAt = record.createdAt;
          if (!isBuiltin) {
            filter.enabled = record.enabled ?? true;
          }
          this._filters.set(record.id, filter);
        }
        await Promise.all([...missingIDs].map(filterID => this._writeFilterAsync(filterID)));
      } catch (err) {
        console.error(`Couldn't read the saved filters:  `, err);  // eslint-disable-line no-console
      }
    }

    this._sortFilters();
    this._readFormulas();
  }


  /**
   * Writes a filter to the `DatabaseSystem` `filters` store as it is now, if available. One that's
   * gone is deleted there too, or marked as deleted if it comes with Rapid.
   * @param filterID - The filter to write
   * @return Promise resolved when the filter has been written
   */
  protected async _writeFilterAsync(filterID: FilterID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;   // optional
    if (!database) return;

    const filter = this._filters.get(filterID);
    try {
      if (!filter && !BUILTIN_IDS.includes(filterID)) {
        await database.delete('filters', filterID);
        return;
      }
      const record: FilterRecord = {
        id: filterID,
        name: filter?.name ?? null,
        description: filter?.description ?? null,
        formula: filter?.userFormula ?? null,
        createdAt: filter?.createdAt ?? 0,
        updatedAt: Date.now()
      };
      if (!filter) {
        record.isDeleted = true;
      } else if (!filter.isBuiltin) {
        record.enabled = filter.enabled;
      }
      await database.put('filters', record);
    } catch (err) {
      console.error(`Couldn't save filter ${filterID}:  `, err);  // eslint-disable-line no-console
    }
  }


  /**
   * Called whenever the enabled/disabled filters change, or the ranges of levels and layers, or of dates.
   * Used to push changes in state to the settings, then trigger a redraw, and emit a 'filterchange' event.
   * The filters aren't written to the url: a link's `disable_features` stays there only until the
   * filters no longer match it, and then it's dropped (see `API.md`).
   * @param changedIDs - The filters the user changed. Only these are saved to settings, so the
   *   filters a link decided for this session don't replace the user's others. (The user's own
   *   filters are saved in `DatabaseSystem`, and a link says nothing about them.)
   */
  protected _filterChanged(changedIDs: FilterID[] = []): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // gather hidden
    this._hiddenVersion++;
    this._hidden = new Set<FilterID>();
    const builtinHidden = new Set<FilterID>();   // without the user's own filters
    for (const [filterID, filter] of this._filters) {
      if (!filter.enabled) {
        this._hidden.add(filterID);
        if (filter.isBuiltin) builtinHidden.add(filterID);
      }
    }

    this._activeRanges = new Map<ActiveRangeID, FilterRange>();
    const ranges: [ActiveRangeID, FilterRange][] = this.rangeIDs.map(rangeID => [rangeID, this.getRange(rangeID)]);
    ranges.push(['date', this._readDates(this._dateRange)]);
    for (const [rangeID, range] of ranges) {
      if (range.min !== null || range.max !== null) {
        this._activeRanges.set(rangeID, range);
      }
    }

    // drop the url's filters once they no longer match (filterIDs it names that don't exist are ignored)
    const urlHidden = urlhash?.getParam('disable_features');
    if (urlHidden !== undefined) {
      const urlIDs = new Set<FilterID>(utilExtractValues(urlHidden).filter(filterID => this._filters.get(filterID)?.isBuiltin));
      if (urlIDs.size !== builtinHidden.size || [...urlIDs].some(filterID => !builtinHidden.has(filterID))) {
        urlhash?.setParam('disable_features', null);
      }
    }

    // save the user's own filters
    const builtinIDs: FilterID[] = [];
    for (const filterID of changedIDs) {
      if (this._filters.get(filterID)?.isBuiltin) {
        builtinIDs.push(filterID);
      } else {
        this._writeFilterAsync(filterID);
      }
    }

    // update settings
    if (builtinIDs.length) {
      const saved = new Set<FilterID>(this._readDisabledFilters());
      for (const filterID of builtinIDs) {
        if (this._filters.get(filterID)?.enabled) {
          saved.delete(filterID);
        } else {
          saved.add(filterID);
        }
      }
      this._knownSaved = [...saved].join(',');
      settings?.set('filters.disabledFilters', this._knownSaved);
    }

    gfx?.immediateRedraw('osm');   // (only the OSM layer is filtered)
    this.emit('filterchange');
  }


  // contains a past/future tag, but not in active use as a road/path/cycleway/etc..
  /**
   * Matches features with a lifecycle (past/future) prefix that are not in active use.
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a past/future lifecycle feature
   */
  protected _isPastFuture(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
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
}
