import * as Polyclip from 'polyclip-ts';
import { AbstractSystem } from '../core/AbstractSystem.ts';
import { cleanCutByStretch, cleanPieceID } from '../geo/clean.ts';
import { Expression } from '../lib/Expression.ts';
import { Extent } from '../geo/Extent.ts';
import { GeoJSONData } from '../data/GeoJSONData.ts';
import { projWgs84ToWorld, projWorldToWgs84 } from '../geo/proj.ts';
import { Tiler } from '../geo/Tiler.ts';
import { utilHashcode } from '../util/string.ts';
import { vecEqual } from '../geo/vector.ts';
import { vectorTileServiceListeners } from './VectorTileService.worker.ts';
import { WORLD_SIZE } from '../geo/constants.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONProps } from '../data/GeoJSONData.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { Tile, Vec2 } from '../geo/types.ts';
import type { VTPreparedFeature, VTPrepareOptions } from './VectorTileService.worker.ts';


/** The most tiles on a source's wanted list (see `loadMissingTiles`). When it's full, the ones furthest from the view give way. */
const MAX_WANTED_TILES = 50;
/**
 * The most tiles that a feature can be in, for its missing tiles to be loaded (see `loadMissingTiles`).
 * A longer feature isn't tested by conflation anyway, unless the user looked along it: OSM's tiles
 * are 4 times smaller across, so its OSM tiles wouldn't fit on `OsmService`'s wanted list (50).
 * In Seattle (Dec 2026), 8 ferry routes in 11 to 23 tiles each brought 62 tiles (22 MB decoded) with
 * no limit, and stayed untested.
 */
const MAX_FEATURE_TILES = 12;
/** How many of a source's wanted tiles are requested at a time, while the view's own tiles aren't loading. */
const MAX_WANTED_INFLIGHT = 4;
/** A wanted tile that nothing has asked for again in this long (ms) is dropped from the list. */
const WANTED_EXPIRE_MS = 30 * 1000;
/** After a wanted tile's request fails, it waits this long (ms) before it's tried again, doubling each time. */
const WANTED_RETRY_MS = 2 * 1000;


// The maximum tries we will merge across a given edge
// This gives features an opportunity to re-enter the merge queue
// as more parts of the map load.
// const MAX_MERGE_ATTEMPTS = 4;

/** Convenience type for string identifiers for tile edges (`lowID:highID`) */
type EdgeID = string;
/** Convenience type for string property hashes */
type HashString = string;
/** Convenience type for string identifiers for tile edges (`tileID:[n,e,s,w]`) */
// type SearchID = string;


/** A box where a polygon's piece reaches (or comes near) a tile edge, and the tile the piece came from (see `VTZoomCache.edges`) */
interface VTEdgeBox {
  box: Extent;
  tileID: TileID;
}

/** The pieces of one feature that one tile holds, for a source with stable IDs (see `VTZoomCache.pieces`) */
interface VTPieces {
  /** The single-part features, as the tile holds them (clipped to the tile and its buffer) */
  parts: GeoJSON.Feature[];
  /** The tile's layer that the feature is in */
  layerID: string;
  /** The MVT feature ID */
  origID: number | undefined;
  /** The hash of the feature's layer and properties */
  prophash: HashString;
  /** The neighbor tiles across the edges that the pieces reach: the feature may go on in them */
  reaches: Set<TileID>;
}

/** Per-zoom cache for vector tile features */
interface VTZoomCache {
  /** SpatialSystem cache id for this zoomcache, will look like: `${source.id}.z${zoom}` */
  spatialID: SpatialID;
  /** The tile zoom of this cache */
  zoom: number;
  /** Merge candidates: polygons that reach or come near a tile edge, queued when their tile loads (see `_performMerges`) */
  toMerge: Set<DataID>;
  /** The polygons that reach or come near each tile edge, by `prophash`, with the boxes of their pieces there */
  edges: Map<EdgeID, Map<HashString, Map<DataID, VTEdgeBox[]>>>;
  /** The edges that each polygon in `edges` reaches or comes near */
  edgesOf: Map<DataID, Map<EdgeID, VTEdgeBox[]>>;
  /** How far past its tile's edges a piece has reached, in world coordinates: the tiles' buffer, as far as it's seen */
  reach: number;
  /** Whether a merge pass is running in idle tasks */
  merging: boolean;
  /** For a source with stable IDs: each feature's pieces, by its stable ID, then by the tile that holds them */
  pieces: Map<string, Map<TileID, VTPieces>>;
  /** For a source with stable IDs: the local IDs that each feature was last assembled into */
  assembled: Map<string, string[]>;
  /** For a source with stable IDs: the features that go on into each tile that isn't loaded yet, by their stable IDs */
  waiting: Map<TileID, Set<string>>;
}

/** A tile that a feature needs to be complete, wherever the view is (see `VectorTileService.loadMissingTiles`) */
interface VTWantedTile {
  /** The tile */
  tile: Tile;
  /** When it was last asked for (ms since the epoch) */
  askedAt: number;
  /** How many times in a row its request failed */
  failures: number;
  /** Not requested again before this time (ms since the epoch), after a failure */
  retryAt: number;
}

/** What the caller knows about a source, beyond its URL (for a dataset, from its definition) */
export interface VTSourceOptions {
  /** The property that holds each feature's stable ID, the same in every tile (a dataset's `idField`) */
  idField?: string;
  /**
   * Whether a point without a stable ID is given one, a hash of its contents (as a file's features
   * are, see `featureKey`). A point is whole in its tile, so it's the same on every load, until the
   * source changes the point. (Lines and areas come in pieces, so theirs would change with the tiles.)
   */
  keyPoints?: boolean;
  /** The highest zoom the source has tiles for (a PMTiles archive's header says, if this isn't given) */
  topZoom?: number;
  /**
   * Conditions that leave features out, in CEL (a dataset's Clean, see `CleanSettings.leaveOut`).
   * When they change, the source is loaded again.
   */
  leaveOut?: string[];
  /**
   * Whether a line is cut where the values of its fields for stretches of it change, once it's
   * complete (a dataset's Clean, see `CleanSettings.cutByStretch`). When it changes, the source is
   * loaded again.
   */
  cutByStretch?: boolean;
}

/** Source for vector tile data */
export interface VTSource {
  /** Unique identifier for this source - will either use the caller-provided datasetID or a generated id.
   *  It's also the spatial ID of the source's data (see `design/data-ids.md`). */
  id: SpatialID;
  /** Optional caller-provided identifier for the source */
  datasetID?: DatasetID;
  /** The property that holds each feature's stable ID, if the source has one (see `VTSourceOptions`).
   *  Features are then assembled from their pieces by it, and named by it. */
  idField?: string;
  /** Whether a point without a stable ID is given a hash of its contents as one (see `VTSourceOptions`) */
  keyPoints: boolean;
  /** The highest zoom the source has tiles for, if it's known (see `VTSourceOptions`) */
  topZoom?: number;
  /** Conditions that leave features out, in CEL (see `VTSourceOptions`) */
  leaveOut: string[];
  /** The lookup tables that those conditions name (`tables.road_types`), which the worker is given with them */
  leaveOutTables: TableID[];
  /** Whether a complete line is cut where its values for stretches change (see `VTSourceOptions`) */
  cutByStretch: boolean;
  /** Human-readable name for this source (hostname or filename) */
  displayName: string;
  /** URL template for fetching vector tiles (contains {x}, {y}, {z} placeholders) */
  template: string;
  /** Per-source tiler for computing tile coverage (kept per-source so a pmtiles zoom range can't leak across sources) */
  tiler: Tiler;
  /** Map of loaded tile IDs to their tile metadata */
  loaded: Map<TileID, Tile>;
  /** The tiles that features need to be complete, loaded after the view's own (see `loadMissingTiles`) */
  wanted: Map<TileID, VTWantedTile>;
  /** The wanted tiles whose requests are in flight */
  wantedInflight: Set<TileID>;
  /** Map of zoom levels to their per-zoom feature caches */
  zoomCache: Map<number, VTZoomCache>;
  /** The features of the loaded tiles that the dataset's Clean excluded, by their stable IDs (or prophash), with no shapes (see `excludedFeatures`) */
  excluded: Map<string, GeoJSONData>;
  /** Viewport version from the last data fetch, used to skip redundant loads */
  lastv: number | null;
  /** Whether the source is a PMTiles archive (read in a worker, see `_loadTileAsync`) */
  isPMTiles: boolean;
  /** PMTiles header metadata, if this source is a PMTiles archive */
  header?: any;
  /** Promise that resolves when this source is ready to use */
  readyPromise?: Promise<VTSource>;
}


/**
 * `VectorTileService` can connect to sources of vector tile data.
 *
 * - Mapbox Vector Tiles (MVT) made available from a z/x/y tileserver
 *     https://github.com/mapbox/vector-tile-spec
 *     https://github.com/mapbox/vector-tile-js/tree/master
 *
 * - Protomaps .pmtiles single-file archive containing MVT
 *    https://protomaps.com/docs/pmtiles
 *    https://github.com/protomaps/PMTiles
 *
 * See `design/vector-tiles.md` for how it caches and merges features, and where it's heading.
 */
export class VectorTileService extends AbstractSystem {

  /** Map of URL templates to their VTSource objects */
  protected _sources: Map<string, VTSource>;
  /** The datasets that `registerDataset` added, whose tiles are at their `sourceUrl` */
  protected _datasets: Map<DatasetID, RapidDataset>;
  /**
   * `true`: a dataset of this service can leave features out, by its Clean settings'
   * conditions (`VTSourceOptions.leaveOut`). Its other Clean settings don't apply to tiles.
   */
  public readonly canLeaveOut: boolean;

  /**
   * The property that holds a feature's stable ID, for sources whose features have one that doesn't
   * depend on the tile or the zoom (Overture's `id`, its GERS ID), or `null` if they don't.
   * A feature with a stable ID is assembled from its pieces by that ID, and named by it.
   */


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'vectortile';
    this.canLeaveOut = true;
    this.requiredDependencies = new Set<SystemID>(['network', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['gfx', 'worker']);

    // Sources are identified by their URL template..
    this._sources = new Map<string, VTSource>();
    this._datasets = new Map<DatasetID, RapidDataset>();
  }


