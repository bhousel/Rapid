import { AbstractSystem } from '../core/AbstractSystem.ts';
import { MarkerData } from '../data/MarkerData.ts';
import { Tiler } from '@rapid-sdk/math';
import { UiFotoshiOcr } from '../ui/UiFotoshiOcr.ts';
import { uiIcon } from '../ui/icon.ts';
import { utilSetTransform } from '../util/index.ts';
import { zoom, zoomIdentity } from 'd3-zoom';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Extent, Vec2 } from '@rapid-sdk/math';
import type { MarkerProps } from '../data/MarkerData.ts';
import type { ZoomBehavior, ZoomTransform } from 'd3-zoom';


const FOTOSHI_API = 'https://editors.fotoshi.com/rapid';
const FOTOSHI_WEB = 'https://fotoshi.com';
const TILEZOOM = 15;
const MAXTILES = 32;

// Fotoshi's tiles come from a database, not a CDN, so it asked us to have at most two in flight.
const MAXTILELOADS = 2;

// The sizes of the copies of each photo that Fotoshi's CDN keeps, in pixels across.
const PHOTO_SIZES = [640, 1280, 2560];


/** A photo as the Fotoshi API describes it. */
export interface FotoshiSourceImage {
  /** Fotoshi's ID for the photo */
  oid: PhotoID;
  /** Where the camera was, as [lon, lat], if Fotoshi knows */
  loc?: Vec2;
  /** Which way the camera faced, in degrees from north */
  compass_angle?: number | null;
  /** Where `loc` came from: `'place'` means it's the place's location, not the camera's */
  location_source?: string;
  /** When the photo was taken */
  captured_at?: string;
  /** The Fotoshi username of who took it */
  username?: string;
  /** The name of who took it */
  creator_name?: string;
  /** The photo's license, like `CC-BY-4.0` */
  license?: string;
  /** A link to the license */
  license_url?: string;
  /** The photo, at the size the API offers */
  display_url?: string;
  /** A small copy of the photo */
  thumbnail_url?: string;
  /** The photo's page on fotoshi.com */
  fotoshi_url?: string;
}

/** A place that Fotoshi has photos of, as its API describes it. */
export interface FotoshiSourcePlace {
  /** Fotoshi's ID for the place */
  fid: string;
  /** Where the place is, as [lon, lat] */
  loc: Vec2;
  /** The type of OSM feature Fotoshi thinks it is, if any (`n`, `w` or `r`) */
  osm_type?: string | null;
  /** The ID of that OSM feature */
  osm_id?: string | number | null;
  /** The place's name */
  name?: string;
  /** What kind of place it is, in words */
  category?: string;
  /** One photo of the place (map tiles give only this one) */
  preview?: FotoshiSourceImage;
  /** All of the place's photos (only a place's own details give these) */
  images?: FotoshiSourceImage[];
}

export interface FotoshiImageProps extends MarkerProps {
  /** The place the photo is of */
  placeID: string;
  /** Which way the camera faced, in degrees from north, or `null` if Fotoshi doesn't know */
  ca: number | null;
  /** Whether the photo is drawn where the place is, because Fotoshi doesn't know where the camera was */
  isApproximate: boolean;
  /** When the photo was taken */
  captured_at?: string;
  /** Who took it */
  captured_by?: string;
  /** The photo as the API describes it */
  source: FotoshiSourceImage;
}

export interface FotoshiPlaceProps extends MarkerProps {
  /** The place as the API describes it */
  source: FotoshiSourcePlace;
  /** Whether this has all of the place's photos, or only the one a map tile gave */
  detailsLoaded: boolean;
}

export type FotoshiImage = MarkerData<FotoshiImageProps>;
export type FotoshiPlace = MarkerData<FotoshiPlaceProps>;


/**
 * The `FotoshiService` shows photos of places from Fotoshi (https://fotoshi.com).
 * Fotoshi's photos are of places, like a shop, its sign or its menu, so the viewer shows
 * the place's name and steps through all of its photos.
 *
 * It reads from a gateway that Fotoshi runs for Rapid, which needs no API key.
 * Rapid doesn't write any Fotoshi tags to OSM (see `design/fotoshi.md`).
 */
