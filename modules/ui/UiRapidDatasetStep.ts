import { EventEmitter } from 'tseep/lib/ee-safe';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';
import type { SourceFieldsOptions } from './UiRapidSourceFields.ts';


/**
 * The steps of a dataset's data flow that the user sets up, in order (see `design/dataset-flow.md`):
 * - `source` - where the dataset comes from, and what it's called
 * - `clean` - fix what's wrong with the features' shapes as they're loaded, exclude what's too small or what a rule says, and split lines
 * - `transform` - turn the dataset's attributes into OSM tags
 * - `match` - compare each feature with the map, to tell what's new from what's already mapped
 * - `filter` - choose which features are shown
 * - `accept` - what happens when a feature is added to the map, such as what a line connects to
 */
export type DatasetStepID = 'source' | 'clean' | 'transform' | 'match' | 'filter' | 'accept';

/** The steps, in the order that the data goes through them */
export const DATASET_STEP_IDS: DatasetStepID[] = ['source', 'clean', 'transform', 'match', 'filter', 'accept'];

// How many of the loaded features each rule is tried on, to count what it gives, and to find fields
const MAX_TRIED = 1000;
// How close the map comes to load a service's tiles, and how many times (half a second apart) the screen checks for them
const LOAD_ZOOM = 17;
const MAX_LOAD_TRIES = 40;

/** Loads some of a dataset's features, wherever they are. Resolves with how many (see `EsriService`). */
type LoadSample = (datasetID: DatasetID) => Promise<number>;

/**
 * What a step says about itself, for its box in the flow chart.
 */
export interface DatasetStepStatus {
  /** `false` if something typed into the step can't be saved yet */
  isOk: boolean;
  /** `true` if the step does nothing, the way it's set up now */
  isOff: boolean;
  /** One short line about how the step is set up, localized */
  summary: string;
}


/**
 * `UiRapidDatasetStep` is the base class for the panels of the Dataset Settings screen: one for
 * each step of a dataset's data flow (see `UiRapidDatasetSettings`, `UiRapidDatasetFlow`).
 *
 * A step keeps a working copy of its part of the dataset's settings, which the user edits. Nothing
 * is written to the dataset until the screen's OK button is pressed: then the screen asks each
 * step for what it has.
 *
 * Events available:
 * - `change`:  Fires when the user changed something in the step
 */
export abstract class UiRapidDatasetStep extends EventEmitter {
  public context: Context;
  /** Which step this is */
  public id: DatasetStepID;
  /**
   * Whether matching is turned on, as the Match step has it now. The screen sets this before each
   * render: the steps after Match have nothing to work with while it's off.
   */
  public isMatching: boolean;
  /** Whether the dataset has a Transform, as that step has it now. Without one nothing can be accepted. */
  public hasTransform: boolean;

  /** The dataset being set up */
  protected _dataset: RapidDataset | null;
  /** The timer that checks for data being loaded (see `_loadSomeData`), while it's waiting */
  protected _loadTimer: ReturnType<typeof setTimeout> | null;
  /** How loading a sample from the dataset's service is going (see `_loadSample`), if one was asked for */
  protected _sample: { state: 'loading' | 'failed' } | null;


  /**
   * @param context - Global shared application context
   * @param stepID - Which step this is
   */
  public constructor(context: Context, stepID: DatasetStepID) {
    super();
    this.context = context;
    this.id = stepID;
    this.isMatching = false;
    this.hasTransform = false;
    this._dataset = null;
    this._loadTimer = null;
    this._sample = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this._renderAbout = this._renderAbout.bind(this);
  }


  /**
   * Gets the dataset being set up.
   * @return The dataset
   */
  public get dataset(): RapidDataset | null {
    return this._dataset;
  }
  /**
   * Sets the dataset to set up. The step starts over from that dataset's settings.
   * @param val - a RapidDataset
   */
  public set dataset(val: RapidDataset | null) {
    if (val === this._dataset) return;  // no change
    this._dataset = val;
    this.reset();
  }


  /**
   * Starts over: makes the step's working copy from the dataset's settings, as they are saved.
   */
  public abstract reset(): void;


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * @return The step's status
   */
  public abstract status(): DatasetStepStatus;


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: there's one panel at a time, and it's
   * made again when the user goes to another step.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public abstract render($parent: D3Selection): void;


