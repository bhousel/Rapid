import { cleanConditions, cleanCutByStretch, cleanLeavesOut, cleanPieceID, cleanSettings, geoCleanFeature } from '../geo/clean.ts';
import { conflationSettings } from '../core/ConflationSystem.ts';
import { DatasetLoads } from './DatasetLoads.ts';
import { DOMParser } from '@xmldom/xmldom';
import { Extent } from '../geo/Extent.ts';
import { featureKey } from '../data/dataID.ts';
import { GeoJSONData } from '../data/GeoJSONData.ts';
import { geojsonExtent, geojsonFeatures, geojsonSingleFeatures } from '../util/util.ts';
import { gpx, kml } from '@tmcw/togeojson';
import { rapidDatasetListeners } from './RapidDataset.worker.ts';
import { RapidDataDictionary } from './RapidDataDictionary.ts';
import { TreeStore } from '../lib/TreeStore.ts';
import { utilFetchResponse } from '../util/fetch_response.ts';

import type { CleanPiece, CleanSettings } from '../geo/clean.ts';
import type { ConflationSettings } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { DatasetProblem } from './DatasetLoads.ts';
import type { Document as XmlDocument } from '@xmldom/xmldom';
import type { FileRecord } from '../core/DatabaseSystem.ts';
import type { GeoJSONProps } from '../data/GeoJSONData.ts';
import type { GeoJSONStreamNextResult, GeoJSONStreamOpenResult } from './RapidDataset.worker.ts';
import type { Vec2 } from '../geo/types.ts';

const RAPID_MAGENTA = '#da26d3';

/**
 * A dataset with up to this many features is shown at any zoom (see `RapidDataset.isSmall`): 16,600
 * points, all in view, panned at 60 frames a second on an M4 (Dec 2026).
 */
const SMALL_DATASET_MAX = 20000;

/**
 * `_gotData` makes a dataset's features a slice at a time, each slice as long as what's left of the
 * tick allows, within these many milliseconds. (In one task, a 448 MB file of 440,099 buildings took
 * 2.6 s, and Rapid froze for all of it.)
 */
const LOAD_SLICE_MIN_MS = 4;
const LOAD_SLICE_MAX_MS = 12;
/** How many features `_gotData` makes between looks at the clock */
const LOAD_CHECK_EVERY = 64;
/**
 * How many features a GeoJSON file's stream gives back at a time (see `_streamAsync`). Parsing 500
 * of the 448 MB file's buildings took about 1 ms (Dec 2026).
 */
const STREAM_BATCH_SIZE = 500;
/** How many batches of features wait to be made, at most (see `_makeFeaturesAsync`) */
const QUEUE_AHEAD = 4;
/**
 * A load keeps one string for each property value that repeats (see `_makeFeaturesAsync`), up to this
 * many different values, and of up to this many characters (longer ones rarely repeat).
 */
const SHARED_VALUES_MAX = 100000;
const SHARED_VALUE_LENGTH_MAX = 64;

/**
 * The names of properties that usually identify features, most likely first, matched without case.
 * `OBJECTID` is what every Esri FeatureServer has (see `detectIDField`).
 */
export const ID_FIELD_NAMES = ['objectid', 'oid', 'fid', 'globalid', 'guid', 'id', '_id'];
/** How many features `detectIDField` looks at */
export const ID_SAMPLE_SIZE = 1000;

/** How often a file at a url is asked for again, if it can't be loaded */
const MAX_URL_RETRIES = 5;

/**
 * The start of every datasetID the user adds. Nothing that Rapid ships (datasets, services, cache
 * IDs) may use it, so the user's datasets can't collide with Rapid's, now or in a later release.
 * A datasetID is also the spatial ID of the dataset's data (see `design/data-ids.md`).
 */
export const USER_DATASET_PREFIX = 'user-';


/** Options for `setupCustomDatasetAsync` */
export interface DatasetLoadOptions {
  /** Called as the load goes, with how far it has got */
  onProgress?: (progress: DatasetLoadProgress) => void;
  /** Pick the ID field from the data (see `detectIDField`), for a dataset that's being added */
  detectIDField?: boolean;
}

/** How far a dataset has got with loading its data (see `setupCustomDatasetAsync`) */
export interface DatasetLoadProgress {
  /** `read`: getting the data and parsing it; `load`: making its features */
  stage: 'read' | 'load';
  /** How many of the features have been made */
  done: number;
  /** How many features there are (0 while reading, or while a file is read as a stream) */
  total: number;
  /** How much of the whole load is done, 0 to 1, if that's known (a stream counts the bytes read) */
  fraction?: number;
}


/** A layer of the server that a dataset's data comes from (see `RapidDatasetProps.sourceLayers`) */
export interface DatasetSourceLayer {
  /** The layer's number on the server */
  id: number;
  /** What the server calls it, to show to the user */
  name?: string;
}


/**
 * Properties that define a `RapidDataset`.
 */
export interface RapidDatasetProps {
  /** Unique identifier for this dataset */
  id: DatasetID;
  /** Service providing this dataset: 'esri', 'mapwithai', 'overture' */
  serviceID: ServiceID;
  /** Identifier for the spatial cache where the data is stored */
  spatialID: SpatialID;
  /** The config file that defined this dataset, if any (see `ConfigSystem`) */
  assetID: AssetID;

  /** Categories this dataset belongs to (e.g. 'buildings', 'addresses') */
  categories: string[];
  /** Display color for this dataset */
  color: string;
  /** Data usage information */
  dataUsed: string[];
  /**
   * Geographic extent of the dataset (in a config file or a saved definition, `[[minLon, minLat],
   * [maxLon, maxLat]]`). Data that Rapid loads itself is loaded only where the view reaches it
   * (see `RapidDataset.loadIfInView`).
   */
  extent: Extent | Vec2[];
  /** How many features the data has, if it's known, for data that Rapid loads itself (see `RapidDataset.isSmall`) */
  featureCount: number;

  /** URL for the data: a file, or the server that a service loads it from (an Esri `…/FeatureServer`). */
  sourceUrl: string;
  /** Which of the server's layers the data comes from, for a `sourceUrl` with several (none means all of them) */
  sourceLayers: DatasetSourceLayer[];
  /** FileID for the data. If set, we will look in the `DatabaseSystem` for this data */
  sourceFileID: FileID;

