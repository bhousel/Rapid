import { cleanSettingsEqual } from '../geo/clean.ts';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { osmEntityID } from '../data/dataID.ts';
import { RapidDataDictionary } from '../lib/RapidDataDictionary.ts';
import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidDatasetAccept } from './UiRapidDatasetAccept.ts';
import { UiRapidDatasetClean } from './UiRapidDatasetClean.ts';
import { UiRapidDatasetFilter } from './UiRapidDatasetFilter.ts';
import { UiRapidDatasetFlow } from './UiRapidDatasetFlow.ts';
import { UiRapidDatasetMatch } from './UiRapidDatasetMatch.ts';
import { UiRapidDatasetSource } from './UiRapidDatasetSource.ts';
import { DATASET_STEP_IDS } from './UiRapidDatasetStep.ts';
import { UiRapidDatasetTransform } from './UiRapidDatasetTransform.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepID, DatasetStepStatus, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import type { RapidDataset } from '../lib/RapidDataset.ts';

const RAPID_MAGENTA = '#da26d3';


/**
 * `UiRapidDatasetSettings` is a Modal control where the user can change
 * a dataset's settings.
 *
 * The screen follows the dataset's data flow (see `design/dataset-flow.md`). From the top:
 * - the heading, with the dataset's name
 * - a flow chart with a box for each step that the data goes through (`UiRapidDatasetFlow`)
 * - the panel of the step whose box is chosen (a `UiRapidDatasetStep`: `UiRapidDatasetSource`,
 *   `UiRapidDatasetClean`, `UiRapidDatasetTransform`, `UiRapidDatasetMatch`, `UiRapidDatasetFilter`,
 *   `UiRapidDatasetAccept`). Only this part scrolls.
 * - the OK, Cancel and Delete buttons
 *
 * Each part keeps a working copy of its settings while the user edits. Nothing is written to the
 * dataset until OK is pressed.
 *
 * Events available:
 * - `done`:  Fires when the user is finished and they are closing this Modal
 */
export class UiRapidDatasetSettings extends EventEmitter {
  public context: Context;

  // Child components
  public Flow: UiRapidDatasetFlow;
  public Source: UiRapidDatasetSource;
  public Clean: UiRapidDatasetClean;
  public Transform: UiRapidDatasetTransform;
  public Match: UiRapidDatasetMatch;
  public Filter: UiRapidDatasetFilter;
  public Accept: UiRapidDatasetAccept;
  public Modal: UiModal | null;
  public AreYouSureModal: UiModal | null;

  /** The dataset being setup */
  protected _dataset: RapidDataset | null;
  /** The step whose panel is showing */
  protected _stepID: DatasetStepID;
  public rerender: () => void;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;

    this._dataset = null;
    this._stepID = 'source';   // (always the first step, as the flow reads)

    // Child components
    this.Flow = new UiRapidDatasetFlow(context);
    this.Source = new UiRapidDatasetSource(context);
    this.Clean = new UiRapidDatasetClean(context);
    this.Transform = new UiRapidDatasetTransform(context);
    this.Match = new UiRapidDatasetMatch(context);
    this.Filter = new UiRapidDatasetFilter(context);
    this.Accept = new UiRapidDatasetAccept(context);
    this.Modal = null;
    this.AreYouSureModal = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.show = this.show.bind(this);
    this.close = this.close.bind(this);
    this.render = this.render.bind(this);
    this.rerender = () => this.render();
    this._clickedOk = this._clickedOk.bind(this);
    this._clickedDelete = this._clickedDelete.bind(this);
    this._clickedIAmSure = this._clickedIAmSure.bind(this);
    this._done = this._done.bind(this);

    this._renderHeading = this._renderHeading.bind(this);
    this._renderFlow = this._renderFlow.bind(this);
    this._renderStep = this._renderStep.bind(this);
    this._renderButtons = this._renderButtons.bind(this);
    this._renderAreYouSure = this._renderAreYouSure.bind(this);

