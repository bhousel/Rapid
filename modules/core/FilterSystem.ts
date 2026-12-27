import { AbstractSystem } from './AbstractSystem.ts';
import { Expression, NO_LISTS } from '../lib/Expression.ts';
import { FilterFormula } from '../lib/FilterFormula.ts';
import { utilArrayUnion } from '../util/array.ts';
import { utilExtractValues } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { Difference } from '../lib/Difference.ts';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { FilterFormulaValues } from '../lib/FilterFormula.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity, OsmRelation, OsmTags, OsmWay } from '../data/index.ts';


/** Filter match function signature */
type FilterMatchFn = (tags: OsmTags, geometry?: GeometryType) => boolean;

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
}

/** A preset-like object for isHiddenPreset */
interface PresetLike {
  tags?: OsmTags;
  setTags: (tags: OsmTags, geometry: GeometryType) => OsmTags;
}

/** A filter that the user wrote, in plain JSON types */
export interface CustomFilterProps {
  /** The filter's ID, `custom-…` */
  id: FilterID;
  /** What the user calls it */
  name: string;
  /** What it's for, in the user's words: its tooltip in the list of filters */
  description: string;
  /** Its formula, in CEL: which features belong to it (see `FilterFormula`) */
  formula: string;
  /** `true` = shown, `false` = hidden */
  enabled: boolean;
  /** When it was made (ms since epoch): the filters are listed in this order */
  createdAt: number;
}

/** A filter that the user wrote, in the `DatabaseSystem` `filters` store */
export interface FilterRecord extends CustomFilterProps {
  /** When the record was last written (ms since epoch) */
  updatedAt: number;
}

/**
 * A filter with a match function, enabled state, and count.
 */
class Filter {
  /** The match function that tests tags and geometry */
  public match: FilterMatchFn;
  /** true = shown, false = hidden */
  public enabled: boolean;
  /** Number of objects currently filtered */
  public count: number;
  /**
   * What hiding this filter hides: `true` = everything it matched, `false` = only what matched no
   * filter that's shown. (The user's own filters are `true`, see `design/filter-system.md` section 7.)
   */
  public hidesAll: boolean;

  /**
   * @param  fn  The match function for this Filter
   */
  public constructor(fn: FilterMatchFn) {
    this.match = fn;
    this.enabled = true;
    this.count = 0;
    this.hidesAll = false;
  }
}

/**
 * A filter that the user wrote: it matches what its formula gives `true` for.
 */
class CustomFilter extends Filter {
  /** The filter's ID */
  public id: FilterID;
  /** What the user calls it */
  public name: string;
  /** What it's for, in the user's words */
  public description: string;
  /** Its formula, parsed */
  public formula: FilterFormula;
  /** When it was made (ms since epoch) */
  public createdAt: number;

  /**
   * @param props - The filter's properties
   * @param environment - The environment to parse its formula in
   */
  public constructor(props: CustomFilterProps, environment: ExpressionEnvironment) {
    super((tags, geometry) => this.formula.matches({ tags: { ...tags }, geometry: geometry! }));
    this.id = props.id;
    this.name = props.name;
    this.description = props.description;
    this.formula = new FilterFormula(props.formula, environment);
    this.createdAt = props.createdAt;
    this.enabled = props.enabled;
    this.hidesAll = true;
  }

  /**
   * Returns the filter's properties, in plain JSON types.
   * @return The filter's properties
   */
  public toJSON(): CustomFilterProps {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      formula: this.formula.expression.text,
      enabled: this.enabled,
      createdAt: this.createdAt
    };
  }
}


/**
 * `FilterSystem` maintains matching and filtering rules.
 * Each `Filter` is basically a filter function that returns true if an entity matches.
 * The code in here is relatively "hot", as it gets run against every entity.
 * See `design/filter-system.md` for how it works, what it costs, and where it's heading.
 *
 * Beside its own filters are the ones that the user wrote, as formulas. They're kept in the
 * `DatabaseSystem` `filters` store, in this browser only, with whether each is enabled.
 *
 * Events available:
 * - `filterchange`   Fires whenever user changes the enabled/disabled filters, or a filter of their own
 */
