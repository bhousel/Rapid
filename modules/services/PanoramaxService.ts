import { AbstractSystem } from '../core/AbstractSystem.ts';
import { GeoJSONData } from '../data/GeoJSONData.ts';
import { MarkerData } from '../data/MarkerData.ts';
import { select } from 'd3-selection';
import { Tiler } from '../geo/Tiler.ts';
import { uiIcon } from '../ui/icon.ts';
import { utilLoadPannellumAsync } from '../util/pannellum.ts';
import { utilSetTransform } from '../util/index.ts';
import { zoom, zoomIdentity } from 'd3-zoom';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Extent } from '../geo/Extent.ts';
import type { GeoJSONProps } from '../data/GeoJSONData.ts';
import type { MarkerProps } from '../data/MarkerData.ts';
import type { MVTFeatureResult } from '../core/NetworkSystem.worker.ts';
import type { Tile, Vec2 } from '../geo/types.ts';
import type { ZoomBehavior, ZoomTransform } from 'd3-zoom';


const PANORAMAX_API = 'https://api.panoramax.xyz';

// Panoramax's tiles have photos only at z15, which is also the most it serves.
// Its sequences are in tiles at every zoom: Rapid takes them from z14 tiles, which are small.
const PHOTO_TILEZOOM = 15;
const SEQUENCE_TILEZOOM = 14;


/** A photo, as Panoramax's API describes it (a STAC item). */
interface PanoramaxItem {
  id: string;
  collection?: string;
  geometry?: { type: string; coordinates: Vec2 };
  providers?: { name?: string; roles?: string[] }[];
  properties?: {
    datetime?: string;
    'view:azimuth'?: number;
    'pers:interior_orientation'?: { field_of_view?: number };
  };
  assets?: Record<string, { href?: string }>;
  links?: { rel: string; href?: string }[];
}

export interface PanoramaxImageProps extends MarkerProps {
  /** The sequence the photo is in */
  sequenceID?: string;
  /** Which way the camera faced, in degrees from north */
  ca?: number;
  /** Whether the photo is a 360° panorama */
  isPano: boolean;
  /** When the photo was taken */
  captured_at?: string;
  /** Who took it (only known once the photo has been looked up) */
  captured_by?: string;
  /** Panoramax's ID for the account that took it */
  accountID?: string;
  /** Whether the photo has been looked up, so the fields below are known */
  detailsLoaded?: boolean;
  /** The photo at standard size */
  sdURL?: string;
  /** The photo at full size */
  hdURL?: string;
  /** The photo's license */
  licenseURL?: string;
  /** The photos before and after it in its sequence */
  prevID?: PhotoID;
  nextID?: PhotoID;
}

export type PanoramaxImage = MarkerData<PanoramaxImageProps>;


/**
 * The `PanoramaxService` shows street-level photos from Panoramax (https://panoramax.fr).
 * Panoramax is a federation of photo servers run by the OSM community and others; Rapid reads its
 * catalog of all of them, at `api.panoramax.xyz`, which needs no API key.
 *
 * Flat photos are shown in an image you can drag and zoom, like KartaView's.
 * 360° photos are shown in Pannellum, like Streetside's.
 * See `design/panoramax.md`.
 */
