import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';

import type { Extent, Viewport } from '@rapid-sdk/math';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';

/** Photo markers use the same batched rendering and hit testing as other providers. */
export class PixiLayerFotoshiPhotos extends AbstractPixiLayer {
  /** @param scene - Owning Pixi scene */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'fotoshi';
    this.useBatches = true;
  }

  /** Whether the service is installed. */
  public get supported(): boolean { return !!this.context.services.fotoshi; }
  /** Whether this photo layer is enabled. */
  public get enabled(): boolean { return this._enabled; }
  /** @param val - Whether to display Fotoshi photos */
  public set enabled(val: boolean) {
    val = val && this.supported;
    if (val === this._enabled) return;
    this._enabled = val;
    if (val) this.context.services.fotoshi?.startAsync().then(() => this.gfx.immediateRedraw(this.id));
  }

  /** @param spatialID - Spatial cache being changed */
  public override gathersFrom(spatialID: SpatialID): boolean { return spatialID === 'fotoshi-images'; }

  /**
   * Gather photos only when the cull box or data changes.
   * @param frame - Current render pass
   * @param viewport - Geographic viewport
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const service = this.context.services.fotoshi;
    if (!this.enabled || !service?.started || viewport.transform.zoom < 14) return;
    service.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (extents.length) this.renderMarkers(frame, viewport, extents);
  }

  /**
   * Keep the selected photo above all other photos, including shared GPS points.
   * @param frame - Current render pass
   * @param viewport - Geographic viewport
   * @param extents - Geographic extents to gather
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[]): void {
    const photos = this.context.systems.photos!;
    const service = this.context.services.fotoshi!;
    const parent = this._spatialContainer('streetview', this.id);
    const ordinary = this._childContainer(parent, 'photos', 0);
    const selected = this._childContainer(parent, 'selected', 1);
    const images = this._gatherIn(extents, extent => service.getImages(extent));
    for (const image of images) {
      const current = photos.currPhotoLayerID === this.id && photos.currPhotoID === image.id;
      const props = image.props;
      if (!current) {
        if (!photos.showsPhotoType('flat')) continue;
        if (photos.usernames && !photos.usernames.includes(props.captured_by ?? '')) continue;
        const date = props.captured_at?.slice(0, 10);
        if (date && photos.fromDate && date < photos.fromDate) continue;
        if (date && photos.toDate && date > photos.toDate) continue;
      }
      const featureID = `${this.id}-photo-${image.id}`;
      let feature = this.features.get(featureID);
      if (!feature) feature = new PixiFeaturePoint(this, featureID);
      const part = image.geoms.parts[0];
      if (!part) continue;
      if (feature.data !== image || feature.geometry !== part) {
        feature.data = image;
        feature.geometry = part;
      }
      this.syncFeatureClasses(feature);
      if (feature.needsStyle) {
        const color = current ? 0x44ee22 : 0xff6e00;
        const style: Partial<MatchedStyle> = {
          marker: { image: 'mediumCircle', color, opacity: 1 },
          viewfield: { image: 'viewfield', color, opacity: current ? 0.18 : 0.35, scale: 1,
            angles: props.source.location_source === 'place' || props.ca === null ? [] : [props.ca] }
        };
        feature.style = style;
      }
      this.updateFeature(feature, frame, viewport, current ? selected : ordinary);
      this.retainFeature(feature, frame);
    }
  }
}
