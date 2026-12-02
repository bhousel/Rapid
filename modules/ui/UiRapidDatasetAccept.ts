import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';


/** The switches of the Accept step: each is a setting of `ConflationSettings` with the same name */
type JoinSwitch = 'joinEnds' | 'joinCrossings';
const JOIN_SWITCHES: JoinSwitch[] = ['joinEnds', 'joinCrossings'];

/**
 * What the Accept step has, along with whether it has passed validation.
 */
export interface AcceptInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* Whether an end of a new line connects to a line of its own network that it stops at */
  joinEnds: boolean;
  /* Whether a new line connects to the ways that it crosses */
  joinCrossings: boolean;
}


/**
 * `UiRapidDatasetAccept` is the Accept step of the Dataset Settings screen: what happens when a
 * feature of the dataset is added to the map. For now that's whether a new line connects to the
 * lines around it, at its ends and where it crosses them (`ConflationSettings.joinEnds` and
 * `joinCrossings`). What may connect to what isn't set here: see "Joining" in
 * `design/conflation-system.md`.
 * Every dataset's can be changed, including a dataset from a service.
 */
export class UiRapidDatasetAccept extends UiRapidDatasetStep {

  /** The switches, as the user has them */
  protected _joins: Record<JoinSwitch, boolean>;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'accept');
    this._joins = { joinEnds: true, joinCrossings: true };
    this._uuid = crypto.randomUUID().slice(0, 8);
  }


  /**
   * Starts over: copies the dataset's choices, before any changes.
   */
  public reset(): void {
    const settings = this.dataset?.conflation;
    this._joins = { joinEnds: !!settings?.joinEnds, joinCrossings: !!settings?.joinCrossings };
  }


  /**
   * Checks the step. (There's nothing here that can be wrong.)
   * @return an AcceptInfo result set
   */
  public check(): AcceptInfo {
    return { isOk: true, ...this._joins };
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * Nothing can be accepted without a Transform, and nothing is joined without matching.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.accept.summary';  // prefix for text strings
    const { joinEnds, joinCrossings } = this._joins;

    let summary: string;
    if (!this.hasTransform) {
      summary = l10n.t(`${prefix}.no_transform`);
    } else if (!this.isMatching || (!joinEnds && !joinCrossings)) {
      summary = l10n.t(`${prefix}.none`);
    } else if (joinEnds && joinCrossings) {
      summary = l10n.t(`${prefix}.both`);
    } else {
      summary = l10n.t(joinEnds ? `${prefix}.ends` : `${prefix}.crossings`);
    }
    return { isOk: true, isOff: !this.hasTransform, summary: summary };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.accept';  // prefix for text strings
    const uuid = this._uuid;

    let $accept: D3Selection = $parent.selectAll('.dataset-accept')
      .data([0]);

    // enter
    const $$accept: D3EnterSelection = $accept
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-accept');

    $$accept
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'accept-no-transform', null))
      .call($selection => this._renderNote($selection, 'accept-not-matching', null));

    // A switch for each kind of join: the checkbox and its label, with what it does under them.
    for (const which of JOIN_SWITCHES) {
      const name = which.toLowerCase();

      const $$switch: D3EnterSelection = $$accept
        .append('div')
        .attr('class', `field-row row-${name}`);

      $$switch
        .append('input')
        .attr('id', `${name}-${uuid}`)
        .attr('class', 'field-input')
        .attr('type', 'checkbox')
        .call(utilNoAuto)
        .on('input', (e: InputEvent) => {
          this._joins[which] = (e.currentTarget as HTMLInputElement).checked;
          this.emit('change');
        });

      $$switch
        .append('label')
        .attr('for', `${name}-${uuid}`)
        .attr('class', 'field-label');

      $$accept
        .append('p')
        .attr('class', `field-help ${name}-help`);
    }

    // update
    $accept = $accept.merge($$accept);

    $accept
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'accept-no-transform', this.hasTransform ? null : l10n.t(`${prefix}.no_transform`)))
      .call($selection => this._renderNote($selection, 'accept-not-matching', this.isMatching ? null : l10n.t(`${prefix}.not_matching`)));

    // (The choices can be made while matching is off. They apply when it's turned on.)
    for (const which of JOIN_SWITCHES) {
      const name = which.toLowerCase();

      $accept.selectAll(`.row-${name}`)
        .classed('disabled', !this.isMatching);
      $accept.selectAll(`#${name}-${uuid}`)
        .property('checked', this._joins[which]);
      $accept.selectAll(`.row-${name} .field-label`)
        .text(l10n.t(`${prefix}.${name}.label`));
      $accept.selectAll(`.${name}-help`)
        .text(l10n.t(`${prefix}.${name}.help`));
    }

    // Under the switches, what happens whatever they say.
    $accept.call($selection => this._renderHelp($selection, 'accept-help', [
      `${prefix}.help.continues`,
      `${prefix}.help.short_of_a_road`
    ]));
  }
}
