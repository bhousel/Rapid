import { AbstractSystem } from '../core/AbstractSystem.ts';
import { cleanConditions, cleanCutByStretch, cleanLeavesOut, cleanPieceID, cleanSettings, cleanSettingsEqual, geoCleanFeature } from '../geo/clean.ts';
import { conflationSettings, matchRulesFor } from '../core/ConflationSystem.ts';
import { Extent } from '../geo/Extent.ts';
import { Tiler } from '../geo/Tiler.ts';
import { GeoJSONData } from '../data/index.ts';
import { DatasetLoads } from '../lib/DatasetLoads.ts';
import { detectIDField, ID_FIELD_NAMES, ID_SAMPLE_SIZE } from '../lib/RapidDataset.ts';
import { Expression, RapidDataDictionary, RapidDataset } from '../lib/index.ts';
import { geojsonSingleFeatures } from '../util/util.ts';
import { utilHtmlToText, utilQsString } from '../util/string.ts';

import type { CleanSettings } from '../geo/clean.ts';
import type { ConflationRule } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { RapidDataTransform } from '../lib/RapidDataDictionary.ts';
import type { Tile, Vec2, Vec3 } from '../geo/types.ts';


/** ArcGIS group ID for the OpenStreetMap community datasets */
const GROUPID = 'bdf6c800b3ae453b9db239e03d7c1727';
/** Base URL for the ArcGIS REST content API */
const APIROOT = 'https://openstreetmap.maps.arcgis.com/sharing/rest/content';
/** Base URL for the ArcGIS home web UI */
const HOMEROOT = 'https://openstreetmap.maps.arcgis.com/home';
/** Zoom level used by the tiler for fetching Esri data tiles */
const TILEZOOM = 14;
/**
 * A layer that stops drawing at a scale smaller than this (1:18,056 is about zoom 15, where Rapid
 * starts loading data) is a server's simplified copy, for zoomed-out maps.
 */
const EDITING_SCALE = 18056;
/**
 * How long to wait for a server to say where a dataset is, and for a sample of its features, in
 * milliseconds. A server can take much too long over a whole country: TIGERweb gave no extent for the
 * US local roads in 60 s, where a county's buildings took 0.3 s (Dec 2026). Rapid can do without either.
 */
const EXTENT_TIMEOUT_MS = 3_000;
const SAMPLE_TIMEOUT_MS = 10_000;
/**
 * The zoom of the large tiles ("partitions") that a layer is asked about where it seems to have no data
 * (see `_askAboutPartition`). At zoom 6 they're 5.6° wide, and each holds 65,536 of the tiles at `TILEZOOM`.
 */
const PARTITION_ZOOM = 6;
/** How long the server has to answer about a partition, in milliseconds */
const PARTITION_TIMEOUT_MS = 10_000;
/**
 * How much farther to look than the box of a layer or a partition, in degrees. A server may turn a partition's
 * box into the layer's own projection by its corners alone, and there its long sides can be curves: at
 * 45° north, one that's 5.6° long bends by 0.03°.
 */
const BOX_MARGIN = 0.1;
/** How long to wait for a server to describe itself, in milliseconds */
const ABOUT_TIMEOUT_MS = 3_000;
/** How many features `loadSampleAsync` loads, from all of a dataset's layers together */
const SAMPLE_SIZE = 500;
/** A description that's longer than this is cut (some servers give a page of text) */
const MAX_DESCRIPTION = 500;


/** What went wrong with a server that the user gave (see `EsriServerError`) */
export type EsriServerErrorCode = 'login' | 'no_geojson' | 'no_layers' | 'server' | 'unreachable';

/**
 * Why a server that the user gave can't be used:
 * - `login`: it needs a login, or a token
 * - `no_geojson`: it's too old to give GeoJSON
 * - `no_layers`: it has no layers with features that can be queried
 * - `server`: it answered with an error of its own (the message says which)
 * - `unreachable`: no usable answer. It's down, or it doesn't let web pages from other sites ask.
 */
export class EsriServerError extends Error {
  /** What went wrong */
  public code: EsriServerErrorCode;

  /**
   * @param code - What went wrong
   * @param message - The server's own message, if it gave one
   */
  public constructor(code: EsriServerErrorCode, message: string = code) {
    super(message);
    this.name = 'EsriServerError';
    this.code = code;
  }
}

/** A layer that the user can choose from a server (see `EsriService.getServerInfoAsync`) */
export interface EsriServerLayer {
  /** The layer's number on the server */
  id: number;
  /** What the server calls it */
  name: string;
  /** What its features are */
  geometry: 'point' | 'line' | 'area';
  /** `true` if the server only draws it on zoomed-out maps: often a simplified copy of another layer */
  isZoomedOut: boolean;
}

/** What a server says it has (see `EsriService.getServerInfoAsync`) */
export interface EsriServerInfo {
  /** The service's name, from its URL */
  name: string;
  /** The layers that Rapid can load */
  layers: EsriServerLayer[];
}

/** What a new dataset needs to know about the layers chosen for it (see `EsriService.getDatasetDetailsAsync`) */
export interface EsriDatasetDetails {
  /** The field that identifies their features, if there is one */
  idField: string | undefined;
  /** Where their features are, if there's any telling */
  extent: Extent | undefined;
  /** What their features are, if they're all the same */
  geometry: EsriServerLayer['geometry'] | undefined;
  /** What the server says about them, as plain text (may be empty) */
  description: string;
}

/** The kinds of features a layer can have, by Esri's name for them */
const LAYER_GEOMETRIES: Record<string, EsriServerLayer['geometry']> = {
  esriGeometryPoint: 'point',
  esriGeometryMultipoint: 'point',
  esriGeometryPolyline: 'line',
  esriGeometryPolygon: 'area'
};


/**
 * Internal cache structure for tracking seen data and loaded pages
 */
interface EsriDataCache {
  /** Set of object IDs already parsed, to avoid duplicates across tiles */
  seenIDs: Set<string>;
  /** Local IDs given so far, for a dataset with an ID field of its own (its values may repeat) */
  usedKeys: Set<string>;
  /** Next page of data to load for a given tile */
  nextPage: Map<TileID, number>;
  /** What's known about each partition that a tile was loaded in, by the partition's tile ID */
  partitions: Map<TileID, EsriPartitionStatus>;
}

/**
 * What's known about a partition (see `_askAboutPartition`). Only the tiles of an `empty` one aren't loaded.
 * - `asking`: a tile there had nothing, and the server was asked whether the partition has anything
 * - `empty`: the server has nothing there
 * - `load`: the server has something there, or there's no telling
 */
type EsriPartitionStatus = 'asking' | 'empty' | 'load';

/**
 * Internal structure for a single Esri dataset, including its metadata
 * from ArcGIS, the local Graph, and tile cache.
 */
