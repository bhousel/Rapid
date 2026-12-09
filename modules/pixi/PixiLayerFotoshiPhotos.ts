import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';

import type { FotoshiImage } from '../services/FotoshiService.ts';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Extent, Viewport } from '@rapid-sdk/math';


// Fotoshi's tiles are z15, and a view at z14 needs at most 32 of them (see `FotoshiService.loadTiles`).
const MINZOOM = 14;
const FOTOSHI_ORANGE = 0xff6e00;
const SELECTED = 0xffee00;

const MARKERSTYLE: Partial<MatchedStyle> = {
  marker: { color: FOTOSHI_ORANGE, opacity: 0.8, image: 'mediumCircle' },
  viewfield: { color: FOTOSHI_ORANGE, opacity: 0.7, image: 'viewfield', angles: [], scale: 1.0 }
};


/**
 * This class renders the Fotoshi photos: a marker where each was taken, and which way the camera faced.
 * A photo that Fotoshi has no camera location for is drawn where its place is, without a view cone.
 */
export class PixiLayerFotoshiPhotos extends AbstractPixiLayer {

  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'fotoshi';
    this.useBatches = true;
  }


  /**
   * Whether the Layer's service exists
   * @return `true` if the Fotoshi service is registered
   */
  public get supported(): boolean {
    return !!this.context.services.fotoshi;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service first.
   * @return `true` if the layer is enabled
   */
  public get enabled(): boolean {
    return this._enabled;
  }
  /** Enables or disables this layer; starts the Fotoshi service when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val: boolean) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const fotoshi = this.context.services.fotoshi;
    if (val && fotoshi) {
      fotoshi.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Filters the photo markers by the current date range, username, and photo-type settings.
   * Fotoshi's photos are all flat (not panoramic).
   * @param markers - all markers
   * @return markers with filtering applied
   */
  public filterMarkers(markers: FotoshiImage[]): FotoshiImage[] {
    const photos = this.context.systems.photos!;
    const fromDate = photos.fromDate;
    const fromTimestamp = fromDate && new Date(fromDate).getTime();
    const toDate = photos.toDate;
    const toTimestamp = toDate && new Date(toDate).getTime();
    const usernames = photos.usernames;
    const showFlatPhotos = photos.showsPhotoType('flat');

    return markers.filter(marker => {
      const props = marker.props;
      if (marker.id === photos.currPhotoID) return true;  // always show current image - Rapid#1512
      if (!showFlatPhotos) return false;

      if (props.captured_at) {
        const timestamp = new Date(props.captured_at).getTime();
        if (fromTimestamp && fromTimestamp > timestamp) return false;
        if (toTimestamp && toTimestamp < timestamp) return false;
      }

      if (usernames && !usernames.includes(props.captured_by ?? '')) return false;

      return true;
    });
  }


  /**
   * Renders the Fotoshi photo markers for this frame.
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param extents - Where to gather the data, in world coordinates (see `_gatherExtents`)
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const fotoshi = this.context.services.fotoshi;
    if (!fotoshi?.started) return;

    const parentContainer = this._spatialContainer('streetview', this.id);
    const markersContainer = this._childContainer(parentContainer, 'markers', 0);
    let markers = this._gatherIn(extents, extent => fotoshi.getImages(extent));
    markers = this.filterMarkers(markers);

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
        style.viewfield!.angles = d.props.ca === null ? [] : [d.props.ca];  // ca = camera angle

        if (feature.hasClass('selectphoto')) {  // selected photo style
          style.viewfield!.opacity = 1;
          style.viewfield!.color = SELECTED;
          style.viewfield!.scale = 2.0;
          style.marker!.color = SELECTED;
        } else if (feature.hasClass('highlightphoto')) {  // highlighted photo style
          style.viewfield!.opacity = 1;
          style.viewfield!.color = SELECTED;
          style.marker!.color = SELECTED;
        }

        feature.style = style;
      }

      this.updateFeature(feature, frame, viewport, markersContainer);
      this.retainFeature(feature, frame);
    }
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`):
   * Fotoshi's photos.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'fotoshi-images';
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const fotoshi = this.context.services.fotoshi;
    const viewZoom = viewport.transform.zoom;

    if (!this.enabled || !fotoshi?.started || viewZoom < MINZOOM) return;

    fotoshi.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered
    this.renderMarkers(frame, viewport, extents);
  }

}