  /**
   * Adds a dataset whose data is a PMTiles archive, at its `sourceUrl`: an asset file's, with
   * `serviceID: 'vectortile'`. `RapidSystem` calls this for each one on the menu. Its tiles are then
   * loaded and its data read by its datasetID (`loadTiles`, `getData`).
   * Without an `idField`, only its points can be told apart after a reload (see `VTSourceOptions.keyPoints`).
   * @param dataset - The dataset (nothing happens if it's another service's, like one of Overture's)
   */
  public registerDataset(dataset: RapidDataset): void {
    if (dataset.serviceID !== 'vectortile' || !dataset.sourceUrl) return;
    this._datasets.set(dataset.id, dataset);
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const worker = context.systems.worker;   // optional

    return this._initPromise = super.initAsync()
      .then(() => {
        // Register listeners for worker dispatch (and main-thread fallback)
        for (const [listenerID, listener] of Object.entries(vectorTileServiceListeners)) {
          worker?.registerListener(listenerID, listener);
        }
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return  Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    const network = this.context.systems.network!;
    const spatial = this.context.systems.spatial!;
    network.clearMatching(id => id.startsWith('vt-'));

    for (const source of this._sources.values()) {
      for (const cache of source.zoomCache.values()) {
        spatial.clearCache(cache.spatialID);
      }
      spatial.registerResolver(source.id, null);

      // free memory
      source.loaded.clear();
      source.wanted.clear();
      source.wantedInflight.clear();
      source.readyPromise = undefined;
      source.zoomCache.clear();
      source.excluded.clear();
      source.lastv = null;
    }
    this._sources.clear();

    return Promise.resolve();
  }


  /**
   * Whether a spatial cache holds a template's data: the source's one cache (named by the source's
   * ID), or one of its caches for each zoom (`${source.id}.z${zoom}`, see `_hasOneCache`). A layer
   * that draws the data asks this, to know which caches' changes concern it (see
   * `AbstractPixiLayer.gathersFrom`).
   * @param template - The template
   * @param spatialID - The cache's spatial ID
   * @return `true` if the cache is one of the template's
   */
  public holdsData(template: string, spatialID: SpatialID): boolean {
    const source = this._sources.get(template);
    return !!source && (spatialID === source.id || spatialID.startsWith(`${source.id}.z`));
  }


  /**
   * Get already loaded data that appears in the current map view
   * @param  template - template to get data for, or the datasetID of a registered dataset
   * @param extent - The part of the world to look in, in world coordinates (by default the view)
   * @return Array of data
   */
  public getData(template: string, extent?: Extent): GeoJSONData[] {
    const source = this._sources.get(this._datasets.get(template)?.sourceUrl ?? template);
    if (!source) return [];

    const spatial = this.context.systems.spatial!;

    const cache = this._zoomCachesNearest(source)[0];
    if (!cache) return [];
    return spatial.getVisibleItems(cache.spatialID, extent).map(hit => hit.contents as GeoJSONData);
  }


  /**
   * Returns the features of a dataset's loaded tiles that its Clean excluded, with their properties
   * but not their shapes (see `VTPreparedFeature.excluded`). The Clean step tries its rules on them too.
   * @param datasetID - The dataset
   * @return The features, one for each (a feature in several tiles is one)
   */
  public excludedFeatures(datasetID: DatasetID): GeoJSONData[] {
    const source = [...this._sources.values()].find(source => source.datasetID === datasetID);
    return source ? [...source.excluded.values()] : [];
  }


  /**
   * Returns the source's zoom caches, nearest to the current map zoom first.
   * Because vector tiled data can be different at different zooms,
   * the caches and indexes need to be setup "per-zoom".
   * We use the cache at the zoom we are at first, then try other zooms.
   * @param  source - The vector tile source
   * @return The zoom caches, nearest first (at the same distance, the higher zoom first)
   */
  protected _zoomCachesNearest(source: VTSource): VTZoomCache[] {
    const viewport = this.context.viewport;

    // Note that because vector tiles are 512px, they are offset by -1 zoom level
    // from the main map zoom, which follows 256px and OSM convention.
    const z = viewport.transform.zoom - 1;
    const zoom = Math.round(Math.max(z, 0));

    return [...source.zoomCache.entries()]
      .sort(([a], [b]) => (Math.abs(a - zoom) - Math.abs(b - zoom)) || (b - a))
      .map(([, cache]) => cache);
  }


  /**
   * Schedule any data requests needed to cover the current map view
   * @param  template - template to load tiles for, or the datasetID of a registered dataset
   * @param  datasetID - optional datasetID to identify this source by
   * @param  options - what's known about the source, if anything (used when it's first seen)
   */
  public loadTiles(template: string, datasetID?: DatasetID, options: VTSourceOptions = {}): void {
    const dataset = this._datasets.get(template);
    if (dataset) {
      template = dataset.sourceUrl;
      datasetID = dataset.id;
      options = {
        idField: dataset.idField,
        keyPoints: !dataset.idField,
        leaveOut: dataset.clean.leaveOut,
        cutByStretch: dataset.clean.cutByStretch
      };
    }

    this._getSourceAsync(template, datasetID, options)
      .then(source => {
        const context = this.context;
        const network = context.systems.network!;
        const viewport = context.viewport;

        const header = source.header;
        if (header) {  // pmtiles
          if (header.tileType !== 1) {
            throw new Error(`Unsupported tileType ${header.tileType}. Only Type 1 (MVT) is supported`);
          }
        }

        if (source.lastv === viewport.v) return;  // exit early if the view is unchanged
        source.lastv = viewport.v;

        // Determine the tiles needed to cover the view..
        const tiles = source.tiler.getTiles(viewport).tiles;

        // Abort inflight requests that are no longer needed..
        // (Not the wanted tiles: a feature needs them, wherever the view is.)
        const neededIDs = new Set<RequestID>(tiles.map(tile => `vt-${source.id}-${tile.id}`));
        const wantedIDs = new Set<RequestID>([...source.wantedInflight].map(tileID => `vt-${source.id}-${tileID}`));
        network.abortMatching(id => id.startsWith(`vt-${source.id}-`) && !neededIDs.has(id) && !wantedIDs.has(id));

        // Issue new requests..
        const fetches = tiles.map(tile => this._loadTileAsync(source, tile));
        return Promise.all(fetches)
          .then(() => {
            this._performMerges(source);
            this._loadWanted(source);   // (the view's tiles are done)
          });
      });
  }


  /**
   * Create a new cache to hold data for the given template
   * @param  template - A url template for fetching data (e.g. a z/x/y tileserver or .pmtiles)
   * @param  datasetID - optional datasetID to identify this source by
   * @param  options - what's known about the source, if anything (used when it's first seen)
   * @return Promise resolved to the source object once it is ready to use
   */
  protected _getSourceAsync(template: string, datasetID?: DatasetID, options: VTSourceOptions = {}): Promise<VTSource> {
    if (!template) return Promise.reject(new Error('No template'));

    const network = this.context.systems.network!;
    const spatial = this.context.systems.spatial!;
    let source = this._sources.get(template);

    // Features that were left out by other conditions may be wanted now, and features that are
    // here may not, or be cut otherwise: start the source over.
    const leaveOut = options.leaveOut ?? [];
    const cutByStretch = options.cutByStretch ?? false;
    if (source && JSON.stringify([source.leaveOut, source.cutByStretch]) !== JSON.stringify([leaveOut, cutByStretch])) {
      network.abortMatching(id => id.startsWith(`vt-${source!.id}-`));
      this._sources.delete(template);
      source = undefined;
    }

    if (!source) {  // create it
      const url = new URL(template);
      const hostname = url.hostname;
      const filename = url.pathname.split('/').at(-1);

      source = {
        id:                datasetID ?? utilHashcode(template).toString(),
        datasetID:         datasetID,
        idField:           options.idField,
        keyPoints:         options.keyPoints ?? false,
        topZoom:           options.topZoom,
        leaveOut:          [...leaveOut],
        leaveOutTables:    [...new Set<TableID>(leaveOut.flatMap(text => new Expression(text, { environment: Expression.environment({}) }).tables))],
        cutByStretch:      cutByStretch,
        displayName:       hostname,
        template:          template,
        tiler:             (new Tiler().tileSize(512) as Tiler).margin(1) as Tiler,
        isPMTiles:         !!filename && /\.pmtiles$/.test(filename),
        loaded:            new Map<TileID, Tile>(),
        wanted:            new Map<TileID, VTWantedTile>(),
        wantedInflight:    new Set<TileID>(),
        zoomCache:         new Map<number, VTZoomCache>(),
        excluded:          new Map<string, GeoJSONData>(),
        lastv:             null         // viewport version last time we fetched data
      };

      this._sources.set(template, source);

      // A new source starts with no caches, so clear any left over from before.
      const sourceID = source.id;
      const prefix = `${sourceID}.`;
      spatial.clearMatching(spatialID => spatialID === sourceID || spatialID.startsWith(prefix));

      // Special handling for PMTiles sources
      // Read the header, in the worker that will read the archive's tiles, so we know more about the source.
      const vtSource = source;
      if (source.isPMTiles) {
        source.displayName = filename!;
        source.readyPromise = network.fetch<any>(template, {
          requestID: `vt-${source.id}-header`,
          listenerID: 'vectortile:fetchPMTilesHeader',
          affinity: template
        })
          .then(header => {
            vtSource.header = header;
            vtSource.topZoom ??= header.maxZoom;
            vtSource.tiler.zoomRange(header.minZoom, header.maxZoom);
          })
          .then(() => this._setupSource(vtSource));

      } else {
        source.readyPromise = Promise.resolve(this._setupSource(vtSource));
      }
    }

    return source.readyPromise!;
  }


  /**
   * Finish setting up a source, once what it holds is known (for PMTiles, once its header is read).
   * A source with stable IDs and a known top zoom loads only that zoom, into one cache (see
   * `_hasOneCache`). Any other source keeps a cache for each zoom, and `SpatialSystem` is given a
   * resolver to find its data by the source's spatial ID.
   * @param  source - the vector tile source
   * @return the source
   */
  protected _setupSource(source: VTSource): VTSource {
    const spatial = this.context.systems.spatial!;

    if (this._hasOneCache(source)) {
      source.tiler.zoomRange(source.topZoom!, source.topZoom!);
      return source;
    }

    if (source.topZoom !== undefined) {   // don't ask for tiles past the top zoom
      const [minZoom] = source.tiler.zoomRange() as Vec2;   // (the getter's type includes the setter's)
      source.tiler.zoomRange(Math.min(minZoom, source.topZoom), source.topZoom);
    }

    // The source's data is spread over its zoom caches, so `SpatialSystem` can't find it by
    // spatial ID alone. Look in the cache nearest the current zoom first.
    spatial.registerResolver(source.id, localID => {
      for (const cache of this._zoomCachesNearest(source)) {
        const d = spatial.getItem<GeoJSONData>(cache.spatialID, localID);
        if (d) return d;
      }
      return undefined;
    });

    return source;
  }


  /**
   * Whether a source keeps its data in one cache, named by the source's ID: it has stable IDs, and
   * its top zoom is known, so only that zoom is loaded. (Points can be given stable IDs, see
   * `VTSourceOptions.keyPoints`.) Only then is its data whole and named the same
   * way on every load, which a dataset needs, to accept from it (see `design/vector-tiles.md`).
   * @param  source - the vector tile source
   * @return `true` if it has one cache
   */
  protected _hasOneCache(source: VTSource): boolean {
    return (!!source.idField || source.keyPoints) && source.topZoom !== undefined;
  }


  /**
   * Asks for the tiles that a feature from vector tiles is missing (`missingTileIDs`), wherever the
   * view is: conflation asks for the tiles of a feature it can't test until it's complete, as it
   * asks `OsmService` for the OSM tiles it needs (see `OsmService.loadTileAtLoc`).
   * The tiles go on the source's wanted list, and are loaded after the view's own tiles, a few at
   * a time, nearest the view first. A change of view doesn't abort them, and a failed request is
   * tried again a while later. Something that still needs them should keep asking: a tile that
   * nothing has asked for in `WANTED_EXPIRE_MS` is dropped from the list, and so is the furthest
   * from the view when the list is full.
   * A feature in more than `MAX_FEATURE_TILES` tiles in all (a ferry route, a long river) asks for
   * none: it's complete once the user has looked along it.
   * @param  datum - the feature
   */
  public loadMissingTiles(datum: GeoJSONData): void {
    const missing = datum.props.missingTileIDs;
    if (!missing?.length) return;

    const source = [...this._sources.values()].find(source => source.id === datum.props.spatialID);
    if (!source) return;

    const held = datum.props.tileIDs?.length ?? 1;
    if (held + missing.length > MAX_FEATURE_TILES) return;

    const now = Date.now();
    for (const tileID of missing) {
      if (source.loaded.has(tileID)) continue;
      const wanted = source.wanted.get(tileID);
      if (wanted) {
        wanted.askedAt = now;
      } else {
        const tile = this.getTile(tileID);
        if (source.wanted.size >= MAX_WANTED_TILES && !this._makeRoomFor(source, tile)) continue;
        source.wanted.set(tileID, { tile: tile, askedAt: now, failures: 0, retryAt: 0 });
      }
    }
    this._loadWanted(source);
  }


  /**
   * Makes room on a source's full wanted list for a tile, by dropping the one furthest from the
   * view, if it's further than this one (and its request isn't in flight).
   * @param  source - the vector tile source
   * @param  tile   - the tile that wants a place on the list
   * @return `true` if there's room for it now
   */
  protected _makeRoomFor(source: VTSource, tile: Tile): boolean {
    let furthestID: TileID | null = null;
    let furthest = this._distanceFromView(tile);
    for (const [tileID, wanted] of source.wanted) {
      if (source.wantedInflight.has(tileID)) continue;
      const d = this._distanceFromView(wanted.tile);
      if (d > furthest) {
        furthest = d;
        furthestID = tileID;
      }
    }
    if (!furthestID) return false;
    source.wanted.delete(furthestID);
    return true;
  }


  /**
   * How far a tile is from the middle of the view, for ordering tiles by it.
   * @param  tile - the tile
   * @return the squared distance between their centers, in world units
   */
  protected _distanceFromView(tile: Tile): number {
    const [x, y] = tile.worldExtent.center();
    const [cx, cy] = projWgs84ToWorld(this.context.viewport.centerLoc());
    return (x - cx) ** 2 + (y - cy) ** 2;
  }


  /**
   * Requests a source's wanted tiles that are due, nearest the view first, up to
   * `MAX_WANTED_INFLIGHT` at a time. Nothing goes while the view's own tiles are loading: they come
   * first. Drops the tiles that are loaded meanwhile (by the view), and the ones that nothing has
   * asked for in `WANTED_EXPIRE_MS`.
   * @param  source - the vector tile source
   */
  protected _loadWanted(source: VTSource): void {
    if (!source.wanted.size || source.wantedInflight.size >= MAX_WANTED_INFLIGHT) return;

    const context = this.context;
    const network = context.systems.network!;

    // The view's tiles first.
    const prefix = `vt-${source.id}-`;
    const isWanted = (requestID: RequestID) => source.wantedInflight.has(requestID.slice(prefix.length));
    if (network.hasMatching(requestID => requestID.startsWith(prefix) && !isWanted(requestID))) return;

    const now = Date.now();
    const due: VTWantedTile[] = [];
    for (const [tileID, wanted] of source.wanted) {
      if (source.wantedInflight.has(tileID)) continue;
      if (source.loaded.has(tileID) || now - wanted.askedAt > WANTED_EXPIRE_MS) {
        source.wanted.delete(tileID);
      } else if (wanted.retryAt <= now) {
        due.push(wanted);
      }
    }
    if (!due.length) return;

    due.sort((a, b) => this._distanceFromView(a.tile) - this._distanceFromView(b.tile));

    for (const wanted of due) {
      if (source.wantedInflight.size >= MAX_WANTED_INFLIGHT) break;
      const tileID = wanted.tile.id;
      const request = this._loadTileAsync(source, wanted.tile);
      if (!request) continue;   // (already in flight, or loaded)

      source.wantedInflight.add(tileID);
      request.then(() => {
        source.wantedInflight.delete(tileID);
        if (this._sources.get(source.template) !== source) return;   // (reset meanwhile)
        if (source.loaded.has(tileID)) {
          source.wanted.delete(tileID);
        } else {   // (it failed: it's tried again a while later)
          wanted.retryAt = Date.now() + WANTED_RETRY_MS * (2 ** wanted.failures);
          wanted.failures++;
        }
        this._performMerges(source);
        this._loadWanted(source);
      });
    }
  }


  /**
   * Because vector tiled data can be different at different zooms,
   * the caches and indexes need to be setup "per-zoom".
   * This function will return the existing zoom cache, or create one if needed.
   * @param  source  - The vector tile source
   * @param  zoom    - The zoom level we are interested in
   * @return the cache for the given zoom level
   */
  protected _getZoomCache(source: VTSource, zoom: number): VTZoomCache {
    let cache = source.zoomCache.get(zoom);

    if (!cache) {
      cache = {
        spatialID: this._hasOneCache(source) ? source.id : `${source.id}.z${zoom}`,
        zoom: zoom,
        toMerge: new Set<DataID>(),
        edges: new Map<EdgeID, Map<HashString, Map<DataID, VTEdgeBox[]>>>(),
        edgesOf: new Map<DataID, Map<EdgeID, VTEdgeBox[]>>(),
        reach: 0,
        merging: false,
        pieces: new Map<string, Map<TileID, VTPieces>>(),
        assembled: new Map<string, string[]>(),
        waiting: new Map<TileID, Set<string>>()
      };

      source.zoomCache.set(zoom, cache);
    }

    return cache;
  }


  /**
   * Fetches a single vector tile, in a worker: a z/x/y tile, or a tile of a PMTiles archive. The
   * worker also decodes it and prepares its features (`prepareVTFeatures`), so only assembling and
   * indexing them is left for the main thread (see `design/vector-tiles.md`).
   * A PMTiles archive's tasks all go to one worker (`affinity`), where its reader keeps the
   * archive's header and directories.
   * @param  source  - The vector tile source to load
   * @param  tile    - The tile to load
   * @return the fetch promise, or `undefined` if the tile is loaded or loading
   */
  protected _loadTileAsync(source: VTSource, tile: Tile): Promise<void> | undefined {
    const context = this.context;
    const network = context.systems.network!;
    const rapid = context.systems.rapid;     // optional
    const schema = context.systems.schema;   // optional

    const tileID = tile.id;
    if (source.loaded.has(tileID)) return;

    const requestID = `vt-${source.id}-${tileID}`;
    if (network.isInflight(requestID)) return;

    const [x, y, z] = tile.xyz;
    const prepare: VTPrepareOptions = { idField: source.idField, keyPoints: source.keyPoints, skipLayers: this._skipLayers(source), leaveOut: source.leaveOut };
    if (source.leaveOut.length) {
      // What the conditions can read: the schema's lists, and the lookup tables they name
      if (schema) prepare.lists = schema.lists;
      if (rapid && source.leaveOutTables.length) {
        prepare.tables = {};
        for (const tableID of source.leaveOutTables) {
          const table = rapid.tables.get(tableID);
          if (table) prepare.tables[tableID] = table.toJSON().rows;
        }
      }
    }

    let request: Promise<VTPreparedFeature[]>;
    if (source.isPMTiles) {
      request = network.fetch<VTPreparedFeature[]>(source.template, {
        requestID,
        listenerID: 'vectortile:fetchPMTile',
        listenerData: { tileXYZ: [x, y, z], prepare: prepare },
        affinity: source.template
      });

    } else {
      const url = source.template
        .replace('{x}', x.toString())
        .replace('{y}', y.toString())
        .replace(/\{[t-]y\}/, (2 ** z - y - 1).toString())  // TMS-flipped y coordinate
        .replace(/\{z(oom)?\}/, z.toString())
        .replace(/\{switch:([^}]+)\}/, function(s: string, r: string) {
          const subdomains = r.split(',');
          return subdomains[(x + y) % subdomains.length];
        });

      request = network.fetch<VTPreparedFeature[]>(url, {
        requestID,
        listenerID: 'vectortile:fetchMVT',
        listenerData: { tileXYZ: [x, y, z], prepare: prepare }
      });
    }

    return request
      .then(results => {
        if (this._sources.get(source.template) !== source) return;   // (reset meanwhile)
        source.loaded.set(tileID, tile);
        this._processVTResults(source, tile, results);
      })
      .catch(err => {
        if (err.name === 'AbortError') return;          // ok
        if (err instanceof Error) console.error(err);   // eslint-disable-line no-console
      });
  }


  /**
   * Assembles and indexes a tile's features, prepared by the worker (see `prepareVTFeatures`).
   * Both the MVT path and the PMTiles path converge here.
   * @param  source  - the vector tile source
   * @param  tile    - the Tile that was fetched
   * @param  results - the tile's prepared features
   */
  protected _processVTResults(source: VTSource, tile: Tile, results: VTPreparedFeature[]): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const z = tile.xyz[2];

    // An empty tile holds no more of the features that go on into it.
    if (!results?.length) {
      const cache = source.zoomCache.get(z);
      if (cache) this._finishWaiting(source, cache, tile, new Set<string>());
      return;
    }

    const cache = this._getZoomCache(source, z);

    const newFeatures = [];
    const tilePieces = new Map<string, VTPieces>();   // features with a stable ID, assembled after the loop
    for (const { layerID, origID, prophash, stableID, parts, bboxes, excluded } of results) {
      if (excluded) {
        const key = stableID ?? prophash;
        if (!source.excluded.has(key)) {
          source.excluded.set(key, new GeoJSONData(context, {
            id:         stableID ?? `${source.id}-excluded-${prophash}`,
            serviceID:  this.id,
            spatialID:  source.id,
            datasetID:  source.datasetID,
            geojson:    { type: 'Feature', properties: excluded, geometry: null }
          }, true));   // (adopts it: nothing else holds the decoded tile)
        }
        continue;
      }

      // The feature's stable ID: its source's ID field (`idField`), or else its `id` property, if it
      // has one. Overture's is `id`, the GERS ID, which doesn't depend on the tile or zoom (but is only
      // in z14 tiles). The pieces cut by tile edges share it, so it can't be the local ID until they're
      // merged on it (see `design/data-ids.md`).
      // For a source with stable IDs, the feature's pieces are kept by that ID, and assembled below.
      const assembleID = (source.idField || source.keyPoints) ? stableID : undefined;
      let pieces: VTPieces | undefined;
      if (assembleID) {
        pieces = tilePieces.get(assembleID);
        if (!pieces) {
          pieces = { parts: [], layerID: layerID, origID: origID, prophash: prophash, reaches: new Set<TileID>() };
          tilePieces.set(assembleID, pieces);
        }
      }

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (pieces) {
          pieces.parts.push(part);
          if (part.geometry?.type !== 'Point') {
            const [w, s, e, n] = bboxes[i];
            for (const tileID of this._neighborsReached(new Extent([w, s], [e, n]), tile)) {
              pieces.reaches.add(tileID);
            }
          }
          continue;
        }

        const props: GeoJSONProps = {
          prophash:   prophash,
          layerID:    layerID,
          origID:     origID,
          stableID:   stableID,
          tileID:     tile.id,
          serviceID:  this.id,
          spatialID:  source.id,
          datasetID:  source.datasetID,
          geojson:    part
        };

        const d = new GeoJSONData(context, props, true);   // (adopts the part: nothing else holds the decoded tile)
        newFeatures.push(d);
      }
    }