interface EsriDataset {
  /** Unique dataset identifier from ArcGIS */
  id: DatasetID;
  /** Identifier for the spatial cache where the data is stored */
  spatialID: SpatialID;
  /** Human-readable title of the dataset */
  title: string;
  /** Short description/summary of the dataset */
  snippet: string;
  /** Filename of the dataset's thumbnail image */
  thumbnail: string;
  /** Feature server URL for querying data */
  url: string;
  /** Internal name of the dataset (used in source tags) */
  name: string;
  /** Geographic bounding extent as [min, max] coordinates, or null if not set */
  extent: Vec2[] | null;
  /** ArcGIS group category paths for this dataset */
  groupCategories: string[];
  /** License/attribution information HTML from ArcGIS */
  licenseInfo: string;
  /** Last viewport version number, used to skip redundant tile loads */
  lastv: number | null;
  /** Layer schema info loaded from the feature server */
  layers: EsriLayer[] | null;
  /** Which of the server's layers to load, or null for all of them */
  layerIDs: Set<number> | null;
  /** The field that identifies features, or null for the layer's `objectIdField` */
  idField: string | null;
  /** How its features are cleaned: a copy of the settings that the loaded data was cleaned with (see `_syncClean`) */
  clean: CleanSettings;
  /** The features that the exclude rules excluded, without their shapes (see `excludedFeatures`) */
  excluded: GeoJSONData[];
  /** `true` if `registerDataset` added it, rather than the ArcGIS group */
  isRegistered: boolean;
  /** Inflight promise for loading layer schema info */
  _layersPromise: Promise<void> | null;
  /** The loads that failed, to try again: the layer schema info (`layers`), and tiles (`${layerID}-${tileID}`) */
  loads: DatasetLoads;
}

/**
 * Layer schema information from the ArcGIS feature server.
 */
interface EsriLayer {
  /** Numeric layer ID on the feature server */
  id: number;
  /** Array of field metadata describing the layer's schema */
  fields: EsriField[];
  /** Maximum number of records the server returns per request */
  maxRecordCount: number;
  /** Name of the field that holds a display value */
  displayField: string;
  /** Name of the field holds the object identifier (a MapServer's layers don't say: see `_loadDatasetLayersAsync`) */
  objectIdField: string;
  /** The layer's name */
  name?: string;
  /** What the layer is, maybe as HTML */
  description?: string;
  /** What its features are, e.g. `esriGeometryPolyline` (a group of layers has none) */
  geometryType?: string;
  /** What can be asked of it, e.g. `Map,Query,Data` */
  capabilities?: string;
  /** The formats it can answer in, e.g. `JSON, geoJSON, PBF` */
  supportedQueryFormats?: string;
  /** The largest scale it's drawn at, as the denominator (0 for no limit) */
  maxScale?: number;
  /** Where its features are, in some spatial reference. (It can be far too big, if a feature was once misplaced.) */
  extent?: EsriExtent;
  /** More about what can be asked of it */
  advancedQueryCapabilities?: { supportsPagination?: boolean };
// TODO: remove - RapidDataDictionary replaces this!
//  /** Our internal mapping from Esri field names to OSM tag keys */
//  _tagmap: Record<string, string>;
  /** Where its features are at most, from its `extent`, or `null` if there's no telling (see `_layerLimits`) */
  _limits: Extent | null;
  /** Our internal cache of state for this layer */
  _cache: EsriDataCache;
}

/**
 * An extent, as an ArcGIS server gives it.
 */
interface EsriExtent {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  spatialReference?: { wkid?: number, latestWkid?: number };
}

/**
 * Field data from an Esri layer `fields` property.
 */
interface EsriField {
  /** Internal field name in the Esri layer */
  name: string;
  /** Display alias, used as the OSM tag key */
  alias: string;
  /** Esri field type (e.g. 'esriFieldTypeOID', 'esriFieldTypeString') */
  type: string;
  /** Whether this field is editable; non-editable fields are ignored when building the data dictionary */
  editable: boolean;
}


/**
 * `EsriService` connects to Esri's ArcGIS API to fetch data about Esri-hosted datasets.
 * It also loads the user's own datasets, from any public ArcGIS server (`registerDataset`).
 *
 * @see https://openstreetmap.maps.arcgis.com/home/index.html
 * @see https://developers.arcgis.com/rest/
 */
export class EsriService extends AbstractSystem {

  /** The Clean step can exclude features of this service's datasets by rules (see `UiRapidDatasetClean`) */
  public readonly canLeaveOut: boolean;
  /** The Clean step can merge points, and exclude small lines and areas */
  public readonly canCleanShapes: boolean;

  /** Tiler instance configured for the Esri tile zoom level */
  protected _tiler: Tiler;
  /** Map of all known Esri datasets, keyed by DatasetID */
  protected _datasets: Map<DatasetID, EsriDataset>;
  /** Cached promise for the initial dataset catalog load, to avoid duplicate fetches */
  protected _datasetsPromise: Promise<Map<DatasetID, EsriDataset>> | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'esri';
    this.canLeaveOut = true;
    this.canCleanShapes = true;
    this.requiredDependencies = new Set<SystemID>(['formulas', 'network', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['gfx', 'locations']);

    this._tiler = new Tiler().zoomRange(TILEZOOM) as Tiler;
    this._datasets = new Map<DatasetID, EsriDataset>();
    this._datasetsPromise = null;
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    return this._initPromise = super.initAsync()
      .then(() => this.resetAsync())
      .then(() => this._loadDatasetsAsync())
      .then(() => {});  // discard _loadDatasetsAsync result to return Promise<void>
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    const network = this.context.systems.network!;

    network.clearMatching(id => id.startsWith('esri-'));

    for (const ds of this._datasets.values()) {
      this._clearData(ds);
    }

    return Promise.resolve();
  }


  /**
   * Called by `RapidSystem` to get the datasets that this service provides.
   * @return The datasets this service provides
   */
  public getAvailableDatasets(): RapidDataset[] {
    // Convert the internal `EsriDataset` objects into `RapidDataset`s for the catalog.
    // We expect them to be all loaded now because `_loadDatasetsAsync` is called by `initAsync`
    //  and `getAvailableDatasets` is called by RapidSystem's `startAsync`.
    return [...this._datasets.values()].filter(ds => !ds.isRegistered).map(ds => {
      // gather categories
      const categories = new Set<string>(['esri']);
      for (const c of ds.groupCategories) {
        categories.add(c.toLowerCase().replace('/categories/', ''));
      }

      // The rules that match a dataset against OpenStreetMap, by what it has
      // (`conflated` is off until the user turns it on)
      const rules: ConflationRule[] = [];
      for (const id of ['addresses', 'footways', 'roads', 'buildings'] as const) {
        if (categories.has(id)) rules.push(...matchRulesFor(id));
      }
      if (categories.has('trees')) rules.push(...matchRulesFor('things'));

      // Default these to the gold color.  Historically, the first 2 datasets in the menu
      // were Facebook Roads and Microsoft Buildings, and gold happened to be the 3rd color.
      // Today, we let users change the color and persist their preference.
      const dataset = new RapidDataset(this.context, {
        id: ds.id,
        serviceID: 'esri',
        spatialID: ds.spatialID,
        categories: [...categories],
        conflation: conflationSettings({ rules: rules }),
        color: '#ffd600',  // gold
        dataUsed: ['esri', this.getDataUsed(ds.title)],
        label: ds.title,
        description: ds.snippet,
        sourceUrl: ds.url,
        itemUrl: `${HOMEROOT}/item.html?id=${ds.id}`,
        licenseUrl: 'https://wiki.openstreetmap.org/wiki/Esri/ArcGIS_Datasets#License',
        thumbnailUrl: `${APIROOT}/items/${ds.id}/info/${ds.thumbnail}?w=400`
      });

      if (ds.extent) {
        dataset.extent = new Extent(ds.extent[0], ds.extent[1]);
      }

      return dataset;
    });
  }


