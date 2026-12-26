import { AbstractSystem } from './AbstractSystem.ts';
import { cleanSettings } from '../geo/clean.ts';
import { conflationSettings, parsePieceID } from './ConflationSystem.ts';
import { gpx } from '@tmcw/togeojson';
import { Expression, NO_LISTS } from '../lib/Expression.ts';
import { Extent } from '../geo/Extent.ts';
import { osmEntityID, splitDataID } from '../data/dataID.ts';
import { RapidDataset, RapidDataDictionary, RapidLookupTable, TreeStore } from '../lib/index.ts';
import { utilExtractValues, utilWildcardDelete } from '../util/string.ts';
import { utilIterable } from '../util/iterable.ts';

import type { CleanSettings } from '../geo/clean.ts';
import type { ConflationSettings } from './ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { EditProps } from '../lib/Edit.ts';
import type { ExpressionEnvironment, ExpressionTables } from '../lib/Expression.ts';
import type { OneOrMore } from '../util/iterable.ts';
import type { RapidDataTransform } from '../lib/RapidDataDictionary.ts';
import type { RapidLookupTableProps } from '../lib/RapidLookupTable.ts';
import type { RapidDatasetProps } from '../lib/RapidDataset.ts';
import type { Vec2 } from '../geo/types.ts';


/**
 * Input format for dataset asset data (see `RapidSystem.merge`).
 */
export interface DatasetInput {
  /** An asset identifier, e.g. 'rapid_datasets' (required) */
  assetID: AssetID;
  /** A string version specifier, e.g. '2026-01-01' */
  assetVersion?: string;
  /** Array of scoped dataset input data, each must contain a scope identifier */
  scopes?: DatasetInputScope[];
}

/**
 * Input format for a single scope of dataset data.
 * Datasets aren't specific to a scope yet; the scopes are applied in order.
 */
export interface DatasetInputScope {
  /** Scope identifier that this input data applies to */
  scope: ScopeID;
  /** Object mapping DatasetID to dataset properties (or null to delete) */
  datasets?: Record<DatasetID, DatasetInputProps | null>;
  /**
   * Object mapping TableID to a lookup table (or null to delete): Rapid's own tables, like Overture's
   * categories (see `RapidLookupTable`). A user's table of the same ID takes its place.
   */
  tables?: Record<TableID, Omit<RapidLookupTableProps, 'id'> | null>;
}

/**
 * A dataset as defined in an asset file: the `RapidDataset` properties in plain JSON types,
 * plus an optional data dictionary. The datasetID is the key it's stored under.
 */
export interface DatasetInputProps extends Omit<Partial<RapidDatasetProps>, 'id' | 'assetID' | 'custom' | 'extent'> {
  /** Bounding extent of the dataset, as `[[minLon, minLat], [maxLon, maxLat]]` */
  extent?: [Vec2, Vec2];
  /**
   * Data dictionary: how the source attributes become OSM tags. (A definition from before rows were
   * expressions has rows with a `function`, which `RapidDataDictionary.fromJSON` reads too.)
   */
  dictionary?: { transforms?: Partial<RapidDataTransform>[], idField?: string };
}


/**
 * All persisted settings used by `RapidSystem`,
 * stored by `SettingsSystem` under `rapid.*`.
 */
export interface RapidSettings {
  /** DatasetIDs that should appear on the Rapid menu */
  addedDatasetIDs?: DatasetID[];
  /** DatasetIDs that the user has enabled for display, a subset of addedDatasetIDs */
  enabledDatasetIDs?: DatasetID[];
};

/**
 * The user's changes to a dataset from a service or an asset file: the few things they can change.
 */
export interface DatasetChanges {
  /** Display color */
  color?: string;
  /** Whether the dataset is matched against OpenStreetMap */
  conflated?: boolean;
  /** The conflation settings (show matched, and the rules) */
  conflation?: ConflationSettings;
  /** How the features are cleaned as they're loaded */
  clean?: CleanSettings;
}

/**
 * What the user saved about one dataset, in the `DatabaseSystem` `datasets` store.
 * - `dataset`: the whole definition of a custom dataset the user added, from `RapidDataset.toJSON()`.
 * - `changes`: the user's changes to a dataset from a service or an asset file.
 * A record usually has one or the other. It can have both if the user's own dataset has the same
 * datasetID as one from an asset file.
 */
export interface DatasetRecord {
  /** The datasetID (the store's key) */
  id: DatasetID;
  /** When the record was last written (ms since epoch) */
  updatedAt: number;
  /** The definition of a custom dataset the user added: plain JSON types */
  dataset?: Record<string, unknown>;
  /** The user's changes to a dataset from a service or an asset file */
  changes?: DatasetChanges;
}

/** A lookup table the user defined, in the `DatabaseSystem` `tables` store (see `RapidLookupTable`) */
export interface TableRecord extends RapidLookupTableProps {
  /** When the record was last written (ms since epoch) */
  updatedAt: number;
}

/** Props of the edit made when the user accepts a Rapid feature (or pieces of one). */
export interface RapidAcceptEditProps extends EditProps {
  type: 'rapid_accept_feature';
  /** IDs of the features or pieces accepted */
  acceptIDs: DataID[];
}

/** Props of the edit made when the user ignores a Rapid feature. It changes nothing in the graph. */
export interface RapidIgnoreEditProps extends EditProps {
  type: 'rapid_ignore_feature';
  /** ID of the feature or piece ignored */
  ignoreID: DataID;
}


const RAPID_COLORS: readonly string[] = [
  '#ff0000', // Pure Red
  '#ff8c00', // Dark Orange
  '#ffd600', // Gold
  '#adff2f', // Green Yellow
  '#00dd00', // Pure Green
  '#00ffff', // Pure Cyan
  '#00bbff', // Sky Blue
  '#bb88ff', // Amethyst
  '#da26d3', // Rapid Magenta
  '#ff88aa'  // Hot Pink
];


/**
 * `RapidSystem` maintains the catalog of available Rapid datasets,
 * and keeps track of which features have been accepted or ignored.
 * Rapid allows users to work with third party datasets external to OpenStreetMap.
 *
 * The catalog is built in layers: the datasets provided by services, then the datasets
 * defined in asset files (see `merge` and the `datasets=` url parameter), then the
 * custom datasets that the user added themselves.
 *
 * Properties available:
 * - `catalog`     - `Map<DatasetID, RapidDataset>` data structure of all known datasets
 * - `categories`  - `Set<string>` of all known dataset categories (free-text keywords)
 * - `acceptIDs`   - `Set<DataID>` of Data IDs for features accepted by the user
 * - `ignoreIDs`   - `Set<DataID>` of Data IDs for features ignored by the user
 * - `addedDatasetIDs`   - `Set<DatasetID>` of Dataset IDs added to the Rapid menu
 * - `enabledDatasetIDs` - `Set<DatasetID>` of Dataset IDs that are checked as 'visible'
 * - `datasets`    - computed subset of `catalog` - only the datasets that are added to the Rapid menu
 * - `tables`      - `Map<TableID, RapidLookupTable>` of the lookup tables that data mappings use
 *
 * Events available:
 * - `datasetchange` - Fires when datasets are added/removed from the list
 * - `tablechange`   - Fires when a lookup table is saved or deleted, with its ID
 * - `taskchanged`
 *
 * See `design/rapid-system.md` for the full design.
 */
