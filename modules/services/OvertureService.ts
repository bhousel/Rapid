import { cleanSettings } from '../geo/clean.ts';
import { conflationSettings, matchRulesFor } from '../core/ConflationSystem.ts';
import { RapidDataDictionary, RapidDataset } from '../lib/index.ts';
import { VectorTileService } from './VectorTileService.ts';

import type { Context } from '../Context.ts';
import type { RapidDataTransform } from '../lib/RapidDataDictionary.ts';
import type { VTSource, VTSourceOptions } from './VectorTileService.ts';


/**
 * STAC catalog root — used to discover the latest Overture release and per-theme PMTiles URLs.
 * See: https://stac.overturemaps.org/catalog.json
 */
const STAC_CATALOG_URL = 'https://stac.overturemaps.org/catalog.json';

/** Each dataset's STAC theme, whose PMTiles archive holds its data */
const THEMES: Record<DatasetID, string> = {
  'overture-buildings': 'buildings',
  'overture-places': 'places',
  'overture-tomtom-roads': 'transportation'
};

/** How long to wait for each of the catalog's files, in milliseconds. (Rapid waits for it at startup.) */
const CATALOG_TIMEOUT_MS = 10_000;

// A segment's subclass: the last of its `subclass_rules` (a piece cut by stretch has its own, and one
// for a stretch comes after one for the whole segment), or its `subclass`.
const SUBCLASS = '(source.subclass_rules != null && size(source.subclass_rules) > 0 ? source.subclass_rules[size(source.subclass_rules) - 1].value : source.subclass)';

/**
 * Each dataset's data mapping: how Overture's fields become OSM tags (see `design/transform.md`).
 * The tables they look up are Rapid's own, in `data/rapid_datasets.json5`. A field the feature
 * doesn't have gives no tag, and neither does an empty string (CEL's `? :` takes two of a type, so
 * `{"surface": … ? source.road_surface[0].value : ""}`, not `: null`), or an empty map. Values for stretches of a road (`subclass_rules`,
 * `road_surface`) are read from the last of them, since a road is cut by stretch in Clean (see
 * `getAvailableDatasets`).
 */
