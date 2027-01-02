import { cleanConditions, cleanLeavesOut } from '../geo/clean.ts';
import { decodeMVT } from '../core/NetworkSystem.worker.ts';
import { Expression } from '../lib/Expression.ts';
import { Extent } from '../geo/Extent.ts';
import { fetchEnvelope, utilFetchResponse } from '../util/fetch_response.ts';
import { PMTiles } from 'pmtiles';
import { projWorldToWgs84 } from '../geo/proj.ts';
import { utilHash53, utilHashcode } from '../util/string.ts';
import { WORLD_SIZE } from '../geo/constants.ts';

import type { ExpressionTables } from '../lib/Expression.ts';
import type { FetchEnvelope } from '../util/fetch_response.ts';
import type { MVTFeatureResult } from '../core/NetworkSystem.worker.ts';
import type { VariableValue } from '../lib/Variable.ts';
import type { Vec2 } from '../geo/types.ts';


/** What the worker needs to know about a source to prepare its features (see `prepareVTFeatures`) */
export interface VTPrepareOptions {
  /** The property that holds each feature's stable ID (the source's `idField`); `id` if not given */
  idField?: string;
  /** Whether a point without a stable ID is given one, made from its contents (see `VTSourceOptions.keyPoints`) */
  keyPoints?: boolean;
  /** Layers whose features are left out (a source with no use for them, like TomTom Roads' `connector` points) */
  skipLayers?: string[];
  /** Conditions on a feature's properties, in CEL: a feature for which any is true is left out (the dataset's Clean, see `CleanSettings.leaveOut`) */
  leaveOut?: string[];
  /** The variables that the conditions can read (`vars.path_highway_values`, see `FormulaSystem.vars`) */
  vars?: Record<VariableID, VariableValue>;
  /** The lookup tables that the conditions name (`tables.road_types`): each one's tags for each value, by its ID */
  tables?: Record<TableID, Record<string, Record<string, string>>>;
}

/** One feature of a tile, prepared for `VectorTileService._processVTResults` */
export interface VTPreparedFeature {
  /** The tile's layer that the feature is in */
  layerID: string;
  /** The MVT feature ID */
  origID?: number;
  /** The hash of the feature's layer and properties: neighbor pieces with the same one may be merged */
  prophash: string;
  /** The feature's stable ID: the value of its ID field (or of `id`), or a point's hash (`VTPrepareOptions.keyPoints`), if it has one */
  stableID?: string;
  /**
   * The feature's single-part pieces (a Multi* feature is split), without the ones wholly in the
   * tile's buffer. They share one `properties` object: every property as a string, sorted, without `id`.
   */
  parts: GeoJSON.Feature[];
  /** The extent of each of `parts`, WGS84 [west, south, east, north] */
  bboxes: number[][];
  /**
   * Set if the dataset's Clean excludes the feature (`VTPrepareOptions.leaveOut`): its properties,
   * as for `parts`. It has no parts then.
   */
  excluded?: Record<string, string>;
}

/** Message data for the listeners here */
export interface VTFetchOptions {
  /** The URL: a tile's (z/x/y), or the PMTiles archive's */
  url: string;
  init?: RequestInit;
  /** The tile, [x, y, z] */
  tileXYZ: [number, number, number];
  /** How to prepare its features */
  prepare?: VTPrepareOptions;
}


// The conditions that leave features out, parsed, by their text and what they can read (see `VTPrepareOptions.leaveOut`)
const conditionsCache = new Map<string, Expression[]>();

/**
 * Returns the conditions that leave features out, parsed once for each set of them.
 * @param  options - The conditions, in CEL, and the variables and tables they can read
 * @return The conditions that can be parsed
 */
function leaveOutConditions(options: VTPrepareOptions): Expression[] {
  const texts = options.leaveOut ?? [];
  if (!texts.length) return [];
  const key = JSON.stringify([texts, options.vars ?? {}, options.tables ?? {}]);
  let conditions = conditionsCache.get(key);
  if (!conditions) {
    const tables: ExpressionTables = new Map();
    for (const [tableID, rows] of Object.entries(options.tables ?? {})) {
      tables.set(tableID, new Map(Object.entries(rows)));
    }
    conditions = cleanConditions(texts, Expression.environment({ vars: options.vars, tables: () => tables }));
    conditionsCache.set(key, conditions);
  }
  return conditions;
}


/**
 * Returns a tile's WGS84 extent, as `VectorTileService.getTile` makes it.
 * @param  tileXYZ - the tile, [x, y, z]
 * @return the extent
 */