export class FotoshiService extends AbstractSystem {
  public apiURL: string;
  protected _imgZoom: ZoomBehavior<HTMLElement, unknown>;
  protected _lastv: number | null;
  protected _ocr: UiFotoshiOcr;
  protected _tileLoads: number;
  protected _tiler: Tiler;

  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'fotoshi';
    this.autoStart = false;
    this.requiredDependencies = new Set<SystemID>(['l10n', 'network', 'photos', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['gfx', 'ui']);

    this.apiURL = FOTOSHI_API;
    this._lastv = null;
    this._ocr = new UiFotoshiOcr(context);
    this._tileLoads = 0;
    this._tiler = new Tiler();
    this._tiler.zoomRange(TILEZOOM);
    this._tiler.skipNullIsland(true);

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._keydown = this._keydown.bind(this);
    this._step = this._step.bind(this);
    this._zoomPan = this._zoomPan.bind(this);

    this._imgZoom = zoom<HTMLElement, unknown>()
      .scaleExtent([1, 8])
      .constrain(this._constrain)
      .on('zoom', this._zoomPan);
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    return this._initPromise = super.initAsync()
      .then(() => this.resetAsync());
  }


  /**
   * Called when the Fotoshi layer is first enabled.
   * Adds the viewer to the photo viewer.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    const context = this.context;
    const eventManager = context.systems.gfx?.eventManager;
    const l10n = context.systems.l10n!;

    const $wrapper: D3Selection = context.container().select('.photoviewer .middle-middle')
      .selectAll('.fotoshi-wrapper')
      .data([0]);

    const $$wrapper: D3EnterSelection = $wrapper.enter()
      .append('div')
      .attr('class', 'photo-wrapper fotoshi-wrapper')
      .classed('hide', true);

    $$wrapper
      .append('div')
      .attr('class', 'fotoshi-place')
      .attr('dir', l10n.isRTL ? 'rtl' : 'ltr');

    const $$frame: D3EnterSelection = $$wrapper
      .append('div')
      .attr('class', 'fotoshi-image-frame')
      .call(this._imgZoom as any)
      .on('dblclick.zoom', null);

    $$frame
      .append('div')
      .attr('class', 'fotoshi-image-wrap')
      .append('img')
      .attr('class', 'fotoshi-image')
      .attr('draggable', 'false')
      .on('error', this._imageError.bind(this));

    const $$controls: D3EnterSelection = $$frame
      .append('div')
      .attr('class', 'photo-controls-wrap')
      .append('div')
      .attr('class', 'photo-controls');

    $$controls
      .append('button')
      .attr('class', 'fotoshi-previous')
      .on('click', () => this._step(-1))
      .call(uiIcon('#fas-backward-step'));

    $$controls
      .append('button')
      .attr('class', 'fotoshi-ocr-toggle')
      .on('click', () => this._ocr.toggle())
      .call(uiIcon('#fas-i-cursor'));

    $$controls
      .append('button')
      .attr('class', 'fotoshi-next')
      .on('click', () => this._step(1))
      .call(uiIcon('#fas-forward-step'));

    $$wrapper
      .append('div')
      .attr('class', 'fotoshi-thumbnails');

    $$wrapper
      .append('div')
      .attr('class', 'photo-footer')
      .append('div')
      .attr('class', 'photo-attribution');

    this._ocr.render($wrapper.merge($$wrapper) as D3Selection);

    eventManager?.on('keydown', this._keydown);
    l10n.on('localechange', () => this._render());

    this._started = true;
    return this._startPromise = Promise.resolve();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    const context = this.context;
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;

    network.clearMatching(id => id.startsWith('fotoshi-'));
    spatial.clearMatching(id => id.startsWith('fotoshi-'));
    this._lastv = null;
    this._ocr.reset();

    return Promise.resolve();
  }


  /**
   * Returns the photos in the given extent.
   * @param extent - Extent to search
   * @return The photos in it
   */
  public getImages(extent: Extent): FotoshiImage[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems('fotoshi-images', extent).map(hit => hit.contents as FotoshiImage);
  }


