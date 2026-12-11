import { EventEmitter } from 'tseep/lib/ee-safe';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { RapidDataset } from '../lib/RapidDataset.ts';


/**
 * The steps of a dataset's data flow that the user sets up, in order (see `design/dataset-flow.md`):
 * - `source` - where the dataset comes from, and what it's called
 * - `clean` - fix what's wrong with the features' shapes as they're loaded, and leave out what's too small
 * - `transform` - turn the dataset's attributes into OSM tags
 * - `match` - compare each feature with the map, to tell what's new from what's already mapped
 * - `filter` - choose which features are shown
 * - `accept` - what happens when a feature is added to the map, such as what a line connects to
 */
export type DatasetStepID = 'source' | 'clean' | 'transform' | 'match' | 'filter' | 'accept';

/** The steps, in the order that the data goes through them */
export const DATASET_STEP_IDS: DatasetStepID[] = ['source', 'clean', 'transform', 'match', 'filter', 'accept'];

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
    'text.unknown'
  );

  return l10n?.t(stringID) || serviceID;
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