  /** URL for more information about this dataset */
  itemUrl: string;
  /** URL for license information */
  licenseUrl: string;
  /** URL for thumbnail image */
  thumbnailUrl: string;

  /** Whether this is a beta/preview dataset */
  beta: boolean;
  /** Whether this is a featured dataset */
  featured: boolean;
  /** Whether Rapid starts with this dataset on the Rapid menu and checked, until the user changes that */
  enabled: boolean;
  /** Whether this dataset is filtered from the catalog display */
  filtered: boolean;
  /** Whether this dataset is hidden from the catalog (e.g. walkthrough data) */
  hidden: boolean;
  /** Whether this dataset is matched against OpenStreetMap, using the rules in `conflation` */
  conflated: boolean;
  /** Whether this dataset is a "custom" dataset (i.e. setup by the user, who can edit or delete it) */
  custom: boolean;
  /** Conflation settings: whether to match this dataset against OSM, and the matching rules */
  conflation: ConflationSettings;
  /** How the features are cleaned as they're loaded (what a service can do of it differs, see `UiRapidDatasetClean`) */
  clean: CleanSettings;
  /**
   * The source property that identifies features: their keys are its values (see `featureKey`).
   * It's picked when the dataset is added, and doesn't change. Without it, a feature's key is a hash
   * of its contents.
   */
  idField: string;

  /** Localization string ID for the label */
  labelStringID: StringID;
  /** Localization string ID for the description */
  descriptionStringID: StringID;
  /** Fallback label if localization not available */
  label: string;
  /** Fallback description if localization not available */
  description: string;
}


/**
 * A `RapidDataset` represents an external source of data that can be loaded into Rapid.
 * Datasets may be provided from various services (Esri, MapWithAI, Overture, etc.)
 * or be a custom dataset: a file that Rapid loads itself (without a `serviceID`), or the user's own
 * server that a service loads (see `EsriService.registerDataset`).
 */
export class RapidDataset {

  /** Global shared application context */
  public context: Context;
  /** Unique identifier for this dataset */
  public id: DatasetID;
  /** Service providing this dataset (e.g. 'esri', 'mapwithai', 'overture') */
  public serviceID: ServiceID;
  /** Identifier for the spatial cache where the data is stored */
  public spatialID: SpatialID;
  /** The config file that defined this dataset, if any (see `ConfigSystem`) */
  public assetID: AssetID;
  /** The data dictionary for this dataset, can be setup once the dataset is added to Rapid */
  public dictionary: RapidDataDictionary | null;

  /** Free-form categories this dataset belongs to (e.g. 'buildings', 'addresses') */
  public categories: Set<string>;
  /** Display color for features from this dataset */
  public color: string;
  /** Source attribution strings shown in the changeset */
  public dataUsed: string[];
  /**
   * Geographic bounding extent of this dataset, if known. A dataset that Rapid loads itself learns it
   * when its data loads, and a custom one saves it, so that it's known before the next load
   * (see `loadIfInView`).
   */
  public extent: Extent | undefined;
  /**
   * How many features the data has, if it's known. Like the `extent`, a dataset that Rapid loads itself
   * learns it when its data loads, and a custom one saves it (see `isSmall`).
   */
  public featureCount: number | undefined;

  /** URL for the data */
  public sourceUrl: string;
  /** Which of the server's layers the data comes from (none means all of them) */
  public sourceLayers: DatasetSourceLayer[];
  /** FileID for the data. If set, we will look in the `DatabaseSystem` for this data */
  public sourceFileID: FileID;

  /** URL for a landing page with more information about this dataset */
  public itemUrl: string;
  /** URL for the license governing use of this dataset */
  public licenseUrl: string;
  /** URL for a thumbnail image representing this dataset */
  public thumbnailUrl: string;

  /** Whether this dataset is in beta/preview status */
  public beta: boolean;
  /** Whether this dataset is featured/promoted in the catalog */
  public featured: boolean;
  /**
   * Whether Rapid starts with this dataset on the Rapid menu and checked, until the user changes that
   * (`enabled` in its definition). Whether it's checked now is `enabled`.
   */
  public enabledByDefault: boolean;
  /** Whether this dataset is currently hidden by an active catalog filter */
  public filtered: boolean;
  /** Whether this dataset is hidden from the catalog (e.g. internal walkthrough data) */
  public hidden: boolean;
  /** Whether this dataset is matched against OpenStreetMap, using the rules in `conflation` */
  public conflated: boolean;
  /** Whether this dataset is a "custom" dataset (i.e. setup by the user) */
  public custom: boolean;
  /** Conflation settings: whether to match this dataset against OSM, and the matching rules */
  public conflation: ConflationSettings;
  /**
   * The conflation settings that the dataset came with, from its service or config file, so that the
   * user can return to them. A custom dataset has none of its own (what it's made from is what the
   * user saved): these are `conflationDefaults`.
   */
  public defaultConflation: ConflationSettings;
  /**
   * How the features are cleaned as they're loaded (see `geoCleanFeature`): by `setupCustomDatasetAsync`
   * for data that Rapid loads itself, or by the service, if it can (see `UiRapidDatasetClean`).
   * If this changes, the data has to be loaded again.
   */
  public clean: CleanSettings;

  /** Localization string key for the dataset display name */
  public labelStringID: StringID | undefined;
  /** Localization string key for the dataset description */
  public descriptionStringID: StringID | undefined;
  /** Localized display label (updated whenever the locale changes) */
  public label: string;
  /** Localized description text (updated whenever the locale changes) */
  public description: string;