  /**
   * @param imageID - The photo's ID in Rapid, `<place ID>.<Fotoshi's photo ID>` (see `photoID()`)
   * @return The photo, if it's loaded
   */
  public getImage(imageID: PhotoID): FotoshiImage | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<FotoshiImage>('fotoshi-images', imageID);
  }


  /**
   * @param placeID - Fotoshi's ID for a place
   * @return The place, if it's loaded
   */
  public getPlace(placeID: string): FotoshiPlace | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<FotoshiPlace>('fotoshi-places', placeID);
  }


  /**
   * Returns the photos of a place, in the order Fotoshi gives them.
   * @param placeID - Fotoshi's ID for a place
   * @return The place's photos that are loaded
   */
  public getPlaceImages(placeID: string): FotoshiImage[] {
    const source = this.getPlace(placeID)?.props.source;
    const sources = source?.images ?? (source?.preview ? [source.preview] : []);
    return sources.map(s => this.getImage(photoID(placeID, s.oid))).filter((image): image is FotoshiImage => !!image);
  }


  /**
   * Fetches the map tiles that cover the view, two at a time.
   */
  public loadTiles(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const network = context.systems.network!;
    const viewport = context.viewport;

    if (this._lastv === viewport.v) return;  // exit early if the view is unchanged
    this._lastv = viewport.v;

    const tiles = this._tiler.getTiles(viewport).tiles;
    if (tiles.length > MAXTILES) return;

    // Abort inflight requests that are no longer needed
    const needed = new Set<RequestID>(tiles.map(tile => `fotoshi-tile-${tile.id}`));
    network.abortMatching(id => id.startsWith('fotoshi-tile-') && !needed.has(id));

    for (const tile of tiles) {
      if (this._tileLoads >= MAXTILELOADS) break;

      const requestID = `fotoshi-tile-${tile.id}`;
      if (network.isCompleted(requestID) || network.isInflight(requestID)) continue;

      const [x, y, z] = tile.xyz;
      this._tileLoads++;
      network.fetch<{ places: FotoshiSourcePlace[] }>(`${this.apiURL}/overlay/tiles/${z}/${x}/${y}`, { requestID, timeout: 15000 })
        .then(data => {
          for (const place of data.places ?? []) {
            this._cachePlace(place, false);
          }
        })
        .catch(() => { /* NetworkSystem records the failure, so the tile isn't asked for again */ })
        .finally(() => {
          this._tileLoads--;
          this._lastv = null;   // so the next redraw asks for the tiles that are left
          gfx?.deferredRedraw(this.id);
        });
    }
  }


  /**
   * Fetches all of a place's photos, if they haven't been fetched already.
   * @param placeID - Fotoshi's ID for a place
   * @return Promise resolved with the place
   */
  public loadPlaceAsync(placeID: string): Promise<FotoshiPlace | undefined> {
    const network = this.context.systems.network!;

    const place = this.getPlace(placeID);
    if (place?.props.detailsLoaded) return Promise.resolve(place);

    const url = `${this.apiURL}/overlay/places/${encodeURIComponent(placeID)}`;
    return network.fetch<{ place: FotoshiSourcePlace }>(url, { requestID: `fotoshi-place-${placeID}` })
      .then(data => this._cachePlace(data.place, true));
  }


  /**
   * Shows the photo viewer, and hides all other photo viewers
   */
  public showViewer(): void {
    const $viewer: D3Selection = this.context.container().select('.photoviewer')
      .classed('hide', false);

    const isHidden = $viewer.selectAll('.photo-wrapper.fotoshi-wrapper.hide').size();

    if (isHidden) {
      $viewer
        .selectAll('.photo-wrapper:not(.fotoshi-wrapper)')
        .classed('hide', true);

      $viewer
        .selectAll('.photo-wrapper.fotoshi-wrapper')
        .classed('hide', false);
    }
  }


  /**
   * Hides the photo viewer and clears the currently selected image
   */
  public hideViewer(): void {
    const context = this.context;
    const photos = context.systems.photos!;

    this._ocr.reset();
    if (photos.currPhotoLayerID === this.id) {
      photos.selectPhoto(null);
    }

    context.container().select('.photoviewer')
      .classed('hide', true)
      .selectAll('.photo-wrapper')
      .classed('hide', true);
  }


  /**
   * Note: most code should call `PhotoSystem.selectPhoto(layerID, photoID)` instead.
   * That will manage the state of what the user clicked on, and then call this function.
   * The place's other photos are fetched, so the viewer can step through them.
   * @param imageID - The photo's ID in Rapid, `<place ID>.<Fotoshi's photo ID>`
   * @return Promise resolved with the photo after it has been selected
   */
  public selectImageAsync(imageID: PhotoID | null): Promise<FotoshiImage | void> {
    const context = this.context;
    const photos = context.systems.photos!;

    this._ocr.reset();
    if (!imageID) return Promise.resolve();

    // The place is in the photo's ID, so a photo from the URL can be shown before its tile arrives
    const placeID = imageID.split('.')[0];

    return this.startAsync()
      .then(() => {
        this._render();
        return this.loadPlaceAsync(placeID)
          .catch(() => { /* the viewer can still show this photo */ })
          .then(() => {
            if (photos.currPhotoLayerID === this.id && photos.currPhotoID === imageID) {
              this._render();
            }
            return this.getImage(imageID);
          });
      });
  }


  /**
   * Stores a place and its photos in the spatial cache.
   * A map tile has only one photo of each place, so it doesn't replace a place that has all of them.
   * @param source - The place, as the API describes it
   * @param detailsLoaded - Whether this has all of the place's photos
   * @return The place
   */
  protected _cachePlace(source: FotoshiSourcePlace, detailsLoaded: boolean): FotoshiPlace | undefined {
    const context = this.context;
    const spatial = context.systems.spatial!;

    if (!source?.fid || !isLoc(source.loc)) return;

    const existing = this.getPlace(source.fid);
    if (existing && (existing.props.detailsLoaded || !detailsLoaded)) return existing;

    const place = new MarkerData<FotoshiPlaceProps>(context, {
      id: source.fid,
      serviceID: this.id,
      spatialID: 'fotoshi-places',
      loc: source.loc,
      source: source,
      detailsLoaded: detailsLoaded
    });
    spatial.replaceData('fotoshi-places', place);

    const imageSources = source.images ?? (source.preview ? [source.preview] : []);
    for (const s of imageSources) {
      // A photo without a camera location is drawn where the place is, without a direction
      const isApproximate = !isLoc(s.loc) || s.location_source === 'place';
      const loc = isLoc(s.loc) ? s.loc : source.loc;
      const ca = !isApproximate && Number.isFinite(s.compass_angle) ? s.compass_angle as number : null;
      if (!s.oid) continue;

      const image = new MarkerData<FotoshiImageProps>(context, {
        id: photoID(source.fid, s.oid),
        type: 'photo',
        serviceID: this.id,
        spatialID: 'fotoshi-images',
        loc: loc,
        placeID: source.fid,
        ca: ca,
        isApproximate: isApproximate,
        captured_at: s.captured_at,
        captured_by: s.username,
        source: s
      });
      spatial.replaceData('fotoshi-images', image);
    }

    return place;
  }


  /**
   * Shows the selected photo, its place and the place's other photos in the viewer.
   */
  protected _render(): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;

    const $wrapper: D3Selection = context.container().select('.photoviewer .fotoshi-wrapper');
    if ($wrapper.empty()) return;

    const imageID = photos.currPhotoLayerID === this.id ? photos.currPhotoID : null;
    const image = imageID ? this.getImage(imageID) : undefined;
    if (!image) return;

    const place = this.getPlace(image.props.placeID);
    const gallery = this.getPlaceImages(image.props.placeID);
    const source = image.props.source;

    // The place: its name and what it is
    const name = place?.props.source.name ?? '';
    const category = place?.props.source.category ?? '';
    const $place: D3Selection = $wrapper.select('.fotoshi-place');
    $place.selectAll('.fotoshi-place-name')
      .data([0])
      .join('span')
      .attr('class', 'fotoshi-place-name')
      .text(name);
    $place.selectAll('.fotoshi-place-category')
      .data([0])
      .join('span')
      .attr('class', 'fotoshi-place-category')
      .text(category);
    $place.classed('hide', !name && !category);

    // The photo
    const $image: D3Selection = $wrapper.select('.fotoshi-image');
    if ($image.attr('data-photo-id') !== image.id) {
      this._ocr.reset();
      $wrapper.select('.fotoshi-image-frame')
        .call(this._imgZoom.transform as any, zoomIdentity);

      const frameWidth = ($wrapper.node() as HTMLElement).clientWidth || 500;
      $image
        .attr('data-photo-id', image.id)
        .attr('src', photoURL(source, frameWidth * (globalThis.devicePixelRatio ?? 1)));
    }
    $image.attr('alt', name);

    // The controls
    const canStep = gallery.length > 1;
    $wrapper.select('.fotoshi-previous')
      .property('disabled', !canStep)
      .attr('title', l10n.t('fotoshi.previous'));
    $wrapper.select('.fotoshi-next')
      .property('disabled', !canStep)
      .attr('title', l10n.t('fotoshi.next'));
    $wrapper.select('.fotoshi-ocr-toggle')
      .attr('title', l10n.t('fotoshi.ocr.read'));

    // The place's photos
    const $thumbnails: D3Selection = $wrapper.select('.fotoshi-thumbnails')
      .classed('hide', !canStep);

    let $thumbnail: D3Selection = $thumbnails.selectAll('.fotoshi-thumbnail')
      .data(canStep ? gallery : [], (d: FotoshiImage) => d.id);

    $thumbnail.exit()
      .remove();

    const $$thumbnail: D3EnterSelection = $thumbnail.enter()
      .append('button')
      .attr('class', 'fotoshi-thumbnail')
      .on('click', (_e: Event, d: FotoshiImage) => photos.selectPhoto(this.id, d.id));

    $$thumbnail
      .append('img')
      .attr('loading', 'lazy')
      .attr('alt', '')
      .attr('src', (d: FotoshiImage) => d.props.source.thumbnail_url ?? d.props.source.display_url ?? null);

    $thumbnail = $thumbnail.merge($$thumbnail).order();
    $thumbnail
      .classed('active', (d: FotoshiImage) => d.id === image.id)
      .attr('title', (_d: FotoshiImage, i: number) => l10n.t('fotoshi.photo_number', { number: i + 1, total: gallery.length }));

    const $active = $thumbnail.filter('.active');
    ($active.node() as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest', inline: 'center' });

    this._renderAttribution($wrapper.select('.photo-attribution'), image);
    this._ocr.render();
  }


  /**
   * Shows who took the photo, when, its license, and links to it on fotoshi.com.
   * @param $attribution - The footer's attribution section
   * @param image - The photo
   */
  protected _renderAttribution($attribution: D3Selection, image: FotoshiImage): void {
    const l10n = this.context.systems.l10n!;
    const source = image.props.source;

    $attribution.html('&nbsp;');  // clear DOM content

    const who = source.username ? `@${source.username.replace(/^@/, '')}` : source.creator_name;
    if (who) {
      $attribution
        .append('span')
        .attr('class', 'captured_by')
        .text(who);

      $attribution
        .append('span')
        .text('|');
    }

    if (source.captured_at) {
      $attribution
        .append('span')
        .attr('class', 'captured_at')
        .text(l10n.displayShortDate(source.captured_at));

      $attribution
        .append('span')
        .text('|');
    }

    if (source.license) {
      $attribution
        .append('a')
        .attr('class', 'license-link')
        .attr('target', '_blank')
        .attr('rel', 'noopener noreferrer')
        .attr('href', source.license_url ?? null)
        .text(source.license);

      $attribution
        .append('span')
        .text('|');
    }

    $attribution
      .append('a')
      .attr('class', 'image-link')
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer')
      .attr('href', source.fotoshi_url ?? `${FOTOSHI_WEB}/photo/${encodeURIComponent(source.oid)}`)
      .text('fotoshi.com');

    $attribution
      .append('span')
      .text('|');

    $attribution
      .append('a')
      .attr('class', 'report-link')
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer')
      .attr('href', `${FOTOSHI_WEB}/photo/${encodeURIComponent(source.oid)}?report=photo`)
      .text(l10n.t('fotoshi.report'));
  }


  /**
   * Tries the size of the photo that the API offers, when Fotoshi's CDN doesn't have the size we asked for.
   */
  protected _imageError(): void {
    const $image: D3Selection = this.context.container().select('.photoviewer .fotoshi-image');
    const image = this.getImage($image.attr('data-photo-id'));
    const fallback = image?.props.source.display_url;
    if (fallback && $image.attr('src') !== fallback) {
      $image.attr('src', fallback);
    }
  }


  /**
   * Shows another photo of the same place, going around when it gets to the end.
   * @param stepBy - number to step by, either +1 or -1
   */
  protected _step(stepBy: number): void {
    const photos = this.context.systems.photos!;

    const image = this.getImage(photos.currPhotoID ?? '');
    if (!image) return;

    const gallery = this.getPlaceImages(image.props.placeID);
    const index = gallery.findIndex(d => d.id === image.id);
    if (index === -1 || gallery.length < 2) return;

    const next = gallery[(index + stepBy + gallery.length) % gallery.length];
    photos.selectPhoto(this.id, next.id);
  }


  /**
   * Handler for keydown events on the window, but only if the Fotoshi viewer is visible.
   * The arrow keys step through the place's photos, and Escape stops reading text from the photo.
   * @param e - A DOM KeyboardEvent
   */
  protected _keydown(e: KeyboardEvent): void {
    const context = this.context;
    const eventManager = context.systems.gfx?.eventManager;
    const photos = context.systems.photos!;

    // Test environment?
    if (!eventManager) return;
    // Ignore keypresses unless we actually have a Fotoshi photo showing
    if (!photos.isViewerShowing() || photos.currPhotoLayerID !== this.id) return;
    // Ignore modified keypresses (user might be panning or rotating)
    if (eventManager.modifierKeys.size) return;

    // Only allow key navigation if the user doesn't have something
    // more important focused - like a input, textarea, menu, etc.
    const activeElement = document.activeElement?.tagName ?? 'BODY';
    if (activeElement !== 'BODY') return;

    if (e.key === 'Escape') {
      this._ocr.cancelPicking();
      return;
    }

    // Selected OSM features take the arrow keys
    if (photos.arrowKeysMoveSelection()) return;

    if (e.key === 'ArrowLeft') {
      this._step(-1);
    } else if (e.key === 'ArrowRight') {
      this._step(1);
    }
  }


  /**
   * Handler for zoom/pan events in the viewer.
   * The user can drag and zoom in on the photo, to read a sign.
   * Zooming in past 1.5× shows the photo at the largest size the API offers.
   * @param e - A d3-zoom event
   */
  protected _zoomPan(e: { transform: ZoomTransform }): void {
    const t = e.transform;
    const $wrapper: D3Selection = this.context.container().select('.photoviewer .fotoshi-wrapper');
    const $imageWrap: D3Selection = $wrapper.select('.fotoshi-image-wrap');

    if ($imageWrap.size()) {
      utilSetTransform($imageWrap.node() as HTMLElement, t.x, t.y, t.k);
    }

    if (t.k > 1.5) {
      const $image: D3Selection = $wrapper.select('.fotoshi-image');
      const full = this.getImage($image.attr('data-photo-id'))?.props.source.display_url;
      if (full && $image.attr('src') !== full) {
        $image.attr('src', full);
      }
    }

    this._ocr.redrawBox();
  }


  /**
   * Keeps the zoomed photo covering the frame, so it can't be dragged away.
   * (d3-zoom's own constraint, with the frame as the translate extent)
   * @param t - The transform the user asked for
   * @param extent - The frame, as [[x0, y0], [x1, y1]]
   * @return The transform to use
   */
  protected _constrain(t: ZoomTransform, extent: [[number, number], [number, number]]): ZoomTransform {
    const dx0 = t.invertX(extent[0][0]) - extent[0][0];
    const dx1 = t.invertX(extent[1][0]) - extent[1][0];
    const dy0 = t.invertY(extent[0][1]) - extent[0][1];
    const dy1 = t.invertY(extent[1][1]) - extent[1][1];
    return t.translate(
      dx1 > dx0 ? (dx0 + dx1) / 2 : Math.min(0, dx0) || Math.max(0, dx1),
      dy1 > dy0 ? (dy0 + dy1) / 2 : Math.min(0, dy0) || Math.max(0, dy1)
    );
  }
}


