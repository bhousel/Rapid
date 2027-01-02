import { AbstractSystem } from './AbstractSystem.ts';
import { geoMetersToOffset, geoOffsetToMeters } from '../geo/geo.ts';
import {
  ImagerySource, ImagerySourceBing, ImagerySourceCustom,
  ImagerySourceEsri, ImagerySourceEsriWayback, ImagerySourceNone
} from '../lib/ImagerySource.ts';
import { utilExtractValues } from '../util/string.ts';
import whichPolygon from 'which-polygon';

import type { ConfigItem, ConfigSection } from './ConfigSystem.ts';
import type { Context } from '../Context.ts';
import type { ImagerySourceProps } from '../lib/ImagerySource.ts';
import type { PixiLayerBackgroundTiles } from '../pixi/PixiLayerBackgroundTiles.ts';
import type { Vec2 } from '../geo/types.ts';


/** The locator overlay's key. It's on by default, and it isn't one of the overlays the user picks. */
const LOCATOR_KEY = 'mapbox_locator_overlay';


/**
 * `ImagerySystem` maintains the state of the tiled background and overlay imagery.
 *
 * The sources are made from the `imagery` of the config files, which `ConfigSystem` loads and merges: the
 * community-maintained `editor_layer_index`, then Rapid's own (`data/rapid_imagery.json5`), then any others.
 * To add imagery, call `config.merge()`. The builtin sources ('none' and 'custom') are always there.
 *
 * All the scopes' imagery is used together. If '*' and another scope have a source with the same id, the other scope's is used.
 *
 * Properties available:
 * - `sources` -   `Map<ImagerySourceID, ImagerySource>` - All the sources, keyed by ImagerySourceID (lowercase)
 * - `features` -  `Map<ImagerySourceID, GeoJSON.Feature>` - Imagery geofences
 * - `offset`
 * - `brightness`
 * - `contrast`
 * - `saturation`
 * - `sharpness`
 * - `numGridSplits`
 *
 * Events available:
 * - `imagerychange` - Fires on any change in imagery or display options
 */
export class ImagerySystem extends AbstractSystem {

  /** All the sources, keyed by ImagerySourceID (lowercase) */
  public sources: Map<ImagerySourceID, ImagerySource>;
  /** Imagery geofences, keyed by ImagerySourceID (lowercase) */
  public features: Map<ImagerySourceID, GeoJSON.Feature>;

  /** The builtin sources: 'none' and 'custom' */
  protected _builtins: ImagerySource[];
  /** The source made from each config item (`null` if it can't be used), so that one that didn't change is kept */
  protected _made: WeakMap<ConfigItem, ImagerySource | null>;

  /** Currently active base (background) imagery source */
  protected _baseLayer: ImagerySource | null;
  /** Active overlay imagery sources keyed by ImagerySourceID */
  protected _overlayLayers: Map<ImagerySourceID, ImagerySource>;
  /** Blocklist URL patterns that have already been checked and applied */
  protected _checkedBlocklists: string[];
  /** The sources that have been checked against `_checkedBlocklists`: their `isBlocked` is up to date */
  protected _checkedSourceIDs: Set<ImagerySourceID>;
  /** Whether the current base layer URL is valid (not blocked) */
  protected _isValid: boolean;  // todo, find a new way to check this, no d3 enter/update render anymore
  /** Spatial index for matching a lat/lon to imagery coverage polygons */
  protected _whichPolygon: whichPolygon.Query<{ id: ImagerySourceID }> | null;

  /** CSS filter brightness value (0–2, default 1) */
  protected _brightness: number;
  /** CSS filter contrast value (0–2, default 1) */
  protected _contrast: number;
  /** CSS filter saturation value (0–2, default 1) */
  protected _saturation: number;
  /** CSS filter sharpness (actually an unsharp-mask) value (0–2, default 1) */
  protected _sharpness: number;
  /** Number of grid splits to apply when splitting tiles for alignment correction */
  protected _numGridSplits: number;

  /** Whether the imagery has been set up, from the url or the settings; nothing is saved before that */
  protected _settled: boolean;
  /** Whether `_hashChanged` is applying the url's imagery, so the change isn't the user's: it isn't saved, and the url keeps its params */
  protected _isApplyingUrl: boolean;
  /** The base imagery last seen, as the url names it, to find what the user changed */
  protected _shownBackground: string;
  /** The overlays last seen (not the locator overlay), to find what the user changed */
  protected _shownOverlayIDs: Set<ImagerySourceID>;
  /** The offset last seen, as the url names it, to find what the user changed */
  protected _shownOffset: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'imagery';
    this.requiredDependencies = new Set<SystemID>(['network']);
    this.optionalDependencies = new Set<SystemID>(['config', 'gfx', 'l10n', 'settings', 'urlhash']);

