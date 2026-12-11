import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';


/**
 * What the Filter step has, along with whether it has passed validation.
 */
export interface FilterInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* Whether to show the features, and the stretches of lines, that are already mapped */
  showMatched: boolean;
}


/**
 * `UiRapidDatasetFilter` is the Filter step of the Dataset Settings screen: which of the dataset's
 * features are shown on the map. For now that's one choice, whether to show what the Match step
 * found on the map already (`ConflationSettings.showMatched`).
 */
export class UiRapidDatasetFilter extends UiRapidDatasetStep {

  /** Whether to show what's already mapped, as the user has the switch */
  protected _showMatched: boolean;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'filter');
    this._showMatched = false;
    this._uuid = crypto.randomUUID().slice(0, 8);
  }


  /**
   * Starts over: copies the dataset's choice, before any changes.
   */
  public reset(): void {
    this._showMatched = !!this.dataset?.conflation.showMatched;
  }


  /**
   * Checks the step. (There's nothing here that can be wrong.)
   * @return a FilterInfo result set
   */
  public check(): FilterInfo {
    return { isOk: true, showMatched: this._showMatched };
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * Without matching, nothing is known to be mapped already, so there's nothing to leave out.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.filter.summary';  // prefix for text strings
    const isFiltering = this.isMatching && !this._showMatched;
    return {
      isOk: true,
      isOff: !isFiltering,
      summary: l10n.t(isFiltering ? `${prefix}.new_only` : `${prefix}.everything`)
    };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.filter';  // prefix for text strings
    const uuid = this._uuid;

    let $filter: D3Selection = $parent.selectAll('.dataset-filter')
      .data([0]);

    // enter
    const $$filter: D3EnterSelection = $filter
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-filter');

    $$filter
      .call(this._renderAbout);

    $$filter
      .call($selection => this._renderNote($selection, 'filter-not-matching', null));

    const $$switch: D3EnterSelection = $$filter
      .append('div')
      .attr('class', 'field-row row-showmatched');

    $$switch
      .append('input')
      .attr('id', `showmatched-${uuid}`)
      .attr('class', 'field-input')
      .attr('type', 'checkbox')
      .call(utilNoAuto)
      .on('input', (e: InputEvent) => {
        this._showMatched = (e.currentTarget as HTMLInputElement).checked;
        this.emit('change');
      });

    $$switch
      .append('label')
      .attr('for', `showmatched-${uuid}`)
      .attr('class', 'field-label');

    $$filter
      .append('p')
      .attr('class', 'field-help showmatched-help');

    // update
    $filter = $filter.merge($$filter);

    $filter
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'filter-not-matching', this.isMatching ? null : l10n.t(`${prefix}.not_matching`)));

    // (The choice can be made while matching is off. It applies when it's turned on.)
    $filter.selectAll('.row-showmatched')
      .classed('disabled', !this.isMatching);
    $filter.selectAll(`#showmatched-${uuid}`)
      .property('checked', this._showMatched);
    $filter.selectAll('.row-showmatched .field-label')
      .text(l10n.t(`${prefix}.showmatched.label`));
    $filter.selectAll('.showmatched-help')
      .text(l10n.t(`${prefix}.showmatched.help`));
  }
}
