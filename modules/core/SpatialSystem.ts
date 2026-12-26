import { AbstractData } from '../data/AbstractData.ts';
import { AbstractSystem } from './AbstractSystem.ts';
import { OsmNode } from '../data/OsmNode.ts';
import { projWgs84ToWorld, projWorldToWgs84 } from '../geo/proj.ts';
import RBush from 'rbush';
import { splitDataID } from '../data/dataID.ts';
import { type OneOrMore, utilIterable } from '../util/iterable.ts';
import { vecAdd, vecEqual, vecScale } from '../geo/vector.ts';
import { WORLD_SCALE } from '../geo/constants.ts';

import type { BBox } from 'rbush';
import type { Context } from '../Context.ts';
import type { Extent } from '../geo/Extent.ts';
import type { Graph } from '../lib/Graph.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { Tile, Vec2 } from '../geo/types.ts';


/**
 * An item tracked by the spatial cache.
 * Extends the RBush BBox with additional metadata.
 * Items must have:
 * - an identifier unique within the spatial cache,
 * - contents which can be anything
 * - rbush extent properties (minX, minY, maxX, maxY)
 */
export interface SpatialItem extends BBox {
  /** Unique identifier for this item within its spatial index */
  id: BoxID;
  /** The object to store (meaning known only to the calling code) */
  contents: unknown;
}

/**
 * A spatial cache: a unique identifier, an RBush index, and a collection of tracked items.
 */
interface SpatialCache {
  /** The identifier of this spatial cache */
  id: SpatialID;
  /** Items tracked by the spatial cache, including any without a valid box */
  items: Map<BoxID, SpatialItem>;
  /** RBush index over the items that have a valid box */
  rbush: RBush<SpatialItem>;
}

/**
 * What changed in a spatial cache since it was last reported (see `SpatialSystem`, `datachange`).
 */
export interface SpatialChange {
  /** Boxes where items were added or replaced, a few for each write: where something may have appeared, or moved from */
  boxes: BBox[];
  /** The items that were replaced or removed: what was drawn for them may be gone, or somewhere else */
  changedIDs: Set<BoxID>;
  /** Whether the cache was cleared: everything that was in it is gone */
  cleared: boolean;
}

/** Past this many boxes in a report, a cache's boxes are reported as one around them all */
const MAX_REPORTED_BOXES = 16;


/**
 * Finds a datum for a spatial ID whose data isn't simply in the cache with that ID
 * (e.g. OSM, whose current version is in the staging graph).
 * @param localID - The datum's local ID (the part of its data ID after the spatial ID)
 * @return The datum, or `undefined` if not found
 */
export type DataResolver = (localID: string) => AbstractData | undefined;


/**
 * `SpatialSystem` maintains spatial caches used by other parts of the Rapid codebase.
 * Each spatial cache contains a unique identifier, an RBush index, and a collection of tracked items.
 *
 * The `SpatialSystem` is data-agnostic: it has no specialized knowledge about the items that it stores.
 *  - data, derived from the `AbstractData` class.
 *  - tiles, to indicate where data has been loaded.
 *  - anything!
 *
 * Because RBush works with axis-aligned bounding boxes, data indexed by the `SpatialSystem` should
 * be represented in a planar coordinate system (such as "world" or "screen" coordinates).
 *
 * Each spatial cache must be identified by a unique `spatialID` string.
 * For example: 'osm-notes', 'fbRoads', 'fbRoads.pieces', etc.
 *
 * All data lives in a spatial cache, and a cache that holds data has the same ID as the start of that
 * data's data IDs. So any datum can be found by its data ID (`${spatialID}:${localID}`) with `getData()`.
 * Spatial IDs whose data needs another lookup (OSM, vector tiles) register a resolver.
 * See `design/data-ids.md`.
 *
 * Note that because the spatial system has no specialized knowledge about its contents, we don't
 * clear the caches on reset - calling code is responsible for managing any objects that it has stored!
 *
 * **It says what changed.** Each write is noted for its cache (where items appeared or moved from,
 * which were replaced or removed, whether it was cleared), and the notes are reported together in
 * a `datachange` event, once the task that wrote them is done: a service that writes a tile item
 * by item makes one report. The map's layers draw what arrived from these (`PixiScene`), so a
 * service that writes its data here needn't ask anything of the renderer.
 *
 * Events available:
 * - `datachange`   `Map<SpatialID, SpatialChange>`, for the caches that changed
 *
 * This code is a wrapper around the RBush library
 * @see https://github.com/mourner/rbush
 *
 * This system replaces older code from:
 * - `Tree.js`, which only indexed the OSM data
 * - Various rbushes scattered around the service code
 *
 * See `design/spatial-system.md` for the full design.
 */
