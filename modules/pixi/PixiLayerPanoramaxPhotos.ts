import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { photoDataID } from '../core/PhotoSystem.ts';
import { PixiFeatureLine } from './PixiFeatureLine.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { scaleLinear, type ScaleLinear } from 'd3-scale';

import type { Extent } from '../geo/Extent.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PanoramaxImage } from '../services/PanoramaxService.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Viewport } from '../geo/Viewport.ts';


const MINZOOM = 12;
const PANORAMAX_PURPLE = 0xb26dd7;
const SELECTED = 0xffee00;

const LINESTYLE: Partial<MatchedStyle> = {
  casing: { opacity: 0 },  // disable
  stroke: { opacity: 0.7, width: 4, color: PANORAMAX_PURPLE }
};

const MARKERSTYLE: Partial<MatchedStyle> = {
  marker: { color: PANORAMAX_PURPLE, opacity: 0.8, image: 'mediumCircle' },
  viewfield: { color: PANORAMAX_PURPLE, opacity: 0.7, image: 'viewfield', angles: [], scale: 1.0 }
};

const fovWidthInterp: ScaleLinear<number, number> = scaleLinear([90, 10], [1.3, 0.7]);
const fovLengthInterp: ScaleLinear<number, number> = scaleLinear([90, 10], [0.7, 1.5]);


/**
 * This class renders the Panoramax map data - photo markers and sequences.
 * Sequences are drawn from zoom 12, and the photos once the map is zoomed in to 15,
 * where Panoramax's tiles have them.
 */
export class PixiLayerPanoramaxPhotos extends AbstractPixiLayer {

  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'panoramax';
    this.useBatches = true;

    // Make sure the event handlers have `this` bound correctly
    this._dirtyCurrentPhoto = this._dirtyCurrentPhoto.bind(this);

