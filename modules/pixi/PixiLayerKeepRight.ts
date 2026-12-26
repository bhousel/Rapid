import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';

import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { Viewport } from '../geo/Viewport.ts';

const MINZOOM = 12;


/**
 * This class renders KeepRight Q/A markers.
 */
export class PixiLayerKeepRight extends AbstractPixiLayer {

  /**
   * @param  scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'keepright';
    this.useBatches = true;
  }


  /**
   * Whether the Layer's service exists
   * @return  `true` if the KeepRight service is registered
   */
  public get supported() {
    return !!this.context.services.keepright;
  }


  /**
   * Whether the user has chosen to see the Layer
   * Make sure to start the service first.
   * @return  `true` if the layer is enabled
   */
  public get enabled() {
    return this._enabled;
  }
  /** Enables or disables this layer; starts the KeepRight service when enabling.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public set enabled(val) {
    if (!this.supported) {
      val = false;
    }

    if (val === this._enabled) return;  // no change
    this._enabled = val;

    const context = this.context;
    const keepRight = context.services.keepright;
    if (val && keepRight) {
      keepRight.startAsync()
        .then(() => this.gfx.immediateRedraw(this.id));
    }
  }


  /**
   * Whether this layer draws data from a spatial cache (see `AbstractPixiLayer.gathersFrom`):
   * KeepRight's issues.
   * @param spatialID - The cache's spatial ID
   * @return `true` if this layer draws data from it
   */
  public override gathersFrom(spatialID: SpatialID): boolean {
    return spatialID === 'keepright';
  }


  /**
   * Render any data we have, and schedule fetching more of it to cover the view
   * @param  frame    -  The frame being rendered
   * @param  viewport -  Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const keepRight = this.context.services.keepright;
    const viewZoom = viewport.transform.zoom;

    if (!this.enabled || !keepRight?.started || viewZoom < MINZOOM) return;

    keepRight.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (!extents.length) return;   // only the view moved, inside the cull box the last pass covered

    const parentContainer = this._spatialContainer('qa', this.id);
    const data = this._gatherIn(extents, extent => keepRight.getData(extent));

    for (const d of data) {
      const part = d.geoms.parts[0];
      if (!part?.world || part?.type !== 'Point') continue;

      const featureID = `${this.layerID}-${d.id}`;
      let feature = this.features.get(featureID);

      if (!feature) {
        const color = keepRight.getColor(d.props.parentIssueType as string);
        const style: Partial<MatchedStyle> = {
          marker: { color: 0x000000, image: 'xlargeCircle'  },
          icon: { color: color, image: 'keepright', size: 16 }
        };

        feature = new PixiFeaturePoint(this, featureID);
        feature.style = style;
      }

      if (feature.data !== d || feature.geometry !== part) {   // changed data is a new object
        feature.geometry = part;
        feature.data = d;
      }

      this.syncFeatureClasses(feature);
      this.updateFeature(feature, frame, viewport, parentContainer);
      this.retainFeature(feature, frame);
    }
  }

}