  /**
   * Renders the heading of a step's panel, and the text under it that says what the step is for.
   * Each step's strings have a `heading` and an `about`.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderAbout($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = `rapid_dataset_settings.${this.id}`;  // prefix for text strings

    let $about: D3Selection = $parent.selectAll('.step-about')
      .data([0]);

    // enter
    const $$about: D3EnterSelection = $about
      .enter()
      .append('div')
      .attr('class', 'step-about');

    $$about
      .append('h3')
      .attr('class', 'step-heading');

    $$about
      .append('p')
      .attr('class', 'step-instructions');

    // update
    $about = $about.merge($$about);

    $about.selectAll('.step-heading')
      .text(l10n.t(`${prefix}.heading`));
    $about.selectAll('.step-instructions')
      .text(l10n.t(`${prefix}.about`));
  }


  /**
   * Renders a list of short explanations: one for each of the things in a step that need one
   * (the columns of a table, the choices of a field). Each is a term and what it means.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param className - A class for the list, which tells one list in the panel from another
   * @param stringIDs - For each term, the string that holds its `term` and its `help`
   */
  protected _renderHelp($parent: D3Selection, className: string, stringIDs: string[]): void {
    rapidRenderHelp(this.context, $parent, className, stringIDs);
  }


  /**
   * Renders a note in the step's panel, or takes it away: something about the step that the user
   * should know before the rest (it's locked, or it does nothing right now).
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param className - A class for the note, which tells one note in the panel from another
   * @param text - The note's text, localized, or `null` for no note
   */
  protected _renderNote($parent: D3Selection, className: string, text: string | null): void {
    // (The note keeps its place in the panel while it has nothing to say: it's hidden, not removed.)
    let $note: D3Selection = $parent.selectAll(`.${className}`)
      .data([0]);

    // enter
    const $$note: D3EnterSelection = $note
      .enter()
      .append('div')
      .attr('class', `step-note ${className}`);

    // update
    $note = $note.merge($$note);

    $note
      .classed('hide', !text)
      .text(text ?? '');
  }


  /**
   * Returns the dataset's loaded features.
   * @return The features (none if no data is loaded)
   */
  protected _loaded(): GeoJSONData[] {
    const ds = this.dataset;
    const context = this.context;
    const spatial = context.systems.spatial;   // (not on a screen without a map)
    if (!ds || !spatial) return [];

    return spatial.getAllItems<GeoJSONData>(ds.spatialID).filter(d => !!d?.properties);
  }


  /**
   * Returns the loaded features that rules are tried on: the first of the dataset's loaded data.
   * @return The features (none if no data is loaded)
   */
  protected _triedFeatures(): GeoJSONData[] {
    return this._loaded().slice(0, MAX_TRIED);
  }


  /**
   * Returns how many of the dataset's features are loaded.
   * @param features - The first of them, that rules are tried on (see `_triedFeatures`)
   * @return How many there are
   */
  protected _loadedCount(features: GeoJSONData[]): number {
    return (features.length < MAX_TRIED) ? features.length : this._loaded().length;
  }


  /**
   * Returns whether the dataset's data is loading, or failed to load, for the note that Source
   * Fields shows while there's none.
   * @return `loading`, `failed`, or `null` for neither
   */
  protected _loadState(): SourceFieldsOptions['loadState'] {
    const ds = this.dataset;
    if (this._sample && !this._loaded().length) return this._sample.state;
    if (this._loadTimer !== null || ds?.loadState === 'loading') return 'loading';
    return (ds?.loadState === 'failed') ? 'failed' : null;
  }


  /**
   * Starts loading some of the dataset's data, so that rules can be tried on it. Rapid loads a
   * dataset of a file or a url all at once. A service that can load a sample does that, and the map
   * stays where it is. Any other service loads its data by tiles, near where the map is (or where the
   * dataset is, if its extent is known and the map isn't there), and the map moves there, close enough
   * to load them. The screen shows the data as it arrives.
   */
  protected _loadSomeData(): void {
    const ds = this.dataset;
    const context = this.context;
    const map = context.systems.map;   // (not on every screen in the tests)
    const viewport = context.viewport;
    if (!ds || this._loadTimer !== null || this._sample?.state === 'loading') return;

    const service = context.services[ds.serviceID] as { started?: boolean, loadSampleAsync?: LoadSample } | undefined;
    if (service?.started && service.loadSampleAsync) {
      this._loadSample(ds.id, id => service.loadSampleAsync!(id));
      return;
    }

    if (!ds.serviceID) {
      ds.setupCustomDatasetAsync()
        .catch((err: Error) => {
          if (err?.name === 'AbortError') return;   // ok, a newer load replaced it
          console.error(`Dataset setup failed for ${ds.id}:  `, err);  // eslint-disable-line no-console
        });

    } else if (map && viewport) {
      // A service loads the tiles in view: move to the data, close enough to load it.
      const view = viewport.visibleExtent();
      const zoom = viewport.transform.zoom;
      const extent = ds.extent;
      const isElsewhere = !!extent && isFinite(extent.min[0]) && !extent.intersects(view);
      if (isElsewhere || zoom < LOAD_ZOOM) {
        map.setMapParams(isElsewhere ? extent.center() : view.center(), Math.max(zoom, LOAD_ZOOM));
      }
    }

    this._waitForData(0, -1);
    this.emit('change');
  }


