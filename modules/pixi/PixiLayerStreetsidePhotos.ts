import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { makeDataID } from '../data/dataID.ts';
import { photoDataID } from '../core/PhotoSystem.ts';
import { PixiFeatureLine } from './PixiFeatureLine.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { scaleLinear, type ScaleLinear } from 'd3-scale';

import type { Extent } from '../geo/Extent.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { MarkerData } from '../data/MarkerData.ts';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Viewport } from '../geo/Viewport.ts';


const MINZOOM = 12;
const STREETSIDE_TEAL = 0x0fffc4;
const SELECTED = 0xffee00;

const LINESTYLE: Partial<MatchedStyle> = {
  casing: { opacity: 0 },  // disable
  stroke: { opacity: 0.7, width: 4, color: STREETSIDE_TEAL }
};

const MARKERSTYLE: Partial<MatchedStyle> = {
  marker: { color: STREETSIDE_TEAL, opacity: 0.8, image: 'mediumCircle' },
  viewfield: { color: STREETSIDE_TEAL, opacity: 0.7, image: 'viewfield', angles: [], scale: 1.0 }
};

const fovWidthInterp: ScaleLinear<number, number> = scaleLinear([90, 10], [1.3, 0.7]);
const fovLengthInterp: ScaleLinear<number, number> = scaleLinear([90, 10], [0.7, 1.5]);



/**
 * This class renders the Bing Streetside map data - photo markers and traces.
 */
export class PixiLayerStreetsidePhotos extends AbstractPixiLayer {

  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'streetside';
    this.useBatches = true;

    // Make sure the event handlers have `this` bound correctly
    this._dirtyCurrentPhoto = this._dirtyCurrentPhoto.bind(this);

    if (this.supported) {
      const streetside = this.context.services.streetside!;
      streetside.on('bearingChanged', this._dirtyCurrentPhoto);
      streetside.on('fovChanged', this._dirtyCurrentPhoto);
    }
  }


  /**
   * If we are interacting with the viewer (zooming / panning),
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
   * @return  `true` if the Streetside service is registered
   */
  public get supported() {
    return !!this.context.services.streetside;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service first.
   * @return  `true` if the layer is enabled
   */
  public get enabled() {
    return this._enabled;
  }
  /** Enables or disables this layer; starts the Streetside service when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const context = this.context;
    const streetside = context.services.streetside;
    if (val && streetside) {
      streetside.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Filters the photo markers by the current date range, username, and photo-type settings.
   * @param markers - all markers
   * @return markers with filtering applied
   */
  public filterMarkers(markers: MarkerData[]): MarkerData[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();
    const usernames = photos.usernames;
    const showFlatPhotos = photos.showsPhotoType('flat');
    const showPanoramicPhotos = photos.showsPhotoType('panoramic');

    return markers.filter(marker => {
      const props = marker.props;
      if (marker.id === photos.currPhotoID) return true;  // always show current image - Rapid#1512

      if (!showFlatPhotos && !props.isPano) return false;
      if (!showPanoramicPhotos && props.isPano) return false;

      const capturedAt = props.captured_at;
      if (typeof capturedAt === 'number' || typeof capturedAt === 'string') {
        const timestamp = new Date(capturedAt).getTime();
        if (fromTimestamp && fromTimestamp > timestamp) return false;
        if (toTimestamp && toTimestamp < timestamp) return false;
      }

      if (usernames && !usernames.includes(props.captured_by as string)) return false;

      return true;
    });
  }


  /**
   * Filters the photo sequences by the current date range, username, and photo-type settings.
   * @param sequences - all sequences
   * @return sequences with filtering applied
   */
  public filterSequences(sequences: GeoJSONData[]): GeoJSONData[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();
    const usernames = photos.usernames;
    const showFlatPhotos = photos.showsPhotoType('flat');
    const showPanoramicPhotos = photos.showsPhotoType('panoramic');

    return sequences.filter(sequence => {
      const props = sequence.props;
      if (!showFlatPhotos && !props.isPano) return false;
      if (!showPanoramicPhotos && props.isPano) return false;

      const capturedAt = props.captured_at;
      if (typeof capturedAt === 'number' || typeof capturedAt === 'string') {
        const timestamp = new Date(capturedAt).getTime();
        if (fromTimestamp && fromTimestamp > timestamp) return false;
        if (toTimestamp && toTimestamp < timestamp) return false;
      }

      const capturedBy = props.captured_by;
      if (typeof capturedBy === 'string') {
        if (usernames && !usernames.includes(capturedBy)) return false;
      }

      return true;
    });
  }


  /**
   * Renders the Streetside photo markers and sequences for this frame.
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param extents - Where to gather the data, in world coordinates (see `_gatherExtents`)
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const streetside = this.context.services.streetside;
    if (!streetside?.started) return;

    // Sequences under the markers: each kind in a container of its own, so their batches are in that order
    const parentContainer = this._spatialContainer('streetview', this.id);
    const sequencesContainer = this._childContainer(parentContainer, 'sequences', 0);
    const markersContainer = this._childContainer(parentContainer, 'markers', 1);
    let markers = this._gatherIn(extents, extent => streetside.getImages(extent));
    let sequences = this._gatherIn(extents, extent => streetside.getSequences(extent));

    sequences = this.filterSequences(sequences);
    markers = this.filterMarkers(markers);

    // render sequences
    for (const d of sequences) {
      const dataID = d.id;
      const part = d.geoms.parts[0];

      // Check that this part has coordinates and is a LineString
      if (!part.world || part.type !== 'LineString') continue;

      const featureID = `${this.layerID}-sequence-${dataID}`;
      let feature = this.features.get(featureID);

      if (!feature) {
        feature = new PixiFeatureLine(this, featureID);
        feature.style = LINESTYLE;
      }

      // If sequence has changed, update data and coordinates.
      if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
        feature.geometry = part;
        feature.data = d;
        feature.clearChildData(d.dataID);
        feature.addChildData(d.dataID, (d.props.bubbleIDs as PhotoID[]).map(bubbleID => makeDataID('streetside-images', bubbleID)));
      }

      this.syncFeatureClasses(feature);
      this.updateFeature(feature, frame, viewport, sequencesContainer);
      this.retainFeature(feature, frame);
    }

    // render markers
    for (const d of markers) {
      const dataID = d.id;
      const part = d.geoms.parts[0];

      // Check that this part has coordinates and is a Point
      if (!part.world || part.type !== 'Point') continue;

      const featureID = `${this.layerID}-photo-${dataID}`;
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

        if (feature.hasClass('selectphoto')) {  // selected photo style
          const viewer = streetside.viewer;
          const yaw = viewer?.getYaw() ?? 0;
          const fov = viewer?.getHfov() ?? 45;

          style.viewfield!.angles = [(d.props.ca as number) + yaw];
          style.viewfield!.image = 'viewfield';
          style.viewfield!.opacity = 1;
          style.viewfield!.color = SELECTED;
          style.marker!.color = SELECTED;
          const s = 2.0;
          const fw = fovWidthInterp(fov);
          const fl = fovLengthInterp(fov);
          style.viewfield!.scale = [s * fw, s * fl];

        } else {
          style.viewfield!.angles = Number.isFinite(d.props.ca) ? [d.props.ca as number] : [];  // ca = camera angle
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
   * Streetside's photos and sequences.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'streetside-images' || spatialID === 'streetside-sequences';
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const streetside = this.context.services.streetside;
    const viewZoom = viewport.transform.zoom;
    if (!this.enabled || !streetside?.started || viewZoom < MINZOOM) return;

    streetside.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered
    this.renderMarkers(frame, viewport, extents);
  }

}

