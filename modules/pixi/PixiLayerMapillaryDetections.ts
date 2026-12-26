import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';

import type { Extent } from '../geo/Extent.ts';
import type { MarkerData } from '../data/MarkerData.ts';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Viewport } from '../geo/Viewport.ts';

const MINZOOM = 12;
const MAPILLARY_GREEN = 0x05cb63;
const SELECTED = 0xffee00;


/**
 * This class renders Mapillary detected object markers.
 */
export class PixiLayerMapillaryDetections extends AbstractPixiLayer {

  /**
   * @param  scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'mapillary-detections';
    this.useBatches = true;
  }


  /**
   * Whether the Layer's service exists
   * @return  `true` if the Mapillary service is registered
   */
  public get supported() {
    return !!this.context.services.mapillary;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service first.
   * @return  `true` if the layer is enabled
   */
  public get enabled() {
    return this._enabled;
  }
  /** Enables or disables this layer; starts the Mapillary service when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const context = this.context;
    const mapillary = context.services.mapillary;
    if (val && mapillary) {
      mapillary.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Filters the detection markers by the current date range.
   * @param  markers - all markers
   * @return markers with filtering applied
   */
  public filterMarkers(markers: MarkerData[]): MarkerData[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();

    return markers.filter(marker => {
      const seenAt = marker.props.first_seen_at;
      if (typeof seenAt !== 'number' && typeof seenAt !== 'string') return true;

      const timestamp = new Date(seenAt).getTime();
      if (fromTimestamp && fromTimestamp > timestamp) return false;
      if (toTimestamp && toTimestamp < timestamp) return false;

      return true;
    });
  }


  /**
   * Renders the Mapillary detection markers for this frame.
   * @param  frame    -  The frame being rendered
   * @param  viewport -  Pixi viewport to use for rendering
   * @param extents - Where to gather the data, in world coordinates (see `_gatherExtents`)
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const context = this.context;
    const schema = context.systems.schema!;

    const mapillary = context.services.mapillary;
    if (!mapillary?.started) return;

    const parentContainer = this._spatialContainer('qa', this.id);

    let markers = this._gatherIn(extents, extent => mapillary.getData('detections', extent));
    markers = this.filterMarkers(markers);

    for (const d of markers) {
      const dataID = d.id;
      const part = d.geoms.parts[0];

      // Check that this part has coordinates and is a Point
      if (!part.world || part.type !== 'Point') continue;

      const featureID = `${this.layerID}-detection-${dataID}`;
      let feature = this.features.get(featureID);

      if (!feature) {
        feature = new PixiFeaturePoint(this, featureID);
      }

      if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
        feature.geometry = part;
        feature.data = d;
      }

      this.syncFeatureClasses(feature);

      if (feature.dirty) {
        const isSelected = feature.hasClass('selectdetection');
        const presetID = mapillary.getDetectionPresetID(d.props.value as string);
        const preset = presetID ? schema.getScope('osm').presets.get(presetID) : undefined;
        const iconName = preset?.props?.icon || 'fas-question';

        const style: Partial<MatchedStyle> = {
          marker: {
            color: 0x000000,
            image: 'xlargeCircle'
          },
          icon: {
            color: isSelected ? SELECTED : MAPILLARY_GREEN,
            image: iconName,
            size: 16
          }
        };

        feature.style = style;
      }

      this.updateFeature(feature, frame, viewport, parentContainer);
      this.retainFeature(feature, frame);
    }
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`):
   * Mapillary's detections, other than traffic signs.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'mapillary-detections';
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param  frame    -  The frame being rendered
   * @param  viewport -  Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const mapillary = this.context.services.mapillary;
    const viewZoom = viewport.transform.zoom;
    if (!this.enabled || !mapillary?.started || viewZoom < MINZOOM) return;

    mapillary.loadTiles('detections');
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered
    this.renderMarkers(frame, viewport, extents);
  }

}