export class FilterSystem extends AbstractSystem {

  /** Map of filterID to Filter: Rapid's own, then the user's (each a `CustomFilter`) */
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
  /** The environment that the user's formulas are parsed in, and the schema's lists it was made with */
  protected _environment: { lists: Record<string, string[]>, environment: ExpressionEnvironment } | null;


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

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._filterChanged = this._filterChanged.bind(this);
    this._settingsChanged = this._settingsChanged.bind(this);
    this._merged = this._merged.bind(this);
    this._schemaChanged = this._schemaChanged.bind(this);
    this._stagingChanged = this._stagingChanged.bind(this);

    // hardcode the filters for now
    this._filters.set('points',          new Filter(this._isPoint.bind(this)));
    this._filters.set('traffic_roads',   new Filter(this._isTrafficRoad.bind(this)));
    this._filters.set('service_roads',   new Filter(this._isServiceRoad.bind(this)));
    this._filters.set('paths',           new Filter(this._isPath.bind(this)));
    this._filters.set('buildings',       new Filter(this._isBuilding.bind(this)));
    this._filters.set('building_parts',  new Filter(this._isBuildingPart.bind(this)));
    this._filters.set('indoor',          new Filter(this._isIndoor.bind(this)));
    this._filters.set('landuse',         new Filter(this._isLanduse.bind(this)));
    this._filters.set('boundaries',      new Filter(this._isBoundary.bind(this)));
    this._filters.set('water',           new Filter(this._isWater.bind(this)));
    this._filters.set('rail',            new Filter(this._isRail.bind(this)));
    this._filters.set('pistes',          new Filter(this._isPiste.bind(this)));
    this._filters.set('aerialways',      new Filter(this._isAerialway.bind(this)));
    this._filters.set('power',           new Filter(this._isPower.bind(this)));
    this._filters.set('past_future',     new Filter(this._isPastFuture.bind(this)));
    this._filters.set('others',          new Filter(this._isOther.bind(this)));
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
    settings?.registerSync(['filters.disabledFilters']);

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
        return this._readCustomFiltersAsync();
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
      if (filter && !(filter instanceof CustomFilter)) {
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
   * The environment that the user's formulas are parsed in: with the schema's lists, as `lists`, and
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
   * Returns what to call a filter: the user's name for one of their own (or its formula, if they
   * gave it no name), else its localized name.
   * @param filterID - FilterID to name
   * @return The filter's name
   */
  public displayName(filterID: FilterID): string {
    const context = this.context;
    const l10n = context.systems.l10n;   // optional

    const filter = this._filters.get(filterID);
    if (filter instanceof CustomFilter) return filter.name || filter.formula.expression.text;
    return l10n?.t(`filters.${filterID}.description`) ?? filterID;
  }


  /**
   * Returns one of the user's own filters.
   * @param filterID - FilterID to look up
   * @return The filter's properties, or `null` if it isn't one of the user's
   */
  public getCustomFilter(filterID: FilterID): CustomFilterProps | null {
    const filter = this._filters.get(filterID);
    return (filter instanceof CustomFilter) ? filter.toJSON() : null;
  }