    if (this.supported) {
      const panoramax = this.context.services.panoramax!;
      panoramax.on('bearingChanged', this._dirtyCurrentPhoto);
      panoramax.on('fovChanged', this._dirtyCurrentPhoto);
    }
  }


  /**
   * If we are interacting with the 360° viewer (turning / zooming),
   * dirty the current photo so its view cone gets redrawn
   */
  protected _dirtyCurrentPhoto(): void {
    const photos = this.context.systems.photos;

    const currPhotoID = photos?.currPhotoID;
    if (!currPhotoID || photos.currPhotoLayerID !== this.id) return;  // shouldn't happen, the user is moving this layer's photo

    // (A feature is bound to its data by data ID, like `mapillary-images:123`, not by the photo's ID)
    this.dirtyData(photoDataID(this.id, currPhotoID));
    this.gfx.immediateRedraw(this.id);
  }


  /**
   * Whether the Layer's service exists
   * @return `true` if the Panoramax service is registered
   */
  public get supported(): boolean {
    return !!this.context.services.panoramax;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service first.
   * @return `true` if the layer is enabled
   */
  public get enabled(): boolean {
    return this._enabled;
  }
  /** Enables or disables this layer; starts the Panoramax service when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val: boolean) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const panoramax = this.context.services.panoramax;
    if (val && panoramax) {
      panoramax.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Filters the photo markers by the current date range and photo-type settings.
   * (Panoramax's tiles don't say who took a photo, so there's no username filter.)
   * @param markers - all markers
   * @return markers with filtering applied
   */
  public filterMarkers(markers: PanoramaxImage[]): PanoramaxImage[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();
    const showFlatPhotos = photos.showsPhotoType('flat');
    const showPanoramicPhotos = photos.showsPhotoType('panoramic');

    return markers.filter(marker => {
      const props = marker.props;
      if (marker.id === photos.currPhotoID) return true;  // always show current image - Rapid#1512

      if (!showFlatPhotos && !props.isPano) return false;
      if (!showPanoramicPhotos && props.isPano) return false;

      if (props.captured_at) {
        const timestamp = new Date(props.captured_at).getTime();
        if (fromTimestamp && fromTimestamp > timestamp) return false;
        if (toTimestamp && toTimestamp < timestamp) return false;
      }

      return true;
    });
  }


  /**
   * Filters the sequences by the current date range and photo-type settings.
   * @param sequences - all sequences
   * @return sequences with filtering applied
   */
  public filterSequences(sequences: GeoJSONData[]): GeoJSONData[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();
    const showFlatPhotos = photos.showsPhotoType('flat');
    const showPanoramicPhotos = photos.showsPhotoType('panoramic');

    return sequences.filter(sequence => {
      const props = sequence.props;
      if (!showFlatPhotos && !props.isPano) return false;
      if (!showPanoramicPhotos && props.isPano) return false;

      const capturedAt = props.captured_at;
      if (typeof capturedAt === 'string') {
        const timestamp = new Date(capturedAt).getTime();
        if (fromTimestamp && fromTimestamp > timestamp) return false;
        if (toTimestamp && toTimestamp < timestamp) return false;
      }

      return true;
    });
  }


  /**
   * Renders the Panoramax photo markers and sequences for this frame.
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param extents - Where to gather the data, in world coordinates (see `_gatherExtents`)
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const panoramax = this.context.services.panoramax;
    if (!panoramax?.started) return;

    // Sequences under the markers: each kind in a container of its own, so their batches are in that order
    const parentContainer = this._spatialContainer('streetview', this.id);
    const sequencesContainer = this._childContainer(parentContainer, 'sequences', 0);
    const markersContainer = this._childContainer(parentContainer, 'markers', 1);
    const sequences = this.filterSequences(this._gatherIn(extents, extent => panoramax.getSequences(extent)));
    const markers = this.filterMarkers(this._gatherIn(extents, extent => panoramax.getImages(extent)));

    // render sequences
    for (const d of sequences) {
      for (let i = 0; i < d.geoms.parts.length; i++) {
        const part = d.geoms.parts[i];

        // Check that this part has coordinates and is a LineString
        if (!part.world || part.type !== 'LineString') continue;

        const featureID = `${this.layerID}-sequence-${d.id}-${i}`;
        let feature = this.features.get(featureID);

        if (!feature) {
          feature = new PixiFeatureLine(this, featureID);
          feature.style = LINESTYLE;
        }

        // If sequence data has changed, replace it.
        if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
          feature.geometry = part;
          feature.data = d;
        }

        this.syncFeatureClasses(feature);
        this.updateFeature(feature, frame, viewport, sequencesContainer);
        this.retainFeature(feature, frame);
      }
    }

    // render markers
    for (const d of markers) {
      const part = d.geoms.parts[0];

      // Check that this part has coordinates and is a Point
      if (!part.world || part.type !== 'Point') continue;

      const featureID = `${this.layerID}-photo-${d.id}`;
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
        // Start with default style, and apply adjustments
        const style: Partial<MatchedStyle> = structuredClone(MARKERSTYLE);
        const ca = d.props.ca;

        if (feature.hasClass('selectphoto')) {  // selected photo style
          style.viewfield!.image = 'viewfield';
          style.viewfield!.opacity = 1;
          style.viewfield!.color = SELECTED;
          style.marker!.color = SELECTED;

          // A 360° photo's view cone follows where the user looks in the viewer
          const viewer = d.props.isPano ? panoramax.viewer : null;
          if (viewer) {
            const yaw = viewer.getYaw() ?? 0;
            const fov = viewer.getHfov() ?? 90;
            style.viewfield!.angles = [(ca ?? 0) + yaw];
            style.viewfield!.scale = [2 * fovWidthInterp(fov), 2 * fovLengthInterp(fov)];
          } else {
            style.viewfield!.angles = Number.isFinite(ca) ? [ca as number] : [];
            style.viewfield!.scale = 2.0;
          }

        } else {
          style.viewfield!.angles = Number.isFinite(ca) ? [ca as number] : [];  // ca = camera angle
          style.viewfield!.image = d.props.isPano ? 'pano' : 'viewfield';

          if (feature.hasClass('highlightphoto')) {  // highlighted photo style
            style.viewfield!.opacity = 1;
            style.viewfield!.color = SELECTED;
            style.marker!.color = SELECTED;
          }
        }

        feature.style = style;
      }

      this.updateFeature(feature, frame, viewport, markersContainer);
      this.retainFeature(feature, frame);
    }
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`):
   * Panoramax's photos and sequences.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'panoramax-images' || spatialID === 'panoramax-sequences';
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const panoramax = this.context.services.panoramax;
    const viewZoom = viewport.transform.zoom;
    if (!this.enabled || !panoramax?.started || viewZoom < MINZOOM) return;

    panoramax.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered
    this.renderMarkers(frame, viewport, extents);
  }

}