export class PanoramaxService extends AbstractSystem {
  public apiURL: string;
  protected _hires: boolean;
  protected _imgZoom: ZoomBehavior<HTMLElement, unknown>;
  protected _lastv: number | null;
  protected _loadPromise: Promise<void> | null;
  protected _photoTiler: Tiler;
  protected _sequenceTiler: Tiler;
  protected _viewer: any;

  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'panoramax';
    this.autoStart = false;
    this.requiredDependencies = new Set<SystemID>(['l10n', 'network', 'photos', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['assets', 'gfx', 'ui']);

    this.apiURL = PANORAMAX_API;
    this._hires = false;
    this._lastv = null;
    this._loadPromise = null;
    this._viewer = null;

    this._photoTiler = new Tiler();
    this._photoTiler.zoomRange(PHOTO_TILEZOOM);
    this._photoTiler.skipNullIsland(true);

    this._sequenceTiler = new Tiler();
    this._sequenceTiler.zoomRange(SEQUENCE_TILEZOOM);
    this._sequenceTiler.skipNullIsland(true);

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._keydown = this._keydown.bind(this);
    this._step = this._step.bind(this);
    this._zoomPan = this._zoomPan.bind(this);

    this._imgZoom = zoom<HTMLElement, unknown>()
      .scaleExtent([1, 15])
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
   * Called when the Panoramax layer is first enabled.
   * Adds the viewer to the photo viewer.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    const context = this.context;
    const eventManager = context.systems.gfx?.eventManager;
    const ui = context.systems.ui;

    const $wrapper: D3Selection = context.container().select('.photoviewer .middle-middle')
      .selectAll('.panoramax-wrapper')
      .data([0]);

    const $$wrapper: D3EnterSelection = $wrapper.enter()
      .append('div')
      .attr('class', 'photo-wrapper panoramax-wrapper')
      .classed('hide', true);

    // A flat photo, which can be dragged and zoomed
    $$wrapper
      .append('div')
      .attr('class', 'panoramax-image-frame')
      .call(this._imgZoom as any)
      .on('dblclick.zoom', null)
      .append('div')
      .attr('class', 'panoramax-image-wrap')
      .append('img')
      .attr('class', 'panoramax-image')
      .attr('draggable', 'false');

    // A 360° photo, in Pannellum
    $$wrapper
      .append('div')
      .attr('id', 'rapideditor-viewer-panoramax')
      .attr('class', 'panoramax-pano hide');

    const $$footer: D3EnterSelection = $$wrapper
      .append('div')
      .attr('class', 'photo-footer');

    $$footer
      .append('div')
      .attr('class', 'photo-options');

    $$footer
      .append('div')
      .attr('class', 'photo-attribution');

    const $$controls: D3EnterSelection = $$wrapper
      .append('div')
      .attr('class', 'photo-controls-wrap')
      .append('div')
      .attr('class', 'photo-controls');

    $$controls
      .append('button')
      .attr('class', 'panoramax-previous')
      .on('click', () => this._step(-1))
      .call(uiIcon('#fas-backward-step'));

    $$controls
      .append('button')
      .attr('class', 'panoramax-next')
      .on('click', () => this._step(1))
      .call(uiIcon('#fas-forward-step'));

    // Register viewer resize handler
    ui?.PhotoViewer.on('resize', () => this._viewer?.resize());

    eventManager?.on('keydown', this._keydown);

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

    network.clearMatching(id => id.startsWith('panoramax-'));
    spatial.clearMatching(id => id.startsWith('panoramax-'));
    this._lastv = null;

    return Promise.resolve();
  }


  /**
   * The Pannellum viewer showing a 360° photo, if one has been shown.
   * @return The Pannellum viewer, or `null`
   */
  public get viewer(): any {
    return this._viewer;
  }


  /**
   * Returns the photos in the given extent.
   * @param extent - Extent to search
   * @return The photos in it
   */
  public getImages(extent: Extent): PanoramaxImage[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems('panoramax-images', extent).map(hit => hit.contents as PanoramaxImage);
  }


  /**
   * Returns the sequences in the given extent.
   * @param extent - Extent to search
   * @return The sequences in it
   */
  public getSequences(extent: Extent): GeoJSONData[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems('panoramax-sequences', extent).map(hit => hit.contents as GeoJSONData);
  }