  /**
   * Loads a sample of the dataset's features from its service, and shows it when it arrives.
   * @param datasetID - The dataset
   * @param load - The service's function that loads a sample
   */
  protected _loadSample(datasetID: DatasetID, load: LoadSample): void {
    const sample: { state: 'loading' | 'failed' } = this._sample = { state: 'loading' };
    this.emit('change');

    load(datasetID)
      .catch((err: Error) => {
        console.error(`Loading a sample failed for ${datasetID}:  `, err);  // eslint-disable-line no-console
      })
      .then(() => {
        if (this._sample !== sample) return;   // the step started over
        sample.state = 'failed';               // (it only shows if there's still no data)
        this.emit('change');
      });
  }


  /**
   * Shows the data as it arrives, after `_loadSomeData`: checks every half second, and stops when
   * the data has loaded (or stopped arriving), or after a while.
   * @param tries - How many times it has checked
   * @param count - How many features there were the last time it checked
   */
  protected _waitForData(tries: number, count: number): void {
    const ds = this.dataset;
    const context = this.context;
    if (!ds) return;

    // A service is asked for the tiles in view, in case the map doesn't ask (the dataset is off).
    if (ds.serviceID) {
      const service = context.services[ds.serviceID] as { started?: boolean, loadTiles?: (datasetID: DatasetID) => void } | undefined;
      if (service?.started) service.loadTiles?.(ds.id);
    }

    this._loadTimer = globalThis.setTimeout(() => {
      this._loadTimer = null;
      const n = this._loaded().length;
      const isDone = ds.serviceID ? (n > 0 && n === count) : (ds.loadState !== 'loading');
      if (isDone || tries >= MAX_LOAD_TRIES) {
        this.emit('change');
      } else {
        if (n !== count) this.emit('change');
        this._waitForData(tries + 1, n);
      }
    }, 500);
  }


  /**
   * Stops waiting for data that `_loadSomeData` started loading (the data still loads).
   */
  protected _stopLoading(): void {
    this._sample = null;
    if (this._loadTimer !== null) {
      globalThis.clearTimeout(this._loadTimer);
      this._loadTimer = null;
    }
  }
}


/**
 * Returns the name of the service that provides a dataset, to show to the user.
 * @param context - Global shared application context
 * @param serviceID - The dataset's `serviceID`
 * @return The localized name
 */
export function rapidServiceName(context: Context, serviceID: ServiceID): string {
  const l10n = context.systems.l10n;

  const stringID = (
    serviceID === 'esri' ? 'rapid_catalog.category.esri' :
    serviceID === 'mapwithai' ? 'rapid_catalog.category.meta' :
    serviceID === 'overture' ? 'rapid_catalog.category.overture' :
    serviceID === 'vectortile' ? 'rapid_dataset_settings.source.vectortile' :
    'text.unknown'
  );

  return l10n?.t(stringID) || serviceID;
}


/**
 * Returns the name of what manages a dataset, to show to the user (see `RapidDataset.managedBy`):
 * its service, or Rapid itself for the datasets that come with it, or else the asset file's `assetID`.
 * @param context - Global shared application context
 * @param dataset - The dataset
 * @return The localized name, or an empty string for the user's own dataset
 */
export function rapidManagerName(context: Context, dataset: RapidDataset): string {
  const rapid = context.systems.rapid;   // (not in every test)

  const managedBy = dataset.managedBy;
  if (!managedBy) return '';
  if (managedBy !== dataset.assetID) return rapidServiceName(context, managedBy);
  return (!rapid || rapid.defaultAssetIDs.has(managedBy)) ? 'Rapid' : managedBy;
}


/**
 * Renders a list of short explanations: one for each of the things that need one (the columns of
 * a table, the choices of a field). Each is a term and what it means. The steps of the Dataset
 * Settings screen use it, and so do the editors that open on top of it.
 * @param context - Global shared application context
 * @param $parent - Parent D3Selection that this content should render itself into
 * @param className - A class for the list, which tells one list from another
 * @param stringIDs - For each term, the string that holds its `term` and its `help`
 */
export function rapidRenderHelp(context: Context, $parent: D3Selection, className: string, stringIDs: string[]): void {
  const l10n = context.systems.l10n!;

  let $help: D3Selection = $parent.selectAll(`.${className}`)
    .data([0]);

  // enter
  const $$help: D3EnterSelection = $help
    .enter()
    .append('dl')
    .attr('class', `step-help ${className}`);

  // update
  $help = $help.merge($$help);

  let $items: D3Selection = $help.selectAll('.step-help-item')
    .data(stringIDs, (d: string) => d);

  // exit
  $items.exit()
    .remove();

  // enter
  const $$items: D3EnterSelection = $items
    .enter()
    .append('div')
    .attr('class', 'step-help-item');

  $$items
    .append('dt');

  $$items
    .append('dd');

  // update
  $items = $items.merge($$items).order();

  $items.select('dt')
    .text((d: string) => l10n.t(`${d}.term`));
  $items.select('dd')
    .text((d: string) => l10n.t(`${d}.help`));
}
