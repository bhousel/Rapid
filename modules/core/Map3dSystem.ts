import { AbstractSystem } from './AbstractSystem.ts';
import { Color } from 'pixi.js';
import { geomPolygonContainsPolygon } from '../geo/geom.ts';
import { numWrap } from '../geo/number.ts';
import { RAD2DEG } from '../geo/constants.ts';
import { select } from 'd3-selection';
import { utilCDNPath } from '../util/dependencies.ts';
import { utilCmd } from '../util/cmd.ts';
import { vecEqual } from '../geo/vector.ts';

import type { Context } from '../Context.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { Vec2 } from '../geo/types.ts';
import type {
  Map as MapLibreMap,
  GeoJSONSource,
  LayerSpecification,
  DataDrivenPropertyValueSpecification
} from 'maplibre-gl';
import type * as MapLibreGL from 'maplibre-gl';

/** The MapLibre library module, loaded at runtime */
type MapLibreModule = typeof MapLibreGL;


const SELECTION_COLOR = '#01d4fa';


/**
 * `Map3dSystem` wraps an instance of MapLibre viewer
 * and maintains the map state and style specification.
 *
 * Properties available:
 * - `maplibre` - the MapLibre map instance
 */
export class Map3dSystem extends AbstractSystem {

  /** The MapLibre map instance */
  public maplibre: MapLibreMap | null = null;
  /** The DOM container ID for the 3D map */
  public readonly containerID: string = 'map3d_container';

  /** Memoized promise for loading the MapLibre library */
  protected _loadPromise: Promise<MapLibreModule> | null = null;
  /** Keyboard shortcut strings (populated during startAsync) */
  protected _keys: string[] | null = null;
  /** Whether the 3D map viewer is shown (for this session only) */
  protected _visible: boolean;

  // The 3d Map will stay close to the main map, but with an offset zoom and rotation
  /** Zoom offset: 3D map zoom = main map zoom − `_zDiff` */
  protected _zDiff = 3;     // by default, 3dmap will be at main zoom - 3
  /** Bearing offset: 3D map bearing = main map bearing + `_bDiff` (degrees) */
  protected _bDiff = 0;     // by default, 3dmap bearing will match main map bearing
  /** Version counter of the main map at the last 3D-map sync (used to debounce redraws) */
  protected _lastv: number | null = null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'map3d';
    this.autoStart = false;
    this.requiredDependencies = new Set<SystemID>(['assets', 'editor', 'gfx', 'map', 'network', 'ui']);
    this.optionalDependencies = new Set<SystemID>(['l10n', 'styles', 'urlhash', 'scheduler']);
    this._visible = false;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._map3dmoved = this._map3dmoved.bind(this);
    this._setupKeybinding = this._setupKeybinding.bind(this);

    this.redraw = this.redraw.bind(this);
    this.deferredRedraw = this.deferredRedraw.bind(this);
    this.toggle = this.toggle.bind(this);

    this._getAreaLayer = this._getAreaLayer.bind(this);
    this._getBuildingLayer = this._getBuildingLayer.bind(this);
    this._getRoadStrokeLayer = this._getRoadStrokeLayer.bind(this);
    this._getRoadCasingLayer = this._getRoadCasingLayer.bind(this);
    this._getRoadSelectedLayer = this._getRoadSelectedLayer.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const l10n = context.systems.l10n;
    const urlhash = context.systems.urlhash;

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          l10n?.initAsync(),
          urlhash?.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        l10n?.on('localechange', this._setupKeybinding);
        this._setupKeybinding();
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    const context = this.context;
    const gfx = context.systems.gfx!;
    const ui = context.systems.ui!;

    const prerequisites = Promise.all([
      ui.startAsync(),    // wait for UI to be started, so the container will exist
      this._loadMapLibreAsync()
    ]);

