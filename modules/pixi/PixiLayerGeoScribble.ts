import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeatureLine } from './PixiFeatureLine.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';

import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Viewport } from '../geo/Viewport.ts';

const CUSTOM_COLOR = 0x2eff2e;


/**
 * This class renders "geoscribbles" that should be 'drawn over' the map.
 * Originally from the EveryDoor folks - reference: https://github.com/Zverik/every_door/issues/197
 * This data comes from API at https://geoscribble.osmz.ru/docs#/default/scribbles_scribbles_get.
 */
export class PixiLayerGeoScribble extends AbstractPixiLayer {
  /** The Pixi container holding all scribble feature containers */
  public scribblesContainer: PIXI.Container | null;

  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'geoscribble';
    this.useBatches = true;

    this.scribblesContainer = null;
  }


  /**
   * Whether the Layer's service exists
   * @return  `true` if the GeoScribble service is registered
   */
  public get supported() {
    return !!this.context.services.geoscribble;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service.
   * @return  `true` if the layer is enabled
   */
  public get enabled() {
    return this._enabled;
  }
  /** Enables or disables the layer; disabling forces `val` to false when not supported.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val: boolean) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const context = this.context;
    const service = context.services.geoscribble;
    if (val && service) {
      service.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Every Layer should have a reset function to replace any Pixi objects and internal state.
   */
  public reset() {
    super.reset();   // released the old container

    this.scribblesContainer = this._spatialContainer('basemap', this.id);
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`):
   * GeoScribble's scribbles.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'geoscribble';
  }


  /**
   * Render the geojson custom data
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    if (!this.enabled) return;

    const service = this.context.services.geoscribble;
    if (!service) return;
    service.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered

    const geoData: GeoJSONData[] = this._gatherIn(extents, extent => service.getData(extent));

    // Determine which renderer(s) to use for each feature
    // No polygons will be returned by the service, so we don't need to consider those types.
    const lines = geoData.filter(d => d.geoms.parts.some(part => part.type === 'LineString'));
    const points = geoData.filter(d => d.geoms.parts.some(part => part.type === 'Point'));

    this.renderLines(frame, viewport, lines);
    this.renderPoints(frame, viewport, points);
  }


  /**
   * @param props - The GeoJSONData properties object, may contain:
   * `thin`   (boolean)
   * `dashed` (boolean)
   * `color`  (hex code string like `#FFEECC`)
   * `style`  One of: "scribble", "eraser", "road", "track", "footway", "path", "cycleway", "cycleway_shared",
   *          "wall", "fence", "power", "stream", "drain", etc.
   * @return  A style object that can be given to the pixi renderer
   */
  public getLineStyle(props: Record<string, unknown>): Partial<MatchedStyle> {
    const color = props.color ? new PIXI.Color(props.color as string).toNumber() : CUSTOM_COLOR;
    const isThin = props.thin;
    const isDashed = props.dashed;

    return {
      stroke: {
        color: color,
        opacity: 0.7,
        width: isThin ? 4 : 8,
        dash: isDashed ? (isThin ? [12, 6] : [24, 12]) : undefined
      },
      label: {
        color: color
      }
    } as Partial<MatchedStyle>;
  }


  /**
   * Renders the GeoScribble line features for this frame.
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param lines - Array of line data
   */
  public renderLines(frame: RenderFrame, viewport: Viewport, lines: GeoJSONData[]): void {
    const scribblesContainer = this.scribblesContainer;
    if (!scribblesContainer) return;   // (made in `reset()`)

    // (Lines under points: each kind in a container of its own, so their batches are in that order)
    const parentContainer = this._childContainer(scribblesContainer, 'lines', 0);

    for (const d of lines) {
      const lineStyle = this.getLineStyle(d.properties);
      const dataID = d.id;
      const parts = d.geoms.parts;

      for (let i = 0; i < parts.length; ++i) {
        // Check that this part has coordinates and is a LineString
        const part = parts[i];
        if (!part.world || part.type !== 'LineString') continue;

        const featureID = `${this.layerID}-${dataID}-${i}`;
        let feature = this.features.get(featureID) as PixiFeatureLine | undefined;

        // If feature existed before as a different type, recreate it.
        if (feature && feature.type !== 'LineString') {
          feature.destroy();
          feature = undefined;
        }

        if (!feature) {
          feature = new PixiFeatureLine(this, featureID);
          feature.style = lineStyle;
        }

        // If data has changed.. Replace it.
        if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
          feature.label = (d.properties.text as string) || null;
          feature.geometry = part;
          feature.data = d;
        }

        this.syncFeatureClasses(feature);
        this.updateFeature(feature, frame, viewport, parentContainer);
        this.retainFeature(feature, frame);
      }
    }
  }


  /**
   * Renders the GeoScribble point features for this frame.
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param points - Array of point data
   */
  public renderPoints(frame: RenderFrame, viewport: Viewport, points: GeoJSONData[]): void {
    const scribblesContainer = this.scribblesContainer;
    if (!scribblesContainer) return;   // (made in `reset()`)

    const parentContainer = this._childContainer(scribblesContainer, 'points', 1);

    const pointStyle: Partial<MatchedStyle> = {
      marker: { color: CUSTOM_COLOR, image: 'largeCircle' },
      icon: { color: CUSTOM_COLOR, image: 'maki-circle-stroked' },
      label: { color: CUSTOM_COLOR }
    };

    for (const d of points) {
      const dataID = d.id;
      const parts = d.geoms.parts;

      for (let i = 0; i < parts.length; ++i) {
        // Check that this part has coordinates and is a Point
        const part = parts[i];
        if (!part.world || part.type !== 'Point') continue;

        const featureID = `${this.layerID}-${dataID}-${i}`;
        let feature = this.features.get(featureID) as PixiFeaturePoint | undefined;

        // If feature existed before as a different type, recreate it.
        if (feature && feature.type !== 'Point') {
          feature.destroy();
          feature = undefined;
        }

        if (!feature) {
          feature = new PixiFeaturePoint(this, featureID);
          feature.style = pointStyle;
        }

        // If data has changed.. Replace it.
        if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
          feature.label = (d.properties.text as string) || null;
          feature.geometry = part;
          feature.data = d;
        }

        this.syncFeatureClasses(feature);
        this.updateFeature(feature, frame, viewport, parentContainer);
        this.retainFeature(feature, frame);
      }
    }
  }

}