    // Pieces that might merge with pieces in neighbor tiles. How far the tile's pieces reach past its
    // edges (its buffer) says how near an edge a piece can be, and still be overlapped by a neighbor's.
    const te = tile.worldExtent;
    for (const d of newFeatures) {
      const extent = d.geoms.parts[0]?.world?.extent;
      if (!extent) continue;
      cache.reach = Math.max(cache.reach,
        te.min[0] - extent.min[0], extent.max[0] - te.max[0],
        te.min[1] - extent.min[1], extent.max[1] - te.max[1]
      );
    }
    for (const d of newFeatures) {
      this._considerForMerge(cache, d, tile);
    }

    // Features with a stable ID: keep this tile's pieces of each, and assemble it again from all of its pieces.
    const toRemoveIDs: DataID[] = [];
    const assembledIDs = new Set<string>();
    for (const [assembleID, pieces] of tilePieces) {
      if (!pieces.parts.length) continue;   // every part was in the buffer

      let byTile = cache.pieces.get(assembleID);
      if (!byTile) {
        byTile = new Map<TileID, VTPieces>();
        cache.pieces.set(assembleID, byTile);
      }
      byTile.set(tile.id, pieces);

      const assembled = this._assemble(source, assembleID, byTile);
      const localIDs = assembled.map(d => d.id);
      for (const oldID of cache.assembled.get(assembleID) ?? []) {
        if (!localIDs.includes(oldID)) toRemoveIDs.push(oldID);
      }
      cache.assembled.set(assembleID, localIDs);
      assembledIDs.add(assembleID);
      this._noteWaiting(cache, assembleID, assembled[0]?.props.missingTileIDs);
      newFeatures.push(...assembled);
    }

