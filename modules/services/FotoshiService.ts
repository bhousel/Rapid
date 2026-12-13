import { AbstractSystem } from '../core/AbstractSystem.ts';
import { MarkerData } from '../data/MarkerData.ts';
import { Tiler } from '@rapid-sdk/math';
import { UiFotoshiViewer } from '../ui/UiFotoshiViewer.ts';
import { createFotoshiHud } from '../ui/fotoshi/hud.js';
import { decodeFotoshiCoverage, fotoshiCoverageURL } from '../fotoshi/editor_tiles.ts';
import type { FotoshiCoverageReference } from '../fotoshi/editor_tiles.ts';

import type { Context } from '../Context.ts';
import type { Extent, Vec2 } from '@rapid-sdk/math';
import type { MarkerProps } from '../data/MarkerData.ts';

export interface FotoshiSourceImage {
  oid: PhotoID;
  loc?: Vec2;
  compass_angle?: number | null;
  location_source?: string;
  scene_type?: string | null;
  photo_types?: string[];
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
  name_source?: string;
  overture_id?: string | null;
  overture?: object;
  tags_suggested?: object[];
  tags?: { primary?: Record<string, string>; secondary?: Record<string, string> };
  coverageIcon?: string;
  captureDates?: number[];
  geometryOnly?: boolean;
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

export interface FotoshiPlaceProps extends MarkerProps {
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
  protected _coverageRefs = new Map<string, FotoshiCoverageReference>();
  protected _placeSelection = 0;
  protected _viewer: UiFotoshiViewer | null;
  protected _hud: ReturnType<typeof createFotoshiHud> | null;
  protected _hoveredPlaceID: string | null;

  /** @param context - Shared application context */
  public constructor(context: Context) {
    super(context);
    this.id = 'fotoshi';
    this.autoStart = false;
    this.requiredDependencies = new Set<SystemID>(['l10n', 'network', 'photos', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['editor', 'gfx', 'ui', 'urlhash']);
    this.apiURL = 'https://editors.fotoshi.com/rapid/overlay';
    this._tiler = new Tiler();
    this._tiler.zoomRange(14);
    this._tiler.skipNullIsland(true);
    this._lastv = null;
    this._tileLoads = 0;
    this._viewer = null;
    this._hud = null;
    this._hoveredPlaceID = null;
  }

  /** Initialize the service and its edit listener once. */
  public override initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;
    const gfx = this.context.systems.gfx;
    const l10n = this.context.systems.l10n!;
    const hover = this.context.behaviors.hover;
    const photos = this.context.systems.photos!;
    return this._initPromise = super.initAsync().then(() => {
      l10n.on('localechange', () => { this._refreshViewer(); this._hud?.update(); });
      photos.on('photochange', () => {
        this._placeSelection++;
        if (photos.currPhotoLayerID !== this.id) this._viewer?.hide();
        gfx?.immediateRedraw(this.id);
      });
      hover?.on('hoverchange', (event: any) => {
        const target = event.target;
        const placeID = target?.layerID === this.id
          ? target.data?.props?.source?.fid ?? this.getImage(target.data?.id)?.props.placeID ?? null : null;
        if (placeID === this._hoveredPlaceID) return;
        this._hoveredPlaceID = placeID;
        gfx?.immediateRedraw(this.id);
      });
    });
  }

  /** Mount the provider's viewer only when the layer is first enabled. */
  public override startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;
    return this._startPromise = super.startAsync().then(() => {
      this._viewer = new UiFotoshiViewer(this.context, this);
      const l10n = this.context.systems.l10n!;
      this._hud = createFotoshiHud(this.context, {
        t: (key: string) => l10n.t(key),
        prefs: (key: string, value?: string | null) => {
          try { if (value === null) localStorage.removeItem(key); else if (value !== undefined) localStorage.setItem(key, value); return localStorage.getItem(key); } catch { return null; }
        }
      });
      this.setVisible(this.context.systems.gfx?.scene?.layers.get(this.id)?.enabled ?? false);
    });
  }

  /**
   * Keep provider-owned chrome synchronized with the native layer toggle.
   * @param visible - Native layer enabled state
   */
  public setVisible(visible: boolean): void { this._hud?.enabled(this.id, visible); }

  /** The one subject whose camera positions are being previewed. */
  public get hoveredPlaceID(): string | null { return this._hoveredPlaceID; }

  /**
   * Deduplicate gallery reads on explicit selection through NetworkSystem deduplication.
   * @param placeID - Public provider identity
   */
  public async loadPlaceAsync(placeID: string): Promise<void> {
    const network = this.context.systems.network!;
    const spatial = this.context.systems.spatial!;
    const place = spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', placeID);
    if (place?.props.detailsLoaded) return;
    const data = await network.fetch<{ place: FotoshiSourcePlace }>(
      this.apiURL + '/places/' + encodeURIComponent(placeID) + '?include=suggested_tags', { requestID: 'fotoshi-place-' + placeID });
    this.cachePlace(data.place, true);
  }