  /** Fallback label from props, used when no localized string is available */
  protected _label: string | undefined;
  /** Fallback description from props, used when no localized string is available */
  protected _description: string | undefined;
  /** Counts the loads of the data: a load that isn't the latest stops (see `cancelLoad`) */
  protected _loadGeneration: number;
  /** The ID field the dataset was given or picked, if any (see `idField`) */
  protected _idField: string | undefined;
  /** Whether the data that Rapid loads itself is loaded, being loaded, or failed to load (see `loadIfInView`) */
  protected _loadState: 'none' | 'loading' | 'loaded' | 'failed';
  /** Whether loading that data failed, and when to try again (a service keeps its own, see `loadProblem`) */
  protected _loads: DatasetLoads;
  /** The extent that the dataset's saved definition has, as far as this session knows (see `_saveLearned`) */
  protected _savedExtent: Extent | undefined;
  /** The feature count that the dataset's saved definition has, as far as this session knows (see `_saveLearned`) */
  protected _savedCount: number | undefined;
  /** The features that the exclude rules excluded in the last load, by their properties only (see `excludedFeatures`) */
  protected _excluded: GeoJSONData[];


  /**
   * @param context - Global shared application context
   * @param props - Properties for this RapidDataset
   */
  public constructor(context: Context, props: Partial<RapidDatasetProps>) {
    this.context = context;
    this.dictionary = null;    // set up if the dataset is added to Rapid.
    this._loadGeneration = 0;

    this.id = props.id ?? '';
    this.serviceID = props.serviceID ?? '';
    this.spatialID = props.spatialID ?? this.id;   // also the spatial ID of its data (see `design/data-ids.md`)
    this.assetID = props.assetID ?? '';
    this.categories = new Set<string>(props.categories ?? []);
    this.color = props.color ?? RAPID_MAGENTA;
    this.dataUsed = props.dataUsed ?? [];
    // (A definition in JSON gives `[[minLon, minLat], [maxLon, maxLat]]`.)
    const extent = props.extent;
    this.extent = Array.isArray(extent) ? new Extent(extent[0], extent[1]) : extent;
    this.featureCount = props.featureCount;

    // For custom datasets, we can retrieve them from a URL or a File.
    this.sourceUrl = props.sourceUrl ?? '';
    this.sourceLayers = (props.sourceLayers ?? []).map(layer => ({ ...layer }));
    this.sourceFileID = props.sourceFileID ?? '';

    this.itemUrl = props.itemUrl ?? '';
    this.licenseUrl = props.licenseUrl ?? '';
    this.thumbnailUrl = props.thumbnailUrl ?? this.getThumbnail();

    // flags
    this.beta = props.beta ?? this.categories.has('preview');
    this.enabledByDefault = props.enabled === true && !props.custom;   // (the user's own are in their saved lists)
    this.filtered = props.filtered ?? false;
    this.featured = props.featured ?? this.categories.has('featured');
    this.hidden = props.hidden ?? false;
    this.conflated = props.conflated ?? false;
    this.custom = props.custom ?? false;
    this.conflation = conflationSettings(props.conflation);   // a definition may leave settings out (even `rules`)
    this.defaultConflation = conflationSettings(this.custom ? null : props.conflation);
    this.clean = cleanSettings(props.clean);
    this._idField = props.idField || undefined;
    this._loadState = 'none';
    this._loads = new DatasetLoads(context, this.id);
    this._savedExtent = this.extent && new Extent(this.extent);
    this._savedCount = this.featureCount;
    this._excluded = [];

    this.labelStringID = props.labelStringID;
    this.descriptionStringID = props.descriptionStringID;

    // If a `label` or `description` properties are passed in, store them,
    // but prefer to use the methods below to localize on the fly..
    this._label = props.label;
    this._description = props.description;
    this.label = this.getLabel();
    this.description = this.getDescription();
  }


  /**
   * Unique string to identify this dataset
   * @return  This data element's unique ID
   * @readonly
   */
  public get datasetID(): DatasetID {
    return this.id;
  }

  /**
   * Returns `true` if the dataset has been added to the Rapid menu.
   * @return  `true` if the dataset has been added to the Rapid menu.
   * @readonly
   */
  public get added(): boolean {
    const rapid = this.context.systems.rapid!;
    return rapid.addedDatasetIDs.has(this.id);
  }

  /**
   * Returns `true` if the dataset has been checked enabled.
   * @return  `true` if the dataset has been checked enabled.
   * @readonly
   */
  public get enabled(): boolean {
    const rapid = this.context.systems.rapid!;
    return rapid.enabledDatasetIDs.has(this.id);
  }

  /**
   * The source property that identifies features. Data IDs are built from it when the data is loaded
   * (see `featureKey`), so it doesn't change: what the user accepted or ignored is remembered by them.
   * It's picked when a dataset is added (`detectIDField`). A dataset that doesn't have one of its own
   * takes the one its data mapping's source named (`RapidDataDictionary.idField`), as datasets did
   * before (`fromJSON` keeps it).
   * @return  The property name, or `undefined` (a feature's key is a hash of its contents)
   * @readonly
   */
  public get idField(): string | undefined {
    return this._idField ?? this.dictionary?.idField;
  }

  /**
   * What defines this dataset, if it isn't the user: the config file that it came from (its `assetID`),
   * or else the service that listed it (its `serviceID`, see `getAvailableDatasets`). The user may
   * choose which of a managed dataset's features to see, and how they're matched and joined, but not
   * its details, how its lines are split, or how its fields become tags.
   * (A `serviceID` doesn't say this by itself: a service may only load the data, for a dataset of the
   * user's own or a config file's, see `EsriService.registerDataset`.)
   * @return  The assetID or serviceID, or `null` for the user's own dataset
   * @readonly
   */
  public get managedBy(): AssetID | ServiceID | null {
    if (this.custom) return null;
    return this.assetID || this.serviceID || null;
  }


  /**
   * Choose a default thumbnail if we weren't supplied one.
   * @param geometry - Optional, what the dataset's features are, if they're all the same
   * @return URL for thumbnail image
   */
  public getThumbnail(geometry?: 'point' | 'line' | 'area'): string {
    let type: string;
    if (this.categories.has('buildings'))     type = 'buildings';
    else if (this.categories.has('footways')) type = 'footways';
    else if (this.categories.has('roads'))    type = 'roads';
    else if (geometry === 'area') type = 'buildings';
    else if (geometry === 'line') type = 'roads';
    else type = 'points';

    const assets = this.context.systems.assets;
    return assets?.getFileURL(`img/data-${type}.png`) || '';
  }