    if (toRemoveIDs.length) {
      spatial.removeItems(cache.spatialID, toRemoveIDs);
    }
    if (newFeatures.length) {
      spatial.replaceData(cache.spatialID, newFeatures);
      // (Vector tiles are custom data, or an Overture dataset on the Rapid layer.)
    }

    this._finishWaiting(source, cache, tile, assembledIDs);
  }


  /**
   * Returns the neighbor tiles across the edges of its tile that a piece reaches, where the feature
   * may go on. Reaching an edge counts, within half a cell of the tile's grid: a source whose tiles
   * have no buffer cuts its features exactly at the edges.
   * @param  extent - the piece's extent, WGS84
   * @param  tile   - the tile that holds it
   * @return the neighbor tiles' IDs (none past the top or bottom of the world; the east and west wrap)
   */
  protected _neighborsReached(extent: Extent, tile: Tile): TileID[] {
    const te = tile.wgs84Extent;
    const [x, y, z] = tile.xyz;
    const n = 2 ** z;
    const tolX = (te.max[0] - te.min[0]) / 4096 / 2;
    const tolY = (te.max[1] - te.min[1]) / 4096 / 2;

    const results: TileID[] = [];
    if (extent.min[0] <= te.min[0] + tolX) results.push(`${(x - 1 + n) % n},${y},${z}`);   // west
    if (extent.max[0] >= te.max[0] - tolX) results.push(`${(x + 1) % n},${y},${z}`);       // east
    if (extent.max[1] >= te.max[1] - tolY && y > 0) results.push(`${x},${y - 1},${z}`);    // north
    if (extent.min[1] <= te.min[1] + tolY && y < n - 1) results.push(`${x},${y + 1},${z}`);   // south
    return results;
  }


  /**
   * Returns the tiles that a feature with a stable ID may go on into, and that aren't loaded yet.
   * Until they are, the feature is only as much of it as the loaded tiles hold: it isn't complete.
   * @param  source - the vector tile source
   * @param  byTile - the feature's pieces, by the tile that holds them
   * @return the tiles' IDs, sorted (empty when the feature is complete)
   */
  protected _missingTiles(source: VTSource, byTile: Map<TileID, VTPieces>): TileID[] {
    const missing = new Set<TileID>();
    for (const pieces of byTile.values()) {
      for (const tileID of pieces.reaches) {
        if (!source.loaded.has(tileID)) missing.add(tileID);
      }
    }
    return [...missing].sort();
  }


  /**
   * Notes that a feature waits for some tiles, so it's looked at again when they arrive (see `_finishWaiting`).
   * @param  cache      - the zoom cache
   * @param  assembleID - the feature's stable ID
   * @param  tileIDs    - the tiles it waits for
   */
  protected _noteWaiting(cache: VTZoomCache, assembleID: string, tileIDs: Nullable<TileID[]>): void {
    for (const tileID of tileIDs ?? []) {
      let waiting = cache.waiting.get(tileID);
      if (!waiting) {
        waiting = new Set<string>();
        cache.waiting.set(tileID, waiting);
      }
      waiting.add(assembleID);
    }
  }


  /**
   * When a tile arrives, the features that waited for it and that it holds no piece of are done
   * waiting for it: each one's parts are replaced with new data that says which tiles are still
   * missing (none, once it's complete). Its shape doesn't change, so it isn't assembled again.
   * @param  source       - the vector tile source
   * @param  cache        - the tile's zoom cache
   * @param  tile         - the tile that arrived
   * @param  assembledIDs - the features that were assembled again from this tile (they're up to date)
   */
  protected _finishWaiting(source: VTSource, cache: VTZoomCache, tile: Tile, assembledIDs: Set<string>): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const waiting = cache.waiting.get(tile.id);
    if (!waiting) return;
    cache.waiting.delete(tile.id);

    const updated: GeoJSONData[] = [];
    const toRemoveIDs: DataID[] = [];
    for (const assembleID of waiting) {
      if (assembledIDs.has(assembleID)) continue;
      const byTile = cache.pieces.get(assembleID);
      if (!byTile) continue;

      // A line of a source that cuts lines by stretch is cut once it's complete: assemble it again.
      const missing = this._missingTiles(source, byTile);
      if (!missing.length && source.cutByStretch) {
        const assembled = this._assemble(source, assembleID, byTile);
        const localIDs = assembled.map(d => d.id);
        for (const oldID of cache.assembled.get(assembleID) ?? []) {
          if (!localIDs.includes(oldID)) toRemoveIDs.push(oldID);
        }
        cache.assembled.set(assembleID, localIDs);
        updated.push(...assembled);
        continue;
      }

      for (const localID of cache.assembled.get(assembleID) ?? []) {
        const d = spatial.getItem<GeoJSONData>(cache.spatialID, localID);
        if (d) updated.push(d.update({ missingTileIDs: missing.length ? missing : undefined }));
      }
    }

    if (toRemoveIDs.length) {
      spatial.removeItems(cache.spatialID, toRemoveIDs);
    }
    if (updated.length) {
      spatial.replaceData(cache.spatialID, updated);
    }
  }


  /**
   * The layers of a source's tiles to leave out. A subclass leaves out layers it has no use for.
   * (The worker leaves them out, as it prepares a tile's features: see `prepareVTFeatures`.)
   * @param  source - the vector tile source
   * @return the layers' IDs
   */
  protected _skipLayers(source: VTSource): string[] {
    return [];
  }


  /**
   * Assembles a feature that has a stable ID from all of its pieces, in every loaded tile that holds one.
   * The result depends only on which tiles are loaded, not on the order they arrived in:
   * - Polygons: the union of the pieces. Each piece overlaps its neighbors in the tiles' buffers,
   *   so the union is the feature, as far as the loaded tiles reach.
   * - Lines: each piece clipped to its own tile (dropping the buffer), then joined end to end
   *   where they meet at the tiles' edges.
   * - Points: one of each, from any tile.
   * A feature in several parts (a Multi* feature) gets the local ID `${stableID}:${part}`, with its
   * parts in order of their extents, and a feature in one part gets the stable ID.
   * Each part says which tiles the feature may go on into that aren't loaded yet (`missingTileIDs`):
   * until they are, it isn't complete.
   * A line of a source that cuts lines by stretch (`cutByStretch`) is cut once it's complete: the stretches
   * are fractions of the whole line's length. Each piece is named by its stretch
   * (`${stableID}@0.105-0.929`, see `cleanCutByStretch`).
   * @param  source     - the vector tile source
   * @param  stableID   - the feature's stable ID
   * @param  byTile     - the feature's pieces, by the tile that holds them
   * @return the feature, as one `GeoJSONData` for each of its parts (or pieces)
   */
  protected _assemble(source: VTSource, stableID: string, byTile: Map<TileID, VTPieces>): GeoJSONData[] {
    const context = this.context;
    const assembled = this._assembleParts(source, stableID, byTile);

    const line = assembled[0];
    if (!source.cutByStretch || assembled.length !== 1 || line.props.missingTileIDs) return assembled;
    const geojson = line.asGeoJSON() as GeoJSON.Feature;
    if (geojson.geometry?.type !== 'LineString') return assembled;

    const pieces = cleanCutByStretch(geojson);
    if (pieces.length < 2) return assembled;
    return pieces.map(piece => new GeoJSONData(context, {
      ...line.props,
      id: cleanPieceID(stableID, piece.range),
      geojson: piece.feature
    }, true));   // (adopts the piece: it was just made)
  }


  /**
   * Assembles a feature's parts from its pieces (see `_assemble`), before it's cut by stretch.
   * @param  source     - the vector tile source
   * @param  stableID   - the feature's stable ID
   * @param  byTile     - the feature's pieces, by the tile that holds them
   * @return the feature, as one `GeoJSONData` for each of its parts
   */
  protected _assembleParts(source: VTSource, stableID: string, byTile: Map<TileID, VTPieces>): GeoJSONData[] {
    const context = this.context;

    // The properties come from the piece in the lowest tile ID, so they don't depend on the order either.
    const tileIDs = [...byTile.keys()].sort();
    const first = byTile.get(tileIDs[0])!;
    const missing = this._missingTiles(source, byTile);
    const missingTileIDs = missing.length ? missing : undefined;

    // Most features are in one piece, in one tile: that piece is the feature.
    if (tileIDs.length === 1 && first.parts.length === 1) {
      const props: GeoJSONProps = {
        id:         stableID,
        prophash:   first.prophash,
        layerID:    first.layerID,
        origID:     first.origID,
        stableID:   stableID,
        tileIDs:    tileIDs,
        missingTileIDs: missingTileIDs,
        serviceID:  this.id,
        spatialID:  source.id,
        datasetID:  source.datasetID,
        geojson:    first.parts[0]
      };
      return [new GeoJSONData(context, props, true)];   // (adopts the part: only the pieces hold it)
    }

    const properties = { ...first.parts[0].properties };
    const polygons: Vec2[][][] = [];
    const lines: Vec2[][] = [];
    const points: Vec2[] = [];
    for (const tileID of tileIDs) {
      const pieces = byTile.get(tileID)!;
      for (const part of pieces.parts) {
        const geometry = part.geometry;
        if (geometry?.type === 'Polygon') {
          polygons.push(geometry.coordinates as Vec2[][]);
        } else if (geometry?.type === 'LineString') {
          const coords = geometry.coordinates as Vec2[];
          if (tileIDs.length === 1) {
            lines.push(coords);
          } else {
            lines.push(...this._clipLine(coords, this.getTile(tileID).wgs84Extent));
          }
        } else if (geometry?.type === 'Point') {
          points.push(geometry.coordinates as Vec2);
        }
      }
    }

    const results: GeoJSON.Geometry[] = [];

    if (polygons.length === 1 || (polygons.length && tileIDs.length === 1)) {   // nothing to union
      for (const coordinates of polygons) {
        results.push({ type: 'Polygon', coordinates: coordinates });
      }
    } else if (polygons.length) {
      // `Polyclip.union` always returns a MultiPolygon.
      // (We pass 2 args because the TypeScript expects `union(geom, ...moreGeoms)`)
      const merged = Polyclip.union(polygons[0] as Polyclip.Geom, ...polygons.slice(1) as Polyclip.Geom[]);
      for (const coordinates of merged) {
        const feature: GeoJSON.Feature = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: coordinates } };
        this._dedupePoints(feature);   // remove coincident points caused by the union operation
        results.push(feature.geometry!);
      }
    }

    if (lines.length) {
      const tolerance = this._joinTolerance(tileIDs[0]);
      for (const coordinates of this._joinLines(lines, tolerance)) {
        results.push({ type: 'LineString', coordinates: coordinates });
      }
    }

    const seen = new Set<string>();
    for (const point of points) {
      const key = point.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ type: 'Point', coordinates: point });
    }

    // Order the parts by their extents, so the part numbers don't depend on the order of the tiles.
    const parts = results
      .map(geometry => ({ geometry: geometry, extent: this._calcExtent({ type: 'Feature', properties: {}, geometry: geometry }) }))
      .filter(part => isFinite(part.extent.min[0]))
      .sort((a, b) => (a.extent.min[0] - b.extent.min[0]) || (a.extent.min[1] - b.extent.min[1]));

    return parts.map((part, i) => {
      const props: GeoJSONProps = {
        id:         parts.length === 1 ? stableID : `${stableID}:${i}`,
        prophash:   first.prophash,
        layerID:    first.layerID,
        origID:     first.origID,
        stableID:   stableID,
        tileIDs:    tileIDs,
        missingTileIDs: missingTileIDs,
        serviceID:  this.id,
        spatialID:  source.id,
        datasetID:  source.datasetID,
        geojson:    { type: 'Feature', properties: { ...properties }, geometry: part.geometry }
      };
      return new GeoJSONData(context, props, true);   // (adopts the props: they were just made)
    });
  }


  /**
   * Clips a line to an extent, as one or more lines (a line can leave the extent and come back).
   * Coordinates on the extent's edge are kept, so pieces of a line clipped to neighboring tiles
   * end where they meet.
   * @param  coords - the line's coordinates
   * @param  extent - the extent to clip to
   * @return the lines inside the extent
   */
  protected _clipLine(coords: Vec2[], extent: Extent): Vec2[][] {
    const [xmin, ymin] = extent.min;
    const [xmax, ymax] = extent.max;
    const results: Vec2[][] = [];
    let current: Vec2[] = [];

    const finish = () => {
      if (current.length >= 2) results.push(current);
      current = [];
    };

    for (let i = 0; i < coords.length - 1; i++) {
      const [x0, y0] = coords[i];
      const [x1, y1] = coords[i + 1];

      // Liang-Barsky: where the segment enters (t0) and leaves (t1) the extent.
      const dx = x1 - x0;
      const dy = y1 - y0;
      let t0 = 0;
      let t1 = 1;
      let inside = true;
      for (const [p, q] of [[-dx, x0 - xmin], [dx, xmax - x0], [-dy, y0 - ymin], [dy, ymax - y0]]) {
        if (p === 0) {
          if (q < 0) { inside = false; break; }   // parallel to this edge, and outside it
        } else {
          const t = q / p;
          if (p < 0) {
            if (t > t1) { inside = false; break; }
            if (t > t0) t0 = t;
          } else {
            if (t < t0) { inside = false; break; }
            if (t < t1) t1 = t;
          }
        }
      }

      if (!inside) {
        finish();
        continue;
      }

      const a: Vec2 = t0 === 0 ? coords[i] : [x0 + t0 * dx, y0 + t0 * dy];
      const b: Vec2 = t1 === 1 ? coords[i + 1] : [x0 + t1 * dx, y0 + t1 * dy];
      if (!current.length) {
        current.push(a);
      } else if (t0 > 0) {   // came back in: a new line
        finish();
        current.push(a);
      }
      if (!vecEqual(b, current.at(-1)!)) {   // (a segment that only touches the edge adds nothing)
        current.push(b);
      }
      if (t1 < 1) finish();   // left the extent
    }
    finish();

    return results;
  }


  /**
   * Joins lines end to end where their ends are within a tolerance of each other.
   * Each tile works out where a line crosses its edge from its own copy of the line, whose points
   * past the buffer are rounded to the tile's grid, so the two ends can differ by a little.
   * @param  lines     - the lines to join (only the pieces of one feature)
   * @param  tolerance - how far apart two ends may be, in degrees
   * @return the joined lines
   */
  protected _joinLines(lines: Vec2[][], tolerance: number): Vec2[][] {
    const results = lines.map(line => line.slice());
    const near = (a: Vec2, b: Vec2) => Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;

    let joined = true;
    while (joined) {
      joined = false;
      for (let i = 0; i < results.length && !joined; i++) {
        for (let j = i + 1; j < results.length && !joined; j++) {
          const a = results[i];
          const b = results[j];
          let line: Vec2[] | undefined;
          if (near(a.at(-1)!, b[0])) {
            line = [...a, ...b.slice(1)];
          } else if (near(b.at(-1)!, a[0])) {
            line = [...b, ...a.slice(1)];
          } else if (near(a.at(-1)!, b.at(-1)!)) {
            line = [...a, ...b.slice(0, -1).reverse()];
          } else if (near(a[0], b[0])) {
            line = [...a.slice().reverse(), ...b.slice(1)];
          }
          if (line) {
            results.splice(j, 1);
            results[i] = line;
            joined = true;
          }
        }
      }
    }

    return results;
  }


  /**
   * How far apart the ends of a line's pieces may be, to be joined: two of the tile's grid cells
   * (an MVT tile's grid is usually 4096 cells across).
   * @param  tileID - a tile that holds a piece
   * @return the tolerance, in degrees
   */
  protected _joinTolerance(tileID: TileID): number {
    const extent = this.getTile(tileID).wgs84Extent;
    const width = extent.max[0] - extent.min[0];
    const height = extent.max[1] - extent.min[1];
    return 2 * Math.max(width, height) / 4096;
  }


  /**
   * Record a polygon as a merge candidate if it reaches an edge of its tile, or comes near enough
   * that a piece from the neighbor tile could overlap it (within `reach`). It's queued (`toMerge`),
   * and indexed by those edges, with its box.
   * Lines aren't stitched for a source without stable IDs, and points are never merged.
   *
   * Note that we assume the features in here to be single-part features
   * split by `prepareVTFeatures()`: 'Point', 'LineString', or 'Polygon'.
   *
   * @param  cache - the per-zoom cache
   * @param  d     - the GeoJSONData feature
   * @param  tile  - the tile that holds it
   */
  protected _considerForMerge(cache: VTZoomCache, d: GeoJSONData, tile: Tile): void {
    const part = d.geoms.parts[0]!;      // Expect a single part
    if (part.type !== 'Polygon') return;

    const extent = part.world?.extent;
    if (!extent || !part.orig?.coords) return;   // invalid geometry

    const edges = this._touchedEdges(extent, tile, cache.reach);
    if (!edges.size) return;

    this._indexEdges(cache, d, edges);
    cache.toMerge.add(d.id);
  }


  /**
   * Gather the tile edges that the given extent reaches or comes near, with its box.
   * EdgeID are formatted like `lowID:highID` with the lower x/y tile first.
   * @param   extent - the Extent to test, in world coordinates
   * @param   tile   - the Tile to test
   * @param   reach  - how near an edge counts, in world coordinates (0 for reaching it)
   * @return  Map of each edge, to the extent's box (grown by `_edgePad`) and tile
   */
  protected _touchedEdges(extent: Extent, tile: Tile, reach: number): Map<EdgeID, VTEdgeBox[]> {
    const [x, y, z] = tile.xyz;
    const te = tile.worldExtent;
    const pad = this._edgePad(z);
    const near = reach + pad;
    const box = new Extent([extent.min[0] - pad, extent.min[1] - pad], [extent.max[0] + pad, extent.max[1] + pad]);
    const edges = new Map<EdgeID, VTEdgeBox[]>();

    if (extent.min[0] <= te.min[0] + near) edges.set(`${x - 1},${y},${z}:${x},${y},${z}`, [{ box: box, tileID: tile.id }]);   // west
    if (extent.max[0] >= te.max[0] - near) edges.set(`${x},${y},${z}:${x + 1},${y},${z}`, [{ box: box, tileID: tile.id }]);   // east
    if (extent.min[1] <= te.min[1] + near) edges.set(`${x},${y - 1},${z}:${x},${y},${z}`, [{ box: box, tileID: tile.id }]);   // north (world y grows to the south)
    if (extent.max[1] >= te.max[1] - near) edges.set(`${x},${y},${z}:${x},${y + 1},${z}`, [{ box: box, tileID: tile.id }]);   // south

    return edges;
  }


  /**
   * How close two pieces must come to be tried for a merge: two cells of the tile's grid (MVT tiles
   * have 4096 cells a side), in world coordinates.
   * @param   z - the tile zoom
   * @return  the distance, in world coordinates
   */
  protected _edgePad(z: number): number {
    return 2 * (WORLD_SIZE / 2 ** z) / 4096;
  }


  /**
   * Add a polygon to the cache's index of the tile edges that polygons reach or come near.
   * @param  cache - the per-zoom cache
   * @param  d     - the polygon
   * @param  edges - the edges, with the boxes of its pieces there
   */
  protected _indexEdges(cache: VTZoomCache, d: GeoJSONData, edges: Map<EdgeID, VTEdgeBox[]>): void {
    const prophash = d.props.prophash as HashString;
    cache.edgesOf.set(d.id, edges);

    for (const [edgeID, boxes] of edges) {
      let byHash = cache.edges.get(edgeID);
      if (!byHash) {
        byHash = new Map<HashString, Map<DataID, VTEdgeBox[]>>();
        cache.edges.set(edgeID, byHash);
      }
      let byID = byHash.get(prophash);
      if (!byID) {
        byID = new Map<DataID, VTEdgeBox[]>();
        byHash.set(prophash, byID);
      }
      byID.set(d.id, boxes);
    }
  }


  /**
   * Remove a polygon from the cache's index of tile edges, and from the merge queue.
   * @param  cache    - the per-zoom cache
   * @param  dataID   - the polygon
   * @param  prophash - its property hash
   */
  protected _unindexEdges(cache: VTZoomCache, dataID: DataID, prophash: HashString): void {
    const edges = cache.edgesOf.get(dataID);
    cache.edgesOf.delete(dataID);
    cache.toMerge.delete(dataID);
    if (!edges) return;

    for (const edgeID of edges.keys()) {
      const byHash = cache.edges.get(edgeID);
      const byID = byHash?.get(prophash);
      if (!byHash || !byID) continue;

      byID.delete(dataID);
      if (!byID.size) byHash.delete(prophash);
      if (!byHash.size) cache.edges.delete(edgeID);
    }
  }


  /**
   * Whether pieces from two different tiles overlap: any box in one list meets a box from another
   * tile in the other. (Pieces from one tile don't overlap: they're different features.)
   * @param   a - boxes of one polygon's pieces at an edge
   * @param   b - boxes of another polygon's pieces at the same edge
   * @return  `true` if they meet
   */
  protected _boxesMeet(a: VTEdgeBox[], b: VTEdgeBox[]): boolean {
    for (const boxA of a) {
      for (const boxB of b) {
        if (boxA.tileID !== boxB.tileID && boxA.box.intersects(boxB.box)) return true;
      }
    }
    return false;
  }


  /**
   * Reassemble features that are split across tile edges.
   * Pieces are queued (`toMerge`) when a tile loads. Each queued piece is grouped with the pieces from
   * other tiles that it meets at a tile edge (`_mergeGroups`), and each group is unioned once (`_mergePolygons`).
   * With a scheduler, each group is an idle task of its own, so frames are drawn between them: a
   * group can take a second or more (see "Custom sources: the merge pass" in `design/vector-tiles.md`).
   * Without one, they're all merged now.
   * @param  source - the vector tile source to process
   */
  protected _performMerges(source: VTSource): void {
    const scheduler = this.context.systems.scheduler;

    for (const cache of source.zoomCache.values()) {
      if (!scheduler) {
        for (const group of this._mergeGroups(cache)) {
          this._mergePolygons(cache, group);
        }
        continue;
      }

      if (cache.merging) continue;   // the pass that's running takes what's queued now, after its groups
      cache.merging = true;

      let groups: Map<DataID, GeoJSONData>[] = [];
      const step = (): void => {
        if (source.zoomCache.get(cache.zoom) !== cache) {
          cache.merging = false;   // reset since
          return;
        }
        if (!groups.length) {
          groups = this._mergeGroups(cache);
        }
        const group = groups.shift();
        if (!group) {
          cache.merging = false;
          return;
        }
        this._mergePolygons(cache, group);
        next();
      };
      const next = (): void => {
        scheduler.scheduleIdleTask(step)
          .catch(() => { cache.merging = false; });   // cancelled (e.g. a reset)
      };
      next();
    }
  }


  /**
   * Take the queued pieces out of the queue, and group each one with the pieces it meets: the same
   * `prophash`, at the same tile edge, from another tile, with boxes that meet. A group holds every
   * piece linked to another by meeting it, so each piece is unioned once, however many it meets.
   * @param  cache - the per-zoom cache
   * @return the groups of two or more pieces, each with the current data for its pieces
   */
  protected _mergeGroups(cache: VTZoomCache): Map<DataID, GeoJSONData>[] {
    const spatial = this.context.systems.spatial!;

    const parent = new Map<DataID, DataID>();
    const find = (dataID: DataID): DataID => {
      let root = dataID;
      while (parent.get(root) !== root) root = parent.get(root)!;
      let curr = dataID;
      while (curr !== root) {     // shorten the path for the next search
        const next = parent.get(curr)!;
        parent.set(curr, root);
        curr = next;
      }
      return root;
    };
    const link = (a: DataID, b: DataID): void => {
      if (!parent.has(a)) parent.set(a, a);
      if (!parent.has(b)) parent.set(b, b);
      const rootA = find(a);
      const rootB = find(b);
      if (rootA !== rootB) parent.set(rootA, rootB);
    };

    for (const dataID of cache.toMerge) {
      const d = spatial.getItem<GeoJSONData>(cache.spatialID, dataID);
      if (!d) continue;   // data is gone?

      const prophash = d.props.prophash as HashString;
      for (const [edgeID, boxes] of cache.edgesOf.get(dataID) ?? []) {
        const others = cache.edges.get(edgeID)?.get(prophash);
        if (!others) continue;

        for (const [otherID, otherBoxes] of others) {
          if (otherID === dataID) continue;
          if (this._boxesMeet(boxes, otherBoxes)) {
            link(dataID, otherID);
          }
        }
      }
    }
    cache.toMerge.clear();

    const byRoot = new Map<DataID, Map<DataID, GeoJSONData>>();
    for (const dataID of parent.keys()) {
      const d = spatial.getItem<GeoJSONData>(cache.spatialID, dataID);
      if (!d) continue;

      const root = find(dataID);
      let group = byRoot.get(root);
      if (!group) {
        group = new Map<DataID, GeoJSONData>();
        byRoot.set(root, group);
      }
      group.set(dataID, d);
    }

    return [...byRoot.values()].filter(group => group.size > 1);
  }


  /**
   * The edges that a merged polygon is still at, out of the edges its pieces were at.
   * @param   d     - the merged polygon (or one part of it)
   * @param   edges - the edges its pieces were at, with their boxes
   * @return  the edges, with the boxes of the pieces that it covers
   */
  protected _edgesStillReached(d: GeoJSONData, edges: Map<EdgeID, VTEdgeBox[]>): Map<EdgeID, VTEdgeBox[]> {
    const result = new Map<EdgeID, VTEdgeBox[]>();
    const extent = d.geoms.parts[0]?.world?.extent;
    if (!extent) return result;

    for (const [edgeID, boxes] of edges) {
      const kept = boxes.filter(b => b.box.intersects(extent));
      if (kept.length) result.set(edgeID, kept);
    }

    return result;
  }



