import { conflationDefaults } from '../core/ConflationSystem.ts';
import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidRulesTable } from './UiRapidRulesTable.ts';

import type { ConflationSide, JoinAt, JoinRule } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { RuleRow } from './UiRapidRulesTable.ts';


/**
 * A row in the table of join rules, as the user is editing it.
 * `rule` is the rule the row started from, so that whatever the table doesn't show is kept.
 */
interface JoinRow extends RuleRow {
  /** The rule this row started from */
  rule: JoinRule;
  /** Where the source connects to the target: 'end' or 'crossing' */
  at: string;
  /** Distance (meters) within which an end joins the target */
  joinDist: string;
}

/**
 * What the Accept step has, along with whether it has passed validation.
 */
export interface AcceptInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* The join rules, built from the rows that passed validation */
  joins: JoinRule[];
}


/**
 * `UiRapidDatasetAccept` is the Accept step of the Dataset Settings screen: what happens when a
 * feature of the dataset is added to the map. For now that's what a new line connects to, the
 * table of join rules (`ConflationSettings.joins`).
 * Every dataset's can be changed, including a dataset from a service.
 */
export class UiRapidDatasetAccept extends UiRapidDatasetStep {

  // Child components
  public RulesTable: UiRapidRulesTable<JoinRow>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'accept');

    // Child components
    this.RulesTable = new UiRapidRulesTable<JoinRow>(context, {
      className: 'join-table',
      prefix: 'rapid_dataset_settings.accept',
      columns: [
        { id: 'source', field: 'source', type: 'side' },
        { id: 'target', field: 'target', type: 'side' },
        { id: 'at', field: 'at', type: 'choice', options: ['end', 'crossing'] },
        { id: 'joindist', field: 'joinDist', type: 'number', isDisabled: row => row.at !== 'end' }
      ],
      newRow: () => {
        const paths: ConflationSide = { geometry: 'line', props: [{ key: 'highway', op: 'in', value: 'var(path_highway_values)' }] };
        return this._rowFromJoin({ source: paths, target: structuredClone(paths), at: 'end', joinDist: 3 });
      },
      defaultRows: () => conflationDefaults().joins.map(join => this._rowFromJoin(join))
    });

    // Setup event handlers
    this.RulesTable.on('change', () => { this.emit('change'); });
  }


  /**
   * Starts over: copies the dataset's join rules, before any changes.
   */
  public reset(): void {
    this.RulesTable.rows = (this.dataset?.conflation.joins ?? []).map(join => this._rowFromJoin(join));
  }


  /**
   * Checks the join rules. Each row is validated, and the invalid fields are noted on the row.
   * @return an AcceptInfo result set
   */
  public check(): AcceptInfo {
    const result: AcceptInfo = { isOk: true, joins: [] };

    const isNumber = (s: string): boolean => {
      const n = Number(s);
      return s.trim() !== '' && Number.isFinite(n) && n >= 0;
    };

    for (const row of this.RulesTable.rows) {
      row.invalid = new Set<string>();
      const source = UiRapidRulesTable.checkSide(row, 'source', row.rule.source);
      const target = UiRapidRulesTable.checkSide(row, 'target', row.rule.target);
      const isEnd = (row.at === 'end');
      if (!isEnd && row.at !== 'crossing')  row.invalid.add('at');
      if (isEnd && !isNumber(row.joinDist))  row.invalid.add('joinDist');   // required, for ends

      if (row.invalid.size || !source || !target) {
        result.isOk = false;
        continue;
      }

      // (A distance means nothing at a crossing. The row keeps what was typed, in case the user changes it back.)
      const join: JoinRule = structuredClone(row.rule);
      join.source = source;
      join.target = target;
      join.at = row.at as JoinAt;
      join.joinDist = isEnd ? Number(row.joinDist) : 0;

      result.joins.push(join);
    }

    return result;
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
    const info = this.check();
    const n = this.RulesTable.rows.length;

    let summary: string;
    if (!this.hasTransform) {
      summary = l10n.t(`${prefix}.no_transform`);
    } else if (!this.isMatching || !n) {
      summary = l10n.t(`${prefix}.none`);
    } else {
      summary = l10n.t(`${prefix}.joins`, { n: n });
    }
    return { isOk: info.isOk, isOff: !this.hasTransform, summary: summary };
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

    // Check the rules (this notes what isn't valid on the rows).
    this.check();
    const rows = this.RulesTable.rows;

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

    $$accept
      .append('h4')
      .attr('class', 'join-rules-heading');

    $$accept
      .append('p')
      .attr('class', 'join-rules-instructions');

    // update
    $accept = $accept.merge($$accept);

    $accept
      .call(this._renderAbout)
      .call($selection => this._renderNote($selection, 'accept-no-transform', this.hasTransform ? null : l10n.t(`${prefix}.no_transform`)))
      .call($selection => this._renderNote($selection, 'accept-not-matching', this.isMatching ? null : l10n.t(`${prefix}.not_matching`)));

    $accept.selectAll('.join-rules-heading')
      .text(l10n.t(`${prefix}.rules_heading`));
    $accept.selectAll('.join-rules-instructions')
      .text(l10n.t(`${prefix}.rules_instruction`) + (rows.length ? '' : ' ' + l10n.t(`${prefix}.no_rules`)));

    // The rules still show while matching is off, so they can be set up before it's turned on.
    this.RulesTable.disabled = !this.isMatching;
    $accept
      .call(this.RulesTable.render);

    // Under the table, what its columns mean.
    $accept.call($selection => this._renderHelp($selection, 'accept-help', [
      `${prefix}.help.sides`,
      `${prefix}.help.end`,
      `${prefix}.help.crossing`,
      `${prefix}.help.continues`
    ]));
  }


  /**
   * Makes a row of the join rules table from a join rule.
   * @param join - The join rule
   * @return a row for the table
   */
  protected _rowFromJoin(join: JoinRule): JoinRow {
    return {
      ...UiRapidRulesTable.rowOf(join.source, join.target),
      rule: structuredClone(join),
      at: join.at,
      joinDist: (join.at === 'end') ? String(join.joinDist) : ''
    };
  }
}