    this.sources = new Map<ImagerySourceID, ImagerySource>();
    this.features = new Map<ImagerySourceID, GeoJSON.Feature>();

    this._builtins = [];
    this._made = new WeakMap<ConfigItem, ImagerySource | null>();

    this._baseLayer = null;
    this._overlayLayers = new Map<ImagerySourceID, ImagerySource>();
    this._checkedBlocklists = [];
    this._checkedSourceIDs = new Set<ImagerySourceID>();
    this._isValid = true;
    this._whichPolygon = null;

    this._brightness = 1;
    this._contrast = 1;
    this._saturation = 1;
    this._sharpness = 1;
    this._numGridSplits = 0; // No grid by default.

    this._settled = false;
    this._isApplyingUrl = false;
    this._shownBackground = '';
    this._shownOverlayIDs = new Set<ImagerySourceID>();
    this._shownOffset = '';

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._configChanged = this._configChanged.bind(this);
    this._hashChanged = this._hashChanged.bind(this);
    this._imageryChanged = this._imageryChanged.bind(this);
    this._localeChanged = this._localeChanged.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const config = context.systems.config;   // optional
    const gfx = context.systems.gfx;
    const l10n = context.systems.l10n;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Settings that follow the user to other browsers
    settings?.registerSync(['imagery.favorites', 'imagery.lastUsed', 'imagery.opacity', 'imagery.overlays']);
    // Settings kept in this browser (a custom template may hold an access token)
    settings?.registerLocal(['imagery.custom', 'imagery.lastUsedToggle']);

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          config?.loadedAsync(),
          gfx?.initAsync(),      // `gfx.scene` will exist after `initAsync`
          l10n?.initAsync(),
          settings?.initAsync(),
          urlhash?.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        config?.on('configchange', this._configChanged);
        urlhash?.on('hashchange', this._hashChanged);
        gfx?.scene?.on('layerchange', this._imageryChanged);
        l10n?.on('localechange', this._localeChanged);

        // Add 'None', and 'Custom' - seed it with whatever template the user has used previously
        const none = new ImagerySourceNone(context);
        const custom = new ImagerySourceCustom(context);
        custom.template = settings?.get('imagery.custom[0].template') ?? '';
        this._builtins = [none, custom];
        for (const source of this._builtins) {
          source.reset();   // localize it
        }
        this._baseLayer = none;