//  /**
//   * Merge candidate features that cross the given tile edge.
//   * Note that we don't do anything until both tiles have been loaded.
//   * @param  source - the vector tile source
//   * @param  cache  - the per-zoom cache
//   * @param  edgeID - the edge to process
//   * @return `true` if anything was merged
//   */
//  protected _mergeAcrossEdgeOLD(source: VTSource, cache: VTZoomCache, edgeID: EdgeID): boolean {
//    const spatial = this.context.systems.spatial!;
//
//    const dataIDs = cache.toMerge.get(edgeID);
//    if (!dataIDs || !dataIDs.size) {
//      cache.toMerge.delete(edgeID);
//      return false;
//    }
//
//    const [lowID, highID] = edgeID.split(':');
//    const lowTile = source.loaded.get(lowID);
//    const highTile = source.loaded.get(highID);
//    if (!lowTile || !highTile) return false;   // do nothing until both tiles are loaded
//
//    // Remove this edge from the queue and increment the merge counter.
//    cache.toMerge.delete(edgeID);
//    const mergeCount = cache.mergeCount.get(edgeID) ?? 0;
//    cache.mergeCount.set(edgeID, mergeCount + 1);
//
//    // Gather merge candidates
//    const polys: GeoJSONData[] = [];
//    const lines: GeoJSONData[] = [];
//    for (const dataID of dataIDs) {
//      const d = spatial.getItem<GeoJSONData>(cache.spatialID, dataID);
//      if (!d) continue;
//      const type = d.geoms.parts[0]?.type;
//      if (type === 'Polygon') {
//        polys.push(d);
//      } else if (type === 'LineString') {
//        lines.push(d);
//      }
//    }
//
//    let didMerge = false;
//    // merge polygons that share the same prophash
//    const polygonGroups = utilArrayGroupBy(polys, (d => d.props.prophash as HashString));
//    for (const candidates of Object.values(polygonGroups)) {
//      if (candidates.length < 2) continue;
//      if (this._mergePolygons(cache, candidates, lowTile, highTile, edgeID)) {
//        didMerge = true;
//      }
//    }
//
//    // stitch lines that share the same prophash
//    const lineGroups = utilArrayGroupBy(lines, (d => d.props.prophash as HashString));
//    for (const group of Object.values(lineGroups)) {
//      if (group.length < 2) continue;
//      if (this._stitchLines(cache, group, edgeID)) {
//        didMerge = true;
//      }
//    }
//
//    return didMerge;
//  }


