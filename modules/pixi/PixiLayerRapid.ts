import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeatureLine } from './PixiFeatureLine.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { PixiFeaturePolygon } from './PixiFeaturePolygon.ts';
import { AbstractData, GeoJSONData, OsmEntity, OsmNode, OsmWay } from '../data/index.ts';
import { GeometryPart } from '../lib/GeometryPart.ts';
import { parsePieceID } from '../core/ConflationSystem.ts';
import { splitDataID } from '../data/dataID.ts';

import type { AbstractPixiFeature } from './AbstractPixiFeature.ts';
import type { ConflationResult, ConflationStatus, LineRun } from '../core/ConflationSystem.ts';
import type { Geometry } from '../lib/Geometry.ts';
import type { Extent, Viewport } from '@rapid-sdk/math';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { OsmTags } from '../data/types.ts';
import type { VectorTileService } from '../services/VectorTileService.ts';


/** Minimum zoom level where Rapid data is rendered */
const MINZOOM = 12;

// Opacity of already-mapped features, when the dataset shows them.
// Unused while the muted style in `_lineStyle` is commented out.
// const MATCHED_OPACITY = 0.35;

/** Collected data from services, sorted by geometry type */
interface RenderData {
  points: AbstractData[];
  vertices: Set<AbstractData>;
  lines: AbstractData[];
  polygons: AbstractData[];
}


/**
 * This class renders Rapid map data.
 * Rapid allows users to work with third party datasets external to OpenStreetMap.
 * These datasets may be derived from authorative sources or AI-detected suggestions.
 */
export class PixiLayerRapid extends AbstractPixiLayer {

  /**
   * What each feature was last drawn from: its conflation result, the run it draws, or `null`.
   * When this changes, the feature is rebuilt.
   */
  protected _drawnFrom: WeakMap<AbstractPixiFeature, ConflationResult | LineRun | null>;

  /** The roads that each road end that's drawn belongs to (see `_gatheredInBox`) */
  protected _roadsOf: Map<DataID, Set<DataID>>;


  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'rapid';
    this.useBatches = true;
    this._enabled = true;     // Rapid features should be enabled by default
    this._drawnFrom = new WeakMap<AbstractPixiFeature, ConflationResult | LineRun | null>();
    this._roadsOf = new Map<DataID, Set<DataID>>();