export class RapidSystem extends AbstractSystem {

  /** Catalog of all the datasets we know about */
  public readonly catalog = new Map<DatasetID, RapidDataset>();
  /** All the dataset 'categories' we know about, free-text keywords attached to datasets */
  public readonly categories = new Set<string>();
  /**
   * The lookup tables that data mappings use, by their ID: Rapid's own, from asset files, and the
   * user's, kept in `DatabaseSystem`. A user's table takes the place of Rapid's of the same ID.
   */
  public readonly tables: Map<TableID, RapidLookupTable>;
  /** Rapid's own lookup tables, from the asset files (see `DatasetInputScope.tables`) */
  protected _assetTables: Map<TableID, RapidLookupTable>;
  /** The user's lookup tables, as read from or written to `DatabaseSystem` */
  protected _userTables: Map<TableID, RapidLookupTable>;
  /** Each table's rows, by its ID, as formulas read them (see `tableRows`), until the tables change */
  protected _tableRows: ExpressionTables | null;
  /** The environment of formulas that need nothing of their own, and the schema's lists it has (see `environment`) */
  protected _environment: { lists: Record<string, string[]>, environment: ExpressionEnvironment } | null;
  /** IDs of features accepted by the user */
  public readonly acceptIDs = new Set<DataID>();
  /** IDs of features ignored by the user */
  public readonly ignoreIDs = new Set<DataID>();

  /** DatasetIDs that should appear on the Rapid menu */
  public addedDatasetIDs = new Set<DatasetID>();
  /** DatasetIDs that the user has enabled for display, a subset of addedDatasetIDs */
  public enabledDatasetIDs = new Set<DatasetID>();

  /** Bounding extent of the current MapRoulette / task boundary, if any */
  protected _taskExtent: Extent | null = null;
  /** Whether the task boundary is a simple rectangle (null = not yet determined) */
  protected _isTaskBoundsRect: boolean | null = null;
  /** Whether the poweruser setting was active at the last dataset change check */
  protected _hadPoweruser = false;

  /** The assetIDs that Rapid loads datasets from by default */
  protected _defaultAssetIDs: Set<AssetID>;
  /** The assetIDs merged so far, with their versions */
  protected _loadedAssetIDs: Map<AssetID, string>;
  /** The assetIDs requested instead of the defaults, or `null` to use the defaults */
  protected _requestedAssetIDs: Set<AssetID> | null;
  /** The dataset inputs merged so far, in order (applied again whenever the catalog is rebuilt) */
  protected _inputs: DatasetInput[];
  /** The datasets provided by services, gathered at startup */
  protected _serviceDatasets: RapidDataset[];
  /** The `datasets` url parameter that the current dataset assets were loaded for */
  protected _datasetsParam: string | undefined;
  /** Whether `_hashChanged` is applying the url's datasets, so the change isn't the user's: it isn't saved, and the url keeps its param */
  protected _isApplyingUrl: boolean;
  /** The datasets on the menu last seen, to find what the user changed */
  protected _shownAddedIDs: Set<DatasetID>;
  /** The datasets checked last seen, to find what the user changed */
  protected _shownEnabledIDs: Set<DatasetID>;
  /** What the user saved about each dataset, as last read from or written to `DatabaseSystem` */
  protected _datasetRecords: Map<DatasetID, DatasetRecord>;
  /** The ranges of each line that the user accepted or ignored, as fractions of its length (see `actedRanges`) */
  protected _actedRanges: Map<DataID, Array<[number, number]>>;
  /**
   * Bare IDs in accept and ignore records, from backups made before data IDs (Rapid 2.x). Those named a
   * MapWithAI feature by its entity ID (`w-123`), without the dataset (see `isAcceptedOrIgnored`).
   */
  protected _legacyIDs: Set<EntityID>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'rapid';
    this._actedRanges = new Map<DataID, Array<[number, number]>>();
    this._legacyIDs = new Set<EntityID>();
    this.tables = new Map<TableID, RapidLookupTable>();
    this._assetTables = new Map<TableID, RapidLookupTable>();
    this._userTables = new Map<TableID, RapidLookupTable>();
    this._tableRows = null;
    this._environment = null;

    this._defaultAssetIDs = new Set<AssetID>(['rapid_datasets']);
    this._loadedAssetIDs = new Map<AssetID, string>();
    this._requestedAssetIDs = null;
    this._inputs = [];
    this._serviceDatasets = [];
    this._datasetsParam = undefined;
    this._isApplyingUrl = false;
    this._shownAddedIDs = new Set<DatasetID>();
    this._shownEnabledIDs = new Set<DatasetID>();
    this._datasetRecords = new Map<DatasetID, DatasetRecord>();

    // The addition of "custom" datasets means that RapidSystem needs more dependencies
    // See `RapidDataset.ts` for details.
    // 'assets' - for thumbnailUrl,
    // 'database' - to fetch the data from a sourceFileID,
    // 'network' - to fetch the data from a sourceUrl,
    // 'spatial' - for the custom data,
    // 'l10n' - to localize RapidDataset

