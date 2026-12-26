import { AbstractSystem } from './AbstractSystem.ts';
import { Extent } from '../geo/Extent.ts';
import { makeDataID } from '../data/dataID.ts';
import { utilDate, utilDateString } from '../util/date.ts';
import { utilExtractValues } from '../util/string.ts';
import { utilIterable } from '../util/iterable.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { MarkerData } from '../data/MarkerData.ts';
import type { OneOrMore } from '../util/iterable.ts';
import type { SelectMode } from '../modes/SelectMode.ts';


/**
 * Returns the data ID of a photo. Each photo service keeps its images in a `${layerID}-images`
 * cache, which is also the spatial ID in their data IDs (see `design/data-ids.md`).
 * @param layerID - The photo layer, e.g. 'mapillary'
 * @param photoID - The photo's ID in that service
 * @return The photo's data ID, e.g. 'mapillary-images:123'
 */
export function photoDataID(layerID: PhotoLayerID, photoID: PhotoID): DataID {
  return makeDataID(`${layerID}-images`, photoID);
}


/** Date filter types ('fromDate' or 'toDate') */
export type DateFilter = 'fromDate' | 'toDate';


/**
 * `PhotoSystem` maintains the state of the photo viewer.
 *
 * Properties available:
 * - `fromDate`         - Current fromDate filter value
 * - `toDate`           - Current toDate filter value
 * - `usernames`        - Current usernames filter value
 * - `currPhotoID`      - Current PhotoID
 * - `currPhotoLayerID` - Current Photo LayerID
 * - `currDetectionID`  - Current DetectionID
 * - `currLayerID`      - Current Detection LayerID
 *
 * Events available:
 * -  `photochange` - Fires on any change in selected photo, detection, or filtering options
 */
export class PhotoSystem extends AbstractSystem {

  /** ID of the currently visible photo layer (e.g. 'mapillary', 'streetside') */
  protected _currPhotoLayerID: PhotoLayerID | null = null;
  /** ID of the currently selected photo */
  protected _currPhotoID: PhotoID | null = null;
  /** ID of the layer containing the currently selected detection */
  protected _currLayerID: LayerID | null = null;
  /** ID of the currently selected detection */
  protected _currDetectionID: DetectionID | null = null;

  /** Photo types currently shown (e.g. 'flat', 'panoramic') */
  protected _filterPhotoTypes: Set<PhotoType>;
  /** Earliest capture date accepted by the date filter (ISO date string), or null for no lower bound */
  protected _filterFromDate: string | null = null;
  /** Latest capture date accepted by the date filter (ISO date string), or null for no upper bound */
  protected _filterToDate: string | null = null;
  /** Usernames to include in the photo filter, or null to show all users */
  protected _filterUsernames: string[] | null = null;
  /** Whether `_hashChanged` is applying the url's filters, so the change isn't the user's and the url keeps its params */
  protected _isApplyingUrl: boolean;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'photos';
    this.optionalDependencies = new Set<SystemID>(['gfx', 'map', 'urlhash', 'ui']);

