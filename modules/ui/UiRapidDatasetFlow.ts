import { select } from 'd3-selection';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { uiIcon } from './icon.ts';
import { DATASET_STEP_IDS } from './UiRapidDatasetStep.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepID, DatasetStepStatus } from './UiRapidDatasetStep.ts';


/** The icon in each step's box */
const STEP_ICONS: Record<DatasetStepID, string> = {
  source: '#fas-database',
  clean: '#fas-broom',
  transform: '#fas-right-left',
  match: '#fas-code-compare',
  filter: '#fas-filter',
  accept: '#fas-circle-check'
};


/**
 * `UiRapidDatasetFlow` is the flow chart on the Dataset Settings screen: a box for each step that
 * the dataset's features go through, in order, with an arrow from each to the next (see
 * `design/dataset-flow.md`). Each box says in a few words how its step is set up, and whether
 * something in it needs fixing. Choosing a box shows that step's panel below the chart, so the
 * boxes are the tabs of a tab list.
 *
 * Events available:
 * - `select`:  Fires when the user chooses a step, receives the `DatasetStepID`
 */
export class UiRapidDatasetFlow extends EventEmitter {
  public context: Context;
  /** How each step is set up now. The screen sets this before each render. */
  public statuses: Map<DatasetStepID, DatasetStepStatus>;
  /** The step whose panel is showing */
  public selectedID: DatasetStepID;

  /** Unique ID for element identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.statuses = new Map<DatasetStepID, DatasetStepStatus>();
    this.selectedID = DATASET_STEP_IDS[0];
    this._uuid = crypto.randomUUID().slice(0, 8);

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
  }


  /**
   * Returns the id of the element that a step's box is: a step's panel says which box it belongs to.
   * @param stepID - The step
   * @return The element's id
   */
  public tabID(stepID: DatasetStepID): string {
    return `flow-step-${stepID}-${this._uuid}`;
  }


  /**
   * Returns the id that a step's panel should have: a step's box says which panel it controls.
   * @param stepID - The step
   * @return The element's id
   */
  public panelID(stepID: DatasetStepID): string {
    return `flow-panel-${stepID}-${this._uuid}`;
  }


  /**
   * Renders the flow chart.
   * (The screen hands over the selection on every render: the chart is a section of its modal.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.flow';  // prefix for text strings

    let $flow: D3Selection = $parent.selectAll('.dataset-flow')
      .data([0]);

    // enter
    const $$flow: D3EnterSelection = $flow
      .enter()
      .append('div')
      .attr('class', 'dataset-flow')
      .attr('role', 'tablist');

    // update
    $flow = $flow.merge($$flow);

    $flow
      .attr('aria-label', l10n.t(`${prefix}.heading`));

    let $items: D3Selection = $flow.selectAll('.flow-item')
      .data(DATASET_STEP_IDS, (d: DatasetStepID) => d);

    // enter
    const $$items: D3EnterSelection = $items
      .enter()
      .append('div')
      .attr('class', 'flow-item');

    // An arrow into every box but the first
    const $$arrows: D3EnterSelection = $$items
      .filter((d: DatasetStepID, i: number) => i > 0)
      .append('svg')
      .attr('class', 'flow-arrow')
      .attr('aria-hidden', 'true')
      .attr('viewBox', '0 0 48 16');

    $$arrows
      .append('line')
      .attr('x1', 2)
      .attr('y1', 8)
      .attr('x2', 38)
      .attr('y2', 8);

    $$arrows
      .append('path')
      .attr('d', 'M36,2 L46,8 L36,14 Z');

    const $$steps: D3EnterSelection = $$items
      .append('button')
      .attr('class', (d: DatasetStepID) => `flow-step flow-step-${d}`)
      .attr('id', (d: DatasetStepID) => this.tabID(d))
      .attr('role', 'tab')
      .attr('aria-controls', (d: DatasetStepID) => this.panelID(d))
      .on('click', (e: PointerEvent, d: DatasetStepID) => this._select(d))
      .on('keydown', (e: KeyboardEvent, d: DatasetStepID) => this._keydown(e, d));

    $$steps
      .append('div')
      .attr('class', 'flow-step-icon')
      .each((d: DatasetStepID, i: number, nodes: ArrayLike<HTMLElement>) => {
        select(nodes[i]).call(uiIcon(STEP_ICONS[d]));
      });

    const $$text: D3EnterSelection = $$steps
      .append('div')
      .attr('class', 'flow-step-text');

    $$text
      .append('div')
      .attr('class', 'flow-step-label');

    $$text
      .append('div')
      .attr('class', 'flow-step-summary');

    $$steps
      .append('div')
      .attr('class', 'flow-step-alert')
      .call(uiIcon('#fas-triangle-exclamation'));

    // update
    $items = $items.merge($$items).order();

    const statusOf = (d: DatasetStepID): DatasetStepStatus | undefined => this.statuses.get(d);

    // Only the selected box is in the tab order: the arrow keys go from box to box.
    $items.select('.flow-step')
      .classed('selected', (d: DatasetStepID) => d === this.selectedID)
      .classed('off', (d: DatasetStepID) => !!statusOf(d)?.isOff)
      .classed('invalid', (d: DatasetStepID) => statusOf(d)?.isOk === false)
      .attr('aria-selected', (d: DatasetStepID) => String(d === this.selectedID))
      .attr('tabindex', (d: DatasetStepID) => (d === this.selectedID ? 0 : -1));

    $items.select('.flow-step-label')
      .text((d: DatasetStepID) => l10n.t(`${prefix}.steps.${d}`));

    $items.select('.flow-step-summary')
      .text((d: DatasetStepID) => statusOf(d)?.summary ?? '');

    $items.select('.flow-step-alert')
      .attr('title', (d: DatasetStepID) => (statusOf(d)?.isOk === false ? l10n.t(`${prefix}.needs_fixing`) : null));
  }


  /**
   * Chooses a step.
   * @param stepID - The step
   */
  protected _select(stepID: DatasetStepID): void {
    if (stepID === this.selectedID) return;  // no change
    this.selectedID = stepID;
    this.emit('select', stepID);
  }


  /**
   * Moves along the boxes with the arrow keys, Home and End, as in any tab list.
   * The box that's moved to is chosen, and gets the focus.
   * @param e - The key event
   * @param stepID - The step whose box has the focus
   */
  protected _keydown(e: KeyboardEvent, stepID: DatasetStepID): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const forward = l10n.isRTL ? 'ArrowLeft' : 'ArrowRight';
    const backward = l10n.isRTL ? 'ArrowRight' : 'ArrowLeft';
    const last = DATASET_STEP_IDS.length - 1;
    const i = DATASET_STEP_IDS.indexOf(stepID);

    let next: number;
    if (e.key === forward) {
      next = Math.min(i + 1, last);
    } else if (e.key === backward) {
      next = Math.max(i - 1, 0);
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = last;
    } else {
      return;
    }

    e.preventDefault();
    const nextID = DATASET_STEP_IDS[next];
    this._select(nextID);   // (the screen renders again, and this box is still there)
    document.getElementById(this.tabID(nextID))?.focus();
  }
}