const MAPPINGS: Record<DatasetID, Array<Omit<RapidDataTransform, 'order'>>> = {
  'overture-buildings': [
    { formula: 'lookup(tables.overture_building_class, source.class, lookup(tables.overture_building_subtype, source.subtype, {"building": "yes"}))' },
    { formula: '{"height": string(round(double(source.height), 2))}' },
    { formula: '{"min_height": string(round(double(source.min_height), 2))}' },
    { formula: '{"building:levels": source.num_floors}' },
    { formula: '{"building:levels:underground": source.num_floors_underground}' },
    { formula: '{"building:min_level": source.min_floor}' },
    { formula: '{"roof:shape": source.roof_shape}' },
    { formula: '{"roof:height": source.roof_height}' },
    { formula: '{"roof:direction": source.roof_direction}' },
    { formula: '{"roof:orientation": source.roof_orientation}' },
    { formula: '{"roof:material": source.roof_material}' },
    { formula: '{"roof:colour": source.roof_color}' },
    { formula: '{"building:material": source.facade_material}' },
    { formula: '{"building:colour": source.facade_color}' },
    { formula: '{"name": source.names.primary}' }
  ],
  'overture-tomtom-roads': [
    { formula: 'lookup(tables.overture_road_class, source.subtype + "/" + (source.class != null ? source.class : ""))' },
    { formula: `lookup(tables.overture_road_subclass, ${SUBCLASS})` },
    { formula: `${SUBCLASS} == "link" && source.class in ["motorway", "trunk", "primary", "secondary", "tertiary"] ? {"highway": source.class + "_link"} : {}` },
    { formula: '{"name": source.names.primary}' },
    { formula: '{"surface": source.road_surface[size(source.road_surface) - 1].value != "unknown" ? source.road_surface[size(source.road_surface) - 1].value : ""}' },
    { formula: '{"maxspeed": !("when" in source.speed_limits[0]) && "max_speed" in source.speed_limits[0] ? string(source.speed_limits[0].max_speed.value) + (source.speed_limits[0].max_speed.unit == "mph" ? " mph" : "") : ""}' },
    { formula: '{"layer": string(source.level_rules[size(source.level_rules) - 1].value)}' },
    { formula: '{"width": string(source.width_rules[size(source.width_rules) - 1].value)}' },
    { formula: 'source.road_flags.exists(f, "is_bridge" in f.values) ? {"bridge": "yes"} : {}' },
    { formula: 'source.road_flags.exists(f, "is_tunnel" in f.values) ? {"tunnel": "yes"} : {}' },
    { formula: 'source.road_flags.exists(f, "is_covered" in f.values) ? {"covered": "yes"} : {}' },
    { formula: 'source.road_flags.exists(f, "is_indoor" in f.values) ? {"indoor": "yes"} : {}' }
  ],
  'overture-places': [
    { formula: 'lookup(tables.overture_place_category, source.basic_category)' },
    { formula: '{"name": source.names.primary}' },
    { formula: '{"brand": source.brand.names.primary}' },
    { formula: '{"brand:wikidata": source.brand.wikidata}' },
    { formula: '{"phone": source.phones.filter(p, p != "").join(";")}' },
    { formula: '{"website": source.websites.filter(w, w != "").join(";")}' },
    { formula: '{"email": source.emails[0]}' },
    { formula: '{"addr:postcode": source.addresses[0].postcode}' },
    { formula: '{"addr:city": source.addresses[0].locality}' }
  ]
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
  /** Inflight promise for loading the catalog */
  protected _catalogPromise: Promise<void> | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'overture';

    this._pmtilesUrls = new Map<string, string>();
    this._catalogPromise = null;
  }


  /**
   * Walks the Overture STAC catalog to find each theme's PMTiles archive, in the latest release.
   * If a release can't be read, or has no archive for a theme, the one before it is tried: on Jan 1 2027
   * the catalog listed releases that Overture's own server refused.
   *
   * Catalog structure:
   *   root catalog → release catalogs (latest tagged) → theme catalogs → pmtiles links
   *
   * This never rejects. A dataset whose archive wasn't found has no `sourceUrl`, and looks for it
   * again later (see `loadTiles`).
   * @return Promise resolved when the archives have been found, or there's nowhere left to look
   */
  protected _loadStacCatalogAsync(): Promise<void> {
    if (this._catalogPromise) return this._catalogPromise;

    const network = this.context.systems.network!;
    const fetchJSON = (url: string): Promise<any> => network.fetch<any>(url, { timeout: CATALOG_TIMEOUT_MS });
    const isMissing = (theme: string): boolean => !this._pmtilesUrls.has(theme);
    const themes = Object.values(THEMES);

    const loadRelease = async (releaseUrl: string): Promise<void> => {
      const releaseData = await fetchJSON(releaseUrl);
      const themeLinks = (releaseData.links ?? [])
        .filter((l: any) => l.rel === 'child' && themes.includes(l.title) && isMissing(l.title));

      await Promise.all(themeLinks.map(async (link: any) => {
        const themeUrl = new URL(link.href, releaseUrl).href;
        const themeData = await fetchJSON(themeUrl);
        const pmtilesLink = (themeData.links ?? []).find((l: any) => l.rel === 'pmtiles');
        if (pmtilesLink) {
          this._pmtilesUrls.set(link.title, new URL(pmtilesLink.href, themeUrl).href);
        }
      }));
    };

    const loadCatalog = async (): Promise<void> => {
      const rootData = await fetchJSON(STAC_CATALOG_URL);
      const releaseUrls = this._releaseURLs(rootData);
      if (!releaseUrls.length) throw new Error('No releases found in STAC root catalog');

      for (const releaseUrl of releaseUrls) {
        try {
          await loadRelease(releaseUrl);
        } catch (error) {
          console.error(`[OvertureService] Error loading release ${releaseUrl}:`, error);  // eslint-disable-line no-console
        }
        if (!themes.some(isMissing)) return;
      }
    };

    return this._catalogPromise = loadCatalog()
      .catch(error => {
        console.error('[OvertureService] Error loading STAC catalog:', error);  // eslint-disable-line no-console
      })
      .finally(() => {
        this._catalogPromise = null;
      });
  }


  /**
   * Returns the releases that the root catalog lists, in the order to try them: the one that it says
   * is the latest, then the others, newest first. (It lists other things too, such as a changelog.)
   * @param rootData - The root catalog
   * @return The URLs of their catalogs
   */
  protected _releaseURLs(rootData: any): string[] {
    const date = (link: any): string => /\d{4}-\d{2}-\d{2}\.\d+/.exec(link.href)?.[0] ?? '';
    return (rootData.links ?? [])
      .filter((l: any) => l.rel === 'child' && date(l))
      .sort((a: any, b: any) => (+(b.latest === true) - +(a.latest === true)) || date(b).localeCompare(date(a)))
      .map((l: any) => new URL(l.href, STAC_CATALOG_URL).href);
  }


  /**
   * Adds a dataset (see `VectorTileService.registerDataset`).
   * One whose archive wasn't found at startup looks for it again later.
   * @param dataset - The dataset (nothing happens if it's another service's)
   */
  public override registerDataset(dataset: RapidDataset): void {
    super.registerDataset(dataset);

    const loads = this.getLoads(dataset.id);
    if (loads && !loads.problem && !dataset.sourceUrl && THEMES[dataset.id]) {
      loads.failed('catalog', new Error('No archive'));
    }
  }


  /**
   * Schedule any data requests needed to cover the current map view.
   * For a dataset whose archive wasn't found, this looks for it in the catalog again, when it's time.
   * @param  template - template to load tiles for, or the datasetID of a registered dataset
   * @param  datasetID - optional datasetID to identify this source by
   * @param  options - what's known about the source, if anything (used when it's first seen)
   */
  public override loadTiles(template: string, datasetID?: DatasetID, options: VTSourceOptions = {}): void {
    const gfx = this.context.systems.gfx;   // optional

    const dataset = this._datasets.get(template);
    const theme = dataset && THEMES[dataset.id];
    if (!dataset || dataset.sourceUrl || !theme) {
      super.loadTiles(template, datasetID, options);
      return;
    }

    const loads = this.getLoads(dataset.id)!;
    if (!loads.begin('catalog')) return;

    this._loadStacCatalogAsync().then(() => {
      const url = this._pmtilesUrls.get(theme);
      if (url) {
        dataset.sourceUrl = url;
        loads.succeeded('catalog');
        gfx?.immediateRedraw('rapid');   // (the next frame asks for the tiles)
      } else {
        loads.failed('catalog', new Error('No archive'));
      }
    });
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
    // They're matched against OpenStreetMap unless the user turns it off: Overture has much of what
    // OSM has (some of it from OSM), and what's mapped already isn't offered.

    const places = new RapidDataset(this.context, {
      id: 'overture-places',
      serviceID: 'overture',
      idField: 'id',
      conflated: true,
      conflation: conflationSettings({ rules: matchRulesFor('things') }),   // (they have no house number or street)
      categories: ['overture', 'places'],
      color: '#00ffff',   // pure cyan
      dataUsed: ['overture', 'Overture Places'],
      sourceUrl: this._pmtilesUrls.get('places'),
      itemUrl: 'https://docs.overturemaps.org/guides/places/',
      licenseUrl: 'https://docs.overturemaps.org/attribution/',
      labelStringID: 'rapid_menu.overture.places.label',
      descriptionStringID: 'rapid_menu.overture.places.description',
      // Places that Overture isn't sure of, or that have closed, aren't offered (the user can change it)
      clean: cleanSettings({ leaveOut: ['double(source.confidence) < 0.7', 'source.operating_status == "permanently_closed"'] })
    });

    const buildings = new RapidDataset(this.context, {
      id: 'overture-buildings',
      serviceID: 'overture',
      idField: 'id',
      conflated: true,
      conflation: conflationSettings({ rules: matchRulesFor('buildings') }),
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
      conflated: true,
      conflation: conflationSettings({ rules: [...matchRulesFor('roads'), ...matchRulesFor('footways')] }),   // (they come with sidewalks and paths)
      categories: ['overture', 'tomtom', 'roads', 'featured'],
      color: '#00ffff',  // pure cyan
      dataUsed: ['overture', 'TomTom'],
      sourceUrl: this._pmtilesUrls.get('transportation'),
      itemUrl: 'https://docs.overturemaps.org/guides/transportation/',
      licenseUrl: 'https://docs.overturemaps.org/attribution/',
      labelStringID: 'rapid_menu.overture.tomtom_roads.label',
      descriptionStringID: 'rapid_menu.overture.tomtom_roads.description',
      // A segment that's a sidewalk, then a crossing, then a sidewalk again is three ways in OSM
      clean: cleanSettings({ cutByStretch: true })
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

}