    this._filterPhotoTypes = new Set<PhotoType>(this.photoTypes);
    this._isApplyingUrl = false;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._hashChanged = this._hashChanged.bind(this);
    this._layerChanged = this._layerChanged.bind(this);
    this._photoChanged = this._photoChanged.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const gfx = context.systems.gfx;
    const urlhash = context.systems.urlhash;

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          gfx?.initAsync(),   // `gfx.scene` will exist after `initAsync`
          urlhash?.initAsync(),
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        gfx?.scene?.on('layerchange', this._layerChanged);
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return  Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    return Promise.resolve();
  }


  /**
   * Respond to any changes appearing in the url hash
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const urlhash = context.systems.urlhash;
    const scene = gfx?.scene;

    // photo_overlay (legacy)
    // turns on photo layers, e.g. `photo_overlay=kartaview;mapillary;streetside`, like `layers=` does now.
    // It's read once: the url doesn't keep `photo_overlay` (see API.md).
    const photoOverlay = currParams.get('photo_overlay');
    if (photoOverlay !== undefined) {
      const vals = utilExtractValues(photoOverlay).filter(Boolean);
      scene?.enableLayers(this.layerIDs.filter(layerID => vals.includes(layerID)));
      urlhash?.setParam('photo_overlay', null);
    }

    // The filters are for this session only: a link's filters are kept in the url until the user
    // changes them, and the filters the user picks aren't written to it (see `setDateFilter`).
    // (Not a value that was dropped since, by a change made while the same url was being read.
    // When a filter's param goes away, the filter stays as it is.)
    const newValue = (k: string): string | undefined => {
      const val = currParams.get(k);
      return (val !== undefined && val !== prevParams.get(k) && urlhash?.getParam(k) === val) ? val : undefined;
    };

    this._isApplyingUrl = true;
    try {
      // photo_dates
      // support a from-to date range, like `photo_dates=2019-01-01|2020-12-31`
      const newPhotoDates = newValue('photo_dates');
      if (newPhotoDates !== undefined) {
        const [fromDateStr, toDateStr] = utilExtractValues(newPhotoDates);
        this.setDateFilter('fromDate', fromDateStr);
        this.setDateFilter('toDate', toDateStr);
      }

      // photo_username
      // support delimited list of usernames, e.g. 'photo_usernames=quincylvania,chrisbeddow'
      const newPhotoUsername = newValue('photo_username');
      if (newPhotoUsername !== undefined) {
        this.setUsernameFilter(utilExtractValues(newPhotoUsername).filter(Boolean));
      }
    } finally {
      this._isApplyingUrl = false;
    }

    // photo
    // support opening a specific LayerID and PhotoID, e.g. `photo=mapillary|<PhotoID>`
    const newPhoto = currParams.get('photo') || '';
    const oldPhoto = prevParams.get('photo') || '';
    if (newPhoto !== oldPhoto) {
      const [layerID, photoID] = utilExtractValues(newPhoto);
      if (layerID && photoID) {
        this.selectPhoto(layerID, photoID);
      } else {
        this.selectPhoto();  // deselect
      }
    }

    // detections
    // support opening a specific LayerID and DetectionID, e.g. `detection=mapillary-detections|<DetectionID>`
    const newDetection = currParams.get('detection') || '';
    const oldDetection = prevParams.get('detection') || '';
    if (newDetection !== oldDetection) {
      const [layerID, detectionID] = utilExtractValues(newDetection);
      if (layerID && detectionID) {
        this.selectDetection(layerID, detectionID);
      } else {
        this.selectDetection();  // deselect
      }
    }
  }


  /**
   * Respond to any changes in the layers that are enabled
   */
  protected _layerChanged(): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const scene = gfx?.scene;
    if (!scene) return;

    // Update detections
    // If there is a currently selected detection, return to browse mode.
    for (const layerID of this.detectionLayerIDs) {
      const layer = scene.layers.get(layerID);
      if (layer && !layer.enabled && this._currLayerID === layerID) {
        context.enter('browse');
        this.selectDetection();  // deselect
      }
    }

    // Update photos
    // If there is a current photo layer, refresh it by calling `selectPhoto` again.
    // (Maybe the detections layers changed, and we need to redraw the viewer
    // to remove the highlighting or make the segmentations appear or disappear)
    let enabledCount = 0;
    for (const layerID of this.photoLayerIDs) {
      const layer = scene.layers.get(layerID);
      if (layer?.enabled) {
        enabledCount++;
      }
      if (layerID === this._currPhotoLayerID) {
        if (layer?.enabled) {
          this.selectPhoto(this._currPhotoLayerID, this._currPhotoID);  // keep selection
        } else {
          this.selectPhoto();  // deselect
        }
      }
    }

    if (!enabledCount) {  // no photo layers enabled, hide the viewer
      this.hideViewer();
    }
  }


  /**
   * Called whenever the photo changes.
   * This will update the urlhash (the current photo and detection), and emit a 'photochange' event.
   */
  protected _photoChanged(): void {
    const context = this.context;
    const urlhash = context.systems.urlhash;

    if (urlhash) {
      // current photo
      let photoString;
      if (this._currPhotoLayerID && this._currPhotoID) {
        photoString = `${this._currPhotoLayerID}|${this._currPhotoID}`;
      }
      urlhash.setParam('photo', photoString);

      // current detection
      let detectionString;
      if (this._currLayerID && this._currDetectionID) {
        detectionString = `${this._currLayerID}|${this._currDetectionID}`;
      }
      urlhash.setParam('detection', detectionString);
    }

    // No redraw: what changed on the map is the classes of a photo or a detection, and the scene
    // asks for a frame when a class changes (`scene.setClass`). Select mode calls this on every
    // exit, with or without a photo, and a redraw makes the OSM layer do its whole pass.
    this.emit('photochange');
  }


  /**
   * Called when a filter changed (the dates, the usernames, the kinds of photo): the layers that
   * draw photos and detections draw again what they show. They keep their features while only
   * the view moves, so each has to be told.
   */
  protected _filtersChanged(): void {
    const gfx = this.context.systems.gfx;   // optional

    for (const layerID of this.layerIDs) {
      gfx?.immediateRedraw(layerID);
    }
  }


  /**
   * Called by the EditSystem to gather the sources being used to make an edit.
   * We can return the English names of:
   *  - current photo layer (if showing a photo)
   *  - current detection layer (if showing a detection)
   * These strings will be included in the user's changeset as sources.
   * @return  Array of layers currently being used.
   */
  public photosUsed(): string[] {
    // These are the English layer names that will appear in the changeset tag if the layer is used.
    const LAYERNAMES: Record<LayerID, string> = {
      'streetside': 'Bing Streetside',
      'mapillary': 'Mapillary',
      'mapillary-detections': 'Mapillary Detected Objects',
      'mapillary-signs': 'Mapillary Traffic Signs',
      'kartaview': 'KartaView',
      'panoramax': 'Panoramax',
      'fotoshi': 'Fotoshi'
    };

    const results = [];

    if (this._currPhotoLayerID && this._currPhotoID) {
      results.push(LAYERNAMES[this._currPhotoLayerID]);
    }
    if (this._currLayerID && this._currDetectionID) {
      results.push(LAYERNAMES[this._currLayerID]);
    }

    return results;
  }


  /**
   * The complete set of layerIDs managed by this system (photo and detection layers).
   * @return  All available layerIDs
   * @readonly
   */
  public get layerIDs(): LayerID[] {
    return ['streetside', 'mapillary', 'mapillary-detections', 'mapillary-signs', 'kartaview', 'panoramax', 'fotoshi', 'fotoshi-existing', 'fotoshi-new'];
  }

  /**
   * The layerIDs that show street-level photos (excludes detection layers).
   * @return  All available photo layerIDs
   * @readonly
   */
  public get photoLayerIDs(): PhotoLayerID[] {
    return ['streetside', 'mapillary', 'kartaview', 'panoramax', 'fotoshi'];
  }

  /**
   * The layerIDs that show detections (detected objects and traffic signs).
   * @return  All available detection layerIDs
   * @readonly
   */
  public get detectionLayerIDs(): LayerID[] {
    return ['mapillary-detections', 'mapillary-signs'];
  }

  /**
   * The photo types that the type filter can toggle.
   * @return  All available photo types
   * @readonly
   */
  public get photoTypes(): PhotoType[] {
    return ['flat', 'panoramic'];
  }

  /**
   * The date filter keys supported by `setDateFilter` / `dateFilterValue`.
   * @return  All available date filters
   * @readonly
   */
  public get dateFilters(): DateFilter[] {
    return ['fromDate', 'toDate'];
  }

  /**
   * The lower bound of the capture-date filter; photos captured before this date are hidden.
   * @return  The from date filter value, as YYYY-MM-DD, or null if unset
   * @readonly
   */
  public get fromDate(): string | null {
    return this._filterFromDate;
  }

  /**
   * The upper bound of the capture-date filter; photos captured after this date are hidden.
   * @return  The to date filter value, as YYYY-MM-DD, or null if unset
   * @readonly
   */
  public get toDate(): string | null {
    return this._filterToDate;
  }

  /**
   * The usernames used to filter photos; only photos from these users are shown.
   * @return  The usernames filter value, or null if unset
   * @readonly
   */
  public get usernames(): string[] | null {
    return this._filterUsernames;
  }

  /**
   * The layerID of the currently selected photo.
   * @return  The current photo layerID
   * @readonly
   */
  public get currPhotoLayerID(): PhotoLayerID | null {
    return this._currPhotoLayerID;
  }

  /**
   * The ID of the currently selected photo.
   * @return  The current photoID
   * @readonly
   */
  public get currPhotoID(): string | null {
    return this._currPhotoID;
  }

  /**
   * The layerID of the currently selected detection.
   * @return  The current detection layerID
   * @readonly
   */
  public get currLayerID(): LayerID | null {
    return this._currLayerID;
  }

  /**
   * The ID of the currently selected detection.
   * @return  The current detectionID
   * @readonly
   */
  public get currDetectionID(): string | null {
    return this._currDetectionID;
  }


  /**
   * Pass falsy values to deselect the layer and photo.
   * @param layerID - The layerID to select
   * @param photoID - The photoID to select
   */
  public selectPhoto(layerID: PhotoLayerID | null = null, photoID: PhotoID | null = null): void {
    const context = this.context;
    const map = context.systems.map;
    const gfx = context.systems.gfx;
    const scene = gfx?.scene;

    const didChange = (this._currPhotoLayerID !== layerID || this._currPhotoID !== photoID);

    // If we're selecting a photo then make sure its layer is enabled too.
    if (scene && layerID && this.photoLayerIDs.includes(layerID) && !this.isLayerEnabled(layerID)) {
      // Remember the photo, so `_layerChanged` selects it once the layer is on
      this._currPhotoLayerID = layerID;
      this._currPhotoID = photoID;
      scene.enableLayers(layerID);
      return;  // exit to avoid infinite loop, we will be right back in here via `_layerChanged` handler.
    }

    // Clear out any existing selection..
    this._currPhotoLayerID = null;
    this._currPhotoID = null;
    scene?.clearClass('selectphoto');

    // Apply the new selection..
    if (photoID && layerID && this.photoLayerIDs.includes(layerID)) {
      const service = context.services[layerID];
      if (!service) return;

      this._currPhotoLayerID = layerID;
      this._currPhotoID = photoID;
      scene?.setClass('selectphoto', photoDataID(layerID, photoID));

      // Try to show the viewer with the image selected..
      (service as any).selectImageAsync(photoID)
        .then((photo: any) => {
          if (!photo) return;
          if (photo.id !== this._currPhotoID) return;  // exit if something else is now selected
          if (this._currDetectionID) return;  // don't adjust the map if a detection is already selected

          if (didChange) {
            map?.centerEase(photo.loc);
          }
        })
        .then(() => this.showViewer());
    }

    this._photoChanged();
  }


  /**
   * Pass falsy values to deselect the layer and detection.
   * @param layerID - The layerID to select
   * @param detectionID - The detectionID to select
   */
  public selectDetection(layerID: LayerID | null = null, detectionID: DetectionID | null = null): void {
    const context = this.context;
    const map = context.systems.map;
    const gfx = context.systems.gfx;
    const scene = gfx?.scene;

    // If we're selecting a detection then make sure its layer is enabled too.
    if (scene && layerID && this.detectionLayerIDs.includes(layerID) && !this.isLayerEnabled(layerID)) {
      scene.enableLayers(layerID);
      return;  // exit to avoid infinite loop, we will be right back in here via `_layerChanged` handler.
    }

    // Clear out any existing selection..
    this._currLayerID = null;
    this._currDetectionID = null;
    scene?.clearClass('selectdetection');
    scene?.clearClass('highlightphoto');

    // Apply the new selection..
    if (detectionID && layerID && this.detectionLayerIDs.includes(layerID)) {
      const photoLayerID = layerID.split('-')[0] as PhotoLayerID;     // e.g. 'mapillary-signs' -> 'mapillary'
      const service = context.services[photoLayerID];
      if (!service) return;

      this._currLayerID = layerID;
      this._currDetectionID = detectionID;
      scene?.setClass('selectdetection', makeDataID(layerID, detectionID));   // the layer has the same ID as the detection's cache

      // Try to highlight any photos that show this detection,
      // And try to select a photo in the viewer that shows it.
      (service as any).selectDetectionAsync(detectionID)
        .then((detection: MarkerData) => {
          if (!detection) return;
          if (detection.id !== this._currDetectionID) return;  // exit if something else is now selected

          // Handle the situation where we want to select a detection,
          // but we haven't properly entered SelectMode yet.
          // This can happen if the detection arrived in the URL hash.
          if (!context.selectedIDs().includes(detection.dataID)) {
            context.enter('select', { selection: [detection.dataID] });
            return;  // exit to avoid infinite loop - entering select mode will bring us right back in here.
          }

          // Highlight any images that show this detection..
          const images = (detection.props.images ?? []) as { id: string }[];
          const highlightPhotoIDs = images.map(image => image.id);
          for (const photoID of highlightPhotoIDs) {
            scene?.setClass('highlightphoto', photoDataID(photoLayerID, photoID));
          }

          // Try to select a photo that shows this detection..
          // - If the current photo already shows it, keep it selected
          // - Otherwise choose the "best" photo suggested by the detection
          // - Otherwise no selected photo.
          let bestPhotoID: string | null = null;
          if (this._currPhotoID && this._currPhotoLayerID === photoLayerID && highlightPhotoIDs.includes(this._currPhotoID)) {
            bestPhotoID = this._currPhotoID;   // curr photo shows it
          } else if (detection.props?.bestImageID) {
            bestPhotoID = detection.props?.bestImageID as string;
          }

          // If we are changing the selected photo to a new photo,
          // Try to adjust the map to show both the detection and the best photo (if any)
          // (note: make sure the detection actually has a location, see Rapid#1557)
          if (bestPhotoID && detection.loc && (!this._currPhotoID || this._currPhotoID !== bestPhotoID)) {
            const extent = new Extent(detection.loc);
            const bestPhoto = (service as any).getImage(bestPhotoID) as MarkerData;
            if (bestPhoto?.loc) {
              extent.extendSelf(bestPhoto.loc);
            }

            // Need to zoom out a little to see both things?
            if (map) {
              const needZoom = map.trimmedExtentZoom(extent) - 0.5;  // little extra so the things aren't at the map edges
              const currZoom = context.viewport.transform.zoom;
              map.centerZoomEase(extent.center(), Math.min(needZoom, currZoom));
            }
          }

          // Select the best photo (if any)
          this.selectPhoto(photoLayerID, bestPhotoID);
        });

    // If there is now no detection selected, we should still refresh the viewer,
    // in case it needs to replace any detection highlights or segmentations..
    } else {
      this.selectPhoto(this._currPhotoLayerID, this._currPhotoID);  // keep selection
    }

    this._photoChanged();
  }


  /**
   * Gets a date filter value
   * @param val - 'fromDate' or 'toDate'
   * @return  The from date or to date value, or `null` if unset
   */
  public dateFilterValue(val: DateFilter): string | null {
    if (val === 'fromDate') return this._filterFromDate;
    if (val === 'toDate') return this._filterToDate;
    return null;
  }


  /**
   * Sets a date filter value, for this session.
   * (It isn't written to the url, and a link's `photo_dates` is dropped from it.)
   * @param type - 'fromDate' or 'toDate'
   * @param val - the value to set it to, should be in YYYY-MM-DD format
   */
  public setDateFilter(type: DateFilter, val: Nullable<string>): void {
    const urlhash = this.context.systems.urlhash;

    if (!this._isApplyingUrl) {
      urlhash?.setParam('photo_dates', null);
    }

    const newValue = utilDateString(val) || null;
    const newDate = utilDate(val);
    let didChange = false;

    if (type === 'fromDate') {   // set the fromDate..
      this._filterFromDate = newValue;
      didChange = true;

      const toDate = utilDate(this._filterToDate);
      if (newDate && toDate && newDate > toDate) {  // if new fromDate is after toDate..
        this._filterToDate = newValue;
      }
    }

    if (type === 'toDate') {    // set the toDate..
      this._filterToDate = newValue;
      didChange = true;

      const fromDate = utilDate(this._filterFromDate);
      if (newDate && fromDate && newDate < fromDate) {  // if new toDate is before fromDate..
        this._filterFromDate = newValue;
      }
    }

    if (didChange) {
      this._photoChanged();
      this._filtersChanged();
    }
  }


  /**
   * Sets a username filter value, for this session.
   * (It isn't written to the url, and a link's `photo_username` is dropped from it.)
   * @param val - Username or Array or Set of usernames to filter by
   */
  public setUsernameFilter(val: OneOrMore<string>): void {
    const urlhash = this.context.systems.urlhash;

    if (!this._isApplyingUrl) {
      urlhash?.setParam('photo_username', null);
    }

    const usernames = [...utilIterable(val)];
    this._filterUsernames = usernames.length ? usernames : null;
    this._photoChanged();
    this._filtersChanged();
  }


  /**
   * Toggles a photo type display on/off
   * @param which - String phototype to toggle on/off ('flat', or 'panoramic')
   */
  public togglePhotoType(which: PhotoType): void {
    if (!this.photoTypes.includes(which)) return;

    if (this._filterPhotoTypes.has(which)) {
      this._filterPhotoTypes.delete(which);
    } else {
      this._filterPhotoTypes.add(which);
    }
    this._photoChanged();
    this._filtersChanged();
  }


  /**
   * Is the given layerID enabled?
   * @param layerID - the layerID to check
   * @return  `true` if enabled, `false` if not
   */
  public isLayerEnabled(layerID: LayerID): boolean {
    const context = this.context;
    const gfx = context.systems.gfx;
    const layer = gfx?.scene?.layers?.get(layerID);
    return layer?.enabled ?? false;
  }


  /**
   * Show the photo viewer
   */
  public showViewer(): void {
    const context = this.context;
    const layerID = this._currPhotoLayerID;
    const photoID = this._currPhotoID;
    if (!layerID || !photoID) return;   // nothing to show

    const service = context.services[layerID];
    (service as any)?.showViewer();
  }


  /**
   * Hide the photo viewer.  If the viewer was showing a photo, deselect the photo.
   */
  public hideViewer(): void {
    for (const layerID of this.photoLayerIDs) {
      if (layerID === this._currPhotoLayerID) {
        this.selectPhoto();  // deselect
      }
      const service = this.context.services[layerID];
      (service as any)?.hideViewer();
    }
  }


  /**
   * Whether the photo viewer is currently visible on screen.
   * @return  `true` if showing, `false` if not
   */
  public isViewerShowing(): boolean {
    // viewer exists and is not hidden
    const context = this.context;
    const $viewer: D3Selection = context.container().selectAll('.photoviewer');
    return !!$viewer.size() && !$viewer.classed('hide');
  }


  /**
   * Whether the arrow keys move the selected OSM features (see `SelectMode`), so the photo viewers
   * shouldn't also step through photos with them, unless the viewer has focus.
   * @return `true` if the arrow keys belong to the selection
   */
  public arrowKeysMoveSelection(): boolean {
    const mode = this.context.mode;
    return mode?.id === 'select' && (mode as SelectMode).movesWithArrowKeys;
  }


  /** Whether date filtering should be shown (at least one date-filterable layer is active).
   * @return  `true` if the date filter UI should be shown
   */
  public shouldFilterByDate(): boolean {
    return !!this.isLayerEnabled('mapillary') || !!this.isLayerEnabled('kartaview') || !!this.isLayerEnabled('streetside') || !!this.isLayerEnabled('panoramax') || !!this.isLayerEnabled('fotoshi');
  }
  /** Whether photo-type filtering should be shown (Mapillary, or Streetside and a flat-photo provider).
   * @return  `true` if the photo-type filter UI should be shown
   */
  public shouldFilterByPhotoType(): boolean {
    return !!this.isLayerEnabled('mapillary') || !!this.isLayerEnabled('panoramax') || (!!this.isLayerEnabled('streetside') && (!!this.isLayerEnabled('kartaview') || !!this.isLayerEnabled('fotoshi')));
  }
  /** Whether username filtering should be shown (KartaView or Fotoshi, without Mapillary or Streetside).
   * @return  `true` if the username filter UI should be shown
   */
  public shouldFilterByUsername(): boolean {
    return !this.isLayerEnabled('mapillary') && (!!this.isLayerEnabled('kartaview') || !!this.isLayerEnabled('fotoshi')) && !this.isLayerEnabled('streetside');
  }
  /**
   * Whether photos of the given type are currently shown (always true when type filtering is off).
   * @param val - Photo type to test ('flat' or 'panoramic')
   * @return  `true` if photos of this type should be shown
   */
  public showsPhotoType(val: PhotoType): boolean {
    if (!this.shouldFilterByPhotoType()) return true;
    return this._filterPhotoTypes.has(val);
  }
  /** Whether flat (non-panoramic) photos should be shown.
   * @return  `true` if flat photos should be shown
   */
  public showsFlat(): boolean {
    return this.showsPhotoType('flat');
  }
  /** Whether panoramic (360°) photos should be shown.
   * @return  `true` if panoramic photos should be shown
   */
  public showsPanoramic(): boolean {
    return this.showsPhotoType('panoramic');
  }
}