  /**
   * @param imageID - Panoramax's ID for a photo
   * @return The photo, if it's loaded
   */
  public getImage(imageID: PhotoID): PanoramaxImage | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<PanoramaxImage>('panoramax-images', imageID);
  }


  /**
   * Fetches the tiles that cover the view: sequences from z14 tiles, and photos from z15 tiles
   * when the map is zoomed in that far.
   */
  public loadTiles(): void {
    const context = this.context;
    const network = context.systems.network!;
    const viewport = context.viewport;

    if (this._lastv === viewport.v) return;  // exit early if the view is unchanged
    this._lastv = viewport.v;

    const sequenceTiles = this._sequenceTiler.getTiles(viewport).tiles;
    const photoTiles = viewport.transform.zoom >= PHOTO_TILEZOOM ? this._photoTiler.getTiles(viewport).tiles : [];

    // Abort inflight requests that are no longer needed
    const needed = new Set<RequestID>([
      ...sequenceTiles.map(tile => `panoramax-sequences-${tile.id}`),
      ...photoTiles.map(tile => `panoramax-photos-${tile.id}`)
    ]);
    network.abortMatching(id => /^panoramax-(sequences|photos)-/.test(id) && !needed.has(id));

    for (const tile of sequenceTiles) {
      this._loadTile(tile, 'sequences');
    }
    for (const tile of photoTiles) {
      this._loadTile(tile, 'photos');
    }
  }


  /**
   * Fetches one vector tile, and keeps either its sequences or its photos.
   * This uses `https://api.panoramax.xyz/api/map/{z}/{x}/{y}.mvt`, which the worker parses.
   * @param tile - The tile
   * @param kind - Whether to keep the tile's sequences or its photos
   */
  protected _loadTile(tile: Tile, kind: 'sequences' | 'photos'): void {
    const network = this.context.systems.network!;

    const requestID = `panoramax-${kind}-${tile.id}`;
    if (network.isCompleted(requestID) || network.isInflight(requestID)) return;

    const [x, y, z] = tile.xyz;
    network.fetch<MVTFeatureResult[]>(`${this.apiURL}/api/map/${z}/${x}/${y}.mvt`, {
      requestID,
      listenerID: 'network:fetchAndParseMVT',
      listenerData: { tileXYZ: tile.xyz }
    })
      .then(results => {
        if (kind === 'sequences') {
          this._gotSequences(results);
        } else {
          this._gotPhotos(results);
        }
      })
      .catch(err => {
        if (err.name === 'AbortError') return;  // ok
        console.error(err);  // eslint-disable-line no-console
      });
  }


  /**
   * Stores the photos from a vector tile.
   * @param results - The tile's features, parsed by the worker
   */
  protected _gotPhotos(results: MVTFeatureResult[]): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const images: PanoramaxImage[] = [];
    for (const { layerID, feature } of results) {
      if (layerID !== 'pictures' || !feature?.properties) continue;
      const props = feature.properties;
      const imageID = String(props.id);
      if (spatial.getItem('panoramax-images', imageID)) continue;   // already have it, maybe looked up

      const heading = Number(props.heading);
      images.push(new MarkerData<PanoramaxImageProps>(context, {
        type: 'photo',
        serviceID: this.id,
        spatialID: 'panoramax-images',
        id: imageID,
        loc: (feature.geometry as GeoJSON.Point).coordinates as Vec2,
        sequenceID: props.first_sequence ? String(props.first_sequence) : undefined,
        ca: Number.isFinite(heading) ? heading : undefined,
        isPano: props.type === 'equirectangular',
        captured_at: isoDate(props.ts),
        accountID: props.account_id ? String(props.account_id) : undefined
      }, true));   // (adopts them: they're made for it)
    }

    spatial.replaceData('panoramax-images', images);
  }


  /**
   * Stores the sequences from a vector tile.
   * A sequence's pieces arrive in different tiles. Each one makes a new sequence, so the layer draws it again.
   * @param results - The tile's features, parsed by the worker
   */
  protected _gotSequences(results: MVTFeatureResult[]): void {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const sequences = new Map<string, GeoJSONData>();
    for (const { layerID, feature } of results) {
      if (layerID !== 'sequences' || !feature?.properties) continue;
      const sequenceID = String(feature.properties.id);

      const existing = sequences.get(sequenceID) ?? spatial.getItem<GeoJSONData>('panoramax-sequences', sequenceID);
      const features = (existing?.props.geojson as GeoJSON.FeatureCollection | undefined)?.features ?? [];
      const geojson = { type: 'FeatureCollection', features: [...features, feature] };

      let sequence: GeoJSONData;
      if (existing) {
        sequence = existing.update({ geojson: geojson } as Partial<GeoJSONProps>);
      } else {
        sequence = new GeoJSONData(context, {
          id: sequenceID,
          serviceID: this.id,
          spatialID: 'panoramax-sequences',
          type: 'sequence',
          isPano: feature.properties.type === 'equirectangular',
          captured_at: isoDate(feature.properties.date),
          geojson: geojson
        } as Partial<GeoJSONProps>, true);   // (adopts them: nothing else holds the tile)
      }
      sequences.set(sequenceID, sequence);
    }

    spatial.replaceData('panoramax-sequences', [...sequences.values()]);
  }


  /**
   * Looks up a photo: where to get it, who took it, its license, and its neighbors in its sequence.
   * A photo from the URL may not be in any tile that's loaded yet, so this stores it too.
   * This uses `https://api.panoramax.xyz/api/pictures/{id}`.
   * @param imageID - Panoramax's ID for the photo
   * @return Promise resolved with the photo
   */
  protected _loadImageAsync(imageID: PhotoID): Promise<PanoramaxImage | undefined> {
    const context = this.context;
    const network = context.systems.network!;
    const spatial = context.systems.spatial!;

    const existing = this.getImage(imageID);
    if (existing?.props.detailsLoaded) return Promise.resolve(existing);

    return network.fetch<PanoramaxItem>(`${this.apiURL}/api/pictures/${encodeURIComponent(imageID)}`, {
      requestID: `panoramax-picture-${imageID}`
    })
      .then(item => {
        const loc = item.geometry?.coordinates;
        if (!Array.isArray(loc)) return existing;

        const linkedID = (rel: string): PhotoID | undefined => {
          const href = item.links?.find(link => link.rel === rel)?.href;
          return href ? href.split('/').pop() : undefined;
        };
        const azimuth = item.properties?.['view:azimuth'];
        const fov = item.properties?.['pers:interior_orientation']?.field_of_view;

        const details: Partial<PanoramaxImageProps> = {
          sequenceID: item.collection ?? existing?.props.sequenceID,
          ca: Number.isFinite(azimuth) ? azimuth : existing?.props.ca,
          isPano: fov === 360 || (existing?.props.isPano ?? false),
          captured_at: item.properties?.datetime ?? existing?.props.captured_at,
          captured_by: item.providers?.find(p => p.roles?.includes('producer'))?.name ?? item.providers?.[0]?.name,
          detailsLoaded: true,
          sdURL: item.assets?.sd?.href,
          hdURL: item.assets?.hd?.href,
          licenseURL: item.links?.find(link => link.rel === 'license')?.href,
          prevID: linkedID('prev'),
          nextID: linkedID('next')
        };

        // Data isn't changed in place: an update makes a new image, so the layer draws it again.
        const image = existing ? existing.update(details) : new MarkerData<PanoramaxImageProps>(context, {
          type: 'photo',
          serviceID: this.id,
          spatialID: 'panoramax-images',
          id: imageID,
          loc: loc,
          isPano: false,
          ...details
        });
        spatial.replaceData('panoramax-images', image);
        return image;
      });
  }


  /**
   * Shows the photo viewer, and hides all other photo viewers
   */
  public showViewer(): void {
    const $viewer: D3Selection = this.context.container().select('.photoviewer')
      .classed('hide', false);

    const isHidden = $viewer.selectAll('.photo-wrapper.panoramax-wrapper.hide').size();

    if (isHidden) {
      $viewer
        .selectAll('.photo-wrapper:not(.panoramax-wrapper)')
        .classed('hide', true);

      $viewer
        .selectAll('.photo-wrapper.panoramax-wrapper')
        .classed('hide', false);

      this._viewer?.resize();   // Pannellum can't measure itself while hidden
    }
  }


  /**
   * Hides the photo viewer and clears the currently selected image
   */
  public hideViewer(): void {
    const context = this.context;
    const photos = context.systems.photos!;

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
   * @param imageID - Panoramax's ID for the photo to select
   * @return Promise resolved with the photo after it has been selected
   */
  public selectImageAsync(imageID: PhotoID | null): Promise<PanoramaxImage | void> {
    const context = this.context;
    const photos = context.systems.photos!;

    if (!imageID) return Promise.resolve();

    return this.startAsync()
      .then(() => this._loadImageAsync(imageID))
      .then(image => {
        // Exit if the photo couldn't be found, or something else is selected now
        if (!image || photos.currPhotoLayerID !== this.id || photos.currPhotoID !== imageID) return;
        return this._showImageAsync(image).then(() => image);
      });
  }


  /**
   * Shows a photo in the viewer: a flat one as an image, a 360° one in Pannellum.
   * @param image - The photo, looked up
   * @return Promise resolved when it's showing
   */
  protected _showImageAsync(image: PanoramaxImage): Promise<void> {
    const context = this.context;
    const assets = context.systems.assets;

    const $wrapper: D3Selection = context.container().select('.photoviewer .panoramax-wrapper');
    const props = image.props;
    const url = (this._hires ? props.hdURL : props.sdURL) ?? props.sdURL ?? props.hdURL;

    this._updateFooter(image);

    $wrapper.select('.panoramax-image-frame')
      .classed('hide', props.isPano)
      .call(this._imgZoom.transform as any, zoomIdentity);
    $wrapper.select('.panoramax-pano')
      .classed('hide', !props.isPano);

    if (!props.isPano) {
      $wrapper.select('.panoramax-image')
        .attr('src', url ?? null);
      return Promise.resolve();
    }

    $wrapper.select('.panoramax-image')
      .attr('src', null);

    if (!assets || !url) return Promise.resolve();

    if (!this._loadPromise) {
      this._loadPromise = utilLoadPannellumAsync(assets);
    }

    return this._loadPromise
      .then(() => {
        const scene = {
          type: 'equirectangular',
          panorama: url,
          northOffset: props.ca ?? 0,
          yaw: 0,
          hfov: 90,
          minHfov: 10,
          maxHfov: 90,
          autoLoad: true,
          showControls: false,
          showFullscreenCtrl: false,
          showZoomCtrl: false,
          crossOrigin: 'anonymous'
        };

        if (!this._viewer) {
          this._initViewer(image.id, scene);
        } else {
          const previous = this._viewer.getScene();
          this._viewer.addScene(image.id, scene).loadScene(image.id, 0, this._viewer.getYaw(), this._viewer.getHfov());
          if (previous && previous !== image.id) this._viewer.removeScene(previous);
        }
      });
  }


  /**
   * Creates the Pannellum viewer, and tells the map layer when the user turns or zooms it,
   * so the photo's view cone follows.
   * @param sceneID - The first photo's ID
   * @param scene - The first photo's Pannellum scene
   */
  protected _initViewer(sceneID: string, scene: object): void {
    if (!('pannellum' in globalThis)) throw new Error('pannellum not loaded');

    const options = { default: { firstScene: sceneID }, scenes: { [sceneID]: scene } };
    this._viewer = (globalThis as any).pannellum.viewer('rapideditor-viewer-panoramax', options);
    this._viewer.on('zoomchange', () => this.emit('fovChanged', this._viewer.getHfov()));

    this.context.container().select('#rapideditor-viewer-panoramax')
      .on('pointerdown.panoramax', () => {
        select(window)
          .on('pointermove.panoramax', () => this.emit('bearingChanged', this._viewer.getYaw()));
      })
      .on('pointerup.panoramax pointercancel.panoramax', () => {
        select(window)
          .on('pointermove.panoramax', null);
      });
  }


  /**
   * Updates the viewer's options (full size) and the attribution: who took the photo, when, its
   * license, and a link to it on panoramax.xyz.
   * @param image - The photo
   */
  protected _updateFooter(image: PanoramaxImage): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;
    const $wrapper: D3Selection = context.container().select('.photoviewer .panoramax-wrapper');
    const props = image.props;

    // Options Section
    const $options: D3Selection = $wrapper.selectAll('.photo-options');

    // .hires checkbox
    let $label: D3Selection = $options.selectAll('.hires')
      .data([0]);

    const $$label: D3EnterSelection = $label.enter()
      .append('label')
      .attr('for', 'panoramax-hires-input')
      .attr('class', 'hires');

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .attr('id', 'panoramax-hires-input')
      .on('click', (e: PointerEvent) => {
        e.stopPropagation();
        this._hires = !this._hires;
        this.selectImageAsync(photos.currPhotoID);  // reselect
      });

    $$label
      .append('span');

    $label = $label.merge($$label);
    $label.selectAll('#panoramax-hires-input')
      .property('checked', this._hires);

    $label.selectAll('span')
      .text(l10n.t('photos.hires'));

    // The controls
    $wrapper.select('.panoramax-previous')
      .property('disabled', !props.prevID);
    $wrapper.select('.panoramax-next')
      .property('disabled', !props.nextID);

    // Attribution Section
    const $attribution: D3Selection = $wrapper.selectAll('.photo-attribution').html('&nbsp;');  // clear DOM content

    if (props.captured_by) {
      $attribution
        .append('span')
        .attr('class', 'captured_by')
        .text(props.captured_by);

      $attribution
        .append('span')
        .text('|');
    }

    if (props.captured_at) {
      $attribution
        .append('span')
        .attr('class', 'captured_at')
        .text(l10n.displayShortDate(props.captured_at));

      $attribution
        .append('span')
        .text('|');
    }

    if (props.licenseURL) {
      $attribution
        .append('a')
        .attr('class', 'license-link')
        .attr('target', '_blank')
        .attr('rel', 'noopener noreferrer')
        .attr('href', props.licenseURL)
        .text(l10n.t('panoramax.license'));

      $attribution
        .append('span')
        .text('|');
    }

    $attribution
      .append('a')
      .attr('class', 'image-link')
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer')
      .attr('href', `${this.apiURL}/#focus=pic&pic=${encodeURIComponent(image.id)}`)
      .text('panoramax.xyz');
  }


  /**
   * Steps to the photo before or after this one in its sequence.
   * @param stepBy - number to step by, either +1 or -1
   */
  protected _step(stepBy: number): void {
    const photos = this.context.systems.photos!;

    const image = this.getImage(photos.currPhotoID ?? '');
    const nextID = stepBy > 0 ? image?.props.nextID : image?.props.prevID;
    if (!nextID) return;

    photos.selectPhoto(this.id, nextID);
  }


  /**
   * Handler for keydown events on the window, but only if the Panoramax viewer is visible.
   * @param e - A DOM KeyboardEvent
   */
  protected _keydown(e: KeyboardEvent): void {
    const context = this.context;
    const eventManager = context.systems.gfx?.eventManager;
    const photos = context.systems.photos!;

    // Test environment?
    if (!eventManager) return;
    // Ignore keypresses unless we actually have a Panoramax photo showing
    if (!photos.isViewerShowing() || photos.currPhotoLayerID !== this.id) return;
    // Ignore modified keypresses (user might be panning or rotating)
    if (eventManager.modifierKeys.size) return;

    // Only allow key navigation if the user doesn't have something
    // more important focused - like a input, textarea, menu, etc.
    const activeElement = document.activeElement?.tagName ?? 'BODY';
    if (activeElement !== 'BODY') return;
    // Selected OSM features take the arrow keys
    if (photos.arrowKeysMoveSelection()) return;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      this._step(-1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      this._step(1);
    }
  }


  /**
   * Handler for zoom/pan events on a flat photo.
   * @param e - A d3-zoom event
   */
  protected _zoomPan(e: { transform: ZoomTransform }): void {
    const t = e.transform;
    const $imageWrap: D3Selection = this.context.container().select('.photoviewer .panoramax-image-wrap');

    if ($imageWrap.size()) {
      utilSetTransform($imageWrap.node() as HTMLElement, t.x, t.y, t.k);
    }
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
 * Panoramax's tiles write times like `2025-03-20 08:55:23+00`, which not every browser reads.
 * @param val - A date or time from Panoramax
 * @return The same time as ISO 8601, like `2025-03-20T08:55:23+00:00`, or `undefined`
 */
function isoDate(val: unknown): string | undefined {
  if (typeof val !== 'string' || !val) return undefined;
  return val.replace(' ', 'T').replace(/(\d\d:\d\d(?::\d\d(?:\.\d+)?)?[+-]\d\d)$/, '$1:00');
}