    return this._startPromise = prerequisites
      .then(([, maplibregl]): Promise<void> => {
        const maplibre = this.maplibre = new maplibregl.Map({
          container: this.containerID,
          minZoom: 12,
          pitch: 60,
          scrollZoom: { around: 'center' },
          style: {
            version: 8,
            sources: {},
            layers: [{
              id: 'background-layer',
              type: 'background',
              layout: { 'visibility': 'visible' },
              paint: { 'background-color': 'white' }
            }]
          }
        });

        // Setup event handlers..
        gfx.on('draw', this.deferredRedraw);  // respond to changes in the main map
        gfx.on('move', this.deferredRedraw);
        maplibre.on('move', this._map3dmoved);   // respond to changes in the 3d map
        maplibre.on('moveend', this._map3dmoved);

        // Add zoom and rotation controls to the map.
        const navOptions = { showCompass: true, showZoom: true, visualizePitch: false };
        maplibre.addControl(new maplibregl.NavigationControl(navOptions));

        return new Promise<void>(resolve => {
          maplibre.on('load', () => {
            maplibre.setLight({
              anchor: 'viewport',
              color: '#ff00ff',
              position: [1, 200, 30],
              intensity: 0.3,
            });

            // Setup Sources.. Empty for now, we will fill them in later
            const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
            maplibre.addSource('osmareas', { type: 'geojson', data: EMPTY });
            maplibre.addSource('osmroads', { type: 'geojson', data: EMPTY });
            maplibre.addSource('osmbuildings', {type: 'geojson', data: EMPTY });

            // Layers need to be added in 'painter's algorithm' order, so the stuff on the bottom goes first!
            maplibre.addLayer(this._getAreaLayer());
            maplibre.addLayer(this._getRoadSelectedLayer());
            maplibre.addLayer(this._getRoadCasingLayer());
            maplibre.addLayer(this._getRoadStrokeLayer());
            maplibre.addLayer(this._getBuildingLayer());

            this._started = true;
            this.redraw();
            resolve(undefined);
          });
        });
      })
      .catch(err => {
        if (err instanceof Error) console.error(err); // eslint-disable-line no-console
        this._startPromise = null;
      });
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return  Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    this.context.systems.scheduler?.cancel('map3d-redraw');
    return Promise.resolve();
  }


  /**
   * set/get whether the 3d viewer is visible, for this session
   * @return  `true` if the 3D map viewer is currently visible
   */
  public get visible(): boolean {
    return this._visible;
  }

  /** Shows or hides the 3D map viewer.
   * It isn't written to the url: a link's `map3d=true` stays there only until the viewer is hidden,
   * and then it's dropped (see `API.md`).
   * @param val - `true` to show the viewer, `false` to hide it
   */
  public set visible(val: boolean) {
    const context = this.context;
    const urlhash = context.systems.urlhash;

    this._visible = val;
    const urlMap3d = urlhash?.getParam('map3d');
    if (urlMap3d !== undefined && (urlMap3d === 'true') !== val) {
      urlhash?.setParam('map3d', null);
    }

    if (val) {   // show it
      this.startAsync()  // start it up, if we haven't already
        .then(() => {
          context.container().select(`#${this.containerID}`)
            .style('display', 'block')
            .style('opacity', '0')
            .transition()
            .duration(200)
            .style('opacity', '1');
        });

    } else {   // hide it
      // Expect the MapLibre container to exist already, it's created by `UiMap3dViewer.js`
      // If it doesn't exist, this will return a null selection, and that's ok too.
      const $mlcontainer = context.container().select(`#${this.containerID}`);
      $mlcontainer
        .transition()
        .duration(200)
        .style('opacity', '0')
        .on('end', () => $mlcontainer.style('display', 'none'));
    }
  }


  /**
   * If visible, make invisible.  If invisible, make visible.
   * @param  e - triggering event (if any)
   */
  public toggle(e?: Event): void {
    e?.preventDefault();
    this.visible = !this.visible;
  }


  /**
   * This sets up the keybinding, replacing existing if needed
   */
  protected _setupKeybinding(): void {
    const context = this.context;
    const keyboard = context.systems.keyboard!;
    const l10n = this.context.systems.l10n;

    if (Array.isArray(this._keys)) {
      keyboard.global.off(this._keys);
    }

    this._keys = [utilCmd('⌘' + l10n?.t('shortcuts.command.toggle_3dmap.key'))];
    keyboard.global.on(this._keys, this.toggle);
  }


  /**
   * Load the MapLibre CSS file into the document head, and import the MapLibre JS module
   * @return  Promise resolved with the MapLibre module when both files have been loaded
   */
  protected _loadMapLibreAsync(): Promise<MapLibreModule> {
    if (this._loadPromise) return this._loadPromise;

    const context = this.context;
    const assets = context.systems.assets!;
    const network = context.systems.network!;

    // Tell the AssetSystem what to load..
    // MapLibre v6 is published as an ES module only, and its worker is a separate module.
    const latestPath = utilCDNPath('maplibre-gl', 'dist');
    const localPath = 'data/modules/maplibre-gl';

    assets.registerAsset('maplibre_css', {
      latest: `${latestPath}/maplibre-gl.css`,
      local:  `${localPath}/maplibre-gl.css`
    });
    assets.registerAsset('maplibre_js', {
      latest: `${latestPath}/maplibre-gl.mjs`,
      local:  `${localPath}/maplibre-gl.mjs`
    });
    assets.registerAsset('maplibre_worker', {
      latest: `${latestPath}/maplibre-gl-worker.mjs`,
      local:  `${localPath}/maplibre-gl-worker.mjs`
    });

    // `import()` resolves a relative path against this script, not the page, so make the URLs absolute.
    const baseURI = globalThis.document?.baseURI;
    const jsURL = new URL(assets.getAssetURL('maplibre_js'), baseURI).href;
    const workerURL = new URL(assets.getAssetURL('maplibre_worker'), baseURI).href;

    const loadCSS = new Promise<void>((resolve, reject) => {
      select('head').selectAll('#rapideditor-maplibre-css')
        .data([0])
        .enter()
        .append('link')
        .attr('id', 'rapideditor-maplibre-css')
        .attr('rel', 'stylesheet')
        .attr('crossorigin', 'anonymous')
        .attr('href', assets.getAssetURL('maplibre_css'))
        .on('load', () => resolve())
        .on('error', reject);
    });

    const loadJS = import(jsURL) as Promise<MapLibreModule>;

    // MapLibre would start its worker from a blob that statically imports `maplibre-gl-worker.mjs`,
    // but our CSP has 'strict-dynamic', which blocks static imports in a worker started from a blob.
    // So fetch the worker ourselves, and give MapLibre a blob of its code (the worker imports nothing).
    const loadWorker = network.fetchRaw(workerURL)
      .then(response => {
        if (!response.ok) throw new Error(`MapLibre worker: ${response.status} ${response.statusText}`);
        return response.text();
      })
      .then(code => URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));

    return this._loadPromise = Promise.all([loadCSS, loadJS, loadWorker])
      .then(([, maplibregl, workerBlobURL]) => {
        maplibregl.setWorkerUrl(workerBlobURL);
        return maplibregl;
      });
  }


  /**
   * Redraw the 3d map
   */
  public redraw(): void {
    if (!this.visible) return;
    this.updateViewport();
    this.updateData();
  }


  /**
   * Redraw after a delay.
   * Uses `throttle` to avoid performing redraws too frequently.
   */
  public deferredRedraw(): void {
    const scheduler = this.context.systems.scheduler;
    if (scheduler) {
      scheduler.throttle('map3d-redraw', () => this.redraw(), { ms: 50 });
    } else {
      this.redraw();
    }
  }


  /**
   * Adjust the 3d map to follow the main map, applying any zoom and rotation offsets.
   */
  public updateViewport(): void {
    const context = this.context;
    const maplibre = this.maplibre;
    const viewport = context.viewport;
    const transform = viewport.transform;

    if (!this.visible) return;
    if (!maplibre) return;                   // called too early?
    if (maplibre.isMoving()) return;         // already moving for other reasons (user interaction?)
    if (viewport.v === this._lastv) return;  // main map view hasn't changed
    this._lastv = viewport.v;

    // Why a '-' here?  Because "bearing" is the angle that the user points, not the angle that north points.
    const bearing = numWrap(-transform.r * RAD2DEG, 0, 360);

    maplibre.jumpTo({
      center: viewport.centerLoc(),
      bearing: bearing - this._bDiff,
      zoom: transform.zoom - this._zDiff
    });
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    const urlhash = this.context.systems.urlhash;

    // map3d
    // `map3d=true` shows the viewer (`map3d=false` hides it)
    // (Not if it was dropped since, by a change made while the same url was being read.
    // When `map3d` goes away, the viewer stays as it is.)
    const newMap3d = currParams.get('map3d');
    if (newMap3d !== undefined && newMap3d !== prevParams.get('map3d') && urlhash?.getParam('map3d') === newMap3d) {
      if (this._visible !== (newMap3d === 'true')) {
        this.visible = (newMap3d === 'true');
      }
    }
  }


  /**
   * Respond to changes in the 3d map, for example if the user interacts with it.
   * Update zoom and bearing offsets from main map, and recenter the main map if needed.
   */
  protected _map3dmoved(): void {
    const context = this.context;
    const maplibre = this.maplibre;
    const map = context.systems.map;
    const viewport = context.viewport;
    const transform = viewport.transform;

    if (!maplibre) return;      // called too early?
    if (!this._lastv) return;   // haven't positioned the map yet (it may be at null island), Rapid#1441
    if (!map) return;           // map system not available

    const mlCenter = maplibre.getCenter();
    const mlCenterLoc: Vec2 = [mlCenter.lng, mlCenter.lat];
    const mlZoom = maplibre.getZoom();
    const mlBearing = maplibre.getBearing();

    const mainCenterLoc = viewport.centerLoc();
    const mainZoom = transform.zoom;
    // Why a '-' here?  Because "bearing" is the angle that the user points, not the angle that north points.
    const mainBearing = numWrap(-transform.rotation * RAD2DEG, 0, 360);

    this._zDiff = mainZoom - mlZoom;
    this._bDiff = mainBearing - mlBearing;

    // Recenter main map, if 3dmap center moved
    if (!vecEqual(mainCenterLoc, mlCenterLoc, 1e-6)) {
      map.center(mlCenterLoc);
    }
  }


  /**
   * Collect features in view, filter them according to what we want to show,
   * then update the data in the 3d map.
   */
  public updateData(): void {
    if (!this.visible) return;
    if (!this.maplibre) return;   // called too soon?

    const context = this.context;
    const editor = context.systems.editor;
    if (!editor) return;

    const entities = editor.intersects();
    const noRelationEnts = entities.filter((entity: OsmEntity) => !entity.id.startsWith('r'));

    const highways = noRelationEnts.filter((entity: OsmEntity) => {
      const tags = Object.keys(entity.tags).filter(tagname => tagname.startsWith('highway'));
      return tags.length > 0;
    });

    const buildings = noRelationEnts.filter((entity: OsmEntity) => {
      const tags = Object.keys(entity.tags).filter(tagname => tagname.startsWith('building'));
      return tags.length > 0;
    });

    const areas = noRelationEnts.filter((entity: OsmEntity) => {
      const tags = Object.keys(entity.tags).filter(tagname =>
        tagname.startsWith('landuse') ||
        tagname.startsWith('leisure') ||
        tagname.startsWith('natural') ||
        tagname.startsWith('area')
      );
      return tags.length > 0;
    });

    this._updateRoadData(highways);
    this._updateBuildingData(buildings);
    this._updateAreaData(areas);
  }


  /**
   * Rebuilds the GeoJSON source feeding the 3D building layer from the given entities.
   * @param entities - OSM entities to consider for building extrusions
   */
  protected _updateBuildingData(entities: OsmEntity[]): void {
    const context = this.context;
    const editor = context.systems.editor;
    if (!editor) return;
    const graph = editor.staging.graph!;
    const selectedIDs = context.selectedIDs();

    const buildingFeatures = [];
    for (const entity of entities) {
      const geoJSON = entity.asGeoJSON(graph);
      if (geoJSON?.type !== 'Feature') continue;
      const geom = geoJSON.geometry;
      if (geom?.type !== 'Polygon' && geom?.type !== 'MultiPolygon') continue;

      // If the building isn't a 'part', check its nodes.
      // If any of THEM have a 'building part' as a way, and if that part is
      // wholly contained in the footprint of this building, then we need to
      // hide this building.
      // Only perform this step if there are relatively few buildings to show,
      // as this is a very expensive algorithm to run
      if (!entity.tags['building:part'] && entities.length < 250) {
        let touchesBuildingPart = false;
        const wayEntity = entity as any;  // Buildings are OsmWays with nodes property

        for (const node of wayEntity.nodes) {
          const parents = graph.parentWays(graph.hasEntity(node) as any);
          for (const way of parents) {
            if (way.tags['building:part'] && geomPolygonContainsPolygon(wayEntity.nodes.map((n: string) => (graph.hasEntity(n) as any).loc), way.nodes.map((n: string) => (graph.hasEntity(n) as any).loc))) {
              touchesBuildingPart = true;
              break;
            }
          }
        }

        if (touchesBuildingPart) {
          continue;
        }
      }

      const newFeature: GeoJSON.Feature = {
        type: 'Feature',
        properties: {
          extrude: true,
          selected: selectedIDs.includes(entity.id).toString(),
          min_height: entity.tags.min_height ? parseFloat(String(entity.tags.min_height)) : 0,
          height: parseFloat(String(entity.tags.height || (Number(entity.tags['building:levels']) * 3) || 0))
        },
        geometry: geom
      };

      buildingFeatures.push(newFeature);
    }

    const buildingSource = this.maplibre?.getSource('osmbuildings') as GeoJSONSource | undefined;
    if (buildingSource) {
      buildingSource.setData({
        type: 'FeatureCollection',
        features: buildingFeatures
      });
    }
  }


  /**
   * Rebuilds the GeoJSON source feeding the 3D area layer from the given entities.
   * @param entities - OSM entities to consider for area fills
   */
  protected _updateAreaData(entities: OsmEntity[]): void {
    const context = this.context;
    const editor = context.systems.editor;
    if (!editor) return;
    const graph = editor.staging.graph;
    const styles = context.systems.styles;
    const selectedIDs = context.selectedIDs();

    const areaFeatures = [];
    for (const entity of entities) {
      const geoJSON = entity.asGeoJSON(graph);
      if (geoJSON?.type !== 'Feature') continue;
      const geom = geoJSON.geometry;
      if (geom?.type !== 'Polygon' && geom?.type !== 'MultiPolygon') continue;

      // Use default colors if styles system not available
      let fillColor = '#cccccc';
      let strokeColor = '#888888';
      if (styles) {
        const style = styles.styleMatch(entity.tags, entity.geometry(graph), 'osm');
        fillColor = new Color(style.fill.color).toHex();
        strokeColor = new Color(style.stroke.color).toHex();
      }

      const newFeature: GeoJSON.Feature = {
        type: 'Feature',
        properties: {
          selected: selectedIDs.includes(entity.id).toString(),
          fillcolor: fillColor,
          strokecolor: strokeColor
        },
        geometry: geom
      };

      areaFeatures.push(newFeature);
    }

    const areaSource = this.maplibre?.getSource('osmareas') as GeoJSONSource | undefined;
    if (areaSource) {
      areaSource.setData({
        type: 'FeatureCollection',
        features: areaFeatures
      });
    }
  }


  /**
   * Rebuilds the GeoJSON source feeding the 3D road layers from the given entities.
   * @param entities - OSM entities to consider for road lines
   */
  protected _updateRoadData(entities: OsmEntity[]): void {
    const context = this.context;
    const editor = context.systems.editor;
    if (!editor) return;
    const graph = editor.staging.graph;
    const styles = context.systems.styles;
    const selectedIDs = context.selectedIDs();

    const roadFeatures = [];
    for (const entity of entities) {
      const geoJSON = entity.asGeoJSON(graph);
      if (geoJSON?.type !== 'Feature') continue;
      const geom = geoJSON.geometry;
      if (geom?.type !== 'LineString') continue;

      // Use default colors if styles system not available
      let casingColor = '#444444';
      let strokeColor = '#ffffff';
      if (styles) {
        const style = styles.styleMatch(entity.tags, entity.geometry(graph), 'osm');
        casingColor = new Color(style.casing.color).toHex();
        strokeColor = new Color(style.stroke.color).toHex();
      }

      const newFeature: GeoJSON.Feature = {
        type: 'Feature',
        properties: {
          selected: selectedIDs.includes(entity.id).toString(),
          highway: entity.tags.highway,
          casingColor: casingColor,
          strokeColor: strokeColor
        },
        geometry: geom
      };

      roadFeatures.push(newFeature);
    }

    const roadSource = this.maplibre?.getSource('osmroads') as GeoJSONSource | undefined;
    if (roadSource) {
      roadSource.setData({
        type: 'FeatureCollection',
        features: roadFeatures
      });
    }
  }


  /**
   * Returns a maplibre layer style specification that appropriately styles 3D buildings using
   * data-driven styling for selected features. Features with no height data are drawn as flat polygons.
   * @return  The maplibre fill-extrusion layer specification for buildings
   */
  protected _getBuildingLayer(): LayerSpecification {
    return {
      id: 'building-layer',
      type: 'fill-extrusion',
      source: 'osmbuildings',
      layout: {},
      paint: {
        'fill-extrusion-color': [
          'match',
          ['get', 'selected'],
          'true',
          SELECTION_COLOR,
          '#e06e5f'   /* Regular building 'red' color */
        ],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-base': ['get', 'min_height'],
        'fill-extrusion-opacity': 0.85
      }
    };
  }


  /**
   * Returns a maplibre layer style specification that appropriately styles areas.
   * @return  The maplibre fill layer specification for areas
   */
  protected _getAreaLayer(): LayerSpecification {
    return {
      id: 'area-layer',
      type: 'fill',
      source: 'osmareas',
      layout: {},
      paint: {
        'fill-color': ['get', 'fillcolor'],
        'fill-outline-color': ['get', 'strokecolor'],
        'fill-opacity': 0.5
      }
    };
  }


  /**
   * Returns a maplibre layer style specification that widens the road casing to be just above the stroke.
   * @return  The maplibre line layer specification for road casing
   */
  protected _getRoadCasingLayer(): LayerSpecification {
    return {
      id: 'road-casing-layer',
      type: 'line',
      source: 'osmroads',
      layout: {
        'line-cap': 'butt',
        'line-join': 'round',
        visibility: 'visible'
      },
      paint: {
        'line-color': ['get', 'casingColor'],
        'line-width': this._getLineWidth(6)
      }
    };
  }


  /**
   * Returns a maplibre layer style specification that appropriately styles a wide extra casing around any selected roads.
   * Also uses the same 'selected' color as the building layer.
   * @return  The maplibre line layer specification for selected roads
   */
  protected _getRoadSelectedLayer(): LayerSpecification {
    return {
      id: 'road-selected-layer',
      type: 'line',
      source: 'osmroads',
      layout: {
        'line-cap': 'butt',
        'line-join': 'round',
        visibility: 'visible'
      },
      paint: {
        'line-color': SELECTION_COLOR,
        'line-opacity': ['match', ['get', 'selected'], 'true', 0.75, 0],
        'line-width': this._getLineWidth(12)
      }
    };
  }


  /**
   * Returns a maplibre layer style specification that appropriately styles the road stroke to be just thinner than the casing.
   * Also uses the same stroke color as the main OSM styling.
   * @return  The maplibre line layer specification for road strokes
   */
  protected _getRoadStrokeLayer(): LayerSpecification {
    return {
      id: 'road-stroke-layer',
      type: 'line',
      source: 'osmroads',
      layout: {
        'line-cap': 'butt',
        'line-join': 'round',
        visibility: 'visible'
      },
      paint: {
        'line-color': ['get', 'strokeColor'],
        'line-opacity': [
          'match',
          ['get', 'highway'],
          'unclassified',
          0.8,
          'service',
          0.2,
          1
        ],
        'line-width': this._getLineWidth(4)
      }
    };
  }


  /**
   * Returns a line width interpolator, to scale the line width based on zoom.
   * @param  baseWidth - the base width in pixels
   * @return  A data-driven line-width expression keyed on zoom and highway class
   */
  protected _getLineWidth(baseWidth: number): DataDrivenPropertyValueSpecification<number> {
    return [
      'interpolate',
      ['exponential', 2],
      ['zoom'],
      5,
      0.5,
      16,
      [
        'match',
        ['get', 'highway'],
        ['motorway', 'trunk', 'primary'],
        baseWidth * 2,
        ['secondary', 'unclassified'],
        Math.floor(0.75 * baseWidth * 2),
        ['tertiary'],
        Math.floor(0.75 * baseWidth * 2) - 1,
        ['minor', 'service', 'track', 'footway', 'pedestrian', 'cycleway'],
        baseWidth,
        baseWidth,
      ],
      20,
      [
        'match',
        ['get', 'highway'],
        ['motorway', 'trunk', 'primary'],
        baseWidth * 2.5,
        ['secondary', 'unclassified'],
        baseWidth * 2.5,
        ['tertiary'],
        baseWidth * 2.5,
        ['minor', 'service', 'track', 'footway', 'pedestrian', 'cycleway'],
        baseWidth * 2,
        baseWidth * 2,
      ],
    ];
  }

}