//  /**
//   * Update any old ids in the merge caches to point to newly merged features.
//   * Remove any pending merges that are no longer needed.
//   * @param  cache     - the per-zoom cache
//   * @param  oldIDs    - ids of the consumed features
//   * @param  newIDs    - ids of the replacement features
//   * @param  exceptID  - optional edge to skip (if we are currently merging that edge, don't add it again)
//   */
//  protected _updateMergeCaches(cache: VTZoomCache, oldIDs: DataID[], newIDs: DataID[], exceptID?: EdgeID): void {
//    for (const [edgeID, set] of cache.toMerge) {
//      let hasOld = false;
//      for (const oldID of oldIDs) {
//        if (set.has(oldID)) {
//          hasOld = true;
//          set.delete(oldID);
//        }
//      }
//      if (hasOld && edgeID !== exceptID) {
//        for (const newID of newIDs) {
//          set.add(newID);
//        }
//      }
//      if (!set.size) {
//        cache.toMerge.delete(edgeID);
//      }
//    }
//  }


  /**
   * Merge polygon features that cross an edge and share the same properties.
   * We'll choose the largest-area source feature as the "survivor".
   * Then union all source coordinates together using `Polyclip.union`.
   * If the merge results in a single merged polygon, the survivor gains that area.
   * If the merge results in multiple new polygons, we replace all old polygons with the new ones.
   * @param   cache    - the per-zoom cache holding the features
   * @param   candidates - source features to merge
   * @param   tileID   - the tile being processed
   * @return  `true` if a merge was performed
   * @throws  Error if the union unexpectedly produces no geometry
   */
  protected _mergePolygons(
    cache: VTZoomCache,
    candidates: Map<DataID, GeoJSONData>
  ): boolean {
    if (candidates.size < 2) return false;  // nothing to do

    const context = this.context;
    const spatial = context.systems.spatial!;

    // Note that we assume the features in here to be single-part 'Polygon' features
    // split by `prepareVTFeatures()`, with valid extent and coords confirmed
    // by `_considerForMerge()`.
    // We will try to retain the largest feature as the survivor.
    const sourceCoords: Polyclip.Geom[] = [];
    const sourceIDs: DataID[] = [];

    let survivor: GeoJSONData | undefined;
    let maxArea = -Infinity;
    let oldArea = 0;

    for (const d of candidates.values()) {
      const part = d.geoms.parts[0]!;
      const coords = part.orig!.coords as Polyclip.Geom;
      const area = part.world!.area as number;
      sourceCoords.push(coords);
      sourceIDs.push(d.id);
      oldArea += area;

      if (area > maxArea) {
        survivor = d;
        maxArea = area;
      }
    }
    if (!survivor) {
      throw new Error(`Failed to merge: no valid source features`);  // shouldn't happen
    }

    // Union all coordinates together..
    // (We pass 2 args because the TypeScript expects `union(geom, ...moreGeoms)`)
    const mergedCoords = Polyclip.union(sourceCoords[0], ...sourceCoords.slice(1));
    if (!mergedCoords || !mergedCoords.length) {
      throw new Error(`Failed to merge: no output coords`);  // shouldn't happen
    }

    // `Polyclip.union` always returns a MultiPolygon.
    const merged: GeoJSON.Feature = {
      type: 'Feature',
      geometry: {
        type: 'MultiPolygon',
        coordinates: mergedCoords
      },
      properties: { ...survivor.properties }   // shallow copy
    };

    // Break the MultiPolygon to single Polygon parts.
    const parts = this._toSingleFeatures(merged)
      .filter(part => {
        const extent = this._calcExtent(part);       // sanity check
        if (!isFinite(extent.min[0])) return false;  // invalid - no coordinates?

        this._dedupePoints(part);  // remove coincident points caused by the union operation

        // It shouldn't have an id at this point, but we will take no chances.
        delete part.id;
        delete part.properties?.id;

        return true;
      });


    let toRemoveIDs: DataID[] = [];
    let toReplace: GeoJSONData[] = [];

    if (parts.length === 0) {
      throw new Error(`Failed to merge: no output parts`);  // shouldn't happen

    } else if (parts.length === 1) {   // a single new part
      // In this case, the merge clearly succeeded.
      // The survivor gets the new merged geometry, as a new data element (data isn't changed in place).
      const merged = survivor.update({ geojson: parts[0] } as Partial<GeoJSONProps>);

      toRemoveIDs = sourceIDs.filter(id => id !== survivor.id);
      toReplace.push(merged);

    } else {    // multiple new parts
      // In this case, we're not sure whether anything happened.
      // If area has changed or number of parts has changed assume something happened.
      // Otherwise assume we have disjoint parts and leave them alone.
      const newData: GeoJSONData[] = [];
      let newArea = 0;

      for (const part of parts) {
        const props: GeoJSONProps = {
          prophash:    survivor.props.prophash,
          layerID:     survivor.props.layerID,
          origID:      survivor.props.origID,
          stableID:    survivor.props.stableID,
          serviceID:   this.id,
          spatialID:   survivor.props.spatialID,
          datasetID:   survivor.props.datasetID,
          geojson:     part
        };
        const d = new GeoJSONData(context, props, true);   // (adopts the part: the merge just made it)
        newData.push(d);

        const area = d.geoms.parts[0].world!.area as number;
        newArea += area;
      }

      const areaChanged = Math.abs(newArea - oldArea) > 1e-6;
      if (areaChanged || parts.length !== sourceIDs.length) {
        toRemoveIDs = sourceIDs;
        toReplace = newData;
      }
    }

    // The edges the pieces reached, for what replaces them.
    const edges = new Map<EdgeID, VTEdgeBox[]>();
    for (const dataID of sourceIDs) {
      for (const [edgeID, boxes] of cache.edgesOf.get(dataID) ?? []) {
        edges.set(edgeID, [...(edges.get(edgeID) ?? []), ...boxes]);
      }
    }

    // Remove old items from spatial caches and the edge index.
    const prophash = survivor.props.prophash as HashString;
    if (toRemoveIDs.length) {
      spatial.removeItems(cache.spatialID, toRemoveIDs);
      for (const toRemoveID of toRemoveIDs) {
        this._unindexEdges(cache, toRemoveID, prophash);
      }
    }

    // Add/replace new items, and index the edges they still reach, so pieces in tiles that load
    // later can find them. (Each group is unioned once, so they aren't queued again.)
    if (toReplace.length) {
      spatial.replaceData(cache.spatialID, toReplace);
      for (const d of toReplace) {
        this._unindexEdges(cache, d.id, prophash);   // the survivor, indexed as it was
        const reached = this._edgesStillReached(d, edges);
        if (reached.size) {
          this._indexEdges(cache, d, reached);
        }
      }
    }

    return toReplace.length > 0;
  }