  /**
   * Saves one of the user's own filters: a new one, or changes to the one with its ID. It's written
   * to the `DatabaseSystem` `filters` store (if available).
   * @param props - The filter's properties. One that's left out stays as it was (or gets a default,
   *   for a new filter: a new ID, no name, description or formula, and enabled).
   * @return Promise resolved with the filter's ID when the filter has been written
   * @throws Error if the ID is that of one of Rapid's filters
   */
  public async saveCustomFilterAsync(props: Partial<CustomFilterProps>): Promise<FilterID> {
    const filterID = props.id ?? `custom-${crypto.randomUUID()}`;
    const existing = this._filters.get(filterID);
    if (existing && !(existing instanceof CustomFilter)) {
      throw new Error(`FilterSystem: ${filterID} is not a custom filter`);
    }

    const before = existing?.toJSON();
    const after: CustomFilterProps = {
      id: filterID,
      name: props.name ?? before?.name ?? '',
      description: props.description ?? before?.description ?? '',
      formula: props.formula ?? before?.formula ?? '',
      enabled: props.enabled ?? before?.enabled ?? true,
      createdAt: props.createdAt ?? before?.createdAt ?? Date.now()
    };

    this._filters.set(filterID, new CustomFilter(after, this.environment));   // (a filter that's there keeps its place)
    if (after.formula !== before?.formula) {
      this._forgetMatches();
    }
    this._filterChanged();
    await this._writeCustomFilterAsync(filterID);
    return filterID;
  }


