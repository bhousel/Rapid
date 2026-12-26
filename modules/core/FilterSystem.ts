import { AbstractSystem } from './AbstractSystem.ts';
import { utilArrayUnion } from '../util/array.ts';
import { utilExtractValues } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { Difference } from '../lib/Difference.ts';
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
   * @param  fn  The match function for this Filter
   */
  public constructor(fn: FilterMatchFn) {
    this.match = fn;
    this.enabled = true;
    this.count = 0;
  }
}


/**
 * `FilterSystem` maintains matching and filtering rules.
 * Each `Filter` is basically a filter function that returns true if an entity matches.
 * The code in here is relatively "hot", as it gets run against every entity.
 * See `design/filter-system.md` for how it works, what it costs, and where it's heading.
 *
 * Events available:
 * - `filterchange`   Fires whenever user changes the enabled/disabled filters
 */
export class FilterSystem extends AbstractSystem {

  /** Map of filterID to Filter */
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


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'filters';
    this.requiredDependencies = new Set<SystemID>(['editor']);
    this.optionalDependencies = new Set<SystemID>(['gfx', 'settings', 'urlhash']);

    this._filters = new Map<FilterID, Filter>();
    this._hidden = new Set<FilterID>();
    this._forceVisible = new Set<EntityID>();
    this._cache = new WeakMap<OsmEntity, EntityCache>();
    this._hiddenVersion = 0;
    this._knownSaved = '';

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._filterChanged = this._filterChanged.bind(this);
    this._settingsChanged = this._settingsChanged.bind(this);
    this._merged = this._merged.bind(this);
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
    const editor = context.systems.editor!;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Settings that follow the user to other browsers
    settings?.registerSync(['filters.disabledFilters']);

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [ settings?.initAsync(), urlhash?.initAsync() ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        // What's matched for an entity can change when data arrives (a relation gains members)
        // and when it's edited: forget it then.
        editor.on('merge', this._merged);
        editor.on('stagingchange', this._stagingChanged);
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
      this._hidden.add(filterID);
      const filter = this._filters.get(filterID);
      if (filter) {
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
   * Matches a single entity against the filters
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return A Set containing the matched filterIDs
   */
  public getMatches(entity: OsmEntity, graph: Graph, geometry: GeometryType): Set<FilterID> {
    // skip - vertexes are hidden based on whatever filters their parent ways have matched
    if (geometry === 'vertex') return new Set();
    // skip - most relations don't have a geometry worth checking
    // (note that multipolygons are considered 'area' geometry not 'relation')
    if (geometry === 'relation' && entity.tags.type !== 'boundary') return new Set();

    const cached = this._cached(entity);
    if (cached.matches) {    // done already
      return cached.matches;
    }

    // If this entity has parents, make sure the parents are matched first.
    // see iD#2548, iD#2887
    const parents = cached.parents || this.getParents(entity, graph, geometry);
    if (parents.length) {
      for (const parent of parents) {
        const pmatches = this._cache.get(parent)?.matches;
        if (pmatches) continue;  // parent matching was done already
        this.getMatches(parent, graph, parent.geometry(graph) as GeometryType);  // recurse up
      }
    }

    let matches = new Set<FilterID>();
    for (const [filterID, filter] of this._filters) {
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
    for (const [filterID, filter] of this._filters) {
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
   * We only consider a feature hidden of _all_ of the matched rules are hidden.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @param geometry - geometry of the Entity ('point', 'line', 'vertex', 'area', 'relation')
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenFeature(entity: OsmEntity, graph: Graph, geometry: GeometryType): FilterID | null {
    if (!this._hidden.size) return null;
    if (!entity.version) return null;
    if (this._forceVisible.has(entity.id)) return null;

    // skip - these match nothing (see `getMatches`)
    if (geometry === 'vertex') return null;
    if (geometry === 'relation' && entity.tags.type !== 'boundary') return null;

    // The answer follows from what the entity matched and which filters are hidden, so it's kept
    // with the matches until either changes. (Vertices ask this of each parent way, on every pass.)
    const cached = this._cached(entity);
    if (cached.hiddenVersion === this._hiddenVersion) {    // done already
      return cached.hidden;
    }

    let hidden: FilterID | null = null;
    for (const filterID of this.getMatches(entity, graph, geometry)) {
      if (!this._hidden.has(filterID)) {
        hidden = null;
        break;
      }
      hidden ??= filterID;   // keep the first one
    }

    cached.hidden = hidden;
    cached.hiddenVersion = this._hiddenVersion;
    return hidden;
  }


  /**
   * Checks whether a given child entity would be hidden by the current filtering rules
   * We only consider a child hidden of _all_ of the matched parent features are hidden.
   * @param entity - The Entity to test
   * @param graph - Graph
   * @return The first `filterID` which causes the Entity to be hidden, or `null`
   */
  public isHiddenVertex(entity: OsmEntity, graph: Graph): FilterID | null {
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
   * Called whenever the enabled/disabled filters change.
   * Used to push changes in state to the settings, then trigger a redraw, and emit a 'filterchange' event.
   * The filters aren't written to the url: a link's `disable_features` stays there only until the
   * filters no longer match it, and then it's dropped (see `API.md`).
   * @param changedIDs - The filters the user changed. Only these are saved to settings, so the
   *   filters a link decided for this session don't replace the user's others.
   */
  protected _filterChanged(changedIDs: FilterID[] = []): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // gather hidden
    this._hiddenVersion++;
    this._hidden = new Set<FilterID>();
    for (const [filterID, filter] of this._filters) {
      if (!filter.enabled) {
        this._hidden.add(filterID);
      }
    }

    // drop the url's filters once they no longer match (filterIDs it names that don't exist are ignored)
    const urlHidden = urlhash?.getParam('disable_features');
    if (urlHidden !== undefined) {
      const urlIDs = new Set<FilterID>(utilExtractValues(urlHidden).filter(filterID => this._filters.has(filterID)));
      if (urlIDs.size !== this._hidden.size || [...urlIDs].some(filterID => !this._hidden.has(filterID))) {
        urlhash?.setParam('disable_features', null);
      }
    }

    // update settings
    if (changedIDs.length) {
      const saved = new Set<FilterID>(this._readDisabledFilters());
      for (const filterID of changedIDs) {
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