//  /**
//   * Merge polygon features that cross an edge and share the same properties.
//   * We'll choose the largest-area source feature as the "survivor".
//   * Then union all source coordinates together using `Polyclip.union`.
//   * If the merge results in a single merged polygon, the survivor gains that area.
//   * If the merge results in multiple new polygons, we replace all old polygons with the new ones.
//   * @param   cache    - the per-zoom cache holding the features
//   * @param   features - source features to merge
//   * @param   lowTile  - the low tile
//   * @param   highTile - the high tile
//   * @param   edgeID   - the edge being processed
//   * @return  `true` if a merge was performed
//   * @throws  Error if the union unexpectedly produces no geometry
//   */
//  protected _mergePolygonsOLD(
//    cache: VTZoomCache,
//    features: GeoJSONData[],
//    lowTile:  Tile,
//    highTile: Tile,
//    edgeID: EdgeID
//  ): boolean {
//    if (features.length < 2) return false;  // nothing to do
//
//    const context = this.context;
//    const spatial = context.systems.spatial!;
//
//    // Pre-check: if no pair of features' world bboxes overlaps in area, the features are
//    // geometrically separate and won't union.  They just happen to touch the same tile edge
//    // because of the liberal <=/>= boundary test in `_touchedEdges`.  Features that genuinely
//    // need merging (tile-split pieces that carry buffer overlap) will always have overlapping
//    // bboxes, so this correctly separates the two cases without calling the expensive polyclip.
//    // const bboxes = features.map(d => d.geoms.world!.extent.bbox());
//    // let anyOverlap = false;
//    // for (let i = 0; i < bboxes.length && !anyOverlap; i++) {
//    //   for (let j = i + 1; j < bboxes.length; j++) {
//    //     const a = bboxes[i], b = bboxes[j];
//    //     if (a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY) {
//    //       anyOverlap = true;
//    //       break;
//    //     }
//    //   }
//    // }
//    // if (!anyOverlap) return false;
//
//    // Note that we assume the features in here to be single-part 'Polygon' features
//    // generated by `_toSingleFeatures()`, with valid extent and coords confirmed
//    // by `_considerForMerge()`.
//    // We will try to retain the largest feature as the survivor.
//    const sourceCoords: Polyclip.Geom[] = [];
//    const sourceIDs: DataID[] = [];
//
//    let survivor: GeoJSONData | undefined;
//    let maxArea = -Infinity;
//
//    for (const d of features) {
//      const part = d.geoms.parts[0]!;
//      const coords = part.orig!.coords as Polyclip.Geom;
//      const area = part.world!.area as number;
//      sourceCoords.push(coords);
//      sourceIDs.push(d.id);
//
//      if (area > maxArea) {
//        survivor = d;
//        maxArea = area;
//      }
//    }
//    if (!survivor) {
//      throw new Error(`Failed to merge: no valid source features`);  // shouldn't happen
//    }
//
//    // Union all coordinates together..
//    // (We pass 2 args because the TypeScript expects `union(geom, ...moreGeoms)`)
//    const mergedCoords = Polyclip.union(sourceCoords[0], ...sourceCoords.slice(1));
//    if (!mergedCoords || !mergedCoords.length) {
//      throw new Error(`Failed to merge: no output coords`);  // shouldn't happen
//    }
//
//    // `Polyclip.union` always returns a MultiPolygon.
//    const merged: GeoJSON.Feature = {
//      type: 'Feature',
//      geometry: {
//        type: 'MultiPolygon',
//        coordinates: mergedCoords
//      },
//      properties: { ...survivor.properties }   // shallow copy
//    };
//
//    // Break the MultiPolygon to single Polygon parts.
//    const parts = this._toSingleFeatures(merged)
//      .filter(part => {
//        const extent = this._calcExtent(part);       // sanity check
//        if (!isFinite(extent.min[0])) return false;  // invalid - no coordinates?
//
//        this._dedupePoints(part);  // remove coincident points caused by the union operation
//
//        // It shouldn't have an id at this point, but we will take no chances.
//        delete part.id;
//        delete part.properties?.id;
//
//        return true;
//      });
//
//
//    const toReplace: GeoJSONData[] = [];
//    let newIDs: DataID[] = [];
//    let oldIDs: DataID[];
//
//    if (parts.length === 0) {
//      throw new Error(`Failed to merge: no output parts`);  // shouldn't happen
//
//    } else if (parts.length === 1) {   // a single new part
//      // Update survivor in place with the new merged geometry.
//      survivor.props.geojson = parts[0];
//      survivor.updateGeometry().touch();
//      toReplace.push(survivor);
//      newIDs = [survivor.id];
//      oldIDs = sourceIDs.filter(id => id !== survivor.id);
//
//    } else {    // multiple new parts
//      // Some merges may have happened, we'll just replace all sources
//      oldIDs = sourceIDs;
//      for (const part of parts) {
//        const props: GeoJSONProps = {
//          prophash:   survivor.props.prophash,
//          layerID:    survivor.props.layerID,
//          origID:     survivor.props.origID,
//          serviceID:  this.id,
//          datasetID:  survivor.props.datasetID,
//          geojson:    part
//        };
//        const d = new GeoJSONData(context, props);
//        toReplace.push(d);
//        newIDs.push(d.id);
//      }
//    }
//
//    spatial.removeItems(cache.spatialID, oldIDs);
//    spatial.replaceData(cache.spatialID, toReplace);
//    this._updateMergeCaches(cache, oldIDs, newIDs, edgeID);
//
//    // The new geometry may need to re-enter the merge queue (but not for the current edgeID)
//    for (const d of toReplace) {
//      this._considerForMerge(cache, d, lowTile, edgeID);
//      this._considerForMerge(cache, d, highTile, edgeID);
//    }
//
//    return true;
//  }