    this.requiredDependencies = new Set<SystemID>(['network', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['assets', 'database', 'editor', 'gfx', 'l10n', 'settings', 'urlhash']);

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._stablechange = this._stablechange.bind(this);
    this._datasetsChanged = this._datasetsChanged.bind(this);
    this.isAcceptedOrIgnored = this.isAcceptedOrIgnored.bind(this);
    this.isTaskRectangular = this.isTaskRectangular.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const assets = context.systems.assets;
    const database = context.systems.database;
    const editor = context.systems.editor;
    const l10n = context.systems.l10n;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // The datasets are kept in this browser: custom ones live in the `DatabaseSystem`, so their IDs
    // mean nothing elsewhere. (They used to be settings, `rapid.custom.*` and `rapid.dataset.*`.)
    settings?.registerLocal(['rapid.addedDatasetIDs', 'rapid.enabledDatasetIDs']);
    settings?.unregister(['rapid.custom', 'rapid.dataset']);

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          assets?.initAsync(),
          database?.initAsync(),
          editor?.initAsync(),
          l10n?.initAsync(),   // (the asset files' datasets are made below, with their labels)
          settings?.initAsync(),
          urlhash?.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        urlhash?.on('hashchange', this._hashChanged);
        editor?.on('stablechange', this._stablechange);

        // Tell AssetSystem about the default dataset file, if it's available.
        assets?.registerAsset('rapid_datasets', { preferred: 'data/rapid_datasets.min.json5' });

        // Honor the `datasets` param now, so that its datasets are in the catalog by the time
        // the lists of added and enabled datasets are set up at startup.
        const param = urlhash?.getParam('datasets');
        if (param !== undefined) {
          this.requestedAssetIDs = utilExtractValues(param).filter(Boolean);
        }
        this._datasetsParam = param;

        return Promise.all([
          this.loadDatasetAssetsAsync(),
          this._readDatasetRecordsAsync(),
          this._readTablesAsync()
        ]);
      })
      .then(() => {});
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    // We wait until startAsync to create the dataset catalog because the services need to be initialized.
    const context = this.context;
    const urlhash = context.systems.urlhash;

    const esri = context.services.esri;
    const mapwithai = context.services.mapwithai;
    const overture = context.services.overture;

    // This code is written in a way that we can work with whatever
    // data-providing services are installed.
    const services: any[] = [];
    if (esri)      services.push(esri);
    if (mapwithai) services.push(mapwithai);
    if (overture)  services.push(overture);

    const prerequisites = Promise.all(services.map(service => service.startAsync()));

    return this._startPromise = prerequisites
      .then(() => {
        // Gather all available datasets from the services,
        // then build the catalog with the dataset assets on top.
        this._serviceDatasets = [];
        for (const service of services) {
          const datasets = service.getAvailableDatasets();
          for (const dataset of datasets) {
            this._serviceDatasets.push(dataset);
          }
        }
        this._rebuildCatalog();

        // (The url isn't running yet, so read the link's `dataset_ids` from where it started)
        this._setupDatasetLists(urlhash?.initialHashParams.get('dataset_ids'));
        this._loadDatasetSettings();
        this._datasetsChanged();

        this._started = true;
      });
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    this.acceptIDs.clear();
    this.ignoreIDs.clear();
    this._actedRanges.clear();
    this._legacyIDs.clear();
    return Promise.resolve();
  }


  /**
   * Add datasets to the Rapid menu.  (Does not set their checked 'enabled' state)
   * @param datasetIDs - datasetIDs to add
   */
  public addDatasets(datasetIDs: OneOrMore<DatasetID>): void {
    for (const datasetID of utilIterable(datasetIDs)) {
      this.addedDatasetIDs.add(datasetID);
    }
    this._datasetsChanged();
  }


  /**
   * Checks the dataset as enabled. (Also ensures that the dataset is 'added' to the Rapid menu).
   * @param datasetIDs - datasetIDs to enable
   */
  public enableDatasets(datasetIDs: OneOrMore<DatasetID>): void {
    for (const datasetID of utilIterable(datasetIDs)) {
      this.addedDatasetIDs.add(datasetID);
      this.enabledDatasetIDs.add(datasetID);
    }
    this._datasetsChanged();
  }


  /**
   * Remove datasets from the Rapid menu. (Also unchecks their 'enabled' state)
   * @param datasetIDs - datasetIDs to remove
   */
  public removeDatasets(datasetIDs: OneOrMore<DatasetID>): void {
    for (const datasetID of utilIterable(datasetIDs)) {
      this.addedDatasetIDs.delete(datasetID);
      this.enabledDatasetIDs.delete(datasetID);
    }
    this._datasetsChanged();
  }


  /**
   * Unchecks the dataset as disabled. (Does not affect whether the dataset is 'added' to the Rapid menu)
   * @param datasetIDs - datasetIDs to disable
   */
  public disableDatasets(datasetIDs: OneOrMore<DatasetID>): void {
    for (const datasetID of utilIterable(datasetIDs)) {
      this.enabledDatasetIDs.delete(datasetID);
    }
    this._datasetsChanged();
  }


  /**
   * Toggles the given datasets enabled state, does not affect any other datasets.
   * @param datasetIDs - datasetIDs to toggle
   */
  public toggleDatasets(datasetIDs: OneOrMore<DatasetID>): void {
    for (const datasetID of utilIterable(datasetIDs)) {
      this.addedDatasetIDs.add(datasetID);  // it needs to be added to the menu
      if (this.enabledDatasetIDs.has(datasetID)) {
        this.enabledDatasetIDs.delete(datasetID);
      } else {
        this.enabledDatasetIDs.add(datasetID);
      }
    }
    this._datasetsChanged();
  }


  /**
   * The datasets currently added to the Rapid menu.
   * @return The currently added datasets
   */
  public get datasets(): Map<DatasetID, RapidDataset> {
    const results = new Map<DatasetID, RapidDataset>();
    for (const datasetID of this.addedDatasetIDs) {
      const dataset = this.catalog.get(datasetID);
      if (dataset) {
        results.set(datasetID, dataset);
      }
    }
    return results;
  }

  /**
   * The palette of colors available for distinguishing datasets.
   * @return Array of available colors for datasets
   */
  public get colors(): readonly string[] {
    return RAPID_COLORS;
  }

  /**
   * Returns the default assetIDs. These are the dataset assets that Rapid will load by default.
   * @return  Default assetIDs
   * @readonly
   */
  public get defaultAssetIDs(): Set<AssetID> {
    return this._defaultAssetIDs;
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
   * Allows user to request different dataset asset files than what Rapid uses by default.
   *
   * If set before init time, these assets will be loaded at init time when init calls `loadDatasetAssetsAsync`.
   * You can also change this after init time, but then you'll need to call `loadDatasetAssetsAsync` again.
   *
   * The 'default' keyword is special - if found in the list, it will expand to all the default IDs.
   *
   * You can also pass `null` - in this case the `requestedAssetIDs` list is not used,
   *   and subsequent calls to `loadDatasetAssetsAsync` will use the `defaultAssetIDs` Set.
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
  /** Returns the currently requested dataset asset IDs, or null if using defaults.
   * @return  The requested asset IDs, or `null` when using defaults
   */
  public get requestedAssetIDs(): Set<AssetID> | null {
    return this._requestedAssetIDs;
  }


  /**
   * Loads the dataset definitions from the requested asset files (see `requestedAssetIDs`).
   * This replaces everything merged before, including data passed to `merge()` directly.
   * An assetID that can't be loaded is skipped with a warning. (For example, an old link
   * might still use `datasets=` for the datasetIDs, which are now `dataset_ids=`.)
   * @return Promise resolved when the datasets have been loaded
   */
  public loadDatasetAssetsAsync(): Promise<void> {
    const context = this.context;
    const assets = context.systems.assets;

    // Clear out whatever was merged before.
    this._loadedAssetIDs.clear();
    this._inputs = [];

    const updateCatalog = (): void => {
      this._rebuildCatalog();
      if (this._started) {
        this._loadDatasetSettings();
        this._datasetsChanged();
      }
    };

    // Without AssetSystem, there are no dataset files to load.
    if (!assets) {
      updateCatalog();
      return Promise.resolve();
    }

    const which = this._requestedAssetIDs ?? this._defaultAssetIDs;
    const assetIDs = [...which];

    return Promise.allSettled(
      assetIDs.map(assetID => assets.loadAssetAsync(assetID))
    )
    .then(results => {
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') {
          try {
            this._mergeInput(result.value as DatasetInput);
          } catch (err) {
            console.error(err);   // eslint-disable-line no-console
          }
        } else if (result.reason?.name !== 'AbortError') {   // a cancelled request isn't worth logging
          console.warn(`RapidSystem: skipping dataset asset '${assetIDs[i]}':`, result.reason);  // eslint-disable-line no-console
        }
      });
      updateCatalog();
    });
  }


  /**
   * Accepts dataset definitions contained in scope blocks:
   * ```
   * {
   *   assetID: 'my_datasets',
   *   scopes: [{
   *     scope: '*',
   *     datasets: { ... }
   *   }]
   * }
   * ```
   *
   * When merging:
   *  - Items are processed in the order they appear.
   *  - New items will replace existing items that have the same `id`, including datasets from services.
   *     `"my_sidewalks": { label: 'My Sidewalks', sourceUrl: … }`   <-- `my_sidewalks` dataset added
   *  - If no new data supplied (null), this is treated as a delete.
   *     `"fbRoads": null`                     <-- `fbRoads` dataset deleted
   *  - Wildcard characters '*' and '?' are allowed when deleting.
   *     `"overture-*": null`                  <-- all `overture-*` datasets deleted
   *
   * A dataset without a `serviceID` loads its data from its `sourceUrl`, once it's added to the Rapid menu.
   *
   * @param input - dataset data to merge
   * @throws Will throw if given data does not contain an `assetID`, or if the `assetID` has already been merged
   */
  public merge(input: DatasetInput): void {
    this._mergeInput(input);
    this._rebuildCatalog();
    if (this._started) {
      this._loadDatasetSettings();
      this._datasetsChanged();
    }
  }


  /**
   * Records a dataset input, to be applied when the catalog is rebuilt.
   * @param input - dataset data to merge
   * @throws Will throw if given data does not contain an `assetID`, or if the `assetID` has already been merged
   */
  protected _mergeInput(input: DatasetInput): void {
    const assetID = input.assetID;
    if (!assetID) {
      throw new Error('Datasets missing assetID property');
    }
    if (this._loadedAssetIDs.has(assetID)) {
      throw new Error(`Datasets "${assetID}" already merged`);
    }

    this._loadedAssetIDs.set(assetID, input.assetVersion ?? 'unknown');
    this._inputs.push(input);
  }


  /**
   * Rebuilds the catalog in layers: the datasets from services, then the merged dataset inputs
   * in order, then the user's own custom datasets (unless an asset already uses the datasetID).
   * A dataset that's still defined the same way keeps its instance, and any data it has loaded.
   *
   * The user's custom datasets are carried over from the previous catalog, not read here.
   * `_loadDatasetSettings()` creates them from the stored settings, so callers run it after this
   * (the first rebuild, at startup, has none to carry over yet).
   */
  protected _rebuildCatalog(): void {
    const previous = new Map(this.catalog);
    this.catalog.clear();

    for (const ds of this._serviceDatasets) {
      this.catalog.set(ds.id, ds);
    }

    for (const input of this._inputs) {
      const assetID = input.assetID;
      for (const inputScope of input.scopes ?? []) {
        for (const [datasetID, props] of Object.entries(inputScope.datasets ?? {})) {
          if (props) {   // add or replace
            const existing = previous.get(datasetID);
            const ds = (existing?.assetID === assetID) ? existing : this._datasetFromInput(datasetID, props, assetID);
            this.catalog.set(datasetID, ds);
          } else {   // remove
            utilWildcardDelete(this.catalog, datasetID);
          }
        }
      }
    }

    for (const ds of previous.values()) {
      if (ds.custom && !this.catalog.has(ds.id)) {
        this.catalog.set(ds.id, ds);
      }
    }

    // Rapid's own lookup tables, in the same layers
    this._assetTables.clear();
    for (const input of this._inputs) {
      for (const inputScope of input.scopes ?? []) {
        for (const [tableID, props] of Object.entries(inputScope.tables ?? {})) {
          if (props) {   // add or replace
            const table = RapidLookupTable.fromJSON({ ...props, id: tableID });
            if (table) this._assetTables.set(tableID, table);
          } else {   // remove
            utilWildcardDelete(this._assetTables, tableID);
          }
        }
      }
    }
    this._gatherTables();

    this.categories.clear();
    for (const ds of this.catalog.values()) {
      for (const category of ds.categories) {
        this.categories.add(category);
      }
    }
  }


  /**
   * Creates a `RapidDataset` from its definition in an asset file.
   * @param datasetID - The datasetID it's defined under
   * @param props - The dataset definition
   * @param assetID - The asset file it came from
   * @return A new `RapidDataset`
   */
  protected _datasetFromInput(datasetID: DatasetID, props: DatasetInputProps, assetID: AssetID): RapidDataset {
    const { extent, ...rest } = props;

    // Not `custom`: the user didn't add it, so they can't edit or delete it.
    // (Without a `serviceID`, Rapid still loads the data itself, like a custom dataset.)
    const ds = RapidDataset.fromJSON(this.context, { ...rest, id: datasetID, assetID, custom: false });
    if (Array.isArray(extent)) {
      ds.extent = new Extent(extent[0], extent[1]);
    }
    return ds;
  }


  /**
   * The geographic extent of the current task (e.g. from a loaded GPX task boundary).
   * @return The current task extent, or `null`
   */
  public get taskExtent(): Extent | null {
    return this._taskExtent;
  }

  /**
   * Returns `true` if the given dataID is an accepted or ignored feature: the feature itself, or every
   * piece of a line (e.g. the two runs of a line that's mapped in the middle).
   * These features are hidden from the renderer.
   * Records from older backups name a MapWithAI feature without its dataset, so those match the
   * feature's local ID in any MapWithAI dataset.
   * @param dataID - The feature's data ID
   * @return `true` if the given dataID is an accepted or ignored feature
   */
  public isAcceptedOrIgnored(dataID: DataID): boolean {
    if (this.acceptIDs.has(dataID) || this.ignoreIDs.has(dataID)) return true;
    if (this._legacyIDs.size) {
      const [spatialID, localID] = splitDataID(dataID);
      if (this._legacyIDs.has(localID) && this.catalog.get(spatialID)?.serviceID === 'mapwithai') return true;
    }
    if (!this._actedRanges.has(dataID)) return false;

    const ranges = this.actedRanges(dataID);
    return ranges.length === 1 && ranges[0][0] <= 0 && ranges[0][1] >= 1;
  }

  /**
   * Whether the current task boundary forms a rectangle.
   * @return `true` if the task bounds form a rectangle
   */
  public isTaskRectangular(): boolean {
    return (!!this._taskExtent && !!this._isTaskBoundsRect);
  }

  /**
   * Returns `true` if the user had poweruser mode at any point in their editing.
   * The state for this is stored in the urlhash in the `poweruser=true` hash param.
   * We rely on `_hashChanged()` to catch this, either at startup or anytime Rapid runs.
   * @return  `true` if poweruser mode was activated at least once during this session
   */
  public hadPoweruser(): boolean {
    return this._hadPoweruser;
  }

  /**
   * Returns `true` if the user has poweruser mode on right now.
   * The state for this is stored in the urlhash in the `poweruser=true` hash param.
   * @return  `true` if poweruser mode is activated right now.
   */
  public isPoweruser(): boolean {
    const urlhash = this.context.systems.urlhash;
    return urlhash?.getParam('poweruser') === 'true';
  }

  /**
   * Returns `true` if a poweruser feature applies right now: the user has turned it on, and
   * poweruser mode is on. The user's choice for each feature is kept in the `poweruser.*` settings.
   * Those sync to the user's other browsers, where poweruser mode may be off, so a setting alone
   * doesn't say whether its feature applies: code that has a poweruser feature asks here, and
   * doesn't read the setting.
   * @param  featureFlag - The feature, e.g. `tagnosticRoadCombine` (see `UiRapidPowerUserFeatures`)
   * @return `true` if the feature is turned on and poweruser mode is on
   */
  public isPoweruserFeatureEnabled(featureFlag: string): boolean {
    const context = this.context;
    const settings = context.systems.settings;

    return this.isPoweruser() && settings?.get(`poweruser.${featureFlag}`) === 'true';
  }


  /**
   * Computes and stores the task extent from a parsed GPX document.
   * @param gpxDomData - GPX DOM document
   */
  public setTaskExtentByGpxData(gpxDomData: Document): void {
    const gj = gpx(gpxDomData);
    const lineStringCount = gj.features.reduce((accumulator, currentValue) =>  {
      return accumulator + (currentValue.geometry?.type === 'LineString' ? 1 : 0);
    }, 0);

    if (gj.type === 'FeatureCollection') {
      let minlat: number | undefined;
      let minlon: number | undefined;
      let maxlat: number | undefined;
      let maxlon: number | undefined;

      gj.features.forEach(f => {
        if (f.geometry?.type === 'Point') {
          const lon = f.geometry.coordinates[0];
          const lat = f.geometry.coordinates[1];
          if (minlat === undefined || lat < minlat) minlat = lat;
          if (minlon === undefined || lon < minlon) minlon = lon;
          if (maxlat === undefined || lat > maxlat) maxlat = lat;
          if (maxlon === undefined || lon > maxlon) maxlon = lon;

        } else if (f.geometry?.type === 'LineString' && lineStringCount === 1) {
          const lats = f.geometry.coordinates.map(c => c[0]);
          const lngs = f.geometry.coordinates.map(c => c[1]);
          const uniqueLats = lats.filter(distinct);
          const uniqueLngs = lngs.filter(distinct);
          let eachLatHas2Lngs = true;

          uniqueLats.forEach(lat => {
            const lngsForThisLat = (f.geometry as GeoJSON.LineString).coordinates
              .filter(coord => coord[0] === lat)   // Filter the coords to the ones with this lat
              .map(coord => coord[1])              // Make an array of lngs that associate with that lat
              .filter(distinct);                   // Finally, filter for uniqueness

            if (lngsForThisLat.length !== 2) {
              eachLatHas2Lngs = false;
            }
          });
          // Check for exactly two unique latitudes, two unique longitudes,
          // and that each latitude was associated with exactly 2 longitudes,
          if (uniqueLats.length === 2 && uniqueLngs.length === 2 && eachLatHas2Lngs) {
            this._isTaskBoundsRect = true;
          } else {
            this._isTaskBoundsRect = false;
          }
        }
      });

      if (minlon !== undefined && minlat !== undefined && maxlon !== undefined && maxlat !== undefined) {
        this._taskExtent = new Extent([minlon, minlat], [maxlon, maxlat]);
      }
      this.emit('taskchanged');
    }

    /**
     *
     * @param value
     * @param index
     * @param self
     */
    function distinct<T>(value: T, index: number, self: T[]): boolean {
      return self.indexOf(value) === index;
    }
  }


  /**
   * Saves what the user can change about a dataset, in the `DatabaseSystem` `datasets` store.
   * - For a dataset from a service or an asset file: the user's changes (color, whether it's
   *   matched against OpenStreetMap, and the conflation settings).
   * - For a custom dataset the user added: its whole definition (including its data dictionary and
   *   conflation settings).
   * Without `DatabaseSystem`, these last for this session only.
   * The code in here should match the settings loaded in `_loadDatasetSettings()`
   * @param  ds  The Rapid Dataset to save
   * @return Promise resolved when the dataset has been saved
   */
  public saveDatasetSettings(ds: RapidDataset): Promise<void> {
    if (!ds) return Promise.resolve();
    if (ds.hidden) return Promise.resolve();   // skip reserved datasets (e.g. for the walkthrough)

    const record: DatasetRecord = { ...this._datasetRecords.get(ds.id), id: ds.id, updatedAt: Date.now() };
    if (ds.custom) {   // A user-provided custom dataset - save everything..
      record.dataset = ds.toJSON();
    } else {           // A dataset from a service or an asset file - save the user's changes..
      record.changes = {
        color: ds.color,
        conflated: ds.conflated,
        conflation: structuredClone(ds.conflation),
        clean: { ...ds.clean, leaveOut: [...ds.clean.leaveOut] }
      };
    }
    return this._putDatasetRecordAsync(record);
  }


  /**
   * Saves a lookup table: it takes the place of the one with its ID (if any), for every data mapping
   * that uses it, and is written to the `DatabaseSystem` `tables` store (if available).
   * @param  table - The table to save
   * @return Promise resolved when the table has been written
   */
  public saveTableAsync(table: RapidLookupTable): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    this._userTables.set(table.id, table);
    this._gatherTables();
    this.emit('tablechange', table.id);
    if (!database) return Promise.resolve();

    const record: TableRecord = { ...table.toJSON(), updatedAt: Date.now() };
    return database.put('tables', record)
      .then(() => {})
      .catch((err: any) => {
        console.error(`Couldn't save table ${table.id}:  `, err);  // eslint-disable-line no-console
      });
  }


  /**
   * Deletes the user's lookup table. If Rapid has its own of that ID, it takes its place again;
   * otherwise a data mapping that still uses it gives nothing where it does.
   * @param  tableID - The table to delete
   * @return Promise resolved when the table has been deleted from `DatabaseSystem`
   */
  public deleteTableAsync(tableID: TableID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    if (!this._userTables.delete(tableID)) return Promise.resolve();
    this._gatherTables();
    this.emit('tablechange', tableID);
    if (!database) return Promise.resolve();

    return database.delete('tables', tableID)
      .then(() => {})
      .catch((err: any) => {
        console.error(`Couldn't delete table ${tableID}:  `, err);  // eslint-disable-line no-console
      });
  }


  /**
   * Renames one of the user's lookup tables: it's saved under its new ID, and the one under its
   * old ID is deleted (if Rapid has its own of that ID, it takes its place again). The rules of
   * the user's datasets that look up in it are renamed too, so they keep the tags they gave.
   * (A dataset from a service or an asset file has its own data mapping, which stays as it is.)
   * Nothing happens if the table isn't one of the user's, or another table has the new ID.
   * @param  oldID - The table's ID
   * @param  newID - Its new ID
   * @return Promise resolved when the table and the datasets have been written
   */
  public renameTableAsync(oldID: TableID, newID: TableID): Promise<void> {
    const table = this._userTables.get(oldID);
    if (!table || !newID || newID === oldID || this.tables.has(newID)) return Promise.resolve();

    const renamed: RapidDataset[] = [];
    for (const ds of this.catalog.values()) {
      if (ds.custom && ds.dictionary?.renameTable(oldID, newID)) renamed.push(ds);
    }

    return Promise.all([
      this.saveTableAsync(new RapidLookupTable(newID, table.rows)),
      this.deleteTableAsync(oldID),
      ...renamed.map(ds => this.saveDatasetSettings(ds))
    ]).then(() => {});
  }


  /**
   * Reads the user's lookup tables from the `DatabaseSystem` `tables` store.
   * Without `DatabaseSystem` there are none to read. Errors are logged; the tables just won't appear.
   * @return Promise resolved when the tables have been read
   */
  protected async _readTablesAsync(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;
    if (!database) return;

    try {
      this._userTables.clear();
      for (const record of await database.getAll<TableRecord>('tables')) {
        const table = RapidLookupTable.fromJSON(record);
        if (table) this._userTables.set(table.id, table);
      }
    } catch (err) {
      console.error(`Couldn't read the saved tables:  `, err);  // eslint-disable-line no-console
    }
    this._gatherTables();
  }


  /**
   * The lookup tables as formulas read them, from the map `tables`: each table's rows (its tags for
   * each value), by the table's ID (`lookup(tables.road_types, source.road_type)`, see `Expression`).
   * It's the same object until the tables change.
   * @return The tables' rows, which may not be changed
   * @readonly
   */
  public get tableRows(): ExpressionTables {
    if (!this._tableRows) {
      this._tableRows = new Map();
      for (const [tableID, table] of this.tables) {
        this._tableRows.set(tableID, table.rows);
      }
    }
    return this._tableRows;
  }


  /**
   * The environment that a dataset's formulas are parsed in, where they need nothing of a step's
   * own (the Clean step's exclude rules): the schema's lists, as `lists`, and the lookup tables, as
   * `tables` (see `Expression`). It's made again when the lists change; a table that changes
   * needs nothing parsed again.
   * @return The environment
   * @readonly
   */
  public get environment(): ExpressionEnvironment {
    const context = this.context;
    const schema = context.systems.schema;   // optional

    const lists = schema?.lists ?? NO_LISTS;
    if (this._environment?.lists !== lists) {
      const environment = Expression.environment({ lists: lists, tables: () => this.tableRows });
      this._environment = { lists: lists, environment: environment };
    }
    return this._environment.environment;
  }


  /**
   * Returns `true` if a lookup table is the user's own: one they made, or their copy of one of Rapid's.
   * @param  tableID - The table
   * @return `true` if it's the user's
   */
  public isUserTable(tableID: TableID): boolean {
    return this._userTables.has(tableID);
  }


  /**
   * Gathers the tables that data mappings use (`tables`): Rapid's own, then the user's in their place.
   */
  protected _gatherTables(): void {
    this._tableRows = null;
    this.tables.clear();
    for (const [tableID, table] of this._assetTables) {
      this.tables.set(tableID, table);
    }
    for (const [tableID, table] of this._userTables) {
      this.tables.set(tableID, table);
    }
  }


  /**
   * Keeps a dataset record, and writes it to the `DatabaseSystem` `datasets` store (if available).
   * @param  record - The record to keep
   * @return Promise resolved when the record has been written
   */
  protected _putDatasetRecordAsync(record: DatasetRecord): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    this._datasetRecords.set(record.id, record);
    if (!database) return Promise.resolve();

    return database.put('datasets', record)
      .then(() => {})
      .catch((err: any) => {
        console.error(`Couldn't save dataset ${record.id}:  `, err);  // eslint-disable-line no-console
      });
  }


  /**
   * Deletes a custom dataset that the user added: its saved definition, its stored file (if any),
   * what its service has loaded for it (if any),
   * and its place in the catalog and on the Rapid menu.
   * @param  datasetID - The custom dataset to delete
   * @return Promise resolved when the saved data has been deleted
   */
  public deleteCustomDatasetAsync(datasetID: DatasetID): Promise<void> {
    const context = this.context;
    const database = context.systems.database;

    const ds = this.catalog.get(datasetID);
    if (!ds?.custom) return Promise.resolve();   // only the user's own datasets can be deleted

    ds.cancelLoad();   // (if its data is still loading)
    const service = context.services[ds.serviceID] as any;
    service?.removeDataset?.(datasetID);
    this.catalog.delete(datasetID);
    this.removeDatasets(datasetID);

    // Keep any changes the user made to an asset file's dataset with the same datasetID.
    const changes = this._datasetRecords.get(datasetID)?.changes;
    const work: Promise<void>[] = [];
    if (changes) {
      work.push(this._putDatasetRecordAsync({ id: datasetID, updatedAt: Date.now(), changes }));
    } else {
      this._datasetRecords.delete(datasetID);
      if (database) work.push(database.delete('datasets', datasetID));
    }
    if (database && ds.sourceFileID) {
      work.push(database.deleteFileAsync(ds.sourceFileID));
    }
    return Promise.all(work)
      .then(() => {})
      .catch((err: any) => {
        console.error(`Couldn't delete dataset ${datasetID}:  `, err);  // eslint-disable-line no-console
      });
  }


  /**
   * Reads what the user saved about each dataset from the `DatabaseSystem` `datasets` store:
   * their own custom datasets, and their changes to datasets from services and asset files.
   * Without `DatabaseSystem` there are none to read.
   * Errors are logged; the user's datasets and changes just won't appear.
   * @return Promise resolved when the records have been read
   */
  protected async _readDatasetRecordsAsync(): Promise<void> {
    const context = this.context;
    const database = context.systems.database;
    if (!database) return;

    try {
      this._datasetRecords.clear();
      for (const record of await database.getAll<DatasetRecord>('datasets')) {
        if (typeof record?.id !== 'string') continue;
        if (!TreeStore.isPlainObject(record.dataset) && !TreeStore.isPlainObject(record.changes)) continue;
        this._datasetRecords.set(record.id, record);
      }
    } catch (err) {
      console.error(`Couldn't read the saved datasets:  `, err);  // eslint-disable-line no-console
    }
  }


  /**
   * This is called anytime the history changes, we recompute the accepted/ignored sets.
   * This will run on history change, undo, redo, or history restore.
   */
  protected _stablechange(): void {
    const context = this.context;
    const editor = context.systems.editor;
    const gfx = context.systems.gfx;   // optional
    if (!editor) return;

    const wasActed = new Set<DataID>([...this.acceptIDs, ...this.ignoreIDs]);
    this.acceptIDs.clear();
    this.ignoreIDs.clear();

    const history = editor.history;
    const index = editor.index;

    // Start at `1` - there won't be sources on the `base` edit..
    // End at `index` - don't continue into the redo part of the history..
    for (let i = 1; i <= index; i++) {
      const props = history[i].props;

      if (props.type === 'rapid_accept_feature') {
        for (const id of (props as RapidAcceptEditProps).acceptIDs ?? []) {
          this.acceptIDs.add(id);
        }
      } else if (props.type === 'rapid_ignore_feature') {
        const ignoreID = (props as RapidIgnoreEditProps).ignoreID;
        if (ignoreID) {
          this.ignoreIDs.add(ignoreID);
        }
      }
    }

    // Gather the ranges of lines that the user acted on: a piece's ID carries its range,
    // and a whole feature's ID covers all of it.
    this._actedRanges.clear();
    this._legacyIDs.clear();
    for (const id of [...this.acceptIDs, ...this.ignoreIDs]) {
      const entityID = osmEntityID(id);   // No OSM data is accepted, so a bare ID is from an older backup
      if (entityID) {
        this._legacyIDs.add(entityID);
        continue;
      }
      const piece = parsePieceID(id);
      const dataID = piece?.dataID ?? id;
      const ranges = this._actedRanges.get(dataID) ?? [];
      ranges.push(piece?.range ?? [0, 1]);
      this._actedRanges.set(dataID, ranges);
    }

    // What the user accepted or ignored isn't drawn anymore (and what they undid is again). Only
    // the Rapid layer draws it, and it keeps its features while only the view moves.
    const isActed = new Set<DataID>([...this.acceptIDs, ...this.ignoreIDs]);
    if (isActed.size !== wasActed.size || [...isActed].some(id => !wasActed.has(id))) {
      gfx?.immediateRedraw('rapid');
    }
  }


  /**
   * Returns the ranges of a line that the user accepted or ignored, as fractions of its length,
   * sorted and merged. Accepting or ignoring a whole feature covers `[0, 1]`.
   * Conflation leaves these ranges out of the line's runs, so that what the user acted on drops out,
   * even after the line is matched again (see `ConflationSystem`).
   * @param dataID - The line's data ID
   * @return The ranges, or an empty array if the user hasn't acted on any of it
   */
  public actedRanges(dataID: DataID): Array<[number, number]> {
    const ranges = [...(this._actedRanges.get(dataID) ?? [])].sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of ranges) {
      const last = merged.at(-1);
      if (last && start <= last[1]) {
        last[1] = Math.max(last[1], end);
      } else {
        merged.push([start, end]);
      }
    }
    return merged;
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    // poweruser
    // remember if the user had poweruser on at any point in their editing
    if (currParams.get('poweruser') === 'true') {
      this._hadPoweruser = true;
    }

    // datasets
    // AssetIDs to load datasets from, e.g. `datasets=default,my_datasets`
    // (Compared with the value the current datasets were loaded for, since init already used it.)
    let loadPromise = Promise.resolve();
    const newDatasets = currParams.get('datasets');
    if (newDatasets !== this._datasetsParam) {
      this._datasetsParam = newDatasets;
      if (typeof newDatasets === 'string') {
        this.requestedAssetIDs = utilExtractValues(newDatasets).filter(Boolean);
      } else {
        this.requestedAssetIDs = null;
      }
      loadPromise = this.loadDatasetAssetsAsync();
    }

    // dataset_ids (optional) - datasets the user puts in the url override the settings, without being saved.
    // (Not if it was dropped since, by a change made while the same url was being read.
    // When `dataset_ids` goes away, the datasets stay as they are.)
    loadPromise.then(() => {
      const urlhash = this.context.systems.urlhash;
      const newIDs = currParams.get('dataset_ids');
      if (newIDs !== undefined && newIDs !== prevParams.get('dataset_ids') && urlhash?.getParam('dataset_ids') === newIDs) {
        this._isApplyingUrl = true;
        try {
          this._setupDatasetLists(newIDs);
          this._datasetsChanged();
        } finally {
          this._isApplyingUrl = false;
        }
      }
    });
  }


  /**
   * Setup dataset lists - this runs on startup and anytime the urlhash 'dataset_ids' param changes.
   * The datasets in a link's `dataset_ids` are added and checked, or else the ones the user saved.
   * @param urlIDs - The url's `dataset_ids`, if any
   */
  protected _setupDatasetLists(urlIDs?: string): void {
    const urlVals = utilExtractValues(urlIDs ?? '').filter(Boolean);
    const saved = this._readSavedDatasetIDs();

    // Added datasetIDs  (datasets that appear on the menu)
    // Take from `dataset_ids` url param if available, fallback to stored setting.
    this.addedDatasetIDs = urlVals.length ? new Set<DatasetID>(urlVals) : saved.added;

    // Enabled datasetIDs  (datasets on the menu that are checked)
    // Take from `dataset_ids` url param if available, fallback to stored setting.
    this.enabledDatasetIDs = urlVals.length ? new Set<DatasetID>(urlVals) : saved.enabled;
  }


  /**
   * Reads the datasets the user saved in settings, on the menu and checked.
   * @return The saved datasetIDs, or the defaults if none are saved
   */
  protected _readSavedDatasetIDs(): { added: Set<DatasetID>, enabled: Set<DatasetID> } {
    const settings = this.context.systems.settings;

    // Note that we won't enable the default datasets anymore - this is a change from earlier
    // versions of Rapid which enabled Facebook Roads and Microsoft Buildings by default.
    // Going forward, we'll default them to disabled, until the user enables them.
    const added = settings?.get<DatasetID[]>('rapid.addedDatasetIDs') ?? ['fbRoads', 'overture-buildings', 'overture-places'];
    const enabled = settings?.get<DatasetID[]>('rapid.enabledDatasetIDs') ?? [];
    return { added: new Set<DatasetID>(added), enabled: new Set<DatasetID>(enabled) };
  }


  /**
   * Applies what the user saved about each dataset (see `_readDatasetRecordsAsync`):
   * - The datasets from services and asset files get the user's changes (color, whether they're
   *   matched against OpenStreetMap, and the conflation settings).
   * - The user's custom datasets are created from their definitions.
   * The code in here should match the settings saved in `saveDatasetSettings()`
   */
  protected _loadDatasetSettings(): void {
    const context = this.context;
    const database = context.systems.database;

    for (const record of this._datasetRecords.values()) {
      const datasetID = record.id;
      let ds = this.catalog.get(datasetID);

      // The user's changes to a dataset from a service or an asset file.
      // (Kept even if that dataset isn't in the catalog now; its asset file may be loaded next time.)
      const changes = record.changes;
      if (ds && !ds.custom && !ds.hidden && changes) {
        if (typeof changes.color === 'string')      ds.color = changes.color;
        if (typeof changes.conflated === 'boolean') ds.conflated = changes.conflated;
        if (changes.conflation)                     ds.conflation = conflationSettings(changes.conflation);   // (saved before a setting existed, it has none for it)
        if (changes.clean)                          ds.clean = cleanSettings({ ...ds.clean, ...changes.clean, cutByStretch: ds.clean.cutByStretch });   // (what they leave out is the dataset's own, and so is how lines are split)
      }

      if (!record.dataset) continue;   // not one of the user's own datasets

      if (ds) {   // added already
        if (!ds.custom && !ds.assetID) {   // Custom datasetID should not collide with service-provided datasetID
          if (changes) {
            this._putDatasetRecordAsync({ id: datasetID, updatedAt: Date.now(), changes });
          } else {
            this._datasetRecords.delete(datasetID);
            database?.delete('datasets', datasetID)
              .catch((err: any) => console.error(`Couldn't delete dataset ${datasetID}:  `, err));  // eslint-disable-line no-console
          }
        }
        // (If an asset file uses the datasetID, keep the record; the asset may not be loaded next time.)
        continue;
      }

      // Instantiate the custom dataset and add it to the catalog.
      // (Its data loads once it's enabled and the map is near it: see `RapidDataset.loadIfInView`.)
      ds = RapidDataset.fromJSON(context, { ...record.dataset, id: datasetID, custom: true });
      this.catalog.set(ds.id, ds);
    }
  }


  /**
   * Called whenever the datasets change.
   * This will:
   * - Save the datasets the user added/enabled or removed/disabled to `SettingsSystem`.  Only those
   *   are saved, so the datasets a link shows for this session don't replace the user's others.
   *   (Nothing is saved at startup or while the url sets the datasets.)
   * - Drop a link's `dataset_ids` from the url once the enabled datasets no longer match it (see `API.md`).
   *   The datasets aren't written to the url.
   * - Tell each added dataset's service about it, if the dataset isn't one of the service's own.
   * - Try to setup a RapidDataDictionary for each added dataset.
   * - trigger a redraw.
   * - emit a 'datasetchange' event.
   */
  protected _datasetsChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Skip checks and persisting completely if we are in the intro walkthrough.
    if (!context.inIntro) {
      // Check the lists to make sure we are only including valid datasetIDs,
      // remove anything that should be hidden (e.g. walkthrough data).
      const addedVals: DatasetID[] = [];
      const enabledVals: DatasetID[] = [];

      for (const datasetID of this.addedDatasetIDs) {
        const ds = this.catalog.get(datasetID);
        if (!ds || ds.hidden) {
          this.addedDatasetIDs.delete(datasetID);
        } else {
          addedVals.push(datasetID);
        }
      }
      for (const datasetID of this.enabledDatasetIDs) {
        const ds = this.catalog.get(datasetID);
        if (!ds || ds.hidden) {
          this.enabledDatasetIDs.delete(datasetID);
        } else {
          enabledVals.push(datasetID);
        }
      }

      // What changed since this was last called
      // (A dataset that left the catalog isn't a change: the user's saved lists keep it, its asset file
      // may be loaded next time)
      const added = new Set<DatasetID>(addedVals);
      const enabled = new Set<DatasetID>(enabledVals);
      const inCatalog = (datasetID: DatasetID): boolean => {
        const ds = this.catalog.get(datasetID);
        return !!ds && !ds.hidden;
      };
      const changesFrom = (curr: Set<DatasetID>, prev: Set<DatasetID>): DatasetID[] => [...curr]
        .filter(datasetID => !prev.has(datasetID))
        .concat([...prev].filter(datasetID => !curr.has(datasetID) && inCatalog(datasetID)));
      const changedAdded = changesFrom(added, this._shownAddedIDs);
      const changedEnabled = changesFrom(enabled, this._shownEnabledIDs);
      this._shownAddedIDs = added;
      this._shownEnabledIDs = enabled;

      if ((changedAdded.length || changedEnabled.length) && this._started && !this._isApplyingUrl) {
        const saved = this._readSavedDatasetIDs();
        for (const datasetID of changedAdded) {
          if (added.has(datasetID)) {
            saved.added.add(datasetID);
          } else {
            saved.added.delete(datasetID);
          }
        }
        for (const datasetID of changedEnabled) {
          if (enabled.has(datasetID)) {
            saved.enabled.add(datasetID);
          } else {
            saved.enabled.delete(datasetID);
          }
        }
        settings?.set('rapid.addedDatasetIDs', [...saved.added]);
        settings?.set('rapid.enabledDatasetIDs', [...saved.enabled]);

        // drop the url's datasets once the enabled ones no longer match (datasets it names that don't exist are ignored)
        const urlIDs = urlhash?.getParam('dataset_ids');
        if (urlIDs !== undefined) {
          const urlVals = new Set<DatasetID>(utilExtractValues(urlIDs).filter(inCatalog));
          if (urlVals.size !== enabled.size || [...urlVals].some(datasetID => !enabled.has(datasetID))) {
            urlhash?.setParam('dataset_ids', null);
          }
        }
      }
    }


    for (const datasetID of this.addedDatasetIDs) {
      const ds = this.catalog.get(datasetID);
      if (!ds || !ds.serviceID) continue;

      // A dataset on a server of the user's (or an asset file's) choosing: the service has to know about it to load it.
      const service = context.services[ds.serviceID] as any;
      service?.registerDataset?.(ds);

      // Schedule data dictionary setup if needed.
      // If this is not setup, Rapid can still display the data, but Accept/Ignore will be unavailable.
      if (!ds.dictionary && !ds.custom) {
        if (!service || typeof service.getDataDictionaryAsync !== 'function') continue;

        service.getDataDictionaryAsync(ds.id)
          .then((dict: RapidDataDictionary) => ds.dictionary = dict);
      }
    }

    // (The data of a dataset that Rapid loads itself loads once it's enabled and the map is near it:
    // see `RapidDataset.loadIfInView`.)

    gfx?.immediateRedraw('rapid');
    this.emit('datasetchange');
  }

}