function tileExtent([x, y, z]: [number, number, number]): Extent {
  const tileScale = WORLD_SIZE / (2 ** z);
  const wgs84Min = projWorldToWgs84([x * tileScale, (y + 1) * tileScale]);   // bottom left
  const wgs84Max = projWorldToWgs84([(x + 1) * tileScale, y * tileScale]);   // top right
  return new Extent(wgs84Min, wgs84Max);
}


/**
 * Returns the extent of a single-part GeoJSON geometry (a polygon's outer ring is enough).
 * @param  geometry - a Point, LineString or Polygon
 * @return the extent (empty if it has no coordinates)
 */
function geometryExtent(geometry: GeoJSON.Geometry): Extent {
  const extent = new Extent();
  if (geometry.type === 'Polygon') {
    for (const point of geometry.coordinates[0] ?? []) extent.extendSelf(point as Vec2);
  } else if (geometry.type === 'LineString') {
    for (const point of geometry.coordinates) extent.extendSelf(point as Vec2);
  } else if (geometry.type === 'Point') {
    extent.extendSelf(geometry.coordinates as Vec2);
  }
  return extent;
}


/**
 * Prepares a decoded tile's features, which needs nothing but the tile: so it runs in the worker,
 * and the main thread only assembles and indexes them (see `design/vector-tiles.md`).
 * - Every property becomes a string, and the properties are sorted, so they can be hashed: the
 *   `prophash` (with the layer) decides which pieces may be merged.
 * - The ID field's value (or `id`'s) is kept as `stableID`, and `id` is left out of the properties.
 *   A point without one can be given a hash of its contents instead (`keyPoints`).
 * - Multi* features are split into their parts, and a part wholly in the tile's buffer is left out:
 *   it's a copy of what the neighbor tile holds. (`decodeMVT` leaves out such a feature, but not
 *   the parts of a Multi* feature.)
 * - A feature that the dataset's Clean leaves out (`leaveOut`) is left out here. Every piece of a
 *   feature has all of its properties, so each tile leaves out its own pieces of it. It comes back
 *   with its properties only (`excluded`), so the Clean step can try its rules on it too.
 * @param  results - the tile's decoded features
 * @param  tileXYZ - the tile, [x, y, z]
 * @param  options - what to know about the source
 * @return the prepared features (none that lost every part, but the excluded ones, which have none)
 */
export function prepareVTFeatures(results: MVTFeatureResult[], tileXYZ: [number, number, number], options: VTPrepareOptions = {}): VTPreparedFeature[] {
  const idField = options.idField ?? 'id';
  const skipLayers = new Set<string>(options.skipLayers ?? []);
  const leaveOut = leaveOutConditions(options);
  const tile = tileExtent(tileXYZ);

  const prepared: VTPreparedFeature[] = [];
  for (const { layerID, origID, feature } of results) {
    if (skipLayers.has(layerID)) continue;
    const geometry = feature.geometry;
    if (!geometry || geometry.type === 'GeometryCollection') continue;

    // Force all props to strings, then sort alphabetically, so prophash is deterministic.
    const properties: Record<string, string> = {};
    const keys = Object.keys(feature.properties ?? {}).sort((a, b) => a.localeCompare(b));
    for (const k of keys) {
      properties[k] = String(feature.properties![k]);
    }
    const prophash = utilHashcode(`${layerID}:${JSON.stringify(properties)}`).toString();
    let stableID: string | undefined = properties[idField];
    delete properties.id;   // (kept as `stableID`, so it doesn't become a tag)
    if (cleanLeavesOut(leaveOut, properties)) {
      prepared.push({ layerID: layerID, origID: origID, prophash: prophash, stableID: stableID, parts: [], bboxes: [], excluded: properties });
      continue;
    }

    // It's common for a vector tile to return 'Multi' GeoJSON features..
    // e.g. All the roads together in one `MultiLineString`.
    const type = geometry.type.replace('Multi', '') as 'Point' | 'LineString' | 'Polygon';
    const coordinates = geometry.type.startsWith('Multi') ? geometry.coordinates as unknown[] : [geometry.coordinates];

    const parts: GeoJSON.Feature[] = [];
    const bboxes: number[][] = [];
    for (const coords of coordinates) {
      const part = { type: type, coordinates: coords } as GeoJSON.Geometry;
      const extent = geometryExtent(part);
      if (!isFinite(extent.min[0])) continue;      // invalid - no coordinates?
      if (!extent.intersects(tile)) continue;      // wholly in the tile's buffer
      parts.push({ type: 'Feature', properties: properties, geometry: part });
      bboxes.push([extent.min[0], extent.min[1], extent.max[0], extent.max[1]]);
    }
    if (!parts.length) continue;

    if (options.keyPoints && !stableID && type === 'Point') {
      const coords = parts.map(part => (part.geometry as GeoJSON.Point).coordinates);
      stableID = utilHash53(JSON.stringify([layerID, properties, coords]));
    }

    prepared.push({ layerID: layerID, origID: origID, prophash: prophash, stableID: stableID, parts: parts, bboxes: bboxes });
  }
  return prepared;
}