  /**
   * Attempt to localize the dataset name, fallback to 'label' or 'id'
   * @return Localized label string
   */
  public getLabel(): string {
    const l10n = this.context.systems.l10n;
    return (l10n && this.labelStringID) ? l10n.t(this.labelStringID) : (this._label || this.id);
  }


  /**
   * Attempt to localize the dataset description, fallback to empty string
   * @return Localized description string
   */
  public getDescription(): string {
    const l10n = this.context.systems.l10n;
    return (l10n && this.descriptionStringID) ? l10n.t(this.descriptionStringID) : (this._description || '');
  }

  /**
   * Returns the definition of this dataset in plain JSON types, the same shape as a dataset in
   * a config file (see `data/schema/dataset.schema.json`), plus its `id`.
   * Runtime state (`custom`, `filtered`, the loaded `extent`) is left out.
   * Use `fromJSON()` to reconstruct a `RapidDataset`.
   * @return JSON representation of this dataset
   */
  public toJSON(): Record<string, unknown> {
    const result: Record<string, unknown> = { id: this.id };

    if (this.serviceID)            result.serviceID = this.serviceID;
    if (this.categories.size)      result.categories = [...this.categories];
    if (this.dataUsed.length)      result.dataUsed = this.dataUsed.slice();
    if (this.color)                result.color = this.color;
    if (this.sourceUrl)            result.sourceUrl = this.sourceUrl;
    if (this.sourceLayers.length)  result.sourceLayers = this.sourceLayers.map(layer => ({ ...layer }));
    if (this.sourceFileID)         result.sourceFileID = this.sourceFileID;
    if (this.itemUrl)              result.itemUrl = this.itemUrl;
    if (this.thumbnailUrl)         result.thumbnailUrl = this.thumbnailUrl;
    if (this.licenseUrl)           result.licenseUrl = this.licenseUrl;
    if (this.labelStringID)        result.labelStringID = this.labelStringID;
    if (this.descriptionStringID)  result.descriptionStringID = this.descriptionStringID;
    if (this.extent && isFinite(this.extent.min[0])) {
      result.extent = [[...this.extent.min], [...this.extent.max]];
    }
    if (this.featureCount !== undefined)  result.featureCount = this.featureCount;
    if (this.idField)              result.idField = this.idField;

    result.beta = this.beta;
    result.featured = this.featured;
    result.hidden = this.hidden;
    result.conflated = this.conflated;
    if (this.enabledByDefault)  result.enabled = true;

    result.label = this.getLabel();
    result.description = this.getDescription();

    if (this.dictionary) {
      const dictJSON = this.dictionary.toJSON();
      if (Object.keys(dictJSON).length > 0) {
        result.dictionary = dictJSON;
      }
    }

    result.conflation = structuredClone(this.conflation);
    result.clean = { ...this.clean, leaveOut: [...this.clean.leaveOut] };

    return result;
  }


  /**
   * Reconstructs a `RapidDataset` from its JSON form (see `toJSON`), or from a dataset definition
   * in a config file.
   * @param context - Global shared application context
   * @param json - The dataset definition, in plain JSON types (not modified)
   * @return A new `RapidDataset`
   */
  public static fromJSON(context: Context, json: Record<string, unknown>): RapidDataset {
    // Handle `dictionary` property separately from other props
    const { dictionary: dictJSON, ...rest } = json;
    const props = rest as Partial<RapidDatasetProps>;

    const ds = new RapidDataset(context, props);

    if (TreeStore.isPlainObject(dictJSON) && Object.keys(dictJSON).length > 0) {
      ds.dictionary = RapidDataDictionary.fromJSON(context, dictJSON);
    }

    // A definition may name its ID field only in its data mapping (`RapidDataDictionary.idField`).
    // It's kept as the dataset's own, so that changing the mapping can't change the features' ids.
    ds._idField ??= ds.idField;

    return ds;
  }


  //---------------------------------------------------------------------------------------------
  // NOTE: CODE BELOW HERE IS MOSTLY COPIED FROM `PixiLayerCustomData` and `VectorTileService`!!
  // It is used for custom datasets.
  // We chould clean this up

