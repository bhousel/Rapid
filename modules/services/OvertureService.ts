import { cleanSettings } from '../geo/clean.ts';
import { RapidDataDictionary, RapidDataset } from '../lib/index.ts';
import { utilFetchResponse } from '../util/fetch_response.ts';
import { VectorTileService } from './VectorTileService.ts';

import type { Context } from '../Context.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { Extent } from '@rapid-sdk/math';
import type { RapidDataTransform } from '../lib/RapidDataDictionary.ts';
import type { VTSource } from './VectorTileService.ts';


/**
 * STAC catalog root — used to discover the latest Overture release and per-theme PMTiles URLs.
 * See: https://stac.overturemaps.org/catalog.json
 */
const STAC_CATALOG_URL = 'https://stac.overturemaps.org/catalog.json';

/** STAC themes to fetch PMTiles URLs for */
const WANTED_THEMES = new Set(['buildings', 'places', 'transportation']);

/** Minimum zoom level for loading data */
const MINZOOM = 14;

// A segment's subclass: the last of its `subclass_rules` (a piece cut by stretch has its own, and one
// for a stretch comes after one for the whole segment), or its `subclass`.
const SUBCLASS = '(subclass_rules != null && size(subclass_rules) > 0 ? subclass_rules[size(subclass_rules) - 1].value : subclass)';

/**
 * Each dataset's data mapping: how Overture's fields become OSM tags (see `design/transform.md`).
 * The tables they look up are Rapid's own, in `data/rapid_datasets.json5`. A field the feature
 * doesn't have gives no tag, and neither does an empty string (CEL's `? :` takes two of a type, so
 * `"yes" : ""`, not `"yes" : null`). Values for stretches of a road (`subclass_rules`,
 * `road_surface`) are read from the last of them, since a road is cut by stretch in Clean (see
 * `getAvailableDatasets`).
 */
const MAPPINGS: Record<DatasetID, Array<Omit<RapidDataTransform, 'order'>>> = {
  'overture-buildings': [
    { value: 'lookup("overture-building-class", class, lookup("overture-building-subtype", subtype, {"building": "yes"}))' },
    { target: 'height',                      value: 'string(round(double(height), 2))' },
    { target: 'min_height',                  value: 'string(round(double(min_height), 2))' },
    { target: 'building:levels',             value: 'num_floors' },
    { target: 'building:levels:underground', value: 'num_floors_underground' },
    { target: 'building:min_level',          value: 'min_floor' },
    { target: 'roof:shape',                  value: 'roof_shape' },
    { target: 'roof:height',                 value: 'roof_height' },
    { target: 'roof:direction',              value: 'roof_direction' },
    { target: 'roof:orientation',            value: 'roof_orientation' },
    { target: 'roof:material',               value: 'roof_material' },
    { target: 'roof:colour',                 value: 'roof_color' },
    { target: 'building:material',           value: 'facade_material' },
    { target: 'building:colour',             value: 'facade_color' },
    { target: 'name',                        value: 'names.primary' }
  ],
  'overture-tomtom-roads': [
    { value: 'lookup("overture-road-class", subtype + "/" + (class != null ? class : ""))' },
    { value: `lookup("overture-road-subclass", ${SUBCLASS})` },
    { value: `${SUBCLASS} == "link" && class in ["motorway", "trunk", "primary", "secondary", "tertiary"] ? {"highway": class + "_link"} : {}` },
    { target: 'name',     value: 'names.primary' },
    { target: 'surface',  value: 'road_surface[size(road_surface) - 1].value != "unknown" ? road_surface[size(road_surface) - 1].value : ""' },
    { target: 'maxspeed', value: '!("when" in speed_limits[0]) && "max_speed" in speed_limits[0] ? string(speed_limits[0].max_speed.value) + (speed_limits[0].max_speed.unit == "mph" ? " mph" : "") : ""' },
    { target: 'layer',    value: 'string(level_rules[size(level_rules) - 1].value)' },
    { target: 'width',    value: 'string(width_rules[size(width_rules) - 1].value)' },
    { target: 'bridge',   value: 'road_flags.exists(f, "is_bridge" in f.values) ? "yes" : ""' },
    { target: 'tunnel',   value: 'road_flags.exists(f, "is_tunnel" in f.values) ? "yes" : ""' },
    { target: 'covered',  value: 'road_flags.exists(f, "is_covered" in f.values) ? "yes" : ""' },
    { target: 'indoor',   value: 'road_flags.exists(f, "is_indoor" in f.values) ? "yes" : ""' }
  ],
  'overture-places': [
    { value: 'lookup("overture-place-category", basic_category)' },
    { target: 'name',           value: 'names.primary' },
    { target: 'brand',          value: 'brand.names.primary' },
    { target: 'brand:wikidata', value: 'brand.wikidata' },
    { target: 'phone',          value: 'phones.filter(p, p != "").join(";")' },
    { target: 'website',        value: 'websites.filter(w, w != "").join(";")' },
    { target: 'email',          value: 'emails[0]' },
    { target: 'addr:postcode',  value: 'addresses[0].postcode' },
    { target: 'addr:city',      value: 'addresses[0].locality' }
  ]
};