//  /**
//   * Stitch a property-hash group of LineStrings: cluster pieces that share a coincident segment,
//   * then rebuild each cluster from its deduplicated segments (trimming tile-buffer stubs).
//   * @param  cache  - the per-zoom cache holding the lines
//   * @param  group  - same-property LineString features
//   * @param  edgeID - the edge being processed (excluded when re-pointing candidacy)
//   * @return `true` if the feature count dropped
//   */
//  protected _stitchLines(cache: VTZoomCache, group: GeoJSONData[], edgeID: EdgeID): boolean {
//    const context = this.context;
//    const spatial = context.systems.spatial!;
//    const SNAP = 1e9;   // ~0.1mm grid; matches identical source vertices across tiles
//
//    const keyOf = (p: number[]): string => `${Math.round(p[0] * SNAP)},${Math.round(p[1] * SNAP)}`;
//    const segKey = (a: string, b: string): string => (a < b ? `${a}\t${b}` : `${b}\t${a}`);
//
//    const coordOf = new Map<string, number[]>();
//    const lineSegs: string[][] = [];          // per line: its segment keys
//    const segCount = new Map<string, number>();
//
//    for (const d of group) {
//      const coords = d.geoms.parts[0]?.orig?.coords as number[][] | undefined;
//      if (!coords || coords.length < 2) { lineSegs.push([]); continue; }
//      const keys = coords.map(p => {
//        const k = keyOf(p);
//        if (!coordOf.has(k)) coordOf.set(k, p);
//        return k;
//      });
//      const segs: string[] = [];
//      for (let i = 0; i < keys.length - 1; i++) {
//        if (keys[i] === keys[i + 1]) continue;   // skip zero-length
//        const s = segKey(keys[i], keys[i + 1]);
//        segs.push(s);
//        segCount.set(s, (segCount.get(s) ?? 0) + 1);
//      }
//      lineSegs.push(segs);
//    }
//
//    // Union-find: connect lines that share a coincident (duplicated) segment.
//    const n = group.length;
//    const parent = Array.from({ length: n }, (_, i) => i);
//    const find = (i: number): number => {
//      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
//      return i;
//    };
//    const segOwner = new Map<string, number>();
//    for (let i = 0; i < n; i++) {
//      for (const s of lineSegs[i]) {
//        if ((segCount.get(s) ?? 0) < 2) continue;   // only shared segments connect pieces
//        const j = segOwner.get(s);
//        if (j === undefined) segOwner.set(s, i);
//        else parent[find(i)] = find(j);
//      }
//    }
//
//    const clusters = new Map<number, number[]>();
//    for (let i = 0; i < n; i++) {
//      const root = find(i);
//      let arr = clusters.get(root);
//      if (!arr) { arr = []; clusters.set(root, arr); }
//      arr.push(i);
//    }
//
//    let didMerge = false;
//    for (const idxs of clusters.values()) {
//      if (idxs.length < 2) continue;
//
//      // Build a deduplicated undirected graph of all segments in the cluster.
//      const adj = new Map<string, Set<string>>();
//      const link = (a: string, b: string): void => {
//        let sa = adj.get(a);
//        if (!sa) { sa = new Set(); adj.set(a, sa); }
//        let sb = adj.get(b);
//        if (!sb) { sb = new Set(); adj.set(b, sb); }
//        sa.add(b);
//        sb.add(a);
//      };
//      const usedSeg = new Set<string>();
//      for (const li of idxs) {
//        for (const s of lineSegs[li]) {
//          if (usedSeg.has(s)) continue;
//          usedSeg.add(s);
//          const [a, b] = s.split('\t');
//          link(a, b);
//        }
//      }
//
//      // Prune tile-buffer stubs: a leaf (degree-1) vertex whose neighbor is a junction (degree>=3).
//      let pruned = true;
//      while (pruned) {
//        pruned = false;
//        for (const [v, nbrs] of adj) {
//          if (nbrs.size !== 1) continue;
//          const u = nbrs.values().next().value as string;
//          if ((adj.get(u)?.size ?? 0) >= 3) {
//            adj.get(u)!.delete(v);
//            adj.delete(v);
//            pruned = true;
//          }
//        }
//      }
//
//      const polylines = this._walkPolylines(adj, coordOf);
//      if (!polylines.length || polylines.length >= idxs.length) continue;   // no real reduction
//
//      // Replace the cluster's lines with the stitched result.
//      const oldIDs = idxs.map(i => group[i].id);
//      spatial.removeItems(cache.spatialID, oldIDs);
//
//      const source = group[idxs[0]];
//      const newFeatures: GeoJSONData[] = [];
//      for (const coords of polylines) {
//        const props: GeoJSONProps = {
//          prophash:   source.props.prophash,
//          layerID:    source.props.layerID,
//          origID:     source.props.origID,
//          datasetID:  source.props,datasetID,
//          serviceID:  this.id,
//          geojson: {
//            type: 'Feature',
//            properties: { ...source.properties },
//            geometry: { type: 'LineString', coordinates: coords }
//          } as GeoJSON.Feature
//        };
//        newFeatures.push(new GeoJSONData(context, props));
//      }
//      if (newFeatures.length) {
//        spatial.replaceData(cache.spatialID, newFeatures);
//        this._updateMergeCaches(cache, oldIDs, newFeatures.map(d => d.id), edgeID);
//        didMerge = true;
//      }
//    }
//    return didMerge;
//  }


  /**
   * Extract maximal polylines from an undirected vertex graph by consuming edges.
   * Junctions split into separate trails; an isolated cycle is walked once.
   * @param  adj     - vertex key -> set of neighbor keys
   * @param  coordOf - vertex key -> [x,y]
   * @return array of coordinate arrays (each a LineString)
   */
  protected _walkPolylines(adj: Map<string, Set<string>>, coordOf: Map<string, number[]>): number[][][] {
    // Work on a mutable copy of the edge sets.
    const edges = new Map<string, Set<string>>();
    for (const [v, nbrs] of adj) edges.set(v, new Set(nbrs));

    const nextStart = (): string | undefined => {
      let any: string | undefined;
      for (const [v, nbrs] of edges) {
        if (nbrs.size === 1) return v;       // prefer a real endpoint
        if (nbrs.size > 0) any = v;
      }
      return any;                            // else any vertex on a cycle
    };

    const result: number[][][] = [];
    let start: string | undefined;
    while ((start = nextStart()) !== undefined) {
      const path = [start];
      let cur = start;
      while (true) {
        const nbrs = edges.get(cur);
        if (!nbrs || nbrs.size === 0) break;
        const next = nbrs.values().next().value as string;
        nbrs.delete(next);
        edges.get(next)?.delete(cur);
        path.push(next);
        cur = next;
      }
      if (path.length >= 2) {
        result.push(path.map(k => coordOf.get(k)!));
      }
    }
    return result;
  }


  /**
   * Computes the geographic extent covering a GeoJSON feature's geometry.
   * @param  geojson - a GeoJSON Feature
   * @return the extent
   */
  protected _calcExtent(geojson: GeoJSON.Feature): Extent {
    const extent = new Extent();
    const geometry = geojson?.geometry;
    if (!geojson || !geometry) return extent;

    const type = geometry.type;
    if (type === 'GeometryCollection') return extent;  // pacify TypeScript

    const coords = geometry.coordinates;

    // Treat single types as multi types to keep the code simple
    const parts = /^Multi/.test(type) ? coords : [coords];

    if (/Polygon$/.test(type)) {
      for (const polygon of parts as Vec2[][][]) {
        const outer = polygon[0];  // No need to iterate over inners
        for (const point of outer) {
          extent.extendSelf(point);
        }
      }
    } else if (/LineString$/.test(type)) {
      for (const line of parts as Vec2[][]) {
        for (const point of line) {
          extent.extendSelf(point);
        }
      }
    } else if (/Point$/.test(type)) {
      for (const point of parts as Vec2[]) {
        extent.extendSelf(point);
      }
    }

    return extent;
  }


  /**
   * The union operation often leaves points which are essentially coincident.
   * This will remove them in-place.
   * @param  geojson - a GeoJSON Polygon Feature
   */
  protected _dedupePoints(geojson: GeoJSON.Feature): void {
    const geometry = geojson?.geometry;
    if (!geojson || !geometry) return;
    if (geometry.type !== 'Polygon') return;

    const EPSILON = 5e-6;
    const coords = geometry.coordinates;

    for (let i = 0; i < coords.length; i++) {
      const ring = coords[i] as Vec2[];
      const cleaned = [];
      let prevPoint = null;
      for (let j = 0; j < ring.length; j++) {
        const point = ring[j];
        if (j === 0 || j === ring.length - 1) {   // leave first/last points alone
          cleaned.push(point);
        } else if (prevPoint && !vecEqual(point, prevPoint, EPSILON)) {
          cleaned.push(point);
        }
        prevPoint = point;
      }
      coords[i] = cleaned;  // replace ring
    }
  }


  /**
   * Call this to convert a multi feature to an array of single features
   * (e.g. convert MultiPolygon to array of Polygons)
   * (If passed a single feature, this will just return the single feature in an array)
   * @param  geojson - any GeoJSON Feature
   * @return array of single GeoJSON Features
   */
  protected _toSingleFeatures(geojson: GeoJSON.Feature): GeoJSON.Feature[] {
    const result: GeoJSON.Feature[] = [];
    const geometry = geojson?.geometry;
    if (!geojson || !geometry) return result;
    if (geometry.type === 'GeometryCollection') return result;  // pacify TypeScript

    const type = geometry.type;
    const coords = geometry.coordinates;

    // Treat single types as multi types to keep the code simple
    const parts = /^Multi/.test(type) ? coords : [coords];

    for (const part of parts) {
      result.push({
        type: 'Feature',
        geometry: {
          type: type.replace('Multi', ''),
          coordinates: part
        },
        properties: { ...geojson.properties }   // shallow copy
      } as GeoJSON.Feature);
    }
    return result;
  }


  /**
   * Return a tile for the given tileID.
   * @param   tileID - the tileID
   * @return  Tile object
   */
  public getTile(tileID: TileID): Tile {
    // I _think_ we can use the `z` value here normally..
    // When the Tiler is set to make "512px" tiles,
    // it compensates by generating 256px tiles at `z-1`.

    const [x, y, z] = tileID.split(',').map(Number);
    const pow2z = 2 ** z;
    const tileScale = WORLD_SIZE / pow2z;

    // The tile bounds in world coordinates
    const worldMin: Vec2 = [x * tileScale, y * tileScale];
    const worldMax: Vec2 = [(x + 1) * tileScale, (y + 1) * tileScale];
    const worldExtent = new Extent(worldMin, worldMax);

    // back to lon/lat
    const wgs84Min = projWorldToWgs84([worldMin[0], worldMax[1]]);  // bottom left
    const wgs84Max = projWorldToWgs84([worldMax[0], worldMin[1]]);  // top right
    const wgs84Extent = new Extent(wgs84Min, wgs84Max);

    const tile: Tile = {
      id: tileID,
      xyz: [x, y, z],
      wgs84Extent: wgs84Extent,
      worldExtent: worldExtent,
      isVisible: false
    };

    return tile;
  }


}