export class SpatialSystem extends AbstractSystem {

  /** Spatial caches that the SpatialSystem is managing */
  protected _caches: Map<SpatialID, SpatialCache>;
  /** Lookups for spatial IDs whose data isn't simply in the cache with that ID */
  protected _resolvers: Map<SpatialID, DataResolver>;
  /** What changed in each cache since the last `datachange` */
  protected _changes: Map<SpatialID, SpatialChange>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'spatial';

    this._caches = new Map<SpatialID, SpatialCache>();
    this._resolvers = new Map<SpatialID, DataResolver>();
    this._changes = new Map<SpatialID, SpatialChange>();
  }

  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    return super.initAsync();
  }

  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }

  /**
   * Called after completing an edit session to reset any internal state.
   * Note that because the spatial system has no specialized knowledge about its contents, we don't
   * clear the caches on reset - calling code is responsible for whatever objects it has stored!
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    return Promise.resolve();
  }


  /**
   * Get a spatial cache identified by the given spatialID.
   * Create it if it doesn't exist yet.
   * @param   spatialID - spatialID
   * @return  the SpatialCache
   */
  public getCache(spatialID: SpatialID): SpatialCache {
    let cache = this._caches.get(spatialID);
    if (!cache) {
      cache = {
        id:    spatialID,
        items: new Map<BoxID, SpatialItem>(),
        rbush: new RBush<SpatialItem>()
      };
      this._caches.set(spatialID, cache);
    }
    return cache;
  }


  /**
   * Clear (remove all items from) the given spatial cache.
   * @param spatialID - the spatialID of the cache to clear
   */
  public clearCache(spatialID: SpatialID): void {
    const cache = this._caches.get(spatialID);
    if (cache) {
      if (cache.items.size) {
        const change = this._changeOf(spatialID);
        change.cleared = true;
        change.boxes = [];
        change.changedIDs.clear();
      }
      cache.items.clear();
      cache.rbush.clear();
    }
  }


  /**
   * Clear all spatial caches whose spatialID matches a predicate.
   * @param predicate - Function that returns true for spatialIDs to clear
   */
  public clearMatching(predicate: (spatialID: SpatialID) => boolean): void {
    for (const spatialID of this._caches.keys()) {
      if (predicate(spatialID)) {
        this.clearCache(spatialID);
      }
    }
  }


  /**
   * Internal helper - remove a single box from the given spatial cache
   * @param cache - the spatial cache to remove from
   * @param boxID - the boxID to remove
   */
  protected _removeItem(cache: SpatialCache, boxID: BoxID): void {
    const existing = cache.items.get(boxID);
    if (existing) {
      cache.items.delete(boxID);
      if (this._hasValidBox(existing)) {
        cache.rbush.remove(existing);
      }
    }
  }


  /**
   * Internal helper - whether an item has a box that can go in the RBush index.
   * Items without one (e.g. data with no extent) are still tracked, and can be found by id.
   * @param item - the item to check
   * @return `true` if all the box coordinates are finite
   */
  protected _hasValidBox(item: SpatialItem): boolean {
    return Number.isFinite(item.minX) && Number.isFinite(item.minY) &&
      Number.isFinite(item.maxX) && Number.isFinite(item.maxY);
  }


  /**
   * Add or replace items in the given spatial cache.
   * An item without a valid box replaces any existing item with its id, and can be found by id,
   * but it's left out of the spatial index, so box and coordinate searches won't return it.
   * If `items` has more than one item with the same id, the last one wins.
   * @param spatialID - spatialID of the cache to insert into
   * @param items - items to insert or replace
   */
  public replaceItems(spatialID: SpatialID, items: OneOrMore<SpatialItem>): void {
    const cache = this.getCache(spatialID);
    const added = this._emptyBox();     // around what this write puts in, and what it replaces
    const replaced = this._emptyBox();
    let change: SpatialChange | undefined;

    // (Items are inserted after the loop, so a repeated id would otherwise be inserted twice.)
    // (As few lookups as there can be for each item: a merge writes tens of thousands.)
    const toInsert = new Map<BoxID, SpatialItem>();
    for (const item of utilIterable(items)) {
      if (!item) continue;
      const id = item.id;
      const existing = cache.items.get(id);
      if (existing) {
        change ??= this._changeOf(spatialID);
        change.changedIDs.add(id);
        this._extendBox(replaced, existing);
        if (toInsert.get(id) === existing) {
          toInsert.delete(id);    // repeated in this write: it isn't in the index yet
        } else if (this._hasValidBox(existing)) {
          cache.rbush.remove(existing);
        }
        cache.items.delete(id);   // (so that the new one comes last, as a new item does)
      }
      cache.items.set(id, item);
      if (this._hasValidBox(item)) {
        toInsert.set(id, item);
        this._extendBox(added, item);
      }
    }

    for (const box of [added, replaced]) {
      if (box.minX <= box.maxX) {
        change ??= this._changeOf(spatialID);
        change.boxes.push(box);
      }
    }

    if (toInsert.size > 1) {
      cache.rbush.load([...toInsert.values()]);
    } else if (toInsert.size === 1) {
      cache.rbush.insert(toInsert.values().next().value!);
    }
  }


  /**
   * Add or replace data in the given spatial cache.
   * This is a convenience method to call `replaceItems()`, but with `OneOrMore<AbstractData>`.
   * We use the AbstractData's computed world.extent to get the box properties.
   * Data with no extent (e.g. a relation whose members aren't loaded) is still stored, so it can be
   * found by id and replaces any older version, but box and coordinate searches won't return it.
   * @param spatialID - spatialID of the cache to add items.
   * @param data - data to insert or replace
   * @param graph - for OSM data, the Graph it's in: a way's or a relation's shape depends on the Graph
   */
  public replaceData(spatialID: SpatialID, data: OneOrMore<AbstractData>, graph?: Graph): void {
    const items: SpatialItem[] = [];
    for (const d of utilIterable(data)) {
      if (!d) continue;

      // (A node's box is its location: asking for its geometry would build and keep one for
      // every node there is, see `OsmNode.worldCoord`.)
      // (Each item is one literal, all of one shape: a merge makes thousands.)
      if (d instanceof OsmNode) {
        const coord = d.worldCoord();
        const x = coord ? coord[0] : NaN;
        const y = coord ? coord[1] : NaN;
        items.push({ id: d.id, contents: d, minX: x, minY: y, maxX: x, maxY: y });
      } else {
        const geoms = graph ? graph.geometry(d as OsmEntity) : d.geoms;
        const extent = geoms.world?.extent;
        if (extent) {
          items.push({ id: d.id, contents: d, minX: extent.min[0], minY: extent.min[1], maxX: extent.max[0], maxY: extent.max[1] });
        } else {
          items.push({ id: d.id, contents: d, minX: NaN, minY: NaN, maxX: NaN, maxY: NaN });
        }
      }
    }

    this.replaceItems(spatialID, items);
  }


  /**
   * Add or replace tiles in the given spatial cache.
   * This is a convenience method to call `replaceItems()`, but with `OneOrMore<Tile>`.
   * We use the Tile's computed `worldExtent` to get the box properties.
   * @param spatialID - spatialID of the cache to add items.
   * @param items - items to insert or replace
   */
  public replaceTiles(spatialID: SpatialID, tiles: OneOrMore<Tile>): void {
    const items: SpatialItem[] = [];
    for (const tile of utilIterable(tiles)) {
      if (!tile) continue;

      const item = Object.assign({ id: tile.id, contents: tile }, tile.worldExtent.bbox()) as SpatialItem;
      items.push(item);
    }

    this.replaceItems(spatialID, items);
  }

  // aliases:
  public addItems = this.replaceItems;
  public addData = this.replaceData;
  public addTiles = this.replaceTiles;

  /**
   * Remove items from the given spatial cache.
   * @param spatialID - spatialID of the cache to insert into
   * @param ids - the item ids to remove
   */
  public removeItems(spatialID: SpatialID, ids: OneOrMore<BoxID>): void {
    const cache = this.getCache(spatialID);

    for (const id of utilIterable(ids)) {
      if (!id || !cache.items.has(id)) continue;
      this._changeOf(spatialID).changedIDs.add(id);
      this._removeItem(cache, id);
    }
  }


  /**
   * Returns the notes of what changed in a cache since the last report, starting them (and
   * asking for a report once the task that's writing is done) if there are none yet.
   * @param spatialID - The cache's spatial ID
   * @return Its notes
   */
  protected _changeOf(spatialID: SpatialID): SpatialChange {
    let change = this._changes.get(spatialID);
    if (!change) {
      if (!this._changes.size) {
        queueMicrotask(() => this._report());
      }
      change = { boxes: [], changedIDs: new Set<BoxID>(), cleared: false };
      this._changes.set(spatialID, change);
    }
    return change;
  }


  /**
   * Reports what changed in each cache since the last report (`datachange`), and starts over.
   * Where a cache has many boxes (items written one at a time), it reports one around them all.
   */
  protected _report(): void {
    const changes = this._changes;
    if (!changes.size) return;
    this._changes = new Map<SpatialID, SpatialChange>();

    for (const change of changes.values()) {
      if (change.boxes.length > MAX_REPORTED_BOXES) {
        const all = this._emptyBox();
        for (const box of change.boxes) {
          this._extendBox(all, box);
        }
        change.boxes = [all];
      }
    }
    this.emit('datachange', changes);
  }


  /**
   * Internal helper - a box around nothing, to extend (see `_extendBox`).
   * @return The box
   */
  protected _emptyBox(): BBox {
    return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  }


  /**
   * Internal helper - extends a box to cover another, if that one is valid.
   * @param box - The box to extend
   * @param other - The box to cover
   */
  protected _extendBox(box: BBox, other: BBox): void {
    if (!this._hasValidBox(other as SpatialItem)) return;
    if (other.minX < box.minX) box.minX = other.minX;
    if (other.minY < box.minY) box.minY = other.minY;
    if (other.maxX > box.maxX) box.maxX = other.maxX;
    if (other.maxY > box.maxY) box.maxY = other.maxY;
  }


  /**
   * Return the requested item from the given spatial cache.
   * @param spatialID - spatialID of the cache to search
   * @param boxID - item id to lookup
   * @return The item if found, or `undefined` if not found
   */
  public getItem<T = unknown>(spatialID: Nullable<SpatialID>, boxID: Nullable<BoxID>): T | undefined {
    if (!spatialID || !boxID) return undefined;
    const cache = this.getCache(spatialID);
    return cache.items.get(boxID)?.contents as T | undefined;
  }


  /**
   * Registers how to find the data for a spatial ID whose data isn't simply in the cache with that
   * ID. For example, `EditSystem` registers `osm`, whose current data is in the staging graph.
   * @param spatialID - The spatial ID that starts the data's data IDs (`osm` for bare data IDs)
   * @param resolver - Finds a datum by its local ID, or `null` to remove the resolver
   */
  public registerResolver(spatialID: SpatialID, resolver: DataResolver | null): void {
    if (resolver) {
      this._resolvers.set(spatialID, resolver);
    } else {
      this._resolvers.delete(spatialID);
    }
  }


  /**
   * Finds any datum by its data ID (`${spatialID}:${localID}`, or a bare OSM entity ID).
   * Looks in the resolver for the spatial ID if it has one, otherwise in the cache with that ID.
   * See `design/data-ids.md`.
   * @param dataID - The data ID to look up
   * @return The datum, or `undefined` if it isn't loaded
   */
  public getData<T extends AbstractData = AbstractData>(dataID: Nullable<DataID>): T | undefined {
    if (!dataID) return undefined;

    const [spatialID, localID] = splitDataID(dataID);
    const resolver = this._resolvers.get(spatialID);
    if (resolver) {
      return resolver(localID) as T | undefined;
    }

    const contents = this._caches.get(spatialID)?.items.get(localID)?.contents;
    return (contents instanceof AbstractData) ? contents as T : undefined;
  }


  /**
   * Is the given item id stored in the given spatial cache?
   * @param spatialID - spatialID of the cache to search
   * @param boxID - the item id to lookup
   * @return `true` if item exists, `false` if not
   */
  public hasItem(spatialID: SpatialID, boxID: BoxID): boolean {
    const cache = this.getCache(spatialID);
    return cache.items.has(boxID);
  }


  /**
   * Return all items in the given spatial cache.
   * @param spatialID - spatialID of the cache to search
   * @return Array of all items tracked by the spatial cache.
   */
  public getAllItems<T = unknown>(spatialID: SpatialID): T[] {
    const index = this.getCache(spatialID);
    const results: T[] = [];
    for (const box of index.items.values()) {
      results.push(box.contents as T);
    }
    return results;
  }


  /**
   * Search for items in a spatial index within the given search box.
   * @param  spatialID - spatialID of the cache to search
   * @param  box - the search box
   * @return Array of boxes found the given search box
   */
  public getItemsAtBox(spatialID: SpatialID, box: BBox): SpatialItem[] {
    const cache = this.getCache(spatialID);
    return cache.rbush.search(box);
  }


  /**
   * Does an item exist in the given search box?
   * @param spatialID - spatialID of the cache to search
   * @param box - search box (world coordinates)
   * @return `true` if something exists, `false` if not
   */
  public hasItemsAtBox(spatialID: SpatialID, box: BBox): boolean {
    const index = this.getCache(spatialID);
    return index.rbush.collides(box);
  }


  /**
   * Searches the index across one or more search boxes,
   * then returns all search results, deduplicated by `boxID`.
   * @param  spatialID - spatialID of the cache to search
   * @param  boxes - one or more search boxes (world coordinates)
   * @return Array of unique boxes overlapping any of the search boxes
   */
  public getItemsAtBoxes(spatialID: SpatialID, boxes: OneOrMore<BBox>): SpatialItem[] {
    const cache = this.getCache(spatialID);

    const seen = new Set<BoxID>();
    const results: SpatialItem[] = [];
    for (const box of utilIterable(boxes)) {
      if (!box) continue;
      for (const hit of cache.rbush.search(box)) {
        if (seen.has(hit.id)) continue;
        seen.add(hit.id);
        results.push(hit);
      }
    }
    return results;
  }


  /**
   * Search for items at the given [x,y] coordinate.
   * Coord must be supplied in the coordinate system used by the items that were inserted.
   * @param  spatialID - spatialID of the cache to search
   * @param  coord - search coordinate
   * @param  epsilon - optional epsilon for fuzzy search
   * @return Array of boxes at the given location
   */
  public getItemsAtCoord(spatialID: SpatialID, coord: Vec2, epsilon: number = 1e-7): SpatialItem[] {
    const index = this.getCache(spatialID);
    const test = {
      minX: coord[0] - epsilon,
      minY: coord[1] - epsilon,
      maxX: coord[0] + epsilon,
      maxY: coord[1] + epsilon
    };
    return index.rbush.search(test);
  }


  /**
   * Does an item exist at the given [x,y] coordinate?
   * Coord must be supplied in the coordinate system used by the items that were inserted.
   * @param  spatialID - spatialID of the cache to search
   * @param  coord - search coordinate
   * @param  epsilon - optional epsilon for fuzzy search
   * @return Array of boxes at the given location
   */
  public hasItemsAtCoord(spatialID: SpatialID, coord: Vec2, epsilon: number = 1e-7): boolean {
    const index = this.getCache(spatialID);
    const test = {
      minX: coord[0] - epsilon,
      minY: coord[1] - epsilon,
      maxX: coord[0] + epsilon,
      maxY: coord[1] + epsilon
    };
    return index.rbush.collides(test);
  }


  /**
   * Does an item exist at the given [lon,lat] location?
   * This is the WGS84 convenience for `hasItemsAtCoord`, projecting the location to
   * world coordinates (and scaling the epsilon to match) before searching.
   * Note that this assumes that the items in the given spatialID cache are stored in world coordinates.
   * @param  spatialID - spatialID of the cache to search
   * @param  loc - search location (WGS84 lon/lat)
   * @param  epsilon - optional epsilon (in WGS84 degrees) for fuzzy search
   * @return `true` if an item exists there, `false` if not
   */
  public hasItemAtLoc(spatialID: SpatialID, loc: Vec2, epsilon: number = 1e-7): boolean {
    const coord = projWgs84ToWorld(loc);
    const scaledEpsilon = epsilon * WORLD_SCALE;
    return this.hasItemsAtCoord(spatialID, coord, scaledEpsilon);
  }


  /**
   * Returns all items in the current viewport, or in a part of the world that's given (a map
   * layer gives its frame's cull box, which has the view and some padding around it).
   * Note that this assumes that the items in the given spatialID cache are stored in world coordinates.
   * @param  spatialID - spatialID of the cache to search
   * @param  extent - The part of the world to look in, in world coordinates (by default the view)
   * @return Array of boxes at the given location
   */
  public getVisibleItems(spatialID: SpatialID, extent?: Extent): SpatialItem[] {
    const context = this.context;
    const box = (extent ?? context.viewport.visibleWorldExtent()).bbox();
    return this.getItemsAtBox(spatialID, box);
  }


  /**
   * Get a nearby coordinate that doesn't collide with anything already stored in the cache.
   * For example, this may be used to stack markers so that they don't overlap.
   * @param  spatialID - spatialID of the cache to search
   * @param  coord - desired coordinate
   * @param  delta - delta to move until we find a collision-free coordinate
   * @param  epsilon - optional epsilon for fuzzy search
   * @return Adjusted [x,y] coordinate
   */
  public getFreeCoord(spatialID: SpatialID, coord: Vec2, delta: Vec2 = [0, -1e-6], epsilon: number = 1e-7): Vec2 {
    // Avoid infinite looping - delta needs to move somewhere, default to small -y
    if (vecEqual(delta, [0, 0])) {
      delta[1] = -1e-6;
    }

    let [x, y] = coord;
    while (true) {
      const didCollide = this.hasItemsAtCoord(spatialID, [x, y], epsilon);
      if (!didCollide) {
        return [x, y];
      } else {
        [x, y] = vecAdd([x, y], delta);
      }
    }
  }


  /**
   * This is the WGS84 convenience for `getFreeCoord`, projecting the location to
   * world coordinates (and scaling the epsilon to match) before searching.
   * Note that this assumes that the items in the given spatialID cache are stored in world coordinates.
   * @param  spatialID - spatialID of the cache to search
   * @param  loc - desired lon/lat
   * @param  delta - delta to move until we find a collision-free coordinate
   * @param  epsilon - optional epsilon for fuzzy search
   * @return Adjusted [lon,lat] coordinate
   */
  public getFreeLoc(spatialID: SpatialID, loc: Vec2, delta: Vec2 = [0, -1e-6], epsilon: number = 1e-7): Vec2 {
    const coord = projWgs84ToWorld(loc);
    const scaledEpsilon = epsilon * WORLD_SCALE;
    const scaledDelta = vecScale(delta, WORLD_SCALE);
    const result = this.getFreeCoord(spatialID, coord, scaledDelta, scaledEpsilon);
    return projWorldToWgs84(result);
  }
}
