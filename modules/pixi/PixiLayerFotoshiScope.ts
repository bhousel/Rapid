import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import type { PixiScene } from './PixiScene.ts';

/** Native visibility controls for the shared Fotoshi renderer, like provider sublayers. */
export class PixiLayerFotoshiScope extends AbstractPixiLayer {
  protected _included: boolean;

  /**
   * @param scene - Native scene
   * @param id - Existing-OSM or new-place scope
   */
  public constructor(scene: PixiScene, id: 'fotoshi-existing' | 'fotoshi-new') {
    super(scene);
    this.id = id;
    this._included = true;
  }

  /** The provider owns the data for both scopes. */
  public get supported(): boolean { return !!this.context.services.fotoshi; }
  /** Remember category preferences independently of the parent toggle. */
  public get included(): boolean { return this._included; }
  /** Visibility always follows the native parent layer. */
  public get enabled(): boolean { return this._included && !!this.scene.layers.get('fotoshi')?.enabled; }
  /**
   * Toggle a category and redraw only its provider.
   * @param value - Native checkbox or URL state
   */
  public set enabled(value: boolean) {
    const photos = this.context.systems.photos;
    const service = this.context.services.fotoshi;
    const changed = value !== this._included;
    this._included = value;
    if (value && !this.scene.layers.get('fotoshi')?.enabled) this.scene.enableLayers('fotoshi');
    if (changed) this.gfx.immediateRedraw('fotoshi');
    if (!value && photos?.currPhotoLayerID === 'fotoshi' && photos.currPhotoID) {
      const image = service?.getImage(photos.currPhotoID);
      const osm = !!(image && service?.getPlace(image.props.placeID)?.osm_id);
      if (osm === (this.id === 'fotoshi-existing')) photos.hideViewer();
    }
  }

  /** Subject and capture geometry is batched once by the parent renderer. */
  public render(): void {}
}
