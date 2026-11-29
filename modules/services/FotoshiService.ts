import { AbstractSystem } from '../core/AbstractSystem.ts';
import { MarkerData } from '../data/MarkerData.ts';
import { Tiler } from '@rapid-sdk/math';
import { UiFotoshiViewer } from '../ui/UiFotoshiViewer.ts';
import { createFotoshiHud } from '../ui/fotoshi/hud.js';
import { fotoshiPhotoIDs } from '../fotoshi/photo_tags.js';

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
  name_source?: string;
  overture_id?: string | null;
  overture?: object;
  tags_suggested?: object[];
  tags?: { primary?: Record<string, string>; secondary?: Record<string, string> };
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
  protected _hud: ReturnType<typeof createFotoshiHud> | null;
  protected _localLinks: Map<string, { original: FotoshiSourcePlace; entityID: string }>;
  protected _hoveredPlaceID: string | null;
  protected _entityPlaces: Map<string, string>;
  protected _queueHistory: string[];
  protected _queueIndex: number;
  protected _queueSeen: Set<string>;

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
    this._hud = null;
    this._localLinks = new Map();
    this._hoveredPlaceID = null;
    this._entityPlaces = new Map();
    this._queueHistory = [];
    this._queueIndex = -1;
    this._queueSeen = new Set();
  }

  /** Initialize the service and its edit listener once. */
  public override initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;
    const l10n = this.context.systems.l10n!;
    const editor = this.context.systems.editor;
    const gfx = this.context.systems.gfx;
    const hover = this.context.behaviors.hover;
    const photos = this.context.systems.photos!;
    return this._initPromise = super.initAsync().then(() => {
      l10n.on('localechange', () => this._refreshViewer());
      editor?.on('stablechange', () => this._reconcileLocalLinks());
      photos.on('photochange', () => {
        if (photos.currPhotoLayerID !== this.id) this._viewer?.hide();
        gfx?.immediateRedraw(this.id);
      });
      hover?.on('hoverchange', (event: any) => {
        const target = event.target;
        const placeID = target?.layerID === this.id ? this.getImage(target.data?.id)?.props.placeID ?? null : null;
        if (placeID === this._hoveredPlaceID) return;
        this._hoveredPlaceID = placeID;
        gfx?.immediateRedraw(this.id);
        if (placeID) this.loadPlaceAsync(placeID).then(() => gfx?.immediateRedraw(this.id)).catch(() => {});
      });
      this.context.on('modechange', () => {
        if (!gfx?.scene?.layers.get(this.id)?.enabled || this.context.mode?.id !== 'select' || this._viewer?.isPicking) return;
        const entityID = this.context.selectedIDs().find(id => /^[nwr]-?\d+$/.test(id));
        if (!entityID) return;
        let fid = this._entityPlaces.get(entityID);
        const entity = editor?.staging.graph.hasEntity(entityID);
        if (!fid && entity) {
          const ref = entity.tags['ref:fotoshi']?.split(';').find(id => this.getPlace(id));
          const photo = fotoshiPhotoIDs(entity.tags).map(id => this.getImage(id)).find(Boolean);
          const linkedFID = ref ?? photo?.props.placeID;
          if (linkedFID) {
            this.rememberLocalLink(linkedFID, entityID);
            fid = linkedFID;
          }
        }
        const place = fid ? this.getPlace(fid) : undefined;
        if (place) {
          if (photos.currPhotoLayerID === this.id && photos.currPhotoID && this.getImage(photos.currPhotoID)?.props.placeID === fid) return;
          const imageID = place.preview?.oid ?? place.images?.[0]?.oid;
          if (imageID) photos.selectPhoto(this.id, imageID);
        } else if (photos.currPhotoLayerID === this.id) photos.hideViewer();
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
        t: (key: string) => l10n.t(key.replace('fotoshi.', 'fotoshi_hosted.')),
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
   * Preserve visit history, then choose the nearest loaded unmapped subject.
   * @param direction - Previous or next place
   * @return Whether a place was opened
   */
  public stepPlace(direction: number): boolean {
    const photos = this.context.systems.photos!;
    const spatial = this.context.systems.spatial!;
    let fid: string | undefined;
    if (direction < 0) {
      if (this._queueIndex <= 0) return false;
      fid = this._queueHistory[--this._queueIndex];
    } else if (this._queueIndex < this._queueHistory.length - 1) {
      fid = this._queueHistory[++this._queueIndex];
    } else {
      const center = this.context.viewport.centerLoc();
      const cos = Math.cos(center[1] * Math.PI / 180);
      const candidates = spatial.getAllItems<MarkerData<FotoshiPlaceProps>>('fotoshi-places').map(record => record.props.source)
        .filter(place => !place.osm_id && !this._queueSeen.has(place.fid) && (place.preview || place.images?.length));
      const distance = (place: FotoshiSourcePlace) => ((place.loc[0] - center[0]) * cos) ** 2 + (place.loc[1] - center[1]) ** 2;
      candidates.sort((a, b) => distance(a) - distance(b));
      fid = candidates[0]?.fid;
      if (!fid) { this._queueSeen.clear(); return false; }
    }
    const place = this.getPlace(fid);
    const oid = place?.preview?.oid ?? place?.images?.[0]?.oid;
    if (!oid) return false;
    photos.selectPhoto(this.id, oid);
    return true;
  }

  /**
   * Share gallery reads between hover and selection through NetworkSystem deduplication.
   * @param placeID - Public provider identity
   */
  public async loadPlaceAsync(placeID: string): Promise<void> {
    const network = this.context.systems.network!;
    const spatial = this.context.systems.spatial!;
    const place = spatial.getItem<MarkerData<FotoshiPlaceProps>>('fotoshi-places', placeID);
    if (place?.props.detailsLoaded) return;
    const data = await network.fetch<{ place: FotoshiSourcePlace }>(
      this.apiURL + '/places/' + encodeURIComponent(placeID) + '?include=overture_tags,suggested_tags', { requestID: 'fotoshi-place-' + placeID });
    this.cachePlace(data.place, true);
  }

  /**
   * Remember an explicit local link; Undo/Redo follows the native graph.
   * @param placeID - Fotoshi subject
   * @param entityID - Native target identity
   */
  public rememberLocalLink(placeID: string, entityID: string): void {
    const original = this.getPlace(placeID);
    if (!original) return;
    if (!this._localLinks.has(placeID)) this._localLinks.set(placeID, { original, entityID });
    this._reconcileLocalLinks();
  }

  /** Resolve only this session's explicit links, without scanning or fetching OSM data. */
  protected _reconcileLocalLinks(): void {
    const editor = this.context.systems.editor;
    for (const [fid, link] of this._localLinks) {
      const entity = editor?.staging.graph.hasEntity(link.entityID);
      const linked = entity && (entity.tags['ref:fotoshi']?.split(';').includes(fid)
        || fotoshiPhotoIDs(entity.tags).some(id => link.original.images?.some(image => image.oid === id)));
      const id = linked ? link.entityID.slice(1) : link.original.osm_id;
      if (this.getPlace(fid)?.osm_id !== id) {
        this.cachePlace(linked ? { ...link.original, osm_type: link.entityID[0], osm_id: id } : link.original, true);
      }
    }
  }

  /** Clear only this provider's cached data and inflight requests. */
  public override resetAsync(): Promise<void> {
    const context = this.context;
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;
    network.clearMatching(id => id.startsWith('fotoshi-'));
    spatial.clearMatching(id => id.startsWith('fotoshi-'));
    this._localLinks.clear();
    this._hoveredPlaceID = null;
    this._entityPlaces.clear();
    this._queueHistory = [];
    this._queueIndex = -1;
    this._queueSeen.clear();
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
    return spatial.getVisibleItems('fotoshi-places', extent).map(hit => (hit.contents as MarkerData<FotoshiPlaceProps>).props.source);
  }

  /**
   * Read the immutable subject geometry already held by SpatialSystem.
   * @param placeID - Subject identity
   */
  public getPlaceMarker(placeID: string): MarkerData<FotoshiPlaceProps> | undefined {
    return this.context.systems.spatial!.getItem('fotoshi-places', placeID);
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
    const prior = previous?.props.source;
    if (prior?.osm_type && prior.osm_id) this._entityPlaces.delete(prior.osm_type[0] + prior.osm_id);
    if (place.osm_type && place.osm_id) this._entityPlaces.set(place.osm_type[0] + place.osm_id, place.fid);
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
    const photos = context.systems.photos!;
    const spatial = context.systems.spatial!;
    const urlhash = context.systems.urlhash;
    if (!imageID) return;
    await this.startAsync();
    let image = this.getImage(imageID);
    const placeID = image?.props.placeID ?? urlhash?.getParam('fotoshi_place');
    if (placeID) {
      this._viewer?.prepareSelection(placeID);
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
      if (this._queueHistory[this._queueIndex] !== image.props.placeID) {
        this._queueHistory = this._queueHistory.slice(0, this._queueIndex + 1);
        this._queueHistory.push(image.props.placeID);
        this._queueIndex = this._queueHistory.length - 1;
      }
      this._queueSeen.add(image.props.placeID);
      const place = this.getPlace(image.props.placeID);
      const entityID = place?.osm_type && place.osm_id ? place.osm_type[0] + place.osm_id : null;
      const editor = context.systems.editor;
      if (!/^(draw-|add-)/.test(context.mode?.id ?? '')) {
        if (entityID && editor?.staging.graph.hasEntity(entityID) && !context.selectedIDs().includes(entityID)) {
          context.enter('select', { selection: [entityID] });
        } else if (!entityID && context.selectedIDs().some(id => /^[nwr]-?\d+$/.test(id))) context.enter('browse');
      }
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