/**
 * Fetches a Mapbox Vector Tile from a z/x/y URL, decodes it, and prepares its features (see
 * `prepareVTFeatures`), wrapped in a `FetchEnvelope`.
 * @listens `vectortile:fetchMVT`
 * @param  data   - Message data (see `VTFetchOptions`)
 * @param  signal - Abort signal
 * @return Promise resolved with a FetchEnvelope (rejected only on abort/transport error)
 */
export async function fetchMVT(data: unknown, signal: AbortSignal): Promise<FetchEnvelope<VTPreparedFeature[]>> {
  const { url, init, tileXYZ, prepare } = data as VTFetchOptions;
  const [x, y, z] = tileXYZ;
  return fetchEnvelope(fetch, url, { ...init, signal },
    async response => prepareVTFeatures(decodeMVT(await utilFetchResponse(response), x, y, z), tileXYZ, prepare));
}


// The PMTiles archives that this context has read, by URL. Each keeps the archive's header and
// directories cached, so a source's tasks all go to the same worker (its `affinity`, see
// `VectorTileService._loadTileAsync`).
const archives = new Map<string, PMTiles>();

/**
 * Returns the PMTiles reader for an archive, made the first time it's asked for.
 * @param  url - the archive's URL
 * @return the reader
 */
function archive(url: string): PMTiles {
  let pmtiles = archives.get(url);
  if (!pmtiles) {
    pmtiles = new PMTiles(url);
    archives.set(url, pmtiles);
  }
  return pmtiles;
}


/**
 * Forgets an archive's reader if reading from it fails. The reader keeps a header or a directory that
 * it couldn't read as a failure for good, so trying again takes a new one.
 * @param  url - the archive's URL
 * @param  promise - what's being read
 * @return the same promise
 */
function forgetIfFailed<T>(url: string, promise: Promise<T>): Promise<T> {
  return promise.catch(err => {
    if (err?.name !== 'AbortError') archives.delete(url);
    throw err;
  });
}


/**
 * Reads a PMTiles archive's header (its zoom range, tile type, and bounds).
 * @listens `vectortile:fetchPMTilesHeader`
 * @param  data - Message data, with the archive's `url`
 * @return Promise resolved with a FetchEnvelope holding the header
 */
export async function fetchPMTilesHeader(data: unknown): Promise<FetchEnvelope<unknown>> {
  const { url } = data as VTFetchOptions;
  const header = await forgetIfFailed(url, archive(url).getHeader());
  return { ok: true, status: 200, value: header };
}


/**
 * Fetches a tile from a PMTiles archive, decodes it, and prepares its features (see
 * `prepareVTFeatures`). PMTiles makes the range requests and gunzips the tile itself.
 * A tile that the archive doesn't have has no features.
 * @listens `vectortile:fetchPMTile`
 * @param  data   - Message data (see `VTFetchOptions`), with the archive's `url`
 * @param  signal - Abort signal
 * @return Promise resolved with a FetchEnvelope (rejected on abort or failure)
 */
export async function fetchPMTile(data: unknown, signal: AbortSignal): Promise<FetchEnvelope<VTPreparedFeature[]>> {
  const { url, tileXYZ, prepare } = data as VTFetchOptions;
  const [x, y, z] = tileXYZ;
  const response = await forgetIfFailed(url, archive(url).getZxy(z, x, y, signal));
  const buffer = response?.data ?? null;
  return { ok: true, status: 200, value: prepareVTFeatures(decodeMVT(buffer, x, y, z), tileXYZ, prepare) };
}


/** Listeners provided by this file */
export const vectorTileServiceListeners: ListenerRegistry = {
  'vectortile:fetchMVT':          fetchMVT,
  'vectortile:fetchPMTilesHeader': fetchPMTilesHeader,
  'vectortile:fetchPMTile':       fetchPMTile
};