  /** Clear only this provider's cached data and inflight requests. */
  public override resetAsync(): Promise<void> {
    const context = this.context;
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;
    network.clearMatching(id => id.startsWith('fotoshi-'));
    spatial.clearMatching(id => id.startsWith('fotoshi-'));
    this._hoveredPlaceID = null;
    this._coverageRefs.clear();
    this._placeSelection++;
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

  /**
   * Gather subject locations separately from independent camera positions.
   * @param extent - Geographic query extent
   */
  public getPlaces(extent: Extent): FotoshiSourcePlace[] {
    const spatial = this.context.systems.spatial!;
    const places = spatial.getVisibleItems('fotoshi-places', extent)
      .map(hit => (hit.contents as MarkerData<FotoshiPlaceProps>).props.source);
    const visible = new Set(places.map(place => place.fid));
    const graph = this.context.systems.editor?.staging.graph;
    if (!graph) return places;
    for (const ref of this._coverageRefs.values()) {
      if (visible.has(ref.fid)) continue;
      const entity = graph.hasEntity(ref.osm_type + ref.osm_id);
      if (!entity) continue;
      const bounds = graph.geometry(entity).world?.extent;
      if (!bounds?.intersects(extent)) continue;
      places.push({ ...ref, loc: bounds.center(), geometryOnly: true });
      visible.add(ref.fid);
    }
    return places;
  }

  /**
   * Read the immutable subject geometry already held by SpatialSystem.
   * @param placeID - Subject identity
   */
  public getPlaceMarker(placeID: string): MarkerData<FotoshiPlaceProps> | undefined {
    return this.context.systems.spatial!.getItem('fotoshi-places', placeID);
  }

  /** Fetch visible z14 coverage through the shared bounded request queue. */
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
      if (this._tileLoads >= 2) break;
      const requestID = `fotoshi-tile-${tile.id}`;
      if (network.isCompleted(requestID) || network.isInflight(requestID)) continue;
      const [x, y, z] = tile.xyz;
      this._tileLoads++;
      network.fetchRaw(`${fotoshiCoverageURL}/${z}/${x}/${y}.pbf`, { requestID, timeout: 15000 })
        .then(async response => {
          if (!response.ok) return;
          const { places, references } = decodeFotoshiCoverage(await response.arrayBuffer(), x, y, z);
          for (const ref of references) this._coverageRefs.set(ref.fid, ref);
          for (const place of places) this.cachePlace(place);
        })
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
      source: { ...previous?.props.source, ...place }, detailsLoaded, type: 'photo'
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
    const photos = context.systems.photos!;
    const spatial = context.systems.spatial!;
    const urlhash = context.systems.urlhash;
    if (!imageID) return;
    await this.startAsync();
    let image = this.getImage(imageID);
    const placeID = image?.props.placeID ?? urlhash?.getParam('fotoshi_place');
    if (placeID) {
      if (photos.currPhotoLayerID === this.id && photos.currPhotoID === imageID) {
        urlhash?.setParam('fotoshi_place', placeID);
      }
      const place = spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', placeID);
      if (!place?.props.detailsLoaded) {
        try {
          await this.loadPlaceAsync(placeID);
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

  /** Resolve a coverage subject to a real photo without changing feature selection. */
  public async selectPlaceAsync(placeID: string): Promise<void> {
    const generation = ++this._placeSelection;
    try {
      await this.loadPlaceAsync(placeID);
    } catch {
      if (generation === this._placeSelection) this._viewer?.error();
      return;
    }
    if (generation !== this._placeSelection || !this.context.systems.gfx?.scene?.layers.get(this.id)?.enabled) return;
    const photos = this.context.systems.photos!;
    const first = this.getPlace(placeID)?.images?.find(image => {
      const date = image.captured_at?.slice(0, 10);
      return (!photos.usernames || photos.usernames.includes(image.username ?? '')) &&
        (!photos.fromDate || !!date && date >= photos.fromDate) &&
        (!photos.toDate || !!date && date <= photos.toDate);
    });
    if (first) photos.selectPhoto(this.id, first.oid);
  }

  /** Close an unrelated gallery after the user selects a native map feature. */
  public nativeSelectionChanged(selectedIDs: readonly string[]): void {
    this._placeSelection++;
    const photos = this.context.systems.photos!;
    if (photos.currPhotoLayerID !== this.id || !photos.currPhotoID) return;
    const image = this.getImage(photos.currPhotoID);
    const place = image && this.getPlace(image.props.placeID);
    const entityID = place?.osm_type && place.osm_id ? place.osm_type[0] + place.osm_id : null;
    if (!entityID || !selectedIDs.includes(entityID)) photos.hideViewer();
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
