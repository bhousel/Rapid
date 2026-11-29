import { AbstractSystem } from '../core/AbstractSystem.ts';
import { MarkerData } from '../data/MarkerData.ts';
import { Tiler } from '@rapid-sdk/math';
import { UiFotoshiViewer } from '../ui/UiFotoshiViewer.ts';

import type { Context } from '../Context.ts';
import type { Extent, Vec2 } from '@rapid-sdk/math';
import type { MarkerProps } from '../data/MarkerData.ts';

export interface FotoshiSourceImage {
  oid: PhotoID;
  loc?: Vec2;
  compass_angle?: number | null;
  location_source?: string;
  captured_at?: string;
  username?: string;
  creator_name?: string;
  license?: string;
  license_url?: string;
  display_url?: string;
  thumbnail_url?: string;
  fotoshi_url?: string;
}

export interface FotoshiSourcePlace {
  fid: string;
  loc: Vec2;
  osm_type?: string | null;
  osm_id?: string | number | null;
  name?: string;
  category?: string;
  preview?: FotoshiSourceImage;
  images?: FotoshiSourceImage[];
}

export interface FotoshiImageProps extends MarkerProps {
  placeID: string;
  ca: number | null;
  captured_at?: string;
  captured_by?: string;
  source: FotoshiSourceImage;
}

interface FotoshiPlaceProps extends MarkerProps {
  source: FotoshiSourcePlace;
  detailsLoaded: boolean;
}

export type FotoshiImage = MarkerData<FotoshiImageProps>;

/** Fotoshi photos use Rapid's network, spatial and photo systems. */
export class FotoshiService extends AbstractSystem {
  public apiURL: string;
  protected _tiler: Tiler;
  protected _lastv: number | null;
  protected _tileLoads: number;
  protected _viewer: UiFotoshiViewer | null;

  /** @param context - Shared application context */
  public constructor(context: Context) {
    super(context);
    this.id = 'fotoshi';
    this.autoStart = false;
    this.requiredDependencies = new Set<SystemID>(['l10n', 'network', 'photos', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['editor', 'gfx', 'ui', 'urlhash']);
    this.apiURL = 'https://fotoshi-rapid-preview.pages.dev/api/fotoshi/overlay';
    this._tiler = new Tiler();
    this._tiler.zoomRange(15);
    this._tiler.skipNullIsland(true);
    this._lastv = null;
    this._tileLoads = 0;
    this._viewer = null;
  }

  /** Initialize the service and its edit listener once. */
  public override initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;
    const editor = this.context.systems.editor;
    const l10n = this.context.systems.l10n!;
    return this._initPromise = super.initAsync().then(() => {
      editor?.on('stablechange', () => this._refreshViewer());
      l10n.on('localechange', () => this._refreshViewer());
    });
  }