/**
 * A photo's ID in Rapid is its place's ID and Fotoshi's ID for the photo, `<place ID>.<photo ID>`.
 * (A dot, because `PhotoSystem` reads `photo=` from the URL by splitting it on `/`, `,`, `;` and `|`.)
 * Fotoshi can't find a photo by its own ID alone, so a photo in the URL needs its place, to be shown.
 * (A photo of two places is two photos in Rapid, one in each place's gallery.)
 * @param placeID - Fotoshi's ID for the place
 * @param oid - Fotoshi's ID for the photo
 * @return The photo's ID in Rapid
 */
export function photoID(placeID: string, oid: string): PhotoID {
  return `${placeID}.${oid}`;
}


/**
 * @param val - Anything
 * @return `true` if it's a [lon, lat] of finite numbers
 */
function isLoc(val: unknown): val is Vec2 {
  return Array.isArray(val) && val.length === 2 && val.every(Number.isFinite);
}


/**
 * Fotoshi's CDN keeps copies of each photo at a few sizes, named like `…-1280.jpeg`.
 * @param source - The photo, as the API describes it
 * @param width - How many pixels across the viewer is
 * @return The URL of the smallest copy that's at least that wide, or the API's URL
 */
function photoURL(source: FotoshiSourceImage, width: number): string | null {
  const url = source.display_url;
  if (!url) return null;
  const size = PHOTO_SIZES.find(s => s >= width) ?? PHOTO_SIZES.at(-1);
  return url.replace(/-\d+(\.jpe?g)([?#].*)?$/i, `-${size}$1$2`);
}