    // Setup event handlers
    // (Rerendering also runs validation.)
    this.Flow.on('select', (stepID: DatasetStepID) => { this.step = stepID; });
    for (const Step of this.steps) {
      Step.on('change', this.rerender);
    }
  }


  /**
   * Gets the current dataset.
   * @return The current dataset
   */
  public get dataset(): RapidDataset | null {
    return this._dataset;
  }
  /**
   * Sets the current dataset
   * @param val - a RapidDataset
   */
  public set dataset(val: RapidDataset) {
    if (val === this._dataset) return;  // no change
    this._dataset = val;

    for (const Step of this.steps) {
      Step.dataset = val;
    }
    this.render();
  }


  /**
   * Gets the steps of the data flow, in order.
   * @return The component for each step
   */
  public get steps(): UiRapidDatasetStep[] {
    return [this.Source, this.Clean, this.Transform, this.Match, this.Filter, this.Accept];
  }


  /**
   * Gets the step whose panel is showing.
   * @return The step's ID
   */
  public get step(): DatasetStepID {
    return this._stepID;
  }
  /**
   * Shows the panel of another step.
   * @param val - The step's ID
   */
  public set step(val: DatasetStepID) {
    if (val === this._stepID) return;  // no change
    this._stepID = val;
    this.render();

    // Start the new panel from its top.
    const node = this.Modal?.$content?.select('.dataset-settings-wrap').node() as HTMLElement | null | undefined;
    if (node) node.scrollTop = 0;
  }


  /**
   * This shows the Modal if it isn't already being shown.
   * For this kind of popup component, must first `show()` to create the modal.
   */
  public show(): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    if (this.Modal?.isShown) return;

    this.Modal = new UiModal(context).show();
    this.Modal.$modal!
      .attr('class', 'modal rapid-modal wide modal-dataset-settings');

    // Handle the various ways of closing the modal ('X' button, Esc, OK Button, etc.)
    this.Modal.once('close', this._done);

    this.render();

    // Setup event handlers
    l10n.on('localechange', this.rerender);
  }


  /**
   * Dismisses and removes the Modal, if it exists.
   * @param [e] - the triggering event, if any
   */
  public close(e?: Event): void {
    e?.preventDefault();
    this.Modal?.close();
    this.AreYouSureModal?.close();
  }


  /**
   * Emits a 'done' event and cleans up the Modal.
   * All the various ways of closing the Modal end up here.
   */
  protected _done(): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    this.emit('done');
    this.Modal = null;
    this.AreYouSureModal = null;
    l10n.off('localechange', this.rerender);
  }


  /**
   * Checks every part of the screen, and tells the steps what they need to know about each other:
   * the steps after Match have nothing to work with while matching is off, and nothing can be
   * accepted without a Transform.
   * @return How each step is set up now, and whether everything on the screen can be saved
   */
  protected _check(): { isOk: boolean; statuses: Map<DatasetStepID, DatasetStepStatus> } {
    const isMatching = this.Match.check().conflated;
    const dictionary = this.Transform.dictionary;
    const hasTransform = !!dictionary;
    this.Match.dictionary = dictionary;

    const statuses = new Map<DatasetStepID, DatasetStepStatus>();
    let isOk = true;
    for (const Step of this.steps) {
      Step.isMatching = isMatching;
      Step.hasTransform = hasTransform;
      const status = Step.status();
      statuses.set(Step.id, status);
      isOk &&= status.isOk;
    }
    return { isOk, statuses };
  }


  /**
   * Renders the content inside the modal.
   * Note that most `render` functions accept a parent selection,
   * this one doesn't need it - the owned modal is always the parent.
   */
  public render(): void {
    if (!this.Modal) return;  // need to call `show()` first to create the modal.

    const $content = this.Modal.$content!;

    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    // Check everything first: what one step shows can depend on another.
    this.Flow.statuses = this._check().statuses;
    this.Flow.selectedID = this._stepID;

    $content
      .call(this._renderHeading)
      .call(this._renderFlow)
      .call(this._renderStep)
      .call(this._renderButtons);
  }


  /**
   * Renders the heading section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderHeading($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    let $heading: D3Selection = $parent.selectAll('.modal-heading')
      .data([0]);

    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('div')
      .attr('class', 'modal-heading-icon')
      .call(uiIcon('#fas-gear', 'icon-30'));

    const $$text: D3EnterSelection = $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    $$text
      .append('span')
      .attr('class', 'dataset-settings-title');

    $$text
      .append('span')
      .attr('class', 'dataset-settings-name');

    // update
    $heading = $heading.merge($$heading);

    // The dataset's name, as it's typed in the Source step: that step's panel isn't always showing.
    $heading.selectAll('.dataset-settings-title')
      .text(l10n.t('rapid_dataset_settings.heading'));
    $heading.selectAll('.dataset-settings-name')
      .text(this.Source.check().name ?? '');
  }


  /**
   * Renders the data flow section: its heading, and the flow chart.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderFlow($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.flow';  // prefix for text strings

    let $section: D3Selection = $parent.selectAll('.dataset-flow-section')
      .data([0]);

    // enter
    const $$section: D3EnterSelection = $section
      .enter()
      .append('div')
      .attr('class', 'modal-section dataset-flow-section');

    $$section
      .append('h3')
      .attr('class', 'dataset-flow-heading');

    $$section
      .append('div')
      .attr('class', 'dataset-flow-instructions');

    // update
    $section = $section.merge($$section);

    $section.selectAll('.dataset-flow-heading')
      .text(l10n.t(`${prefix}.heading`));
    $section.selectAll('.dataset-flow-instructions')
      .text(l10n.t(`${prefix}.instruction`));

    $section
      .call(this.Flow.render);
  }


  /**
   * Renders the panel of the step whose box is chosen. This is the part of the screen that scrolls.
   * There's one panel at a time: going to another step removes it and makes that step's.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderStep($parent: D3Selection): void {
    const Step = this.steps.find(Step => Step.id === this._stepID);
    if (!Step) return;

    /* Wrapper for the panel, the scroll container */
    let $wrap: D3Selection = $parent.selectAll('.dataset-settings-wrap')
      .data([0]);

    // enter
    const $$wrap: D3EnterSelection = $wrap
      .enter()
      .append('div')
      .attr('class', 'dataset-settings-wrap');

    // update
    $wrap = $wrap.merge($$wrap);

    let $panel: D3Selection = $wrap.selectAll('.dataset-step-panel')
      .data([Step.id], (d: DatasetStepID) => d);

    // exit
    $panel.exit()
      .remove();

    // enter
    const $$panel: D3EnterSelection = $panel
      .enter()
      .append('div')
      .attr('class', 'modal-section dataset-step-panel')
      .attr('role', 'tabpanel')
      .attr('id', (d: DatasetStepID) => this.Flow.panelID(d))
      .attr('aria-labelledby', (d: DatasetStepID) => this.Flow.tabID(d));

    // update
    $panel = $panel.merge($$panel);

    $panel
      .call(Step.render);
  }


  /**
   * Renders the buttons section.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderButtons($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const isOk = this._check().isOk;

    /* Ok/Cancel/Delete Buttons */
    let $buttons: D3Selection = $parent.selectAll('.modal-section.buttons')
      .data([0]);

    // enter
    const $$buttons: D3EnterSelection = $buttons.enter()
      .append('div')
      .attr('class', 'modal-section buttons');

    $$buttons
      .append('button')
      .attr('class', 'button ok-button action')
      .on('click', this._clickedOk);

    $$buttons
      .append('button')
      .attr('class', 'button cancel-button action')
      .on('click', this.close);

    if (ds.custom) {   // only available for custom datasets
      const $$deleteButton: D3EnterSelection = $$buttons
        .append('button')
        .attr('class', 'button delete-button action danger')
        .on('click', this._clickedDelete);

      $$deleteButton
        .call(uiIcon('#fas-trash-can'));

      $$deleteButton
        .append('div')
        .attr('class', 'button-label');
    }

    // update
    $buttons = $buttons.merge($$buttons) as D3Selection;

    // (When something needs fixing, its step's box in the flow chart says so.)
    $buttons.selectAll('.ok-button')
      .classed('secondary disabled', !isOk)
      .text(l10n.t('text.okay'));

    $buttons.selectAll('.cancel-button')
      .text(l10n.t('text.cancel'));

    $buttons.selectAll('.delete-button .button-label')
      .text(l10n.t('rapid_dataset_settings.delete.label'));

    // relocalize the "are you sure" modal, if it happens to be showing.
    if (this.AreYouSureModal?.isShown) {
      this._renderAreYouSure();
    }
  }


  /**
   * When clicking "Ok", test dataset for validity.  If it all looks ok
   * save everything and close the Modal.
   * If there are problems, `render()` again to surface the errors and return early.
   * If the problem is in a step whose panel isn't showing, go to that step.
   * @param [e] - the triggering event, if any
   */
  protected _clickedOk(e?: Event): void {
    e?.preventDefault();

    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const { isOk, statuses } = this._check();
    if (!isOk) {
      const isHere = statuses.get(this._stepID)?.isOk === false;
      const firstBad = DATASET_STEP_IDS.find(stepID => statuses.get(stepID)?.isOk === false);
      if (!isHere && firstBad) {
        this.step = firstBad;   // (this renders)
      } else {
        this.render();
      }
      return;
    }

    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const gfx = context.systems.gfx!;
    const rapid = context.systems.rapid!;
    const scene = gfx.scene!;

    const detailsInfo = this.Source.check();
    const cleanInfo = this.Clean.check();
    const transformInfo = this.Transform.check();
    const matchInfo = this.Match.check();
    const filterInfo = this.Filter.check();
    const acceptInfo = this.Accept.check();

    // All datasets allow these things to be changed:
    ds.color = detailsInfo.color ?? RAPID_MAGENTA;
    ds.conflated = matchInfo.conflated;
    ds.conflation = { ...ds.conflation, showMatched: filterInfo.showMatched, rules: matchInfo.rules, joinEnds: acceptInfo.joinEnds, joinCrossings: acceptInfo.joinCrossings };
    conflation?.invalidate(ds.id);   // match again with the new rules

    // Data is cleaned as it's loaded, so if that changed, load it again. (Its ids don't change:
    // they're worked out before a feature is cleaned.) A service loads its data again by itself, when it
    // sees that this has changed (see `VTSourceOptions.leaveOut`, and `EsriService.loadTiles`).
    const prevClean = ds.clean;
    let needsLoad = false;
    if (this.Clean.isAvailable) {
      ds.clean = cleanInfo.clean;
      needsLoad = !ds.serviceID && !cleanSettingsEqual(ds.clean, prevClean);
    }

    // The user's own datasets allow more things to be changed:
    if (!ds.managedBy) {
      ds.label = detailsInfo.name || '';
      ds.description = detailsInfo.description || '';
      (ds as any)._label = detailsInfo.name!;                       // todo avoid this duplication
      (ds as any)._description = detailsInfo.description || '';     // todo avoid this duplication
      ds.thumbnailUrl = detailsInfo.thumbnailUrl ?? ds.getThumbnail();

      // update data dictionary, create/delete if needed
      // (The features' ids come from the dataset's `idField`, which the data mapping can't change.)
      if (transformInfo.transforms.length > 0) {
        ds.dictionary ||= new RapidDataDictionary(context);
        // assume dictionary is valid, for now
        ds.dictionary.transforms = transformInfo.transforms;
      } else {
        ds.dictionary = null;
      }

      // The lookup tables that were renamed (in the other datasets that use them too), then the
      // ones that were changed or made (other datasets that use them change too)
      for (const [oldID, newID] of transformInfo.renamedTables) {
        rapid.renameTableAsync(oldID, newID);
      }
      for (const table of transformInfo.tables) {
        rapid.saveTableAsync(table);
      }
      for (const tableID of transformInfo.deletedTables) {
        rapid.deleteTableAsync(tableID);
      }
    }

    // (A dataset whose data hasn't been asked for yet loads with the new settings when the map reaches it.)
    if (needsLoad && ds.loadState !== 'none') {
      ds.setupCustomDatasetAsync()
        .then(() => conflation?.invalidate(ds.id))
        .catch((err: any) => {
          if (err.name === 'AbortError') return;   // ok, a newer load replaced it
          console.error(`Dataset setup failed for ${ds.id}:  `, err);  // eslint-disable-line no-console
        });
    }

    rapid.saveDatasetSettings(ds);  // persist settings

    // need some more things to happen here to trigger redraws..
    // see also UiRapidDatasetToggle changeColor()
    scene.dirtyLayers('rapid');
    gfx.immediateRedraw('rapid');
    this.render();

    // In case a Rapid feature is already selected, reselect it to update sidebar too.
    const mode = context.mode;
    if (mode?.id === 'select' && mode.selectedIDs.some(dataID => !osmEntityID(dataID))) {
      context.enter('select', { selection: mode.selectedIDs });
    }

    this.close();
  }


  /**
   * Callback when user clicks "Delete Dataset".  Only a custom dataset can be deleted.
   * This is somewhat destructive, so we show an extra "Are you Sure" modal popup.
   * @param [e] - the triggering event, if any
   */
  protected _clickedDelete(e?: Event): void {
    e?.preventDefault();

    const ds = this.dataset;
    if (!ds?.custom) return;   // need a dataset to do anything

    if (this.AreYouSureModal?.isShown) return;  // already showing

    const context = this.context;
    this.AreYouSureModal = new UiModal(context, true /*isBlocking*/ ).show();
    this.AreYouSureModal.$modal!
      .attr('class', 'modal rapid-modal');

    // Cleanup on close
    this.AreYouSureModal.once('close', () => {
      this.AreYouSureModal = null;
    });

    this._renderAreYouSure();
  }


  /**
   * The user is sure they want to delete the current dataset.
   * Remove all persisted settings, the dataset, and close all the modals.
   * @param [e] - the triggering event, if any
   */
  protected _clickedIAmSure(e?: Event): void {
    e?.preventDefault();

    const ds = this.dataset;
    if (!ds?.custom) return;   // need a dataset to do anything

    const context = this.context;
    const rapid = context.systems.rapid!;

    rapid.deleteCustomDatasetAsync(ds.id);

    this.AreYouSureModal?.close();
    this.close();
  }


  /**
   * Renders the additional "Are you sure?" modal
   * when the user chooses to delete the dataset.
   */
  protected _renderAreYouSure(): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    if (!this.AreYouSureModal?.isShown) return;

    const prefix = 'rapid_dataset_settings.delete';  // prefix for text strings

    const Modal = this.AreYouSureModal;
    const $content: D3Selection = Modal.$content!;

    /* Heading */
    let $heading: D3Selection = $content.selectAll('.modal-heading')
      .data([0]);

    // enter
    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    // update
    $heading = $heading.merge($$heading);

    $heading.selectAll('.modal-heading-text')
      .text(l10n.t(`${prefix}.heading`));


    /* Text section */
    let $text: D3Selection = $content.selectAll('.modal-text')
      .data([0]);

    // enter
    const $$text: D3EnterSelection = $text
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-text');

    // update
    $text = $text.merge($$text);

    $text
      .text(l10n.t(`${prefix}.instructions`));


    /* Ok/Cancel Buttons */
    let $buttons: D3Selection = $content.selectAll('.modal-section.buttons')
      .data([0]);

    // enter
    const $$buttons: D3EnterSelection = $buttons.enter()
      .append('div')
      .attr('class', 'modal-section buttons');

    const $$okButton: D3EnterSelection = $$buttons
      .append('button')
      .attr('class', 'button ok-button action danger')
      .on('click', this._clickedIAmSure);

    $$okButton
      .call(uiIcon('#fas-trash-can'));

    $$okButton
      .append('div')
      .attr('class', 'button-label');

    const $$cancelButton: D3EnterSelection = $$buttons
      .append('button')
      .attr('class', 'button cancel-button action')
      .on('click', () => this.AreYouSureModal!.close());

    $$cancelButton
      .append('div')
      .attr('class', 'button-label');

    // focus cancel
    const node = $$buttons.selectAll('.cancel-button').node() as HTMLElement | null;
    node?.focus();

    // update
    $buttons = $buttons.merge($$buttons) as D3Selection;

    $buttons.selectAll('.ok-button .button-label')
      .text(l10n.t(`${prefix}.ok`));

    $buttons.selectAll('.cancel-button .button-label')
      .text(l10n.t(`${prefix}.cancel`));
  }
}