  /** Mount the provider's viewer only when the layer is first enabled. */
  public override startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;
    return this._startPromise = super.startAsync().then(() => {
      this._viewer = new UiFotoshiViewer(this.context, this);
    });
  }

  /** Clear only this provider's cached data and inflight requests. */
  public override resetAsync(): Promise<void> {
    const context = this.context;
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;
    network.clearMatching(id => id.startsWith('fotoshi-'));
    spatial.clearMatching(id => id.startsWith('fotoshi-'));
    this._lastv = null;
    this._viewer?.hide();
    return Promise.resolve();
  }

  /** @param extent - Geographic extent to gather */
  public getImages(extent: Extent): FotoshiImage[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems('fotoshi-images', extent).map(hit => hit.contents) as FotoshiImage[];
  }

  /** @param imageID - Provider photo identifier */
  public getImage(imageID: PhotoID): FotoshiImage | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<FotoshiImage>('fotoshi-images', imageID);
  }

  /** @param placeID - Provider feature identifier */
  public getPlace(placeID: string): FotoshiSourcePlace | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', placeID)?.props.source;
  }

  /** Fetch visible z15 tiles through the shared bounded request queue. */
  public loadTiles(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const network = context.systems.network!;
    const viewport = context.viewport;
    if (this._lastv === viewport.v) return;
    this._lastv = viewport.v;
    const tiles = this._tiler.getTiles(viewport).tiles;
    if (tiles.length > 32) return;
    const needed = new Set(tiles.map(tile => `fotoshi-tile-${tile.id}`));
    network.abortMatching(id => id.startsWith('fotoshi-tile-') && !needed.has(id));
    for (const tile of tiles) {
      // Fotoshi's database-backed tiles need a smaller origin budget than Mapillary's CDN tiles.
      if (this._tileLoads >= 2) break;
      const requestID = `fotoshi-tile-${tile.id}`;
      if (network.isCompleted(requestID) || network.isInflight(requestID)) continue;
      const [x, y, z] = tile.xyz;
      this._tileLoads++;
      network.fetch<{ places: FotoshiSourcePlace[] }>(`${this.apiURL}/tiles/${z}/${x}/${y}`, { requestID, timeout: 15000 })
        .then(data => data.places.forEach(place => this.cachePlace(place)))
        .catch(() => { /* NetworkSystem records failures until the provider is reset. */ })
        .finally(() => {
          this._tileLoads--;
          this._lastv = null;
          gfx?.deferredRedraw(this.id);
        });
    }
  }

  /**
   * Store new immutable place and photo data in SpatialSystem.
   * @param place - Public overlay response
   * @param detailsLoaded - Whether this is the full gallery
   */
  public cachePlace(place: FotoshiSourcePlace, detailsLoaded = false): void {
    const context = this.context;
    const photos = context.systems.photos;
    const spatial = context.systems.spatial!;
    if (!place.fid || !Array.isArray(place.loc) || place.loc.length !== 2 || !place.loc.every(Number.isFinite)) return;
    const previous = spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', place.fid);
    if (previous && !detailsLoaded) return;
    const record = new MarkerData<FotoshiPlaceProps>(context, {
      id: place.fid, loc: place.loc, serviceID: this.id, spatialID: 'fotoshi-places',
      source: place, detailsLoaded
    });
    spatial.replaceData('fotoshi-places', record);
    const images = place.images ?? (place.preview ? [place.preview] : []);
    for (const source of images) {
      const loc = source.loc ?? place.loc;
      if (!source.oid || !Array.isArray(loc) || loc.length !== 2 || !loc.every(Number.isFinite)) continue;
      const image = new MarkerData<FotoshiImageProps>(context, {
        id: source.oid, loc, serviceID: this.id, spatialID: 'fotoshi-images', type: 'photo',
        placeID: place.fid, source, ca: source.loc && typeof source.compass_angle === 'number' && Number.isFinite(source.compass_angle) ? source.compass_angle : null,
        captured_at: source.captured_at, captured_by: source.username
      });
      spatial.replaceData('fotoshi-images', image);
    }
    // A URL can select a photo before its tile has arrived.
    if (!detailsLoaded && photos?.currPhotoLayerID === this.id && photos.currPhotoID
      && images.some(image => image.oid === photos.currPhotoID)) {
      this.selectImageAsync(photos.currPhotoID).then(() => this.showViewer());
    }
  }

  /**
   * Select a photo without replacing another provider's later selection.
   * @param imageID - Photo requested by PhotoSystem
   */
  public async selectImageAsync(imageID: PhotoID | null): Promise<FotoshiImage | undefined> {
    const context = this.context;
    const network = context.systems.network!;
    const photos = context.systems.photos!;
    const spatial = context.systems.spatial!;
    const urlhash = context.systems.urlhash;
    if (!imageID) return;
    await this.startAsync();
    if (photos.currPhotoLayerID === this.id && photos.currPhotoID === imageID) this._viewer?.hide();
    let image = this.getImage(imageID);
    const placeID = image?.props.placeID ?? urlhash?.getParam('fotoshi_place');
    if (placeID) {
      if (photos.currPhotoLayerID === this.id && photos.currPhotoID === imageID) {
        urlhash?.setParam('fotoshi_place', placeID);
      }
      const place = spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', placeID);
      if (!place?.props.detailsLoaded) {
        try {
          const data = await network.fetch<{ place: FotoshiSourcePlace }>(
            `${this.apiURL}/places/${encodeURIComponent(placeID)}`, { requestID: `fotoshi-place-${placeID}` });
          this.cachePlace(data.place, true);
        } catch {
          this._viewer?.error();
        }
      }
    }
    image = this.getImage(imageID);
    if (photos.currPhotoLayerID === this.id && photos.currPhotoID === imageID && image) {
      this._viewer?.render(context.container().select('.photoviewer .middle-middle'), image);
    }
    return image;
  }

  /** Show only while PhotoSystem still selects Fotoshi. */
  public showViewer(): void {
    const photos = this.context.systems.photos!;
    if (photos.currPhotoLayerID === this.id && photos.currPhotoID) this._viewer?.show(photos.currPhotoID);
  }

  /** Hide only this provider's content. */
  public hideViewer(): void {
    this._viewer?.hide();
  }

  /** Refresh source attributes after OSM edits without fetching provider data. */
  protected _refreshViewer(): void {
    const photos = this.context.systems.photos!;
    if (photos.currPhotoLayerID !== this.id || !photos.currPhotoID) return;
    const image = this.getImage(photos.currPhotoID);
    if (image) this._viewer?.render(this.context.container().select('.photoviewer .middle-middle'), image);
  }
}