        // Without ConfigSystem, we'll just have the builtin sources.
        this._configChanged(new Set<ConfigSection>(['imagery']));
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    return Promise.resolve();
  }


  /**
   * The config changed (`configchange`): makes the sources again, if they're what changed.
   * What's shown stays, if it's still there. Then the url and the settings are applied again, since they
   * may name imagery that wasn't there before. None of this is the user's choice, so nothing is saved.
   * @param sections - The sections of the config that changed
   */
  protected _configChanged(sections: Set<ConfigSection>): void {
    if (!sections.has('imagery')) return;

    const context = this.context;
    const settings = context.systems.settings;

    const hadLocator = this.sources.has(LOCATOR_KEY);
    const wasSettled = this._settled;
    this._settled = false;

    this._makeSources();

    // Switch to the newest version of what's shown
    const prevBase = this._baseLayer!;
    const base = this.getSourceByID(prevBase.id) ?? this.getSourceByID('none')!;
    if (base !== prevBase && base.id !== 'none') {
      base.offset = [...prevBase.offset];
      if (base instanceof ImagerySourceEsriWayback && prevBase instanceof ImagerySourceEsriWayback && prevBase.date) {
        base.date = prevBase.date;
      }
    }
    this._baseLayer = base;

    const overlays = [...this._overlayLayers.keys()].map(sourceID => this.getSourceByID(sourceID));
    this._overlayLayers.clear();
    for (const overlay of overlays) {
      if (overlay) this._overlayLayers.set(overlay.id, overlay);
    }

    // Default the locator overlay to "on"..
    const locator = this.sources.get(LOCATOR_KEY);
    if (locator && !hadLocator) {
      this._overlayLayers.set(locator.id, locator);
    }

    this._imageryChanged();

    if (wasSettled && !context.inIntro) {
      // `chooseDefaultSource` never picks 'none', so leave it if it's what the user wants
      const keepNone = (prevBase.id === 'none' && settings?.get('imagery.lastUsed') === 'none');
      this._setupImagery(keepNone);
    }
    this._settled = wasSettled;
  }


  /**
   * Makes the sources from the config's items, and rebuilds what's made from them.
   * A source that didn't change is the same object as before, with its offset and so on.
   */
  protected _makeSources(): void {
    const context = this.context;
    const config = context.systems.config;   // optional

    this.sources = new Map<ImagerySourceID, ImagerySource>();
    for (const source of this._builtins) {
      this.sources.set(source.id.toLowerCase(), source);
    }

    for (const scopeID of new Set<ScopeID>(['*', ...(config?.scopeIDs ?? [])])) {
      for (const [key, item] of config?.items(scopeID, 'imagery') ?? []) {
        let source = this._made.get(item);
        if (source === undefined) {
          try {
            source = this._makeSource(scopeID, item);
          } catch (err) {
            source = null;
            console.warn(`ImagerySystem: skipping imagery "${item.id}":`, err);  // eslint-disable-line no-console
          }
          this._made.set(item, source);
        }
        if (source) this.sources.set(key, source);
      }
    }

    // Rebuild the spatial index
    this.features = new Map<ImagerySourceID, GeoJSON.Feature>();
    for (const [key, source] of this.sources) {
      const feature = source.props.feature;
      if (feature) {
        this.features.set(key, { type: 'Feature', properties: { id: source.id }, geometry: feature.geometry });
      }
    }
    const features = [...this.features.values()] as GeoJSON.Feature<GeoJSON.Geometry, { id: ImagerySourceID }>[];
    this._whichPolygon = whichPolygon({ type: 'FeatureCollection', features: features });

    // Reset the blocklist check so it re-runs
    this._checkedBlocklists = [];
    this._checkedSourceIDs.clear();
  }


  /**
   * Makes a source from an item of the config.
   * @param scopeID - The scope that the item is in
   * @param item - The item
   * @return The source, localized and ready to use
   * @throws Will throw if the item can't be used
   */
  protected _makeSource(scopeID: ScopeID, item: ConfigItem<Partial<ImagerySourceProps>>): ImagerySource {
    const context = this.context;
    const wayback = context.services.wayback;

    const { id, assetID, assetVersion } = item;
    const props: Partial<ImagerySourceProps> = { ...item.props, id, assetID, assetVersion, scopeID };

    if (typeof item.props !== 'object' || Array.isArray(item.props)) {
      throw new Error('not an object');
    }
    if (this._builtins.some(source => source.id === id.toLowerCase())) {
      throw new Error(`can't replace the builtin "${id}"`);
    }
    for (const prop of ['name', 'description', 'template', 'nameStringID', 'descriptionStringID']) {
      if (typeof (props[prop] ?? '') !== 'string') {
        throw new Error(`${prop} is not text`);
      }
    }
    const zoomExtent: unknown = props.zoomExtent ?? [0, 22];
    if (!Array.isArray(zoomExtent) || zoomExtent.length !== 2 || !zoomExtent.every(Number.isFinite)) {
      throw new Error('zoomExtent is not [min, max]');
    }
    if (props.feature && !isCoverage(props.feature)) {
      throw new Error('feature is not a GeoJSON Feature with a Polygon or MultiPolygon');
    }

    // Instantiate the appropriate `ImagerySource` class
    let source: ImagerySource;
    if (props.type === 'bing') {
      source = new ImagerySourceBing(context, props);
    } else if (props.type === 'wayback' && wayback) {    // if the WaybackService exists..
      source = new ImagerySourceEsriWayback(context, props);
    } else if (/^EsriWorldImagery/.test(id)) {
      source = new ImagerySourceEsri(context, props);
    } else {
      source = new ImagerySource(context, props);
    }

    source.reset();   // localize it
    return source;
  }


  /**
   * Returns the ImagerySource with the given id.
   * @param sourceID - a source id
   * @return The ImagerySource, or `undefined` if not found
   */
  public source(sourceID?: ImagerySourceID): ImagerySource | undefined {
    if (!sourceID) return undefined;
    return this.sources.get(sourceID.toLowerCase());
  }


  /**
   * Called by the EditSystem to gather the sources being used to make an edit.
   * We return the English name of any active imagery layers, it will be included in the user's changeset.
   * @return Array of the names of imagery layers currently visible
   */
  public imageryUsed(): string[] {
    const results = new Set<string>();

    // Gather info about enabled base imagery
    const baseUsed = this._baseLayer?.imageryUsed;
    if (baseUsed && this._isValid) {
      results.add(baseUsed);
    }

    // Gather info about enabled overlay imagery (ignore locator)
    for (const overlay of this._overlayLayers.values()) {
      if (overlay.isLocatorOverlay()) continue;
      if (overlay.imageryUsed) {
        results.add(overlay.imageryUsed);
      }
    }

    return [...results];
  }


  /**
   * Returns array of known imagery sources that are valid at the given location and zoom.
   * @return Visible imagery sources
   */
  public visibleSources(): ImagerySource[] {
    if (!this.sources.size || !this._whichPolygon) return [];   // called too soon?

    const context = this.context;
    const viewport = context.viewport;
    const loc = viewport.centerLoc();
    const zoom = viewport.transform.zoom;

    const visible = new Set<ImagerySourceID>();
    (this._whichPolygon(loc, true) ?? [])
      .forEach(d => visible.add(d.id));

    const currSource = this._baseLayer;
    const sources = [...this.sources.values()];

    // Recheck blocked sources only if we detect new blocklists pulled from the OSM API.
    const osm = context.services.osm;
    const blocklists: RegExp[] = osm?.imageryBlocklists ?? [];
    const blocklistChanged = (blocklists.length !== this._checkedBlocklists.length) ||
      blocklists.some((regex, index) => String(regex) !== this._checkedBlocklists[index]);

    if (blocklistChanged) {
      this._checkedSourceIDs.clear();
      this._checkedBlocklists = blocklists.map(regex => String(regex));
    }

    // A source is checked against the blocklists when it's first one that could be shown, not all
    // 4,000 of them when the lists arrive: the patterns are slow on a long url, and most
    // sources are for somewhere else.
    const isBlocked = (source: ImagerySource): boolean => {
      if (!this._checkedSourceIDs.has(source.id)) {
        this._checkedSourceIDs.add(source.id);
        source.props.isBlocked = blocklists.some(regex => regex.test(source.template));
      }
      return source.props.isBlocked;
    };

    return sources.filter(source => {
      if (currSource === source) return true;    // always include the current imagery
      if (source.props.feature) {                // always include imagery with worldwide coverage..
        if (zoom && zoom < 6) return false;        // ..optionally exclude local imagery at low zooms
        if (!visible.has(source.id)) return false;   // ..and include imagery visible in given extent
      }
      return !isBlocked(source);   // even default sources may be blocked - iD#7905
    });
  }


  /**
   * Gets or sets the base layer source.
   * @param source - optional ImagerySource to set as base layer
   * @return The current base layer source when getting, or `this` when setting
   */
  public baseLayerSource(source?: ImagerySource): ImagerySource | null | this {
    if (!arguments.length) return this._baseLayer;

    // test source against OSM imagery blocklists..
    const osm = this.context.services.osm;
    if (!osm) return this;

    const blocklists: RegExp[] = osm?.imageryBlocklists ?? [];
    const template = source!.template;
    let fail = false;
    let tested = 0;
    let regex: RegExp;

    for (regex of blocklists) {
      fail = regex.test(template);
      tested++;
      if (fail) break;
    }

    // ensure at least one test was run.
    if (!tested) {
      regex = /.*\.google(apis)?\..*\/(vt|kh)[\?\/].*([xyz]=.*){3}.*/;
      fail = regex.test(template);
    }

    this._baseLayer = (!fail ? source! : this.getSourceByID('none')!);

    this._imageryChanged();
    return this;
  }


  /**
   * When we haven't been told to use a specific background imagery,
   * try several options to pick an appropriate imagery to use.
   * @return The chosen default ImagerySource
   */
  public chooseDefaultSource(): ImagerySource {
    const context = this.context;
    const settings = context.systems.settings;

    // Exclude overlays, 'none', or Custom with empty template,
    // Only real background imagery worth looking at.
    const visible = this.visibleSources().filter(s => {
      if (s.props.overlay) return false;
      if (s.id === 'none') return false;
      if ((s instanceof ImagerySourceCustom) && !s.template) return false;
      return true;
    });

    const first = visible[0];
    const best = visible.find(s => s.props.best);

    // Consider previously used imagery, if visible, unless it was 'none'
    // (The user's own choice wins over the 'best' imagery)
    const previousID = settings?.get('imagery.lastUsed') || 'none';
    const previous = (previousID !== 'none') && visible.find(s => s.id === previousID);

    return previous ||
      best ||
      first ||
      this.getSourceByID('Bing') ||  // fallback to Bing
      this.getSourceByID('none')!;   // maybe this is a custom Rapid that doesn't include Bing?
  }


  /**
   * Returns an ImagerySource for the given `sourceID`
   * @param sourceID - The sourceID to get
   * @return The `ImagerySource` with the given ID, or `undefined` if not found
   */
  public getSourceByID(sourceID: ImagerySourceID = ''): ImagerySource | undefined {
    if (/^EsriWayback/i.test(sourceID)) {   // ignore start date, if any
      sourceID = 'EsriWayback';
    }
    return this.sources.get(sourceID.toLowerCase());
  }


  /**
   * Activates the base layer with the given `sourceID`
   * This function will correctly handle IDs like `EsriWayback_<DATE>`.
   * @param sourceID - The sourceID to activate
   */
  public setSourceByID(sourceID: ImagerySourceID = ''): void {
    let date: string | undefined;
    const match = sourceID.match(/^EsriWayback\_?(.*)$/i);   // get start date, if any
    if (match) {
      sourceID = 'EsriWayback';
      date = match[1];
    }

    const source = this.getSourceByID(sourceID);
    if (source) {
      if (date) {
        (source as ImagerySourceEsriWayback).date = date;
      }
      this.baseLayerSource(source);
    }
  }


  /**
   * Checks if the given source is currently being shown (as base or overlay)
   * @param source - The imagery source to check
   * @return `true` if the source is currently visible
   */
  public showsLayer(source?: ImagerySource): boolean {
    const currSource = this._baseLayer;
    if (!source || !currSource) return false;
    return source.id === currSource.id || this._overlayLayers.has(source.id);
  }


  /**
   * Returns the current overlay imagery sources
   * @return Array of overlay ImagerySource objects
   */
  public overlayLayerSources(): ImagerySource[] {
    return [...this._overlayLayers.values()];
  }


  /**
   * Toggles an overlay layer on or off
   * @param source - The imagery source to toggle
   */
  public toggleOverlayLayer(source: ImagerySource): void {
    if (this._overlayLayers.has(source.id)) {
      this._overlayLayers.delete(source.id);
    } else {
      this._overlayLayers.set(source.id, source);
    }
    this._imageryChanged();
  }


  /**
   * This makes sure that only the overlays identified by `enableIDs` are in the list
   * ignoring the "locator overlay"
   * @param enableIDs - Iterable Set or Array of sourceIDs to enable
   */
  public enableOverlayLayers(enableIDs: Iterable<ImagerySourceID>): void {
    for (const [sourceID, source] of this._overlayLayers) {
      if (source.isLocatorOverlay()) continue;  // ignore this one
      this._overlayLayers.delete(sourceID);     // remove all others
    }

    for (const enableID of enableIDs) {             // add what belongs
      const source = this.getSourceByID(enableID);  // note that enableID is case insensitive
      if (source) {
        this._overlayLayers.set(source.id, source);
      }
    }

    this._imageryChanged();
  }


  /**
   * Nudge offset, in delta pixels [dx,dy]
   * @param delta - pixels to nudge, as [dx, dy]
   * @param _zoom - the current zoom (unused, obtained from viewport)
   */
  public nudge(delta: Vec2, _zoom?: number): void {
    if (this._baseLayer) {
      const zoom = this.context.viewport.transform.zoom;
      this._baseLayer.nudge(delta, zoom);
      this._imageryChanged();
    }
  }


  /**
   * Gets the current imagery offset in pixels [x, y]
   * @return  Current `[x, y]` pixel offset for the base imagery layer
   */
  public get offset(): Vec2 {
    return this._baseLayer?.offset ?? [0, 0];
  }

  /**
   * Sets the imagery offset in pixels [x, y]
   * @param val - `[x, y]` pixel offset to apply to the base imagery layer
   */
  public set offset([setX, setY]: Vec2) {
    const [currX, currY] = this._baseLayer?.offset ?? [0, 0];
    if (setX === currX && setY === currY) return;  // no change

    if (this._baseLayer) {
      this._baseLayer.offset = [setX, setY];
      this._imageryChanged();
    }
  }

  /**
   * Gets the current brightness value (default 1)
   * @return  Current brightness multiplier (1 = normal)
   */
  public get brightness(): number {
    return this._brightness;
  }

  /**
   * Sets the brightness value
   * @param val - Brightness multiplier (1 = normal)
   */
  public set brightness(val: number) {
    if (val === this._brightness) return;  // no change
    this._brightness = val;

    const gfx = this.context.systems.gfx;
    const layer = gfx?.scene?.layers?.get('background') as PixiLayerBackgroundTiles;
    layer?.setBrightness(val);
    this._imageryChanged();
  }

  /**
   * Gets the current contrast value (default 1)
   * @return  Current contrast multiplier (1 = normal)
   */
  public get contrast(): number {
    return this._contrast;
  }

  /**
   * Sets the contrast value
   * @param val - Contrast multiplier (1 = normal)
   */
  public set contrast(val: number) {
    if (val === this._contrast) return;  // no change
    this._contrast = val;

    const gfx = this.context.systems.gfx;
    const layer = gfx?.scene?.layers?.get('background') as PixiLayerBackgroundTiles;
    layer?.setContrast(val);
    this._imageryChanged();
  }

  /**
   * Gets the current saturation value (default 1)
   * @return  Current saturation multiplier (1 = normal)
   */
  public get saturation(): number {
    return this._saturation;
  }

  /**
   * Sets the saturation value
   * @param val - Saturation multiplier (1 = normal)
   */
  public set saturation(val: number) {
    if (val === this._saturation) return;  // no change
    this._saturation = val;

    const gfx = this.context.systems.gfx;
    const layer = gfx?.scene?.layers?.get('background') as PixiLayerBackgroundTiles;
    layer?.setSaturation(val);
    this._imageryChanged();
  }

  /**
   * Gets the current sharpness value (default 1)
   * @return  Current sharpness multiplier (1 = normal)
   */
  public get sharpness(): number {
    return this._sharpness;
  }

  /**
   * Sets the sharpness value
   * @param val - Sharpness multiplier (1 = normal)
   */
  public set sharpness(val: number) {
    if (val === this._sharpness) return;  // no change
    this._sharpness = val;

    const gfx = this.context.systems.gfx;
    const layer = gfx?.scene?.layers?.get('background') as PixiLayerBackgroundTiles;
    layer?.setSharpness(val);
    this._imageryChanged();
  }

  /**
   * Gets the current number of grid splits (default 0)
   * @return  Current grid-split count (0 = no splits)
   */
  public get numGridSplits(): number {
    return this._numGridSplits;
  }

  /**
   * Sets the number of grid splits
   * @param val - Number of grid splits (0 = no splits)
   */
  public set numGridSplits(val: number) {
    if (val === this._numGridSplits) return;  // no change
    this._numGridSplits = val;
    this._imageryChanged();
  }


  /**
   * Respond to any changes appearing in the url hash.
   * The first url sets up the imagery (see `_setupImagery`).  After that, imagery the user puts
   * in the url overrides the settings, without being saved.
   * (When `background`, `overlays` or `offset` goes away, the imagery stays as it is.)
   * If the url names imagery that isn't there yet, because `config=` changed too, `_configChanged` shows it later.
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    // Let the others respond first: what we show by default depends on where the map is.
    Promise.resolve().then(() => {
      if (!this._settled) {
        this._setupImagery();
        return;
      }

      const isNew = (k: string): boolean => currParams.get(k) !== prevParams.get(k);
      this._isApplyingUrl = true;
      try {
        // background
        const background = this._urlValue(currParams, 'background');
        if (background !== undefined && isNew('background')) {
          this._applyBackground(background);
        }

        // overlays
        const overlays = this._urlValue(currParams, 'overlays');
        if (overlays !== undefined && isNew('overlays')) {
          this.enableOverlayLayers(utilExtractValues(overlays).filter(Boolean));
        }

        // offset
        const offset = this._urlValue(currParams, 'offset');
        if (offset !== undefined && isNew('offset')) {
          this.offset = geoMetersToOffset(this._parseOffset(offset)) as Vec2;
        }
      } finally {
        this._isApplyingUrl = false;
      }
    });
  }


  /**
   * Sets up the imagery, at startup and after the config's imagery changed:
   * the imagery the url names, or else what the user saved, without saving any of it.
   * (Saved overlays are only shown where they can be seen, so they aren't credited in changesets elsewhere.)
   * @param keepNone - `true` to leave the base imagery off, unless the url names one
   */
  protected _setupImagery(keepNone = false): void {
    const urlhash = this.context.systems.urlhash;

    // background
    const background = urlhash?.getParam('background');
    if (background === undefined || !this._applyBackground(background)) {
      if (!keepNone) {
        this.baseLayerSource(this.chooseDefaultSource());
      }
    }

    // overlays
    const overlays = urlhash?.getParam('overlays');
    if (overlays !== undefined) {
      this.enableOverlayLayers(utilExtractValues(overlays).filter(Boolean));
    } else {
      const visibleIDs = new Set<ImagerySourceID>(this.visibleSources().map(source => source.id));
      const savedIDs = this._readSavedOverlays().filter(sourceID => visibleIDs.has(sourceID));
      this.enableOverlayLayers([...this._overlayLayers.keys(), ...savedIDs]);   // and the ones already shown
    }

    // offset
    const offset = urlhash?.getParam('offset');
    if (offset !== undefined) {
      this.offset = geoMetersToOffset(this._parseOffset(offset)) as Vec2;
    }

    this._settled = true;
  }


  /**
   * Returns a url param's value, unless it was dropped since, by a change made while the same url was being read.
   * @param params - The url's params, as they were emitted
   * @param k - The param to get
   * @return The param's value, or `undefined` if it isn't in the url
   */
  protected _urlValue(params: Map<string, string>, k: string): string | undefined {
    const urlhash = this.context.systems.urlhash;
    const val = params.get(k);
    return (val !== undefined && urlhash?.getParam(k) === val) ? val : undefined;
  }


  /**
   * Shows the base imagery named by a url `background` value.
   * It can be a sourceID (Esri Wayback can include a date), or `custom:<template>`.
   * @param val - The url's value
   * @return `true` if the imagery was found and shown
   */
  protected _applyBackground(val: string): boolean {
    if (/^custom:/i.test(val)) {
      const custom = this.getSourceByID('custom');
      const template = val.slice(7);
      if (!(custom instanceof ImagerySourceCustom) || !template) return false;
      custom.template = template;
      this.baseLayerSource(custom);
      return true;
    }

    if (!this.getSourceByID(val)) return false;
    this.setSourceByID(val);  // Calling `setSourceByID` handles Esri Wayback w/date
    return true;
  }


  /**
   * Returns the base imagery as a url `background` value names it.
   * @return The value, or '' if there is no base imagery
   */
  protected _backgroundValue(): string {
    const baseLayer = this._baseLayer;
    if (!baseLayer) return '';

    const baseLayerID = baseLayer.key;  // note: use `key` here - for Wayback it will include the date
    return baseLayerID === 'custom' ? `custom:${baseLayer.template}` : baseLayerID;
  }


  /**
   * Checks whether a url `background` value names the base imagery being shown.
   * @param val - The url's value
   * @return `true` if it does
   */
  protected _matchesBackground(val: string): boolean {
    const baseLayer = this._baseLayer;
    if (!baseLayer) return false;

    if (/^custom:/i.test(val)) {
      return this._backgroundValue() === `custom:${val.slice(7)}`;
    }
    if (this.getSourceByID(val) !== baseLayer) return false;

    // A date for Esri Wayback has to match too (it shows the closest release to the date)
    const date = val.match(/^EsriWayback_(.+)$/i)?.[1];
    if (!date) return true;
    const wayback = this.context.services.wayback;
    return (wayback?.chooseClosestDate(date) ?? date) === (baseLayer as ImagerySourceEsriWayback).date;
  }


  /**
   * Parses a url `offset` value, in meters, e.g. `offset=-10.5,20`
   * @param val - The url's value
   * @return The offset in meters, as [x, y]
   */
  protected _parseOffset(val: string): Vec2 {
    let [x, y] = val.split(/[;,]/).map(s => s.trim()).map(Number);
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    return [x, y];
  }


  /**
   * Returns an offset as a url `offset` value names it.
   * @param meters - The offset in meters, as [x, y]
   * @return The value, or '' for no offset
   */
  protected _offsetValue(meters: Vec2): string {
    const EPSILON = 0.01;
    const x = +meters[0].toFixed(2);
    const y = +meters[1].toFixed(2);
    return (Math.abs(x) > EPSILON || Math.abs(y) > EPSILON) ? `${x},${y}` : '';
  }


  /**
   * Reads the overlays the user saved in settings.
   * @return The saved overlay sourceIDs
   */
  protected _readSavedOverlays(): ImagerySourceID[] {
    const settings = this.context.systems.settings;
    const saved = settings?.get<ImagerySourceID[]>('imagery.overlays');
    return Array.isArray(saved) ? saved : [];
  }


  /**
   * Called whenever the imagery changes.
   * This will save what the user changed, trigger a redraw, and emit an 'imagerychange' event.
   * The user's base imagery is saved as `imagery.lastUsed`, and the overlays they turn on or off in
   * `imagery.overlays` (only those, so overlays a link shows for this session don't replace the user's).
   * Nothing is saved while the url or settings set the imagery, or in the walkthrough.  The offset isn't saved.
   * The imagery isn't written to the url: a link's `background`, `overlays` and `offset` stay there only
   * until the imagery no longer matches them, and then they're dropped (see `API.md`).
   */
  protected _imageryChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // What changed since this was last called (ignore the locator overlay)
    const background = this._backgroundValue();
    const overlayIDs = new Set<ImagerySourceID>();
    for (const overlay of this._overlayLayers.values()) {
      if (overlay.isLocatorOverlay()) continue;
      overlayIDs.add(overlay.id);
    }
    const offset = this._offsetValue(geoOffsetToMeters(this.offset));

    const changedBackground = (background !== this._shownBackground);
    const changedOverlayIDs = [...overlayIDs].filter(sourceID => !this._shownOverlayIDs.has(sourceID))
      .concat([...this._shownOverlayIDs].filter(sourceID => !overlayIDs.has(sourceID)));
    const changedOffset = (offset !== this._shownOffset);

    this._shownBackground = background;
    this._shownOverlayIDs = overlayIDs;
    this._shownOffset = offset;

    const changed = changedBackground || changedOverlayIDs.length > 0 || changedOffset;
    if (changed && this._settled && !this._isApplyingUrl && !context.inIntro) {
      if (changedBackground && this._baseLayer) {
        settings?.set('imagery.lastUsed', this._baseLayer.id);
      }

      if (changedOverlayIDs.length) {
        const saved = new Set<ImagerySourceID>(this._readSavedOverlays());
        for (const sourceID of changedOverlayIDs) {
          if (overlayIDs.has(sourceID)) {
            saved.add(sourceID);
          } else {
            saved.delete(sourceID);
          }
        }
        settings?.set('imagery.overlays', [...saved]);
      }

      // drop the url's imagery once it no longer matches (overlays it names that don't exist are ignored)
      const urlBackground = urlhash?.getParam('background');
      if (urlBackground !== undefined && !this._matchesBackground(urlBackground)) {
        urlhash?.setParam('background', null);
      }

      const urlOverlays = urlhash?.getParam('overlays');
      if (urlOverlays !== undefined) {
        const urlIDs = new Set<ImagerySourceID>();
        for (const val of utilExtractValues(urlOverlays)) {
          const source = this.getSourceByID(val);
          if (source && !source.isLocatorOverlay()) {
            urlIDs.add(source.id);
          }
        }
        if (urlIDs.size !== overlayIDs.size || [...urlIDs].some(sourceID => !overlayIDs.has(sourceID))) {
          urlhash?.setParam('overlays', null);
        }
      }

      const urlOffset = urlhash?.getParam('offset');
      if (urlOffset !== undefined && this._offsetValue(this._parseOffset(urlOffset)) !== offset) {
        urlhash?.setParam('offset', null);
      }
    }

    gfx?.immediateRedraw('background');
    this.emit('imagerychange');
  }


  /**
   * Call this whenever the locale changes.
   * It will lock in the new locale and relocalize all the imagery sources.
   * These are cached, so switching back to an already-seen locale should be fast.
   * @param localeCode - optional new locale code (fallback to getting it from LocalizationSystem, or en-US)
   */
  protected _localeChanged(localeCode?: string): void {
    const l10n = this.context.systems.l10n;

    // Ensure that we have a current locale code.
    localeCode ||= l10n?.localeCode ?? 'en-US';

    // Localize the ImagerySources
    for (const source of this.sources.values()) {
      source.setLocale(localeCode);
    }
  }

}


/**
 * Whether a value is a GeoJSON Feature that can say where imagery is: one with a Polygon or MultiPolygon.
 * @param val - The value to check
 * @return `true` if it is
 */
function isCoverage(val: unknown): val is GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> {
  const geometry = (val as Nullable<GeoJSON.Feature>)?.geometry;
  if (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon') return false;

  const polygons: unknown = (geometry.type === 'Polygon') ? [geometry.coordinates] : geometry.coordinates;
  const isPoint = (point: unknown): boolean => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]);
  const isRing = (ring: unknown): boolean => Array.isArray(ring) && ring.length > 0 && ring.every(isPoint);
  const isPolygon = (rings: unknown): boolean => Array.isArray(rings) && rings.length > 0 && rings.every(isRing);
  return Array.isArray(polygons) && polygons.every(isPolygon);
}