  /**
   * This checks the url that was entered in the url field.
   * It decides whether the url looks like a single file to load or a vector tile template url.
   * The features are made a slice at a time (see `_gotData`), so they appear on the map as they're made.
   * A load that's started while another is going stops the other one, and so does `cancelLoad`.
   * NOTE: CODE COPIED FROM `PixiLayerCustomData` !!!
   * @param options - Optional: a progress callback, and whether to pick the ID field from the data
   * @return  Promise resolved when this custom source is ready, or rejected if errors
   *   (with an `AbortError` if the load was stopped)
   */
  public setupCustomDatasetAsync(options: DatasetLoadOptions = {}): Promise<void> {
    if (this.serviceID) {   // the service provides the data
      return Promise.reject(new Error('Not a custom source'));
    }

    const context = this.context;
    const database = context.systems.database;
    const gfx = context.systems.gfx;   // optional
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;

    // reset
    const generation = ++this._loadGeneration;
    spatial.clearCache(this.spatialID);
    this._excluded = [];
    this._loadState = 'loading';
    options.onProgress?.({ stage: 'read', done: 0, total: 0 });

    let promise: Promise<void>;

    // Load the custom data from `sourceUrl`
    if (this.sourceUrl) {
      // Strip off any querystring/hash from the url before checking extension
      const url = this.sourceUrl;
      const testUrl = url.toLowerCase().split(/[?#]/)[0];
      const extension = this._getExtension(testUrl);

      if (extension === '.geojson' || extension === '.json') {   // read it a batch of features at a time
        promise = this._streamAsync({ url: new URL(url, globalThis.location?.href).href }, generation, options);

      } else if (extension) {   // Looks like a gpx, kml file.. load it!
        promise = network.fetch<string | XmlDocument | GeoJSON.GeoJsonObject | null>(url)
          .then(data => this._gotData(data, extension, generation, options));

      } else {   // Looks like a vector tile url template
        promise = Promise.reject(new Error('Unsupported type (currently only .geojson, .json, .gpx, .kml)'));
      }

    // Load the custom data from `sourceFileID` - we expect to find it in `DatabaseSystem`.
    } else if (this.sourceFileID) {
      if (!database) {
        promise = Promise.reject(new Error('No database'));
      } else {
        promise = database.getFileAsync(this.sourceFileID)
          .then((result: FileRecord | undefined): Promise<void> => {
            if (!result) {
              return Promise.reject(new Error('File not found'));
            }
            const extension = result.extension;
            if (extension === '.geojson' || extension === '.json') {   // read it a batch of features at a time
              return this._streamAsync({ blob: result.blob }, generation, options);
            }
            const response = new Response(result.blob, {
              status: 200,
              headers: new Headers({
                'Content-Type': result.type,
                'Content-Length': result.size.toString()
              })
            });
            return Promise.resolve(utilFetchResponse(response))
              .then(data => this._gotData(data, extension, generation, options));
          });
      }

    } else {
      promise = Promise.reject(new Error('No source url or file'));
    }

    return promise.then(
      () => {
        if (generation !== this._loadGeneration) return;
        this._loadState = 'loaded';
        this._loads.succeeded('data');
        this._saveLearned();
        gfx?.immediateRedraw('rapid');   // (how far out it shows depends on how much there is: `isSmall`)
      },
      (err: Error) => {
        if (generation === this._loadGeneration) {
          this._loadState = (err?.name === 'AbortError') ? 'none' : 'failed';
          // (A url may work later. But it's the whole file each time, and the file may be what's wrong, so not forever.)
          this._loads.failed('data', err, this.sourceUrl ? MAX_URL_RETRIES : 0);
        }
        throw err;
      }
    );
  }


  /**
   * Starts loading the data, if Rapid loads it itself, it isn't loaded or being loaded, and the view
   * reaches the dataset's extent (or the extent isn't known yet). `PixiLayerRapid` calls this on every
   * frame for each enabled dataset, while the map is zoomed in far enough to show its data, the way it asks a
   * service for the tiles in view. So a dataset somewhere else, or one that the user has checked but
   * isn't looking at, isn't loaded (Bryan, Dec 4 2026: the Rapid menu had datasets in Lansdale, PA and
   * in Albany, OR, and only the ones near the map are worked with). Once loaded, its data stays.
   * A load from a url that failed is tried again a few times, each after a longer wait.
   * @param view - The view, in WGS84 coordinates
   */
  public loadIfInView(view: Extent): void {
    if (this.serviceID || this._loadState === 'loading' || this._loadState === 'loaded') return;
    if (!this.sourceUrl && !this.sourceFileID) return;
    if (this.extent && isFinite(this.extent.min[0]) && !this.extent.intersects(view)) return;
    if (!this._loads.begin('data')) return;   // it failed

    this.setupCustomDatasetAsync()
      .catch((err: Error) => {
        if (err?.name === 'AbortError') return;   // ok, a newer load replaced it, or the dataset was deleted
        console.error(`Dataset setup failed for ${this.id}:  `, err);  // eslint-disable-line no-console
      });
  }


  /**
   * Whether the data that Rapid loads itself has loaded, is loading, failed to load, or hasn't been
   * asked for (`none`: it loads when the view reaches it, see `loadIfInView`).
   * @return The state
   * @readonly
   */
  public get loadState(): 'none' | 'loading' | 'loaded' | 'failed' {
    return this._loadState;
  }


  /**
   * What's wrong with loading the data, if anything, for the Rapid menu: a service's, or what Rapid
   * loads itself.
   * @return `retrying` if a load failed and is tried again, `failed` if it isn't, or `null`
   * @readonly
   */
  public get loadProblem(): DatasetProblem | null {
    if (!this.serviceID) return this._loads.problem;

    const service = this.context.services?.[this.serviceID] as { getLoads?: (datasetID: DatasetID) => DatasetLoads | undefined } | undefined;
    return service?.getLoads?.(this.id)?.problem ?? null;
  }


  /**
   * Whether the data has few enough features to show at any zoom, like a brand's gas stations in
   * the whole country: they're too far apart to find when zoomed in. It's only known for data that
   * Rapid loads itself, which is loaded whole, and once it has loaded (or the definition says how
   * many features there are). Of a service's data Rapid only has the tiles that were in view.
   * @return `true` if it's known to be small
   * @readonly
   */
  public get isSmall(): boolean {
    return !this.serviceID && this.featureCount !== undefined && this.featureCount <= SMALL_DATASET_MAX;
  }


  /**
   * The features of the data that Rapid loads itself that the Clean step's exclude rules excluded
   * as it loaded (`CleanSettings.leaveOut`), with their properties but not their shapes. They aren't
   * on the map, but the Clean step tries its rules on them too: a saved rule then says how many
   * features it excludes, not 0 (Bryan, Dec 19 2026).
   * @return The features, in the order they were loaded
   * @readonly
   */
  public get excludedFeatures(): GeoJSONData[] {
    return this._excluded;
  }


  /**
   * Saves the extent and the feature count that a load learned with a custom dataset's definition, if
   * they're new, so that the next session knows where the dataset is, and how far out to show it,
   * before loading it (see `loadIfInView` and `isSmall`).
   */
  protected _saveLearned(): void {
    const context = this.context;
    const rapid = context.systems.rapid;   // optional (not in some tests)

    if (!this.custom || rapid?.catalog.get(this.id) !== this) return;   // (a dataset being added is saved by its screen)
    const extent = this.extent;
    if (!extent || !isFinite(extent.min[0])) return;
    if (this._savedExtent?.equals(extent) && this._savedCount === this.featureCount) return;
    this._savedExtent = new Extent(extent);
    this._savedCount = this.featureCount;
    rapid.saveDatasetSettings(this);
  }


  /**
   * A url template is something we can pass to the Vector Tile service. It can be:
   * - Mapbox Vector Tiles (MVT) made available from a z/x/y tileserver
   * - Protomaps .pmtiles single-file archive containing MVT
   * NOTE: CODE COPIED FROM `PixiLayerCustomData` !!!
   * @param url - The URL template
   */
  protected _setCustomUrlTemplate(url: string): void {
    // Test source against OSM imagery blocklists..
    const osm = this.context.services.osm;
    if (osm) {
      const blocklists = osm.imageryBlocklists ?? [];
      let fail: boolean;
      let tested = 0;
      let regex;

      for (regex of blocklists) {
        fail = regex.test(url);
        tested++;
        if (fail) return;   // a banned source
      }

      // ensure at least one test was run.
      if (!tested) {
        regex = /.*\.google(apis)?\..*\/(vt|kh)[\?\/].*([xyz]=.*){3}.*/;
        fail = regex.test(url);
        if (fail) return;   // a banned source
      }
    }

    // this._template = url;

    // strip off the querystring/hash from the template, it often includes the access token
    // this._dataUsed = 'vectortile:' + url.split(/[?#]/)[0];
    // this.scene.enableLayers(this.layerID);  // emits 'layerchange', so UI gets updated
  }


  /**
   * Stops loading the data, if it's being loaded (see `setupCustomDatasetAsync`). What has been
   * loaded stays in the cache.
   */
  public cancelLoad(): void {
    this._loadGeneration++;
    if (this._loadState === 'loading') this._loadState = 'none';
    this._loads.clear();
  }


  /**
   * Forgets the data that was loaded for this dataset, by Rapid itself or by its service, because the
   * dataset was replaced or taken out of the catalog. Another dataset may have the same ID, and so
   * the same cache. If this one is used again, its data is loaded again.
   */
  public unload(): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    this.cancelLoad();
    if (this.serviceID) {
      const service = context.services?.[this.serviceID] as { removeDataset?: (datasetID: DatasetID) => void } | undefined;
      service?.removeDataset?.(this.id);
    } else {
      spatial.clearCache(this.spatialID);
      this._excluded = [];
      this._loadState = 'none';
    }
  }


  /**
   * This function is called from setupCustomDatasetAsync(), for a file that isn't read as a stream
   * (GPX, KML; GeoJSON is read by `_streamAsync`).
   * It can accept:
   *  - a `string` of text data, in which case it will be parsed according to the given extension.
   *  - a `Document` parsed by `xmldom.DOMParser` (like we would receive from `utilFetchResponse`),
   *  - an `Object`, in the case of JSON/GeoJSON.
   * All files get converted to GeoJSON.
   * The features are one batch for `_makeFeaturesAsync`, which makes them a slice at a time.
   * NOTE: CODE COPIED FROM `PixiLayerCustomData` !!!
   * @param data - The file data
   * @param extension - The file extension
   * @param generation - The load that this is for: if another one starts, this one stops (see `cancelLoad`)
   * @param options - Optional: a progress callback (called after each slice), and whether to pick the
   *   ID field from the data first
   * @return Promise resolved when all the features have been made, or rejected if errors
   *   (with an `AbortError` if the load was stopped)
   */
  protected async _gotData(
    data: string | XmlDocument | GeoJSON.GeoJsonObject | null,
    extension: string | null | undefined,
    generation: number = this._loadGeneration,
    options: DatasetLoadOptions = {}
  ): Promise<void> {
    this._checkCurrent(generation);   // (a newer load may have started while this one was getting its data)
    if (!data) {
      throw new Error('No data');
    }

    const isString = (typeof data === 'string');
    let geojson: GeoJSON.GeoJsonObject | undefined;
    switch (extension) {
      case '.gpx':
        geojson = gpx(isString ? _parseXML(data as string) : data as XmlDocument);
        break;
      case '.kml':
        geojson = kml(isString ? _parseXML(data as string) : data as XmlDocument);
        break;
      case '.geojson':
      case '.json':
        geojson = isString ? JSON.parse(data as string) : data as GeoJSON.GeoJsonObject;
        break;
    }

    geojson = geojson || {} as GeoJSON.GeoJsonObject;

    if (!Object.keys(geojson).length) {
      throw new Error('Empty geojson');
    }

    // We may have a Feature or a FeatureCollection, coax it to an array of Features.
    // They're one batch.
    let features: GeoJSON.Feature[] | null = geojsonFeatures(geojson as GeoJSON.Feature | GeoJSON.FeatureCollection);
    const total = features.length;
    const nextBatch = (): Promise<GeoJSON.Feature[] | null> => {
      const batch = features;
      features = null;
      return Promise.resolve(batch);
    };
    return this._makeFeaturesAsync(nextBatch, total, generation, options);


    /**
     * Create a DOMParser and parse the given string as an XML Document.
     * @param text
     */
    function _parseXML(text: string): XmlDocument {
      return (new DOMParser()).parseFromString(text.trimStart(), 'text/xml');
    }
  }


  /**
   * Reads a GeoJSON file a batch of features at a time, in a worker if there is one, and makes them.
   * The worker splits the file into features as it reads it (`GeoJSONStreamSplitter`), so there's no
   * long task to parse it, and no limit to its size from the longest string a browser can make (about
   * 512 MB). Each batch's bytes are transferred, and parsed here (500 features take about 1 ms). A few
   * batches are asked for ahead, while others are made, so the worker and the main thread work at once,
   * and the worker waits when the main thread falls behind. A file that turns out not to be a
   * FeatureCollection comes back whole, and is made as `_gotData` would.
   * See "a GeoJSON file is read as a stream, in a worker" in `design/dataset-flow.md`.
   * @param source - The file (from the `DatabaseSystem`), or its absolute URL
   * @param generation - The load that this is for: if another one starts, this one stops (see `cancelLoad`)
   * @param options - Optional: a progress callback, and whether to pick the ID field from the data first
   * @return Promise resolved when all the features have been made, or rejected if errors
   *   (with an `AbortError` if the load was stopped)
   */
  protected async _streamAsync(
    source: { blob?: Blob, url?: string },
    generation: number,
    options: DatasetLoadOptions = {}
  ): Promise<void> {
    const context = this.context;
    const worker = context.systems.worker;   // optional

    const streamID = `${this.id}:${generation}`;
    const decoder = new TextDecoder();
    let isFirst = true;
    let isDone = false;
    let fraction: number | undefined;

    const open = await this._runListener<GeoJSONStreamOpenResult>('geojson:streamOpen', { streamID: streamID, ...source }, streamID);
    const totalBytes = open.totalBytes;

    const nextBatch = async (): Promise<GeoJSON.Feature[] | null> => {
      if (isDone) return null;
      // (The first batch has enough features for `detectIDField`.)
      const maxFeatures = isFirst ? ID_SAMPLE_SIZE : STREAM_BATCH_SIZE;
      isFirst = false;
      const result = await this._runListener<GeoJSONStreamNextResult>('geojson:streamNext', { streamID: streamID, maxFeatures: maxFeatures }, streamID);
      isDone = result.done;
      if (totalBytes > 0) {
        fraction = Math.min(1, result.bytesRead / totalBytes);
      }

      if (result.whole) {   // not a FeatureCollection: the whole file
        const geojson = JSON.parse(decoder.decode(result.whole));
        return geojsonFeatures(geojson);
      }
      return result.bytes ? JSON.parse(decoder.decode(result.bytes)) : [];
    };

    try {
      await this._makeFeaturesAsync(nextBatch, 0, generation, options, () => fraction);
    } finally {
      this._runListener('geojson:streamClose', { streamID: streamID }, streamID).catch(() => {});
      worker?.releaseAffinity(streamID);
    }
  }


  /**
   * Runs a listener of `RapidDataset.worker.ts`: in a worker if there is one, or here.
   * @param listenerID - The listener
   * @param data - What to send it
   * @param affinity - The key that keeps a stream's requests in one worker (its ID)
   * @return Promise resolved with what the listener gives back
   */
  protected _runListener<T>(listenerID: ListenerID, data: unknown, affinity: string): Promise<T> {
    const context = this.context;
    const worker = context.systems.worker;   // optional

    if (worker?.workerURL) {
      return worker.dispatch<T>(listenerID, data, undefined, { affinity: affinity });
    }
    const listener = rapidDatasetListeners[listenerID];
    return Promise.resolve().then(() => listener(data, new AbortController().signal) as T | Promise<T>);
  }


  /**
   * Throws an `AbortError` if a newer load has started since this one did (see `cancelLoad`).
   * @param generation - The load to check
   * @throws Error (an `AbortError`) if it was stopped
   */
  protected _checkCurrent(generation: number): void {
    if (generation !== this._loadGeneration) {
      const err = new Error(`Loading dataset ${this.id} was stopped`);
      err.name = 'AbortError';
      throw err;
    }
  }


  /**
   * Makes the features, as `nextBatch` gives them, and adds them to the cache a slice at a time, as
   * `SchedulerSystem` has time for them, so Rapid keeps drawing while a big file loads. (Without a
   * scheduler, as the batches come.) A few batches are asked for ahead, while others are made.
   * @param nextBatch - Gives the next batch of features, or `null` when there are no more
   * @param total - How many features there are, if it's known (or 0)
   * @param generation - The load that this is for: if another one starts, this one stops (see `cancelLoad`)
   * @param options - Optional: a progress callback, and whether to pick the ID field from the data first
   * @param getFraction - Optional, says how much of the load is done (0 to 1), if `total` isn't known
   * @return Promise resolved when all the features have been made, or rejected if errors
   *   (with an `AbortError` if the load was stopped)
   */
  protected async _makeFeaturesAsync(
    nextBatch: () => Promise<GeoJSON.Feature[] | null>,
    total: number,
    generation: number,
    options: DatasetLoadOptions,
    getFraction?: () => number | undefined
  ): Promise<void> {
    const context = this.context;
    const formulas = context.systems.formulas!;
    const scheduler = context.systems.scheduler;   // optional
    const spatial = context.systems.spatial!;

    // this._dataUsed = `${extension} data file`;
    const datasetExtent = new Extent();   // (it's the dataset's once all the features are made)

    // Each feature gets a stable id, so that what the user accepted or ignored still matches it
    // after the data is loaded again (see `featureKey`). It's worked out before the feature is
    // cleaned, and a part keeps its number when another is left out, so changing how the data is
    // cleaned doesn't change the ids.
    // (The features are made in order: which of two features with the same key gets it as it is
    // depends on which comes first.)
    const clean = this.clean;
    const leaveOut = cleanConditions(clean.leaveOut, formulas.environment('clean'));
    const cutPart = (part: GeoJSON.Feature): CleanPiece[] => clean.cutByStretch ? cleanCutByStretch(part) : [{ feature: part, range: [0, 1] }];
    const onProgress = options.onProgress;
    const usedKeys = new Set<string>();
    let idField: string | undefined;
    this._excluded = [];

    // A property value that repeats (`"Residential"` on most of a county's buildings) is kept as one
    // string, not one for each feature: parsing gives each its own. Of 2.3 million values in 81,713
    // buildings, 127,000 were different, and the properties went from 305 to 216 bytes (Dec 2026).
    const sharedValues = new Map<string, string>();
    const shareValues = (properties: GeoJSON.GeoJsonProperties): void => {
      if (!properties) return;
      for (const k in properties) {
        const v = properties[k];
        if (typeof v !== 'string' || v.length > SHARED_VALUE_LENGTH_MAX) continue;
        const shared = sharedValues.get(v);
        if (shared !== undefined) {
          properties[k] = shared;
        } else if (sharedValues.size < SHARED_VALUES_MAX) {
          sharedValues.set(v, v);
        }
      }
    };
    let made = 0;      // features made so far, in all the batches
    let featureCount = 0;   // ..and what they became on the map: without the excluded, and each part by itself
    let isFirst = true;

    const progress = (): void => {
      const fraction = total ? made / total : getFraction?.();
      onProgress?.({ stage: 'load', done: made, total: total, fraction: fraction });
    };

    // The batches wait in a queue, a few ahead, so that a slice can go on from one batch into the
    // next: one batch a slice, a stream of 500-feature batches took 16.7 s instead of 3 s. Batches
    // are asked for one at a time, in order, as the queue empties.
    const queue: GeoJSON.Feature[][] = [];
    let head = 0;              // the next feature in `queue[0]`
    let isFetching = false;
    let isEnded = false;       // `nextBatch` has given `null`
    let failure: unknown = null;
    let wake: (() => void) | null = null;

    const fetchMore = (): void => {
      if (isFetching || isEnded || failure || queue.length >= QUEUE_AHEAD) return;
      isFetching = true;
      nextBatch().then(
        features => {
          isFetching = false;
          if (!features) {
            isEnded = true;
          } else if (features.length) {
            queue.push(features);
          }
          wake?.();
          fetchMore();
        },
        err => {
          isFetching = false;
          failure = err;
          wake?.();
        }
      );
    };
    const waitForMore = (): Promise<void> => new Promise<void>(resolve => {
      wake = () => {
        wake = null;
        resolve();
      };
    });

    // Makes the queued features, until the deadline, and adds them to the cache.
    const makeUntil = (deadline: number): void => {
      const newFeatures: GeoJSONData[] = [];
      let count = 0;
      while (queue.length) {
        const batch = queue[0];
        const feature = batch[head++];
        if (head >= batch.length) {
          queue.shift();
          head = 0;
          fetchMore();
        }
        count++;
        shareValues(feature.properties);
        const key = featureKey(feature, idField, usedKeys);

        // We may have a MultiPolygon/MultiLineString/MultiPoint..
        // For our purposes, we really want to work with them as single part features..
        // (A feature that Clean leaves out got its key first, so the others keep theirs. Its parts are
        // made as the others are, but kept apart, without their shapes, for the Clean step to try
        // rules on: see `excludedFeatures`.)
        const isExcluded = cleanLeavesOut(leaveOut, feature.properties);
        const parts = geojsonSingleFeatures(feature);
        // A line may be cut where values for stretches of it change (`cutByStretch`): each piece is named by its stretch.
        const pieces = parts.flatMap((part, partIndex) => cutPart(part)
          .map(piece => ({ ...piece, id: cleanPieceID(parts.length > 1 ? `${key}:${partIndex}` : key, piece.range) })));
        for (const piece of pieces) {
          const part = geoCleanFeature(piece.feature, clean);
          if (!part) continue;   // too small

          const extent = geojsonExtent(part);   // sanity check
          if (!isFinite(extent.min[0])) continue;  // invalid - no coordinates?

          if (isExcluded) {
            this._excluded.push(new GeoJSONData(this.context, {
              id:         piece.id,
              spatialID:  this.spatialID,
              serviceID:  this.serviceID,
              datasetID:  this.id,
              geojson:    { type: 'Feature', properties: part.properties, geometry: null }
            }, true));   // (adopts it: nothing else holds the parsed data)
            continue;
          }

          const props: GeoJSONProps = {
            id:         piece.id,
            spatialID:  this.spatialID,
            serviceID:  this.serviceID,
            datasetID:  this.id,
            geojson:    part,
            compact:    true    // (the coordinates are kept only in its geometry: see `GeoJSONProps.compact`)
          };

          const d = new GeoJSONData(this.context, props, true);   // (adopts the part: nothing else holds the parsed data)
          newFeatures.push(d);
          featureCount++;
          datasetExtent.extendSelf(extent);
        }

        if (count % LOAD_CHECK_EVERY === 0 && performance.now() >= deadline) break;
      }

      if (newFeatures.length) {
        spatial.addData(this.spatialID, newFeatures);
      }
      made += count;
      progress();
    };

    // Each slice makes what fits in what's left of the tick. (A stopped load makes nothing more:
    // `_checkCurrent` says so, below.)
    const slice = (): void => {
      if (generation !== this._loadGeneration || !scheduler) return;
      const ms = Math.min(LOAD_SLICE_MAX_MS, Math.max(LOAD_SLICE_MIN_MS, scheduler.timeRemaining()));
      makeUntil(performance.now() + ms);
    };

    fetchMore();
    for (;;) {
      if (failure) throw failure;
      this._checkCurrent(generation);

      if (!queue.length) {
        if (isEnded) break;
        await waitForMore();
        continue;
      }

      // A dataset that's being added gets its ID field from its data, before any ids are made.
      // (The first batch has enough features to tell.)
      if (isFirst) {
        if (options.detectIDField) {
          this._idField = detectIDField(queue[0]);
        }
        idField = this.idField;
        isFirst = false;
        progress();
      }

      // The scheduler makes them a slice at a time; without it, make what's queued now.
      if (scheduler) {
        await scheduler.schedule(slice);
      } else {
        makeUntil(Infinity);
      }
    }

    this.extent = datasetExtent;
    this.featureCount = featureCount;
  }


  /**
   * Return the extension at the end of a filename or url.
   * This only returns the extension if it one of the recognized file types:
   *   '.gpx', '.kml', '.json', '.geojson'
   * NOTE: CODE COPIED FROM `PixiLayerCustomData` !!!
   * @param name - A filename or url
   * @return The extension including the dot '.'
   */
  protected _getExtension(name: string): string | null {
    if (!name) return null;
    const regex = /\.(gpx|kml|(geo)?json)$/i;
    const match = name.match(regex);
    return match?.[0] ?? null;
  }


}


/**
 * Picks the property that identifies a dataset's features, when the dataset is added.
 * It's the first of the usual names (`ID_FIELD_NAMES`, matched without case) that every one of the
 * first features has, each with a value of its own. Only those names are considered: another field
 * that happens to differ on every feature (a name, an address) may change when the data is updated.
 * A value that turns out to repeat further on still gets a key of its own (see `featureKey`).
 * @param features - The dataset's features
 * @return The property name, as the data spells it, or `undefined` if there isn't one
 */
export function detectIDField(features: GeoJSON.Feature[]): string | undefined {
  const sample = features.slice(0, ID_SAMPLE_SIZE);

  // The usual names that the sample has, as it spells them (`objectid` → `OBJECTID`)
  const spelled = new Map<string, string>();
  for (const feature of sample) {
    for (const k of Object.keys(feature.properties ?? {})) {
      const lower = k.toLowerCase();
      if (ID_FIELD_NAMES.includes(lower) && !spelled.has(lower)) {
        spelled.set(lower, k);
      }
    }
  }

  for (const name of ID_FIELD_NAMES) {
    const k = spelled.get(name);
    if (!k) continue;

    const values = new Set<string>();
    const isUnique = sample.every(feature => {
      const v = feature.properties?.[k];
      if (v === undefined || v === null || v === '') return false;
      const value = String(v);
      if (values.has(value)) return false;
      values.add(value);
      return true;
    });
    if (isUnique) return k;
  }
  return undefined;
}