/** The theme of the Overture release that each dataset's data comes from */
const THEMES: Record<DatasetID, string> = {
  'overture-places': 'places',
  'overture-buildings': 'buildings',
  'overture-tomtom-roads': 'transportation'
};


/**
 * `OvertureService` connects to the 'official' sources of Overture PMTiles
 *  by extending the vector tile service.
 *
 * - Protomaps .pmtiles single-file archive containing MVT
 *    https://protomaps.com/docs/pmtiles
 *    https://github.com/protomaps/PMTiles
 */
export class OvertureService extends VectorTileService {
  /** Map of theme id to PMTiles URL, e.g. 'buildings' → 'https://…/buildings.pmtiles' */
  protected _pmtilesUrls: Map<string, string>;
  /** The latest releaseID, e.g. '2026-01-21.0' */
  protected _releaseID: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'overture';

    this._pmtilesUrls = new Map<string, string>();
    this._releaseID = '';

  }


  /**
   * _loadStacCatalogAsync
   * Walk the Overture STAC catalog to discover the latest release and resolve
   * per-theme PMTiles URLs (buildings, places, etc.).
   *
   * Catalog structure:
   *   root catalog → release catalogs (latest tagged) → theme catalogs → pmtiles links
   *
   * @return {Promise} Promise resolved when the catalog has been loaded
   */
  protected async _loadStacCatalogAsync() {
    try {
      // 1. Fetch root catalog
      const rootData = await fetch(STAC_CATALOG_URL).then(utilFetchResponse);

      // 2. Find the latest release (link with `latest: true`)
      const childLinks = (rootData.links ?? []).filter((l: any) => l.rel === 'child');
      const latestLink = childLinks.find((l: any) => l.latest === true);
      if (!latestLink) throw new Error('No latest release found in STAC root catalog');

      const releaseUrl = new URL(latestLink.href, STAC_CATALOG_URL).href;
      const releaseData = await fetch(releaseUrl).then(utilFetchResponse);
      this._releaseID = releaseData.id ?? '';

      // 3. Fetch only the themes we need
      const themeLinks = (releaseData.links ?? []).filter((l: any) => l.rel === 'child' && WANTED_THEMES.has(l.title));
      const themeFetches = themeLinks.map(async (link: any) => {
        const themeUrl = new URL(link.href, releaseUrl).href;
        const themeData = await fetch(themeUrl).then(utilFetchResponse);
        const pmtilesLink = (themeData.links ?? []).find((l: any) => l.rel === 'pmtiles');
        if (pmtilesLink) {
          const themeName = themeData.id ?? link.title;
          const pmtilesUrl = new URL(pmtilesLink.href, themeUrl).href;
          this._pmtilesUrls.set(themeName, pmtilesUrl);
        }
      });

      await Promise.all(themeFetches);
      // console.log(`[OvertureService] Loaded STAC release "${this._releaseID}" with themes: ${[...this._pmtilesUrls.keys()].join(', ')}`);  // eslint-disable-line no-console
    } catch (error) {
      console.error('[OvertureService] Error loading STAC catalog:', error);  // eslint-disable-line no-console
    }
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    return this._initPromise = super.initAsync()
      .then(() => this._loadStacCatalogAsync());
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called by `RapidSystem` to get the datasets that this service provides.
   * @return  The datasets this service provides
   */
  public getAvailableDatasets(): RapidDataset[] {
    // Every feature's `id` is its GERS ID (but only in the archives' z14 tiles). With an ID field,
    // `VectorTileService` loads only the archive's top zoom, into one cache named by the dataset.

    const places = new RapidDataset(this.context, {
      id: 'overture-places',
      serviceID: 'overture',
      idField: 'id',
      categories: ['overture', 'places'],
      color: '#00ffff',   // pure cyan
      dataUsed: ['overture', 'Overture Places'],
      sourceUrl: this._pmtilesUrls.get('places'),
      itemUrl: 'https://docs.overturemaps.org/guides/places/',
      licenseUrl: 'https://docs.overturemaps.org/attribution/',
      labelStringID: 'rapid_menu.overture.places.label',
      descriptionStringID: 'rapid_menu.overture.places.description',
      // Places that Overture isn't sure of, or that have closed, aren't offered (the user can change it)
      clean: cleanSettings({ leaveOut: ['double(confidence) < 0.7', 'operating_status == "permanently_closed"'] })
    });

    const buildings = new RapidDataset(this.context, {
      id: 'overture-buildings',
      serviceID: 'overture',
      idField: 'id',
      categories: ['overture', 'buildings'],
      color: '#00ffff',  // pure cyan
      dataUsed: ['overture', 'Overture Buildings'],
      sourceUrl: this._pmtilesUrls.get('buildings'),
      itemUrl: 'https://docs.overturemaps.org/guides/buildings/',
      licenseUrl: 'https://docs.overturemaps.org/attribution/#buildings',
      labelStringID: 'rapid_menu.overture.buildings.label',
      descriptionStringID: 'rapid_menu.overture.buildings.description'
    });

    const tomtomRoads = new RapidDataset(this.context, {
      id: 'overture-tomtom-roads',
      serviceID: 'overture',
      idField: 'id',
      categories: ['overture', 'tomtom', 'roads', 'featured'],
      color: '#00ffff',  // pure cyan
      dataUsed: ['overture', 'TomTom'],
      sourceUrl: this._pmtilesUrls.get('transportation'),
      itemUrl: 'https://docs.overturemaps.org/guides/transportation/',
      licenseUrl: 'https://docs.overturemaps.org/attribution/',
      labelStringID: 'rapid_menu.overture.tomtom_roads.label',
      descriptionStringID: 'rapid_menu.overture.tomtom_roads.description',
      // A segment that's a sidewalk, then a crossing, then a sidewalk again is three ways in OSM
      clean: cleanSettings({ cutAt: ['subclass_rules', 'road_surface', 'road_flags', 'level_rules', 'width_rules'] })
    });

    return [places, buildings, tomtomRoads];
  }


  /**
   * Called by `RapidSystem` to get the data dictionary for a given dataset: Overture's fields are
   * nested, so each dataset has its own mapping (see `MAPPINGS`).
   * @param  datasetID - the datasetID get the dictionary for
   * @return The data dictionary for the given dataset
   */
  public getDataDictionaryAsync(datasetID: DatasetID): Promise<RapidDataDictionary> {
    const context = this.context;

    const rows = MAPPINGS[datasetID];
    if (!rows) return Promise.reject(new Error(`Unknown datasetID "${datasetID}"`));

    const dictionary = new RapidDataDictionary(context);
    dictionary.transforms = rows.map((row, i) => ({ order: i, ...row }));
    return Promise.resolve(dictionary);
  }


  /**
   * The layers of a source's tiles to leave out: TomTom Roads leaves out the `connector` layer, the
   * points at every junction, which hold nothing useful (60% of its features in Seattle).
   * @param  source - the vector tile source
   * @return the layers' IDs
   */
  protected override _skipLayers(source: VTSource): string[] {
    return source.datasetID === 'overture-tomtom-roads' ? ['connector'] : [];
  }


  /**
   * Use the vector tile service to schedule any data requests needed to cover the current map view
   * @param  datasetID - dataset to load tiles for
   */
  public loadTiles(datasetID: DatasetID): void {
    const context = this.context;
    const rapid = context.systems.rapid;   // optional

    const zoom = context.viewport.transform.zoom;
    const theme = THEMES[datasetID];
    const url = theme && this._pmtilesUrls.get(theme);
    if (!url) return;
    if (datasetID !== 'overture-places' && zoom < MINZOOM) return;   // buildings and roads

    const ds = rapid?.datasets.get(datasetID);
    super.loadTiles(url, datasetID, { idField: ds?.idField ?? 'id', leaveOut: ds?.clean.leaveOut, cutAt: ds?.clean.cutAt });
  }



  /**
   * Get already loaded data that appears in the current map view
   * @param  datasetID - datasetID to get data for
   * @param extent - The part of the world to look in, in world coordinates (by default the view)
   * @return Array of data
   */
  public override getData(datasetID: DatasetID, extent?: Extent): GeoJSONData[] {
    const context = this.context;
    const zoom = context.viewport.transform.zoom;

    if (datasetID === 'overture-places') {
      const url = this._pmtilesUrls.get('places');
      if (url) return super.getData(url, extent);

    } else if (datasetID === 'overture-buildings') {
      if (zoom < MINZOOM) return [];
      const url = this._pmtilesUrls.get('buildings');
      if (url) return super.getData(url, extent);

    } else if (datasetID === 'overture-tomtom-roads') {
      if (zoom < MINZOOM) return [];
      const url = this._pmtilesUrls.get('transportation');
      if (url) return super.getData(url, extent);
    }

    return [];
  }

}