    // Conflation results change when OSM data changes or when a dataset's rules change.
    const conflation = this.context.systems.conflation;   // optional
    // (Only this layer draws them, so the other layers can keep their features.)
    conflation?.on('conflationchange', () => this.gfx.deferredRedraw(this.id));

//// shader experiment:
//this._uniforms = {
// u_resolution: [300.0, 300.0],
// u_time: 0.0,
// tint: new Float32Array([1, 1, 1, 1]),
// translationMatrix: new PIXI.Matrix(),
// default: this.gfx.renderer.plugins.batch._shader.uniformGroup
//};
//
//const vert = `
//precision highp float;
//attribute vec2 aVertexPosition;
//
//uniform mat3 projectionMatrix;
//uniform mat3 translationMatrix;
//
//void main(void) {
//  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
//}
//`;
//
//const frag =`
//// varying vec2 vTextureCoord;
//// uniform sampler2D uSampler;
//// void main() {
////   // gl_FragColor *= texture2D(uSampler, vTextureCoord);
////  gl_FragColor = vec4(gl_FragCoord.x/1000.0, gl_FragCoord.y/1000.0, 0.0, 1.0);
//// }
////
//// https://thebookofshaders.com/examples/?chapter=proceduralTexture
//// Title: Cellular Noise
//
//#ifdef GL_ES
//precision mediump float;
//#endif
//
//uniform vec2 u_resolution;
//uniform float u_time;
//uniform vec4 tint;
//
//vec2 random2(vec2 p) {
//  return fract(sin(vec2(dot(p,vec2(127.1,311.7)),dot(p,vec2(269.5,183.3))))*u_time);
//}
//
//float cellular(vec2 p) {
//  vec2 i_st = floor(p);
//  vec2 f_st = fract(p);
//  float m_dist = 10.;
//  for (int j=-1; j<=1; j++ ) {
//    for (int i=-1; i<=1; i++ ) {
//      vec2 neighbor = vec2(float(i),float(j));
//      vec2 point = random2(i_st + neighbor);
//      point = 0.5 + 0.5*sin(6.2831*point);
//      vec2 diff = neighbor + point - f_st;
//      float dist = length(diff);
//      if ( dist < m_dist ) {
//        m_dist = dist;
//      }
//    }
//  }
//  return m_dist;
//}
//
//void main() {
//  vec4 magenta = vec4(218.0/255.0, 38.0/255.0, 211.0/255.0, 0.7);
//  vec2 st = gl_FragCoord.xy / u_resolution.xy;
//  st.x *= u_resolution.x / u_resolution.y;
//  st *= 10.0;
//
//  float v = cellular(st);
//  gl_FragColor = vec4(vec3(v),1.0) * magenta;
//}
//`;
//
//this._customshader = new PIXI.Shader.from(vert, frag, this._uniforms);
  }


  /**
   * Whether the Layer's service exists
   * @return  `true` if at least one Rapid data service is registered
   */
  public get supported(): boolean {
    // return true if any of these are installed
    const services = this.context.services;
    return !!(services.mapwithai || services.esri || services.overture || services.vectortile);
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the services first.
   * @return  `true` if the layer is enabled
   */
  public get enabled(): boolean {
    return this._enabled;
  }
  /** Enables or disables this layer; starts all configured Rapid data services when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val: boolean) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const context = this.context;
    const esri = context.services.esri;
    const mapwithai = context.services.mapwithai;
    const overture = context.services.overture;
    const vectortile = context.services.vectortile;

    // This code is written in a way that we can work with whatever
    // data-providing services are installed.
    const services: any[] = [];
    if (esri)      services.push(esri);
    if (mapwithai) services.push(mapwithai);
    if (overture)  services.push(overture);
    if (vectortile) services.push(vectortile);

    if (val && services.length) {
      Promise.all(services.map(service => service.startAsync()))
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Whether this Layer draws the given data: a dataset's data, or a piece of one of its lines.
   * @param dataID - The data ID, e.g. `fbRoads:w-1`
   * @return `true` if the data has a dataset's spatial ID
   */
  public drawsData(dataID: DataID): boolean {
    return !!this._datasetFor(dataID);
  }


  /**
   * Makes sure this Layer shows the given data: turns the Layer on, and turns on its dataset.
   * @param dataID - The data ID
   */
  public showData(dataID: DataID): void {
    const rapid = this.context.systems.rapid!;

    this.enabled = true;
    const ds = this._datasetFor(dataID);
    if (ds && !rapid.enabledDatasetIDs.has(ds.id)) {
      rapid.enableDatasets(ds.id);
    }
  }


  /**
   * Returns the dataset whose spatial ID the given data has (a piece of a line is in the line's dataset).
   * @param dataID - The data ID
   * @return The dataset, or `undefined` if the data isn't a dataset's
   */
  protected _datasetFor(dataID: DataID): RapidDataset | undefined {
    const rapid = this.context.systems.rapid;
    if (!rapid) return undefined;

    const [spatialID] = splitDataID(parsePieceID(dataID)?.dataID ?? dataID);
    for (const ds of rapid.catalog.values()) {
      if (ds.spatialID === spatialID) return ds;
    }
    return undefined;
  }


  /**
   * Every Layer should have a reset function to replace any Pixi objects and internal state.
   */
  public reset(): void {
    super.reset();   // releases each dataset's containers; `renderDataset()` makes them again as needed
    this._roadsOf.clear();
  }


  /**
   * Lets a dataset's feature forget what drawing and matching computed for its shape, once the layer
   * has forgotten its features (see `AbstractPixiLayer._trimData`): about 2.2 KB a building, which
   * stayed forever before (Dec 2026). A feature from a file or Esri has a geometry of its own; one
   * from MapWithAI is an OSM entity, whose shape is its dataset's graph's, so it's left alone.
   * @param data - The data
   */
  protected override _trimData(data: AbstractData): void {
    if (data instanceof GeoJSONData) {
      data.geoms.trim();
    }
  }


  /**
   * Whether a pass would gather a feature's data in the cull box (see `AbstractPixiLayer.cullLater`):
   * if any feature of its data reaches in (a road from MapWithAI is an OSM entity, whose shape is
   * its dataset's graph's, and one part), and a road's end while any road of its does, as a pass
   * draws it.
   * @param feature - A feature outside the box
   * @param _box - The cull box
   * @param anyReaches - Whether any feature of some data reaches into the box
   * @return `true` if the feature belongs in the box
   */
  protected override _gatheredInBox(feature: AbstractPixiFeature, _box: Extent, anyReaches: (dataID: DataID) => boolean): boolean {
    const dataID = this._featureHasData.get(feature.id);
    if (!dataID) return false;
    if (anyReaches(dataID)) return true;
    for (const roadID of this._roadsOf.get(dataID) ?? []) {
      if (anyReaches(roadID)) return true;
    }
    return false;
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`): an
   * enabled dataset's. (A dataset's vector tiles are kept in one cache, named by the dataset.)
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    const rapid = this.context.systems.rapid;
    if (!rapid) return false;

    for (const ds of rapid.datasets.values()) {
      if (!rapid.enabledDatasetIDs.has(ds.id)) continue;
      if (ds.spatialID === spatialID) return true;
    }
    return false;
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const conflation = this.context.systems.conflation;   // optional
    const rapid = this.context.systems.rapid!;
    const viewZoom = viewport.transform.zoom;
    if (!this.enabled || viewZoom < MINZOOM) return;

// shader experiment
//const offset = this.gfx.pixi.stage.position;
//const transform = this.gfx.pixi.stage.worldTransform;
//this._uniforms.translationMatrix = transform.clone().translate(-offset.x, -offset.y);
//this._uniforms.u_time = frame/10;

    const datasets = [...rapid.datasets.values()].filter(ds => rapid.enabledDatasetIDs.has(ds.id));   // (on the menu, and checked)
    const view = viewport.visibleExtent();
    for (const ds of datasets) {
      this._loadTiles(ds, viewZoom, view);
    }

    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered

    // A pass asks for the conflation result of everything it gathers (`resultSoon`), so what the
    // last pass asked for and still waits for can go: the view may have left it behind.
    // (Not when this gathers only a part of the cull box: the rest is still wanted.)
    if (!this._catchingUp) {
      conflation?.forgetWanted(this.id);
    }

    for (const ds of datasets) {
      this.renderDataset(ds, frame, viewport, extents);
    }
  }


  /**
   * Asks a dataset's service for the tiles of data that cover the view (on every frame), or starts
   * loading a dataset that Rapid loads itself, if the view reaches it (`RapidDataset.loadIfInView`).
   * Neither happens while the map is zoomed out too far to show the data (see `render`).
   * @param ds - RapidDataset Object
   * @param viewZoom - The view's zoom
   * @param view - The view, in WGS84 coordinates
   */
  protected _loadTiles(ds: RapidDataset, viewZoom: number, view: Extent): void {
    const context = this.context;
    if (!ds.serviceID) {
      ds.loadIfInView(view);
      return;
    }

    const service = context.services[ds.serviceID] as any;  // 'mapwithai', 'esri', 'overture', 'vectortile'
    if (!service?.started) return;

    if (viewZoom >= 15) {  // avoid firing off too many API requests
      service.loadTiles(ds.id);
    }
  }


  /**
   * Render any data we have in some extents (`_loadTiles` asks for more).
   * @param ds - RapidDataset Object
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param extents - Where to gather the data, in world coordinates (see `_gatherExtents`)
   */
  public renderDataset(ds: RapidDataset, frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const rapid = context.systems.rapid!;

    const service = context.services[ds.serviceID] as any;  // 'mapwithai', 'esri', 'overture', 'vectortile'
    if (ds.serviceID && !service?.started) return;

    // Gather data
    const renderData: RenderData = {
      points: [],
      vertices: new Set<OsmNode>(),
      lines: [],
      polygons: []
    };

    /* Facebook MapWithAI */
    if (ds.serviceID === 'mapwithai') {
      const mapwithai = context.services.mapwithai!;

      // Gather data in the extents - we only want OsmWays here
      const dsGraph = mapwithai.graph(ds.id);
      const entities = this._gatherIn(extents, extent => mapwithai.getData(ds.id, extent))
        .filter((entity: OsmEntity) => entity.type === 'way' && !rapid.isAcceptedOrIgnored(entity.dataID)) as OsmWay[];

      // MapWithAIService gives us roads and buildings together,
      // so filter further according to which dataset we're drawing
      if (ds.id === 'fbRoads' || ds.id === 'rapid_intro_graph') {
        renderData.lines = entities.filter((d: OsmWay) => d.geometry(dsGraph) === 'line' && !!d.tags.highway) as OsmWay[];

        // Gather endpoint vertices, we will render these also
        for (const way of renderData.lines as OsmWay[]) {
          const first = dsGraph.entity(way.first() as EntityID) as OsmNode;
          const last = dsGraph.entity(way.last() as EntityID) as OsmNode;
          renderData.vertices.add(first);
          renderData.vertices.add(last);
          for (const end of [first, last]) {      // (they're shown while a road of theirs is)
            let roads = this._roadsOf.get(end.dataID);
            if (!roads) {
              roads = new Set<DataID>();
              this._roadsOf.set(end.dataID, roads);
            }
            roads.add(way.dataID);
          }
        }

      } else {  // Legacy: Microsoft or Esri buildings retrieved through the MapWithAI conflation service
        renderData.polygons = entities.filter((d: OsmWay) => d.geometry(dsGraph) === 'area');
      }

    /* ESRI ArcGIS */
    } else if (ds.serviceID === 'esri') {
      const esri = context.services.esri!;

      // Gather data in the extents
      for (const d of this._gatherIn(extents, extent => esri.getData(ds.id, extent))) {   // GeoJSONData, one geometry each
        if (rapid.isAcceptedOrIgnored(d.dataID)) continue;

        const type = d.geoms.parts[0]?.type;
        if (type === 'Point') {
          renderData.points.push(d);
        } else if (type === 'LineString') {
          renderData.lines.push(d);
        } else if (type === 'Polygon') {
          renderData.polygons.push(d);
        }
      }

    /* Overture, and the PMTiles archives that asset files define */
    } else if (ds.serviceID === 'overture' || ds.serviceID === 'vectortile') {
      const vectortile = context.services[ds.serviceID] as VectorTileService;
      const data = this._gatherIn(extents, extent => vectortile.getData(ds.id, extent));   // GeoJSONData
      for (const d of data) {
        if (rapid.isAcceptedOrIgnored(d.dataID)) continue;

        if (d.geoms.parts.some(part => part.type === 'Polygon')) {
          renderData.polygons.push(d);
        }
        if (d.geoms.parts.some(part => part.type === 'LineString')) {
          renderData.lines.push(d);
        }

        // (TomTom Roads' points at every junction are left out by `OvertureService._skipLayers`.)
        if (d.geoms.parts.some(part => part.type === 'Point')) {
          renderData.points.push(d);
        }
      }

    /* Custom */
    /* for now, custom data needs to be a data file at a url that is loaded with Rapid starts up */
    /* (this includes datasets from asset files without a serviceID) */
    } else if (!ds.serviceID) {
      const spatial = this.context.systems.spatial!;
      const data = this._gatherIn(extents, extent => spatial.getVisibleItems(ds.spatialID, extent)).map(hit => hit.contents as GeoJSONData);
      for (const d of data) {
        if (rapid.isAcceptedOrIgnored(d.dataID)) continue;

        if (d.geoms.parts.some(part => part.type === 'Polygon')) {
          renderData.polygons.push(d);
        }
        if (d.geoms.parts.some(part => part.type === 'LineString')) {
          renderData.lines.push(d);
        }
        if (d.geoms.parts.some(part => part.type === 'Point')) {
          renderData.points.push(d);
        }
      }
    }

    // Hide already-mapped points and areas.
    // (Lines are handled in `renderLines`, because a partly mapped line is drawn as its runs.)
    // A result that isn't worked out yet is `undefined`, and the feature is drawn until it is, like
    // one whose OSM data isn't loaded: `conflationchange` asks for another pass when more are known.
    if (conflation && !ds.conflation.showMatched) {
      const isMatched = (d: AbstractData) => conflation.resultSoon(ds, d, this.id)?.status === 'matched';
      renderData.points = renderData.points.filter(d => !isMatched(d));
      renderData.polygons = renderData.polygons.filter(d => !isMatched(d));
    }

    // The dataset's containers, see `design/scene.md`
    const basemapContainer = this._spatialContainer('basemap', ds.spatialID);
    const polygonsContainer = this._childContainer(basemapContainer, 'polygons', 0);
    const linesContainer = this._childContainer(basemapContainer, 'lines', 1);
    const pointsContainer = this._spatialContainer('points', ds.spatialID);

    this.renderPolygons(polygonsContainer, ds, renderData, frame, viewport);
    this.renderLines(linesContainer, ds, renderData, frame, viewport);
    this.renderPoints(pointsContainer, ds, renderData, frame, viewport);
  }


  /**
   * Renders the polygon features for the given Rapid dataset.
   * @param parentContainer
   * @param dataset
   * @param data
   * @param frame
   * @param viewport
   */
  public renderPolygons(
    parentContainer: PIXI.Container,
    dataset: RapidDataset,
    data: RenderData,
    frame: RenderFrame,
    viewport: Viewport
  ): void {
    const color = new PIXI.Color(dataset.color);
    const l10n = this.context.systems.l10n!;

    for (const d of data.polygons) {
      const parts = this._geometry(dataset, d).parts;
      for (let i = 0; i < parts.length; ++i) {
        const part = parts[i];
        const featureID = `${this.layerID}-${dataset.id}-${d.id}-${i}`;
        let feature = this.features.get(featureID);

        if (!part.world) continue;  // invalid?

        if (!feature) {
          feature = new PixiFeaturePolygon(this, featureID);
        }

        // Changed data is a new object, with a new shape (a split way's survivor gains nodes)
        if (feature.data !== d || feature.geometry !== part) {
          feature.geometry = part;
          const area = part.world.extent.area();
          feature.container.zIndex = -area;      // sort by area descending (small things above big things)
          feature.data = d;
        }

        this.syncFeatureClasses(feature);

        if (feature.dirty) {
          const colorNum = color.toNumber();
          const style: Partial<MatchedStyle> = {
            label: { color: colorNum },
            fill: { color: colorNum },
          };

          const tags = this._getTags(d);
          feature.style = style;
          feature.label = l10n.displayName(tags);
          this.updateFeature(feature, frame, viewport, parentContainer);
        }

        this.retainFeature(feature, frame);
      }
    }
  }


  /**
   * Renders the line features for the given Rapid dataset.
   * If conflation is on for the dataset, already-mapped lines are hidden (or muted), lines that need
   * review are highlighted, and partly mapped lines are drawn as their separate runs.
   * @param parentContainer - The Pixi container to draw the lines into
   * @param dataset - The Rapid dataset being drawn
   * @param data - The dataset's data in view, sorted by geometry type
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public renderLines(
    parentContainer: PIXI.Container,
    dataset: RapidDataset,
    data: RenderData,
    frame: RenderFrame,
    viewport: Viewport
  ): void {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const l10n = context.systems.l10n!;

    const colorNum = new PIXI.Color(dataset.color).toNumber();
    const showMatched = dataset.conflation.showMatched;

    for (const d of data.lines) {
      // A line is drawn as its runs unless its one run is the line itself (one with its own data:
      // see `LineRun.datum`). That includes a line the user has acted
      // on part of (what's left of it), or all of it (no runs, so nothing is drawn).
      const result = conflation?.resultSoon(dataset, d, this.id);
      const runs = result?.runs;
      const isSource = runs?.length === 1 && !runs[0].datum;
      if (runs && !isSource) {
        this._renderRuns(parentContainer, dataset, d, runs, frame, viewport);
        continue;
      }

      const status = result?.status;
      if (status === 'matched' && !showMatched) continue;

      const parts = this._geometry(dataset, d).parts;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const featureID = `${this.layerID}-${dataset.id}-${d.id}-${i}`;
        let feature = this.features.get(featureID) as PixiFeatureLine | undefined;

        if (!part.world) continue;  // invalid?

        if (!feature) {
          feature = new PixiFeatureLine(this, featureID);
        }

        // Changed data is a new object, with a new shape (a split way's survivor gains nodes)
        if (feature.data !== d || feature.geometry !== part) {
          feature.geometry = part;
          feature.data = d;
        }

        // Restyle if the conflation result has changed since this feature was drawn.
        const drawnFrom = result ?? null;
        if (this._drawnFrom.get(feature) !== drawnFrom) {
          this._drawnFrom.set(feature, drawnFrom);
          feature.dirty = true;
        }

        this.syncFeatureClasses(feature);

        if (feature.dirty) {
          const tags = this._getTags(d);
          const style = this._lineStyle(colorNum, status);

          if (d instanceof OsmWay) {
            const way = d as OsmWay;
            if (way.isOneWay()) {
              style.lineMarker ??= {};
              const isAlternating = (tags.oneway === 'alternating' || tags.oneway === 'reversible');
              style.lineMarker.image = isAlternating ? 'twoway' : 'oneway';
              // (An arrow shows the way of travel: back along a way tagged `oneway=-1`.)
              if (!isAlternating && way.isOneWayBackward()) {
                style.lineMarker.scale = [-1, 1];
              }
            } else {
              delete style.lineMarker;
            }
            if (way.isSided()) {
              style.sidedMarker ??= {};
              style.sidedMarker.image = 'sided';
            } else {
              delete style.sidedMarker;
            }
          }

          feature.style = style;
          feature.label = l10n.displayName(tags);
          this.updateFeature(feature, frame, viewport, parentContainer);
        }

        this.retainFeature(feature, frame);
      }
    }
  }


  /**
   * Draws a partly mapped (or partly accepted, or trimmed) line as its separate runs, one feature per run.
   * Each run is bound to its own data (`LineRun.datum`), so selecting it selects just that stretch, and
   * accepting or ignoring it acts on just that stretch. That includes an already-mapped run, which is
   * drawn when the dataset shows them.
   * @param parentContainer - The Pixi container to draw the runs into
   * @param dataset - The Rapid dataset being drawn
   * @param d - The line's data
   * @param runs - The line's runs, in order
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  protected _renderRuns(
    parentContainer: PIXI.Container,
    dataset: RapidDataset,
    d: AbstractData,
    runs: LineRun[],
    frame: RenderFrame,
    viewport: Viewport
  ): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const colorNum = new PIXI.Color(dataset.color).toNumber();
    const showMatched = dataset.conflation.showMatched;

    // (Runs that the user already accepted or ignored aren't here, see `ConflationSystem._conflateLine`.)
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      if (run.status === 'matched' && !showMatched) continue;

      const featureID = `${this.layerID}-${dataset.id}-${d.id}-run${i}`;
      let feature = this.features.get(featureID) as PixiFeatureLine | undefined;

      if (!feature) {
        feature = new PixiFeatureLine(this, featureID);
      }

      // Results are recomputed after edits, so the run at this index may have changed.
      // Each run is bound to its own data, so it can be selected, accepted and ignored on its own.
      if (this._drawnFrom.get(feature) !== run) {
        this._drawnFrom.set(feature, run);
        const part = new GeometryPart(context);
        part.setData({ type: 'LineString', coordinates: run.coords });
        feature.geometry = part;
        feature.data = run.datum ?? d;
        feature.dirty = true;
      }

      this.syncFeatureClasses(feature);

      if (feature.dirty) {
        feature.style = this._lineStyle(colorNum, run.status);
        feature.label = l10n.displayName(this._getTags(d));
        this.updateFeature(feature, frame, viewport, parentContainer);
      }

      this.retainFeature(feature, frame);

      // What the run's joins trim off its ends isn't added with it, so it's drawn like an already-mapped
      // stretch, when the dataset shows those: all of the line can be seen then. It belongs to the run
      // (it's in its range), so it selects the run. It gets no halo or glow of its own, though: those
      // go around what accepting the run would add, and they end where the run joins.
      if (!showMatched) continue;
      const trimmedOffs = [run.trimmedStart, run.trimmedEnd];
      for (let j = 0; j < trimmedOffs.length; j++) {
        const coords = trimmedOffs[j];
        if (!coords) continue;

        const trimmedID = `${featureID}-trimmed${j}`;
        let trimmed = this.features.get(trimmedID) as PixiFeatureLine | undefined;
        if (!trimmed) {
          trimmed = new PixiFeatureLine(this, trimmedID);
        }

        if (this._drawnFrom.get(trimmed) !== run) {
          this._drawnFrom.set(trimmed, run);
          const part = new GeometryPart(context);
          part.setData({ type: 'LineString', coordinates: coords });
          trimmed.geometry = part;
          trimmed.data = run.datum ?? d;
          trimmed.dirty = true;
        }

        if (trimmed.dirty) {
          trimmed.style = this._lineStyle(colorNum, 'matched');
          this.updateFeature(trimmed, frame, viewport, parentContainer);
        }

        this.retainFeature(trimmed, frame);
      }
    }
  }


  /**
   * Returns the style for a Rapid line, depending on its conflation status.
   * @param colorNum - The dataset's color
   * @param status - The line's (or run's) conflation status, if conflation is on
   * @return The style
   */
  protected _lineStyle(colorNum: number, status?: ConflationStatus): Partial<MatchedStyle> {
// for now, don't adjust style per conflation status
//    if (status === 'matched') {   // only drawn if the dataset shows already-mapped features
//      return {
//        casing: { opacity: 0 },
//        stroke: { color: colorNum, width: 3, opacity: MATCHED_OPACITY, cap: 'round', join: 'round' },
//        label: { color: colorNum, opacity: MATCHED_OPACITY }
//      };
//    }
    return {
      casing: { color: 0x444444, width: 5, cap: 'round', join: 'round' },
      stroke: { color: colorNum, width: 3, cap: 'round', join: 'round' },
      label: { color: colorNum }
    };
  }


  /**
   * Renders the point features for the given Rapid dataset.
   * @param parentContainer
   * @param dataset
   * @param data
   * @param frame
   * @param viewport
   */
  public renderPoints(
    parentContainer: PIXI.Container,
    dataset: RapidDataset,
    data: RenderData,
    frame: RenderFrame,
    viewport: Viewport
  ): void {
    const color = new PIXI.Color(dataset.color);
    const l10n = this.context.systems.l10n!;

    const colorNum = color.toNumber();
    const pointStyle: Partial<MatchedStyle> = {
      marker: { color: colorNum, image: 'largeCircle' },
      icon: { color: colorNum, image: 'maki-circle-stroked' },
      label: { color: colorNum }
    };
    const vertexStyle: Partial<MatchedStyle> = {
      marker: { color: colorNum, image: 'smallCircle' },
      label: { color: colorNum }
    };

    for (const d of data.points) {
      const featureID = `${this.layerID}-${dataset.id}-${d.id}`;
      let feature = this.features.get(featureID) as PixiFeaturePoint | undefined;

      const part = this._geometry(dataset, d).parts[0];
      if (!part?.world) continue;  // invalid?

      if (!feature) {
        feature = new PixiFeaturePoint(this, featureID);
        feature.labelAvoid = true;   // labels keep clear of it
      }

      if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
        feature.geometry = part;
        feature.data = d;
      }

      this.syncFeatureClasses(feature);

      if (feature.dirty) {
        const tags = this._getTags(d);
        feature.style = pointStyle;

        feature.label = l10n.displayName(tags);

        // experiment: label addresses
        const housenumber = tags['addr_unit'] ?? tags['addr_housenumber'];
        if (!feature.label && housenumber) {
          feature.label = housenumber;
        }

        this.updateFeature(feature, frame, viewport, parentContainer);
      }

      this.retainFeature(feature, frame);
    }

    for (const d of data.vertices) {
      const featureID = `${this.layerID}-${d.id}`;
      let feature = this.features.get(featureID) as PixiFeaturePoint | undefined;

      const part = this._geometry(dataset, d).parts[0];
      if (!part?.world) continue;  // invalid?

      if (!feature) {
        feature = new PixiFeaturePoint(this, featureID);
        feature.labelAvoid = true;   // labels keep clear of it
        feature.allowInteraction = false;   // vertices in this layer don't actually need to be interactive
      }

      if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
        feature.geometry = part;
        feature.data = d;
      }

      this.syncFeatureClasses(feature);

      if (feature.dirty) {
        const tags = this._getTags(d);
        feature.style = vertexStyle;
        feature.label = l10n.displayName(tags);

        // experiment: label addresses
        const housenumber = tags['addr_unit'] ?? tags['addr_housenumber'];
        if (!feature.label && housenumber) {
          feature.label = housenumber;
        }
        this.updateFeature(feature, frame, viewport, parentContainer);
      }

      this.retainFeature(feature, frame);
    }
  }


  /**
   * Returns the geometry of a Rapid feature.
   * OSM entities (from the MapWithAI service) are read through their dataset's graph, not staging.
   * Other data (GeoJSONData) has no graph and carries its own.
   * @param dataset - The Rapid dataset that the feature belongs to
   * @param d - The feature's data
   * @return Its Geometry
   */
  protected _geometry(dataset: RapidDataset, d: AbstractData): Geometry {
    const context = this.context;
    const mapwithai = context.services.mapwithai;

    if (d instanceof OsmEntity && mapwithai) {
      return mapwithai.graph(dataset.id).geometry(d);
    }
    return d.geoms;
  }


  /**
   * Gathers an object that looks like OsmTags from the given data.
   * @param d  The data entity (will be an OsmEntity or a GeoJSONData)
   */
  protected _getTags(d: AbstractData): OsmTags {
    if (d instanceof OsmEntity) {   // entities already have tags
      return d.tags;
    } else if (d instanceof GeoJSONData) {
      const name = d.properties['@name'];
      if (typeof name === 'string') {
        return { name };
      }
    }
    return {};
  }
}