  /**
   * Deletes one of the user's own filters.
   * @param filterID - FilterID to delete
   * @return Promise resolved when the filter has been deleted from `DatabaseSystem`
   */
  public async deleteCustomFilterAsync(filterID: FilterID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    if (!(this._filters.get(filterID) instanceof CustomFilter)) return;

    this._filters.delete(filterID);
    this._forgetMatches();
    this._filterChanged();

    try {
      await database?.delete('filters', filterID);
    } catch (err) {
      console.error(`Couldn't delete filter ${filterID}:  `, err);  // eslint-disable-line no-console
    }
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


// stats are gathered by `filterScene()` now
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
        count:   filter.count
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
   * The schema changed (`SchemaSystem`'s `schemachange`), and with it the rulesets and lists that the
   * filters match by. (`MapSystem` draws the map again.)
   */
  protected _schemaChanged(): void {
    const environment = this.environment;
    for (const filter of this._filters.values()) {
      if (filter instanceof CustomFilter) {
        filter.formula = new FilterFormula(filter.formula.expression.text, environment);
      }
    }
    this._forgetMatches();
  }


  /**
   * Returns `true` if an entity is one that the filters are tried on.
   * @param entity - The Entity to test
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return `false` if it matches no filter, whatever its tags
   */
  public canMatch(entity: OsmEntity, geometry: GeometryType): boolean {
    // only the user's own filters are tried on a vertex, and only if it has tags that say something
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
    const isVertex = (geometry === 'vertex');
    const parents = isVertex ? [] : (cached.parents || this.getParents(entity, graph, geometry));
    if (parents.length) {
      for (const parent of parents) {
        const pmatches = this._cache.get(parent)?.matches;
        if (pmatches) continue;  // parent matching was done already
        this.getMatches(parent, graph, parent.geometry(graph) as GeometryType);  // recurse up
      }
    }

    let matches = new Set<FilterID>();
    let values: FilterFormulaValues | null = null;   // for the user's filters, which come after Rapid's
    for (const [filterID, filter] of this._filters) {
      if (filter instanceof CustomFilter) {
        values ??= { tags: { ...entity.tags }, geometry: geometry };
        if (filter.formula.matches(values)) {
          matches.add(filterID);
        }
        continue;
      }
      if (isVertex) continue;

      if (filterID === 'others') {     // 'others' matches last
        if (matches.size) continue;    // skip if we matched something better already

        // Handle situations where a way should match whatever its parent relation matched.
        // - hasn't matched other 'interesting' filters AND
        //   - belongs only to a single multipolygon relation  OR
        //   - belongs only to boundary relations
        // see iD#2548, iD#2887
        if (entity.type === 'way' && (
          (parents.length === 1 && (parents[0] as OsmRelation).isMultipolygon?.()) ||
          (parents.length > 0 && parents.every(parent => parent.tags.type === 'boundary'))
        )) {
          const pmatches = this._cache.get(parents[0])?.matches;
          if (pmatches) {
            matches = new Set(pmatches);  // copy
            continue;
          }
        }
      }

      if (filter.match(entity.tags, geometry)) {
        matches.add(filterID);
      }
    }

    cached.matches = matches;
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

    // The user's filters come first: one that's hidden hides it whatever else it matches, and one that's
    // shown shows it. (They aren't tried on a vertex with no tags, see `canMatch`.)
    let isShown = false;
    if (geometry !== 'vertex' || Object.keys(tags).length) {
      for (const [filterID, filter] of this._filters) {
        if (!(filter instanceof CustomFilter) || !filter.match(tags, geometry)) continue;
        if (this._hidden.has(filterID)) return filterID;
        isShown = true;
      }
    }
    if (isShown) return null;

    for (const [filterID, filter] of this._filters) {
      if (filter instanceof CustomFilter) continue;
      if (filter.match(tags, geometry)) {
        if (this._hidden.has(filterID)) {
          return filterID;
        }
        return null;
      }
    }
    return null;
  }


  /**
   * Checks whether a given Entity would be hidden by the current filtering rules.
   * Important note:  In OSM a feature can be several things, so there might be multiple matches.
   * We only consider a feature hidden of _all_ of the matched rules are hidden,
   *  or if any of them hides everything it matched (see `Filter.hidesAll`).
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenFeature(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    if (!this._hidden.size) return null;
    if (!entity.version) return null;
    if (this._forceVisible.has(entity.id)) return null;

    // skip - these match nothing
    if (!this.canMatch(entity, geometry)) return null;

    // The answer follows from what the entity matched and which filters are hidden, so it's kept
    // with the matches until either changes. (Vertices ask this of each parent way, on every pass.)
    const cached = this._cached(entity);
    if (cached.hiddenVersion === this._hiddenVersion) {    // done already
      return cached.hidden;
    }

    let hidden: FilterID | null = null;
    let isShown = false;
    for (const filterID of this.getMatches(entity, graph, geometry)) {
      if (!this._hidden.has(filterID)) {
        isShown = true;
      } else if (this._filters.get(filterID)?.hidesAll) {
        hidden = filterID;
        isShown = false;
        break;
      } else {
        hidden ??= filterID;   // keep the first one
      }
    }
    if (isShown) hidden = null;

    cached.hidden = hidden;
    cached.hiddenVersion = this._hiddenVersion;
    return hidden;
  }


  /**
   * Checks whether a given vertex would be hidden by the current filtering rules.
   * If it has tags, the user's own filters come first: one that's hidden hides it, and one that's
   * shown shows it, even if its ways are hidden. Otherwise it's hidden with its ways.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenVertex(entity: OsmEntity, graph: Graph): FilterID | null {
    if (!this._hidden.size) return null;
    if (!entity.version) return null;
    if (this._forceVisible.has(entity.id)) return null;

    let isShown = false;
    for (const filterID of this.getMatches(entity, graph, 'vertex')) {
      if (this._hidden.has(filterID)) return filterID;
      isShown = true;
    }
    if (isShown) return null;

    return this.isHiddenWithWays(entity, graph);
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
    if (!this._hidden.size) return null;
    if (!entity.version) return null;
    if (this._forceVisible.has(entity.id)) return null;

    const parents = this.getParents(entity, graph, 'vertex');
    if (!parents.length) return null;

    let filterID: FilterID | null = null;
    for (const parent of parents) {
      const parentFilterID = this.isHidden(parent, graph, parent.geometry(graph) as GeometryType);
      if (!parentFilterID) return null;  // parent is not hidden
      if (!filterID) filterID = parentFilterID;  // keep the first one
    }
    return filterID;
  }


  /**
   * Checks whether a given entity is connected to a feature that is hidden
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return true/false
   */
  public hasHiddenConnections(entity: OsmEntity, graph: Graph): boolean {
    if (!this._hidden.size) return false;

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
    if (!this._hidden.size) return null;
    if (!entity.version) return null;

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
   * @param entities - the Entities to test
   * @param graph - Graph
   * @return Array of non-hidden entities
   */
  public filterScene(entities: OsmEntity[], graph: Graph): OsmEntity[] {
    for (const filter of this._filters.values()) {
      filter.count = 0;
    }

    if (!this._hidden.size) return entities;  // no filters enabled

    const results: OsmEntity[] = [];
    for (const entity of entities) {
      const geometry = entity.geometry(graph) as GeometryType;
      const filterID = this.isHidden(entity, graph, geometry);
      if (filterID) {
        // don't count uninteresting vertices
        const ignore = (geometry === 'vertex' && !entity.hasInterestingTags());
        if (!ignore) {
          const filter = this._filters.get(filterID);
          if (filter) filter.count++;
        }
      } else {
        results.push(entity);
      }
    }

    return results;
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
    if (!scene || !this._hidden.size) return;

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
      cached = { parents: null, matches: null, hidden: null, hiddenVersion: -1 };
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
        if (filter instanceof CustomFilter) continue;   // (a link says nothing about the user's own filters)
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
    const toHide = settings?.get('filters.disabledFilters') ?? 'boundaries';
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
    if ((settings?.get('filters.disabledFilters') ?? 'boundaries') === this._knownSaved) return;

    const toHide = new Set<FilterID>(this._readDisabledFilters());
    let didChange = false;
    for (const [filterID, filter] of this._filters) {
      if (filter instanceof CustomFilter) continue;   // (kept in `DatabaseSystem`)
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
   * Reads the user's own filters from the `DatabaseSystem` `filters` store.
   * Without `DatabaseSystem` there are none to read. Errors are logged; the filters just won't appear.
   * @return Promise resolved when the filters have been read
   */
  protected async _readCustomFiltersAsync(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;
    if (!database) return;

    try {
      const records = await database.getAll<FilterRecord>('filters');
      records.sort((a, b) => a.createdAt - b.createdAt);
      for (const record of records) {
        this._filters.set(record.id, new CustomFilter(record, this.environment));
      }
    } catch (err) {
      console.error(`Couldn't read the saved filters:  `, err);  // eslint-disable-line no-console
    }
  }


  /**
   * Writes one of the user's own filters to the `DatabaseSystem` `filters` store, if available.
   * @param filterID - The filter to write
   * @return Promise resolved when the filter has been written
   */
  protected async _writeCustomFilterAsync(filterID: FilterID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    const props = this.getCustomFilter(filterID);
    if (!database || !props) return;

    try {
      const record: FilterRecord = { ...props, updatedAt: Date.now() };
      await database.put('filters', record);
    } catch (err) {
      console.error(`Couldn't save filter ${filterID}:  `, err);  // eslint-disable-line no-console
    }
  }


  /**
   * Called whenever the enabled/disabled filters change.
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
    const ownHidden = new Set<FilterID>();   // without the user's custom filters
    for (const [filterID, filter] of this._filters) {
      if (!filter.enabled) {
        this._hidden.add(filterID);
        if (!(filter instanceof CustomFilter)) ownHidden.add(filterID);
      }
    }

    // drop the url's filters once they no longer match (filterIDs it names that don't exist are ignored)
    const urlHidden = urlhash?.getParam('disable_features');
    if (urlHidden !== undefined) {
      const urlIDs = new Set<FilterID>(utilExtractValues(urlHidden).filter(filterID => this._filters.has(filterID) && !this.getCustomFilter(filterID)));
      if (urlIDs.size !== ownHidden.size || [...urlIDs].some(filterID => !ownHidden.has(filterID))) {
        urlhash?.setParam('disable_features', null);
      }
    }

    // save the user's custom filters
    const ownIDs: FilterID[] = [];
    for (const filterID of changedIDs) {
      if (this._filters.get(filterID) instanceof CustomFilter) {
        this._writeCustomFilterAsync(filterID);
      } else {
        ownIDs.push(filterID);
      }
    }

    // update settings
    if (ownIDs.length) {
      const saved = new Set<FilterID>(this._readDisabledFilters());
      for (const filterID of ownIDs) {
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


  // matchers

  /**
   * Matches point features.
   * @param tags - The feature's OSM tags
   * @param geometry - The feature's resolved geometry type
   * @return  `true` if the feature is a point
   */
  protected _isPoint(tags: OsmTags, geometry?: GeometryType): boolean {
    return geometry === 'point';
  }

  /**
   * Matches major vehicular roads (the 'major_vehicular' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a traffic road
   */
  protected _isTrafficRoad(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('major_vehicular')?.match(tags);
  }

  /**
   * Matches minor/service roads (the 'minor_vehicular' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a service road
   */
  protected _isServiceRoad(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('minor_vehicular')?.match(tags);
  }

  /**
   * Matches paths and footways (the 'path_highway' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a path
   */
  protected _isPath(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('path_highway')?.match(tags);
  }

  /**
   * Matches buildings (the 'filter_building' ruleset), excluding past/future lifecycle features.
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a building
   */
  protected _isBuilding(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_building')?.match(tags) && !this._isPastFuture(tags);
  }

  /**
   * Matches building parts (the 'filter_building_part' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a building part
   */
  protected _isBuildingPart(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_building_part')?.match(tags);
  }

  /**
   * Matches indoor features (the 'filter_indoor' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is an indoor feature
   */
  protected _isIndoor(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_indoor')?.match(tags);
  }

  /**
   * Matches landuse areas (the 'filter_landuse' ruleset), excluding past/future lifecycle features.
   * @param tags - The feature's OSM tags
   * @param geometry - The feature's resolved geometry type
   * @return  `true` if the feature is a landuse area
   */
  protected _isLanduse(tags: OsmTags, geometry?: GeometryType): boolean {
    if (geometry !== 'area') return false;
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_landuse')?.match(tags) && !this._isPastFuture(tags);
  }

  /**
   * Matches boundaries (the 'filter_boundary' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a boundary
   */
  protected _isBoundary(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_boundary')?.match(tags);
  }

  /**
   * Matches water features (the 'filter_water' ruleset), excluding past/future lifecycle features.
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a water feature
   */
  protected _isWater(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_water')?.match(tags) && !this._isPastFuture(tags);
  }

  /**
   * Matches railways (the 'filter_rail' ruleset), excluding past/future lifecycle features.
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a railway
   */
  protected _isRail(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_rail')?.match(tags) && !this._isPastFuture(tags);
  }

  /**
   * Matches ski pistes (the 'filter_piste' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a piste
   */
  protected _isPiste(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_piste')?.match(tags);
  }

  /**
   * Matches aerialways (the 'filter_aerialway' ruleset).
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is an aerialway
   */
  protected _isAerialway(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_aerialway')?.match(tags);
  }

  /**
   * Matches power infrastructure (the 'filter_power' ruleset), excluding past/future lifecycle features.
   * @param tags - The feature's OSM tags
   * @return  `true` if the feature is a power feature
   */
  protected _isPower(tags: OsmTags): boolean {
    const schema = this.context.systems.schema;
    return !!schema?.getScope('osm')?.rulesets.get('filter_power')?.match(tags) && !this._isPastFuture(tags);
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

  // Lines or areas that don't match another feature filter.
  // IMPORTANT: The 'others' feature must be the last one defined,
  // so that code in getMatches can skip this test if someting else was matched.
  /**
   * Matches lines or areas that didn't match any other feature filter.
   * @param tags - The feature's OSM tags
   * @param geometry - The feature's resolved geometry type
   * @return  `true` if the feature is an uncategorized line or area
   */
  protected _isOther(tags: OsmTags, geometry?: GeometryType): boolean {
    return (geometry === 'line' || geometry === 'area');
  }
}