  /**
   * Reads the URL of an ArcGIS server that the user gave: `…/FeatureServer` or `…/MapServer`, maybe
   * with a layer's number after it, or more of a query. What comes after the layer is dropped.
   * @param url - The URL to read
   * @return The server's URL and the layer's number (`null` if it has none), or `null` if it isn't such a URL
   */
  public parseServerUrl(url: string): { url: string, layerID: number | null } | null {
    const match = url.trim().match(/^(https?:\/\/[^?#]+?\/(?:FeatureServer|MapServer))(?:\/(\d+))?(?=[/?#]|$)/i);
    if (!match) return null;
    return { url: match[1], layerID: match[2] === undefined ? null : Number(match[2]) };
  }


  /**
   * Asks a server that the user gave which layers it has.
   * @param url - The server's URL (see `parseServerUrl`)
   * @return Promise resolved with the layers that Rapid can load, or rejected with an `EsriServerError`
   */
  public getServerInfoAsync(url: string): Promise<EsriServerInfo> {
    return this._fetchServerAsync(this._layersURL(url))
      .then(json => {
        const withFeatures = ((json.layers ?? []) as EsriLayer[]).filter(layer => {
          return LAYER_GEOMETRIES[layer.geometryType ?? ''] && /query/i.test(layer.capabilities ?? 'Query');
        });
        if (!withFeatures.length) throw new EsriServerError('no_layers');

        const usable = withFeatures.filter(layer => /geojson/i.test(layer.supportedQueryFormats ?? ''));
        if (!usable.length) throw new EsriServerError('no_geojson');

        return {
          name: decodeURIComponent(url.split('/').at(-2) ?? ''),
          layers: usable.map(layer => ({
            id: layer.id,
            name: layer.name || String(layer.id),
            geometry: LAYER_GEOMETRIES[layer.geometryType!],
            isZoomedOut: (layer.maxScale ?? 0) > EDITING_SCALE
          }))
        };
      });
  }


  /**
   * Finds out what a new dataset needs to know about the layers that the user chose: which field
   * identifies their features, where they are, what they are, and what the server says about them.
   *
   * The ID field is one of the usual names (see `detectIDField`), if every layer has it and a sample
   * of their features each have a value of their own. Otherwise it's the server's own row number
   * (`objectIdField`). The row number comes last, because a server may number the rows again when the
   * data is published again, and what the user accepted or ignored is remembered by the ID.
   * @param url - The server's URL (see `parseServerUrl`)
   * @param layerIDs - The chosen layers
   * @return Promise resolved with the details, or rejected with an `EsriServerError`
   */
  public getDatasetDetailsAsync(url: string, layerIDs: number[]): Promise<EsriDatasetDetails> {
    return this._fetchServerAsync(this._layersURL(url))
      .then(json => {
        const allLayers = (json.layers ?? []) as EsriLayer[];
        const layers = allLayers.filter(layer => layerIDs.includes(layer.id));
        if (!layers.length) throw new EsriServerError('no_layers');

        const geometries = new Set(layers.map(layer => LAYER_GEOMETRIES[layer.geometryType ?? '']));
        const geometry = (geometries.size === 1) ? [...geometries][0] : undefined;
        // One layer of several has a description of its own. Otherwise the server's says more.
        const ownText = (layers.length === 1 && allLayers.length > 1) ? layers[0].description : undefined;

        return Promise.all([
          this._detectIDFieldAsync(url, layers),
          Promise.all(layers.map(layer => this._layerExtentAsync(url, layer))),
          this._descriptionAsync(url, ownText),
          geometry
        ]);
      })
      .then(([idField, extents, description, geometry]) => {
        let extent: Extent | undefined;
        if (extents.every(e => e !== undefined)) {   // (part of it would be misleading)
          extent = new Extent();
          for (const e of extents) extent.extendSelf(e);
        }
        return { idField, extent, geometry, description };
      });
  }


  /**
   * Adds a dataset that isn't one of the ArcGIS group's: one of the user's own, or an asset file's,
   * from the server at its `sourceUrl`. `RapidSystem` calls this for each Esri dataset on the menu.
   * Nothing happens if the service has it already.
   * @param dataset - The dataset
   */
  public registerDataset(dataset: RapidDataset): void {
    const parsed = this.parseServerUrl(dataset.sourceUrl);
    const existing = this._datasets.get(dataset.id);
    if (!parsed || (existing && !existing.isRegistered)) return;

    const layerIDs = dataset.sourceLayers.map(layer => layer.id);
    if (!layerIDs.length && parsed.layerID !== null) layerIDs.push(parsed.layerID);

    if (existing) {
      const isSame = existing.url === parsed.url && [...existing.layerIDs ?? []].join() === layerIDs.join();
      if (isSame) return;
      this.removeDataset(dataset.id);
    }

    this._datasets.set(dataset.id, {
      id: dataset.id,
      spatialID: dataset.spatialID,
      title: dataset.getLabel(),
      snippet: '',
      thumbnail: '',
      url: parsed.url,
      name: '',
      extent: null,
      groupCategories: [],
      licenseInfo: '',
      lastv: null,
      layers: null,
      layerIDs: layerIDs.length ? new Set<number>(layerIDs) : null,
      idField: dataset.idField ?? null,
      clean: cleanSettings(dataset.clean),
      excluded: [],
      isRegistered: true,
      _layersPromise: null,
      loads: new DatasetLoads(this.context, dataset.id)
    });
  }


  /**
   * Forgets a dataset that `registerDataset` added, and the data loaded for it.
   * @param datasetID - The dataset to forget (nothing happens if it's one of the ArcGIS group's)
   */
  public removeDataset(datasetID: DatasetID): void {
    const network = this.context.systems.network!;
    const spatial = this.context.systems.spatial!;

    const ds = this._datasets.get(datasetID);
    if (!ds?.isRegistered) return;

    this._datasets.delete(datasetID);
    ds.loads.clear();
    network.clearMatching(id => id.startsWith(`esri-${datasetID}-`));
    spatial.clearCache(ds.spatialID);
  }


  /**
   * Loads some of a dataset's features, wherever they are, so that its settings can be tried on them.
   * The other data is loaded by tiles, near where the map is. That's no help while the map is
   * somewhere else, and it can be hard to say where the data is: TIGER's extent reaches around the
   * world, since it has roads in Guam and the Aleutians. When a tile has one of these features too,
   * it's skipped.
   * @param datasetID - The dataset to load features for
   * @return Promise resolved with how many features were loaded (each part of one counts), or rejected
   *   if the server fails
   */
  public loadSampleAsync(datasetID: DatasetID): Promise<number> {
    const ds = this._datasets.get(datasetID);
    if (!ds) return Promise.reject(new Error(`Unknown datasetID "${datasetID}"`));

    return this._loadDatasetLayersAsync(ds)
      .then(() => {
        const layers = ds.layers!;
        const count = Math.ceil(SAMPLE_SIZE / layers.length);
        const params = { f: 'geojson', outFields: '*', outSR: 4326 };
        return Promise.all(layers.map(layer => this._firstRowsAsync(ds.url, layer, params, count)));
      })
      .then(samples => {
        if (!this._isCurrent(ds)) return 0;   // removed while this was loading
        this._syncClean(ds);
        return samples.reduce((sum, geojson, i) => sum + this._gotTile(ds, ds.layers![i], geojson), 0);
      });
  }


  /**
   * Called by `RapidSystem` to get the data dictionary for a given dataset.
   * @param  datasetID - the datasetID get the dictionary for
   * @return The data dictionary for the given dataset
   */
  public getDataDictionaryAsync(datasetID: DatasetID): Promise<RapidDataDictionary> {
    const ds = this._datasets.get(datasetID);
    if (!ds) return Promise.reject(new Error(`Unknown datasetID "${datasetID}"`));

    return this._loadDatasetLayersAsync(ds)
      .then(() => {
        // loadDatasetLayersAsync should have thrown if no layer information was found.
        const dictionary = new RapidDataDictionary(this.context);
        const seen = new Map<string, string>();
        let counter = 0;

        // Gather fields from all layers for the data dictionary.
        for (const layer of ds.layers!) {
          for (const f of layer.fields) {
            // Check if the same field appers on multiple layers.
            // `renton_test` is the only multi-layer dataset currently.
            // (not sure whether this is a real issue or not yet.)
            const existing = seen.get(f.name);
            if (existing) {
              if (f.editable && existing !== f.alias) {
                console.warn(`EsriService: ${f.name} appears on multiple layers targeting ${existing} and ${f.alias}`);    // eslint-disable-line
              }
              continue;
            }
            seen.set(f.name, f.alias);

            // Assumption: an `objectIdField` will always be present
            // when we are talking to an ArcGIS featureserver.
            if (layer.objectIdField === f.name) {
              dictionary.idField ??= f.name;
            }

            // An editable field is copied to the tag its alias names. (A field that no row reads is left out.)
            if (!f.editable) continue;
            const transform: RapidDataTransform = {
              order: counter++,
              formula: RapidDataDictionary.tagExpression(f.alias, Expression.fieldReference(f.name))
            };
            dictionary.transforms.push(transform);
          }
        }

        return dictionary;
      });
  }


  /**
   * Get already loaded data that appears in the current map view.
   * @param datasetID - datasetID to get data for
   * @param extent - The part of the world to look in, in world coordinates (by default the view)
   * @return Array of data
   */
  public getData(datasetID: DatasetID, extent?: Extent): GeoJSONData[] {
    const ds = this._datasets.get(datasetID);
    if (!ds) return [];

    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems(ds.spatialID, extent).map(hit => hit.contents as GeoJSONData);
 }


  /**
   * Returns the features of a dataset that its exclude rules excluded as they loaded, with their
   * properties but not their shapes. The Clean step tries its rules on them too (see
   * `RapidDataset.excludedFeatures`).
   * @param datasetID - The dataset
   * @return The features, in the order they were loaded
   */
  public excludedFeatures(datasetID: DatasetID): GeoJSONData[] {
    return this._datasets.get(datasetID)?.excluded ?? [];
  }


  /**
   * This returns the string to use for the changeset `data_used` tag.
   * For Rapid#1309 we need to change the "data used" string from
   * 'Google Buildings for <Country>' to 'Google Open Buildings'.
   * All other titles are returned unmodified.
   * @param title - the title to consider
   * @return The same title in most cases, or the proper google buildings title if applicable.
   */
  public getDataUsed(title: string): string {
    if (title.startsWith('Google Buildings for')) {
      return 'Google Open Buildings';
    } else {
      return title;
    }
  }


  /**
   * Returns the loads that failed for a dataset, which are tried again later (see `RapidDataset.loadProblem`).
   * @param datasetID - The dataset
   * @return Its failed loads, or `undefined` if the service doesn't have the dataset
   */
  public getLoads(datasetID: DatasetID): DatasetLoads | undefined {
    return this._datasets.get(datasetID)?.loads;
  }


  /**
   * Schedule any data requests needed to cover the current map view.
   * If the user has changed how the dataset is cleaned, its data is loaded again.
   * @param datasetID - datasetID to load tiles for
   * @throws Will throw if the datasetID is not found
   */
  public loadTiles(datasetID: DatasetID): void {
    if (this._paused) return;

    const ds = this._datasets.get(datasetID);
    if (!ds)  {
      throw new Error(`Unknown datasetID: ${datasetID}`);
    }

    // If we haven't loaded this dataset's schema information, do that first, then retry.
    if (!Array.isArray(ds.layers)) {
      if (!ds.loads.begin('layers')) return;   // it failed a moment ago (this is called on every frame)
      this._loadDatasetLayersAsync(ds)
        .then(() => {
          if (Array.isArray(ds.layers)) {
            this.loadTiles(datasetID);
          }
        })
        .catch(e => {
          if (e.name === 'AbortError') return;
          console.error(e);  // eslint-disable-line
        });
      return;
    }

    const context = this.context;
    const network = context.systems.network!;
    const viewport = context.viewport;

    this._syncClean(ds);

    if (ds.lastv === viewport.v && !ds.loads.isDue) return;  // exit early if the view is unchanged
    ds.lastv = viewport.v;

    // Determine the tiles needed to cover the view..
    const tiles = this._tiler.getTiles(viewport).tiles;
    const neededLoads = new Set<string>(ds.layers.flatMap(layer => tiles.map(tile => `${layer.id}-${tile.id}`)));
    ds.loads.retain(loadID => neededLoads.has(loadID));

    // Process each dataset layer..
    for (const layer of ds.layers) {
      // Abort inflight requests that are no longer needed..
      const prefix = `esri-${ds.id}-${layer.id}-tile`;
      const neededIDs = new Set<RequestID>(tiles.map(tile => `${prefix}-${tile.id}`));
      network.abortMatching(id => {
        const key = id.slice(0, id.lastIndexOf(','));  // requestID without page number
        return key.startsWith(prefix) && !neededIDs.has(key);
      });

      for (const tile of tiles) {
        if (this._isWorthLoading(layer, tile)) {
          this._loadTileNextPage(ds, layer, tile);
        }
      }
    }
  }


  /**
   * Whether a layer may have data on a tile, so that a server isn't asked for tile after tile where it
   * has nothing (TIGERweb has the roads of the United States, and the map may be in Serbia).
   * The layer's own box can rule a tile out. But one feature far away makes that box far too big, so
   * what the server said about the partition around the tile can too (see `_askAboutPartition`).
   * @param layer - The layer
   * @param tile - The tile
   * @return `false` if there's nothing to load
   */
  protected _isWorthLoading(layer: EsriLayer, tile: Tile): boolean {
    if (layer._limits && !layer._limits.intersects(tile.wgs84Extent)) return false;
    return layer._cache.partitions.get(this._partitionXYZ(tile).join()) !== 'empty';
  }


  /**
   * Returns the partition that a tile is in: the tile at `PARTITION_ZOOM` that holds it.
   * @param tile - The tile
   * @return The partition's tile coordinates
   */
  protected _partitionXYZ(tile: Tile): Vec3 {
    const [x, y, z] = tile.xyz;
    const scale = 2 ** (z - PARTITION_ZOOM);
    return [Math.floor(x / scale), Math.floor(y / scale), PARTITION_ZOOM];
  }


  /**
   * Asks the server whether a layer has anything at all in the partition around a tile, and remembers the
   * answer. This is called once a tile there turns out to have nothing, and the tiles don't wait for
   * it: a large box can take a server much longer than a tile (for the buildings of Chester County,
   * PA, more than 6 s and 0.2 s), so asking first would hold up the data where there is some.
   * Only a clear "nothing" keeps the partition's other tiles from loading. An error doesn't, or no answer.
   * @param ds - The dataset
   * @param layer - The layer within the dataset
   * @param tile - The tile that has nothing
   */
  protected _askAboutPartition(ds: EsriDataset, layer: EsriLayer, tile: Tile): void {
    const network = this.context.systems.network!;

    const partition = this._partitionXYZ(tile);
    const partitionID = partition.join();
    const partitions = layer._cache.partitions;
    if (partitions.has(partitionID)) return;

    // The answer is no help for a layer that's no bigger than a partition.
    // And a server that can't give one row at a time might answer with a lot of them.
    const partitionSize = 360 / (2 ** PARTITION_ZOOM);
    const isSmall = layer._limits && Math.max(...layer._limits.dimensions()) <= partitionSize;
    if (isSmall || !this._hasPages(layer)) {
      partitions.set(partitionID, 'load');
      return;
    }

    partitions.set(partitionID, 'asking');
    const requestID = `esri-${ds.id}-${layer.id}-partition-${partitionID}`;
    network.fetch<any>(this._partitionURL(ds, layer, partition), { requestID, timeout: PARTITION_TIMEOUT_MS })
      .then(json => {
        const isEmpty = Array.isArray(json?.features) && !json.features.length && !json.exceededTransferLimit;
        partitions.set(partitionID, isEmpty ? 'empty' : 'load');   // (an ArcGIS server's errors come with a status of 200)
      })
      .catch(() => {
        partitions.set(partitionID, 'load');
      });
  }


  /**
   * Get available data for a given dataset, layer, and tile.
   * Data is fetched in pages, and fetches will continue recursively if needed, until
   * all pages have been fetched. (We assume that the number of pages is reasonable).
   * @param ds - the dataset to fetch data for
   * @param layer - the layer within the dataset to fetch data for
   * @param tile - the tile to fetch the data for
   */
  protected _loadTileNextPage(ds: EsriDataset, layer: EsriLayer, tile: Tile): void {
    const context = this.context;
    const locations = context.systems.locations;
    const network = context.systems.network!;

    const cache = layer._cache;
    const page = cache.nextPage.get(tile.id) ?? 0;
    if (page === Infinity) return;  // no more pages

    const prefix = `esri-${ds.id}-${layer.id}-tile`;
    const requestID = `${prefix}-${tile.id},${page}`;
    if (network.isCompleted(requestID) || network.isInflight(requestID)) return;

    if (locations) {
      // Skip if this tile covers a blocked region (all corners are blocked)
      const corners = tile.wgs84Extent.polygon().slice(0, 4);
      const isBlocked = corners.every(loc => locations.isBlockedAt(loc));
      if (isBlocked) {
        network.markCompleted(requestID);  // don't try again (blocked region)
        return;
      }
    }

    const loadID = `${layer.id}-${tile.id}`;
    if (!ds.loads.begin(loadID)) return;   // it failed a moment ago

    const url = this._tileURL(ds, layer, tile, page);
    network.fetch<any>(url, { requestID })
      .then(geojson => {
        if (!geojson) throw new Error('no geojson');
        if (geojson.error) {   // (an ArcGIS server's errors come with a status of 200)
          throw new Error(`${ds.id}: ${geojson.error.message} (${geojson.error.code})`);
        }
        if (!this._isCurrent(ds)) return;   // removed while this was loading

        ds.loads.succeeded(loadID);
        this._gotTile(ds, layer, geojson);

        if (geojson.features?.length) {
          cache.partitions.set(this._partitionXYZ(tile).join(), 'load');
        } else if (page === 0) {
          this._askAboutPartition(ds, layer, tile);
        }

        // Recursively fetch more pages of data, if needed (assumption: it's a small number)
        const hasMorePages = geojson.properties?.exceededTransferLimit ?? geojson.exceededTransferLimit;
        if (hasMorePages && this._hasPages(layer)) {
          cache.nextPage.set(tile.id, page + 1);
          this._loadTileNextPage(ds, layer, tile);
        } else {  // all pages loaded
          cache.nextPage.set(tile.id, Infinity);
        }
      })
      .catch(e => {
        ds.loads.failed(loadID, e);
        if (e.name === 'AbortError') return;   // ok
        network.forget(requestID);   // allow retry on error
        console.error(e);  // eslint-disable-line
      });
  }


  /**
   * Process the results of a fetched tile.
   * @param ds - the dataset we fetched
   * @param layer - the layer within the dataset we fetched
   * @param geojson - a GeoJSON.FeatureCollection containing the data for this tile
   * @return How many features were new
   */
  protected _gotTile(ds: EsriDataset, layer: EsriLayer, geojson: GeoJSON.FeatureCollection): number {
    const context = this.context;
    const formulas = context.systems.formulas!;
    const spatial = context.systems.spatial!;

    const leaveOut = cleanConditions(ds.clean.leaveOut, formulas.environment('clean'));
    const results: GeoJSONData[] = [];
    for (const feature of geojson.features ?? []) {
      results.push(...this._parseFeature(ds, layer, feature, leaveOut));
    }

    if (results.length) {
      spatial.addData(ds.spatialID, results);
    }
    return results.length;
  }


  /**
   * Parse a single GeoJSON feature.
   * The data stays GeoJSON, and accepting it converts it to OSM, like a file dataset's data.
   * Its local ID is `${layer}-${key}`, since IDs are only unique within a layer. The key is the value
   * of the dataset's ID field if it has one, or else the object ID. A feature with several parts is
   * split, as a file's is, and each part adds its number to the ID (`${layer}-${key}:${part}`).
   * It's cleaned as a file's is too, after it has its ID, so that changing how doesn't change the ID.
   * One that the exclude rules exclude is kept in `ds.excluded`.
   * @param ds - the dataset we fetched
   * @param layer - the layer within the dataset we fetched
   * @param feature - the GeoJSON feature that we fetched
   * @param leaveOut - the dataset's exclude rules, parsed
   * @return The data for that feature, one for each of its parts (none if we skipped it)
   */
  protected _parseFeature(ds: EsriDataset, layer: EsriLayer, feature: GeoJSON.Feature, leaveOut: Expression[]): GeoJSONData[] {
    const context = this.context;
    const properties = feature.properties ?? {};

    const parts = geojsonSingleFeatures(feature);
    if (!parts.length) return [];

    // Try to pick a stable identifier for the feature
    // (`feature.id` is the object ID too, outside of `properties`. It's needed when the server lists its field
    // as `OBJECTID`, but sends the property as `objectid`: then none of the names before it are found.)
    const objectID = properties[layer.objectIdField] ?? properties.OBJECTID ?? properties.FID ?? properties.id ?? feature.id;
    if (objectID === null || objectID === undefined) return [];
    const objectIDString = String(objectID);

    // Skip if we've seen this feature already on another tile
    const cache = layer._cache;
    if (cache.seenIDs.has(objectIDString)) return [];
    cache.seenIDs.add(objectIDString);

    let key = objectIDString;
    if (ds.idField) {
      const idVal = properties[ds.idField];
      if (idVal !== null && idVal !== undefined && idVal !== '') key = String(idVal);
      if (cache.usedKeys.has(key)) key = `${key}.${objectIDString}`;   // (the value repeats: keep both features)
      cache.usedKeys.add(key);
    }
    const localID = `${layer.id}-${key}`.replace(/[:,]/g, '_');   // see `featureKey` in `RapidDataset`

    const isExcluded = leaveOut.length > 0 && cleanLeavesOut(leaveOut, parseTags(properties));
    const results: GeoJSONData[] = [];
    for (const [i, part] of parts.entries()) {
      const partID = parts.length > 1 ? `${localID}:${i}` : localID;
      const whole: GeoJSON.Feature = { type: 'Feature', geometry: part.geometry, properties: parseTags(properties) };
      const pieces = ds.clean.cutByStretch ? cleanCutByStretch(whole) : [{ feature: whole, range: [0, 1] as Vec2 }];

      for (const piece of pieces) {
        const cleaned = geoCleanFeature(piece.feature, ds.clean);
        if (!cleaned) continue;   // too small

        const data = new GeoJSONData(context, {
          id: cleanPieceID(partID, piece.range),
          spatialID: ds.spatialID,
          serviceID: 'esri',
          datasetID: ds.id,
          geojson: isExcluded ? { type: 'Feature', geometry: null, properties: cleaned.properties } : cleaned
        }, true);   // (adopts the feature: nothing else holds the response)

        (isExcluded ? ds.excluded : results).push(data);
      }
    }
    return results;


    /**
     * Copy the properties, and add the `source` tag (not for a dataset of the user's own: it would
     * replace a `source` field of theirs, and their data mapping says which tags to give).
     * @param properties - The feature's properties
     */
    function parseTags(properties: GeoJSON.GeoJsonProperties): Record<string, unknown> {
      const tags = structuredClone(properties ?? {});  // copy all
      if (ds.isRegistered) return tags;

// TODO: remove - RapidDataDictionary replaces this!
//      const tags: Record<string, string> = {};
//      for (const [k, v] of Object.entries(properties)) {
//        const tagk = clean(layer._tagmap[k]);
//        const tagv = clean(v);
//        if (tagk && tagv) {
//          tags[tagk] = tagv;
//        }
//      }

      // Since ESRI had to split the massive google open buildings dataset into multiple countries,
      // They asked us to aggregate them all under the same 'Google Open Buildings' dataset - Rapid#1300
      let name = `${ds.name}`;
      if (name.startsWith('Google_Buildings_for')) {
        name = 'Google_Open_Buildings';
      }

      tags.source = `esri/${name}`;
      return tags;
    }

//    /**
//     * Coerce values into strings and trim whitespace
//     * @param val
//     */
//    function clean(val: any): string | null {
//      return val ? val.toString().trim() : null;
//    }
  }


  /**
   * Loads all the available datasets from the Esri server.
   * This is called by `initAsync`.
   * @return Promise resolved when all pages of datasets have been loaded
   */
  protected _loadDatasetsAsync(): Promise<Map<DatasetID, EsriDataset>> {
    if (this._datasetsPromise) return this._datasetsPromise;

    const network = this.context.systems.network!;
    return this._datasetsPromise = new Promise((resolve, reject) => {
      // recursively fetch all pages of data (assumption: it's a small number, maybe 2?)
      const fetchMore = (page: number): void => {
        network.fetch<any>(this._searchURL(page))
          .then(json => {
            for (const ds of json.results ?? []) {
              this._prepareDataset(ds);
            }

            if (json.nextStart > 0) {
              fetchMore(json.nextStart);  // fetch next page
            } else {
              resolve(this._datasets);
            }
          })
          .catch(e => {
            reject(e);
          });
      };

      fetchMore(1);
    });
  }


  /**
   * Add this dataset to the list of available datasets
   * @param ds - the dataset metadata from ArcGIS
   */
  protected _prepareDataset(ds: EsriDataset): void {
    if (this._datasets.has(ds.id)) return;  // we've seen it already

    this._datasets.set(ds.id, ds);
    ds.spatialID = ds.id;   // also the spatial ID of its data (see `design/data-ids.md`)
    ds.lastv = null;
    ds.layers = null;   // the schema info will live here
    ds.layerIDs = null;
    ds.idField = null;
    ds.clean = cleanSettings();
    ds.excluded = [];
    ds.isRegistered = false;
    ds._layersPromise = null;
    ds.loads = new DatasetLoads(this.context, ds.id);

    // Experiment: cleanup the `licenseInfo` field by removing styles. (not used currently)
    // We had considered showing these to the user, but they could instead click "more info"
    // and see all of this information and more on the ArcGIS page.
    //  const license = select(document.createElement('div'));
    //  license.html(ds.licenseInfo);       // set innerHtml
    //  license.selectAll('*')
    //    .attr('style', null)
    //    .attr('size', null);
    //  ds.license_html = license.html();   // get innerHtml
  }


  /**
   * Each dataset will make its data available in one or more layers.
   * The layer contains the data dictionary (in `fields`) and various other useful metadata.
   * Before we can use the dataset we need to load this information.
   * @param ds - the dataset to load the schema information
   * @return Promise resolved when the layer data has been loaded
   */
  protected _loadDatasetLayersAsync(ds: EsriDataset): Promise<void> {
    if (!ds || !ds.url) {
      return Promise.reject(`No dataset`);

    } else if (Array.isArray(ds.layers)) {  // done already
      return Promise.resolve();

    } else if (ds._layersPromise) {
      return ds._layersPromise;

    } else {
      const network = this.context.systems.network!;
      ds._layersPromise = network.fetch<any>(this._layersURL(ds.url))
        .then(json => {
          const allLayers = (json.layers ?? []) as EsriLayer[];
          const layers = ds.layerIDs ? allLayers.filter(layer => ds.layerIDs!.has(layer.id)) : allLayers;
          if (!layers.length) {
            const reason = json.error ? ` (${json.error.message})` : '';
            throw new Error(`Missing layer info for datasetID: ${ds.id}${reason}`);
          }

          ds.layers = layers;
          ds.loads.succeeded('layers');

          // For each layer, setup:
          for (const layer of layers) {
            // A MapServer's layers don't name their `objectIdField`, but one of the fields is it.
            layer.objectIdField ||= this._objectIDField(layer) ?? '';

// TODO: remove - RapidDataDictionary replaces this!
//            // `_tagmap`: mapping of Esri field -> OSM Tag.
//            const tagmap: Record<string, string> = {};
//            for (const f of layer.fields) {
//              if (!f.editable) continue;   // 1. keep "editable" fields only
//              tagmap[f.name] = f.alias;    // 2. field `name` -> OSM tag (stored in `alias`)
//            }
//            layer._tagmap = tagmap;

            layer._limits = this._layerLimits(layer);

            // `_cache`: cache of seen data and loaded pages
            layer._cache = {
              seenIDs: new Set<string>(),
              usedKeys: new Set<string>(),
              nextPage: new Map<TileID, number>(),
              partitions: new Map<TileID, EsriPartitionStatus>()
            };
          }
        })
        .catch(err => {
          ds.loads.failed('layers', err);
          throw err;
        })
        .finally(() => {
          ds._layersPromise = null;
        });

      return ds._layersPromise;
    }
  }


  /**
   * Forgets the data that was loaded for a dataset (not its requests).
   * @param ds - The dataset
   */
  protected _clearData(ds: EsriDataset): void {
    const spatial = this.context.systems.spatial!;

    spatial.clearCache(ds.spatialID);
    ds.loads.clear();
    ds.lastv = null;
    ds.excluded = [];

    // clear layer caches
    for (const layer of ds.layers || []) {
      const cache = layer._cache;
      cache.seenIDs.clear();
      cache.usedKeys.clear();
      cache.nextPage.clear();
      cache.partitions = new Map<TileID, EsriPartitionStatus>();   // (a new one, so that a late answer is ignored)
    }
  }


  /**
   * Takes how a dataset is cleaned from its settings (`RapidDataset.clean`). If that has changed, the
   * data that's loaded was cleaned otherwise, so it's forgotten, to be loaded again.
   * @param ds - The dataset
   */
  protected _syncClean(ds: EsriDataset): void {
    const context = this.context;
    const network = context.systems.network!;
    const rapid = context.systems.rapid;   // (not in every test)

    const clean = rapid?.catalog.get(ds.id)?.clean;   // (a dataset that's being added isn't there yet)
    if (!clean || cleanSettingsEqual(clean, ds.clean)) return;

    ds.clean = cleanSettings(clean);
    network.clearMatching(id => id.startsWith(`esri-${ds.id}-`));
    this._clearData(ds);
  }


  /**
   * Whether the service still has a dataset, for a request that was sent for it.
   * @param ds - The dataset the request was for
   * @return `false` if it was removed, or replaced
   */
  protected _isCurrent(ds: EsriDataset): boolean {
    return this._datasets.get(ds.id) === ds;
  }


  /**
   * Whether a layer's features can be asked for a page at a time.
   * @param layer - The layer
   * @return `false` only if the layer says it can't (an old server's)
   */
  protected _hasPages(layer: EsriLayer): boolean {
    return layer.advancedQueryCapabilities?.supportsPagination !== false;
  }


  /**
   * Returns the field that holds a layer's object IDs, its row numbers.
   * @param layer - The layer
   * @return The field's name, or `undefined` if there isn't one
   */
  protected _objectIDField(layer: EsriLayer): string | undefined {
    return layer.objectIdField || layer.fields?.find(f => f.type === 'esriFieldTypeOID')?.name;
  }


  /**
   * Asks a server that the user gave for something, and says what's wrong if it can't be used.
   * @param url - The URL to fetch
   * @param timeout - Optional, how long to wait, in milliseconds
   * @return Promise resolved with the JSON it answered, or rejected with an `EsriServerError`
   */
  protected _fetchServerAsync(url: string, timeout?: number): Promise<any> {
    const network = this.context.systems.network!;

    return network.fetch<any>(url, (timeout === undefined) ? undefined : { timeout })
      .catch((err: any) => {
        if (err?.status === 401 || err?.status === 403) throw new EsriServerError('login', err.message);
        if (err?.status) throw new EsriServerError('server', err.message);
        throw new EsriServerError('unreachable', err?.message);   // (offline, blocked by CORS, or timed out)
      })
      .then(json => {
        const error = json?.error;   // (an ArcGIS server's errors come with a status of 200)
        if (error) {
          const isLogin = [401, 403, 498, 499].includes(error.code);
          throw new EsriServerError(isLogin ? 'login' : 'server', error.message);
        }
        if (typeof json !== 'object' || json === null) throw new EsriServerError('no_layers');   // (a web page)
        return json;
      });
  }


  /**
   * Picks the field that identifies the features of a new dataset (see `getDatasetDetailsAsync`).
   * @param url - The server's URL
   * @param layers - The chosen layers
   * @return Promise resolved with the field's name, or `undefined` if the layers don't share one
   */
  protected _detectIDFieldAsync(url: string, layers: EsriLayer[]): Promise<string | undefined> {
    const rowFields = new Set(layers.map(layer => this._objectIDField(layer)));
    const rowField = (rowFields.size === 1) ? [...rowFields][0] : undefined;

    const candidates = (layers[0].fields ?? [])
      .map(f => f.name)
      .filter(name => ID_FIELD_NAMES.includes(name.toLowerCase()) && !rowFields.has(name))
      .filter(name => layers.every(layer => layer.fields?.some(f => f.name === name)));
    if (!candidates.length) return Promise.resolve(rowField);

    const count = Math.ceil(ID_SAMPLE_SIZE / layers.length);
    const params = { f: 'json', outFields: candidates.join(), returnGeometry: false };
    return Promise.all(layers.map(layer => this._firstRowsAsync(url, layer, params, count)))
      .then(answers => {
        const samples = answers.map(json => {
          return ((json.features ?? []) as { attributes: Record<string, unknown> }[]).slice(0, count).map(f => f.attributes);
        });
        const features = samples.flat().map(properties => ({ type: 'Feature', geometry: null, properties } as unknown as GeoJSON.Feature));
        return (samples.every(sample => sample.length) && detectIDField(features)) || rowField;
      })
      .catch(() => rowField);
  }


  /**
   * Gets the first of a layer's features.
   * It asks for the rows with the lowest numbers, which a server finds quickly. "The first 1,000 of
   * them all" took TIGERweb 36 s for the US local roads, and by row number 0.3 s (Dec 2026). The rows
   * may not be numbered from 1 though, so if there are none, it does ask for that.
   * @param url - The server's URL
   * @param layer - The layer
   * @param params - What to get of each feature, and in which format
   * @param count - How many features to get, at most (`features` may have more, from an old server)
   * @return Promise resolved with what the server answered
   */
  protected _firstRowsAsync(url: string, layer: EsriLayer, params: Record<string, unknown>, count: number): Promise<any> {
    const rowField = this._objectIDField(layer);
    const ask = (where: string): Promise<any> => {
      const query = { ...params, where: where, ...(this._hasPages(layer) ? { resultRecordCount: count } : {}) };
      return this._fetchServerAsync(`${url}/${layer.id}/query?` + utilQsString(query, false), SAMPLE_TIMEOUT_MS);
    };

    if (!rowField) return ask('1=1');
    return ask(`${rowField}<=${count}`)
      .then(json => json.features?.length ? json : ask('1=1'));
  }


  /**
   * Finds out what a server says about itself.
   * @param url - The server's URL
   * @param text - A description that's better than the server's, if there is one
   * @return Promise resolved with the description as plain text (empty if there isn't one)
   */
  protected _descriptionAsync(url: string, text?: string): Promise<string> {
    const shorten = (html: string | undefined): string => {
      const result = utilHtmlToText(html ?? '');
      return (result.length > MAX_DESCRIPTION) ? result.slice(0, MAX_DESCRIPTION - 1).trimEnd() + '…' : result;
    };

    const own = shorten(text);
    if (own) return Promise.resolve(own);

    // `serviceDescription` is often the shorter one, and without HTML
    return this._fetchServerAsync(`${url}?f=json`, ABOUT_TIMEOUT_MS)
      .then(json => shorten(json.serviceDescription) || shorten(json.description))
      .catch(() => '');
  }


  /**
   * Finds out where a layer's features are. The server works it out, if it can do that quickly.
   * Otherwise it's the extent that the layer says it has, if that's in degrees or Web Mercator.
   * @param url - The server's URL
   * @param layer - The layer
   * @return Promise resolved with the extent, or `undefined` if there's no telling
   */
  protected _layerExtentAsync(url: string, layer: EsriLayer): Promise<Extent | undefined> {
    const params = { f: 'json', where: '1=1', returnExtentOnly: true, outSR: 4326 };
    return this._fetchServerAsync(`${url}/${layer.id}/query?` + utilQsString(params, false), EXTENT_TIMEOUT_MS)
      .then(json => this._toExtent(json.extent) ?? this._toExtent(layer.extent))
      .catch(() => this._toExtent(layer.extent));
  }


  /**
   * Converts an extent that an ArcGIS server gave.
   * @param e - The extent that the server gave
   * @return The extent in degrees, or `undefined` if it's empty, or in a spatial reference that Rapid doesn't know
   */
  protected _toExtent(e: EsriExtent | undefined): Extent | undefined {
    if (!e || ![e.xmin, e.ymin, e.xmax, e.ymax].every(Number.isFinite)) return undefined;

    const wkid = e.spatialReference?.latestWkid ?? e.spatialReference?.wkid;
    if (wkid === 4326 || wkid === 4269) {   // WGS84, NAD83 (they're within a few meters)
      return new Extent([e.xmin, e.ymin], [e.xmax, e.ymax]);
    }
    if (wkid === 3857 || wkid === 102100) {
      const R = 6378137;
      const toLoc = (x: number, y: number): Vec2 => [
        (x / R) * (180 / Math.PI),
        (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI)
      ];
      return new Extent(toLoc(e.xmin, e.ymin), toLoc(e.xmax, e.ymax));
    }
    return undefined;
  }


  /**
   * Returns the box that a layer's features can't be outside of, with a margin.
   * @param layer - The layer
   * @return The box, or `null` if the layer's extent doesn't tell (there's none, or it has no size)
   */
  protected _layerLimits(layer: EsriLayer): Extent | null {
    const extent = this._toExtent(layer.extent);
    if (!extent) return null;

    const { min, max } = extent;
    if (min[0] >= max[0] || min[1] >= max[1]) return null;
    return new Extent([min[0] - BOX_MARGIN, min[1] - BOX_MARGIN], [max[0] + BOX_MARGIN, max[1] + BOX_MARGIN]);
  }


  /**
   * Returns the URL used to search ArcGIS for datasets.
   * @see https://developers.arcgis.com/rest/users-groups-and-items/search.htm
   * @param start - the starting page
   * @return the url to fetch the datasets
   */
  protected _searchURL(start: number): string {
    const params = {
      f: 'json',
      sortField: 'title',
      sortOrder: 'asc',
      num: 100,
      start: start
    };
    return `${APIROOT}/groups/${GROUPID}/search?` + utilQsString(params, false);
  }


  /**
   * Returns the URL used to get available layers from a ArcGIS feature server.
   * @param featureServerURL - The feature server URL
   * @return The url to fetch the layers
   */
  protected _layersURL(featureServerURL: string): string {
    return `${featureServerURL}/layers?f=json`;
  }


  /**
   * Returns the URL used to get available data for a given dataset, layer, and tile.
   * @param ds - the dataset to fetch data for
   * @param layer - the layer within the dataset to fetch data for
   * @param tile - the tile to fetch the data for
   * @param page - what page of data to fetch (zero-based)
   * @return The url to fetch the data
   */
  protected _tileURL(ds: EsriDataset, layer: EsriLayer, tile: Tile, page: number = 0): string {
    const maxRecordCount = layer.maxRecordCount || 2000;
    const extent = tile.wgs84Extent;
    const resultOffset = maxRecordCount * page;

    const params = {
      f: 'geojson',
      outfields: '*',
      outSR: 4326,
      geometryType: 'esriGeometryEnvelope',
      geometry: extent.toParam(),
      inSR: 4326,   // (a hosted FeatureServer assumes this, but a MapServer finds nothing without it)
      ...(this._hasPages(layer) ? { resultOffset: resultOffset, resultRecordCount: maxRecordCount } : {})
    };
    return `${ds.url}/${layer.id}/query?` + utilQsString(params, false);
  }


  /**
   * Returns the URL used to ask whether a layer has anything in a partition: for one row, without its shape.
   * @param ds - The dataset
   * @param layer - The layer within the dataset
   * @param partition - The partition's tile coordinates
   * @return The url to fetch the answer
   */
  protected _partitionURL(ds: EsriDataset, layer: EsriLayer, partition: Vec3): string {
    const [x, y, z] = partition;
    const count = 2 ** z;
    const toLon = (tileX: number): number => (tileX / count) * 360 - 180;
    const toLat = (tileY: number): number => Math.atan(Math.sinh(Math.PI * (1 - 2 * tileY / count))) * (180 / Math.PI);
    const extent = new Extent(
      [Math.max(toLon(x) - BOX_MARGIN, -180), toLat(y + 1) - BOX_MARGIN],
      [Math.min(toLon(x + 1) + BOX_MARGIN, 180), toLat(y) + BOX_MARGIN]
    );
    const rowField = this._objectIDField(layer);

    const params = {
      f: 'json',
      where: '1=1',
      ...(rowField ? { outFields: rowField } : {}),
      returnGeometry: false,
      geometryType: 'esriGeometryEnvelope',
      geometry: extent.toParam(),
      inSR: 4326,
      resultRecordCount: 1
    };
    return `${ds.url}/${layer.id}/query?` + utilQsString(params, false);
  }

}
