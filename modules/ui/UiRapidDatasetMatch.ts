import { conflationDefaults } from '../core/ConflationSystem.ts';
import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidRulesTable } from './UiRapidRulesTable.ts';
import { utilNoAuto } from '../util/index.ts';

import type { ConflationRule } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { RuleRow } from './UiRapidRulesTable.ts';


/**
 * A row in the table of matching rules, as the user is editing it.
 * `rule` is the rule the row started from, so that whatever the table doesn't show is kept.
 */
interface MatchRow extends RuleRow {
  /** The rule this row started from */
  rule: ConflationRule;
  /** Tag keys that must have the same values, comma-separated */
  sameKeys: string;
  /** Whether the features must be the same kind of thing (match the same kind of preset) */
  samePreset: boolean;
  /** Distance (meters) within which features are the same */
  sameDist: string;
  /** Largest difference in direction (degrees) for lines to be the same */
  sameAngle: string;
  /** Least overlap (percent of the smaller one) for areas to be the same */
  minOverlap: string;
}

/**
 * What the Match step has, along with whether it has passed validation.
 */
export interface MatchInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* Whether the dataset is matched against OpenStreetMap */
  conflated: boolean;
  /* The rules, built from the rows that passed validation */
  rules: ConflationRule[];
}


/**
 * `UiRapidDatasetMatch` is the Match step of the Dataset Settings screen: the switch that turns
 * matching on (`RapidDataset.conflated`), and the table of rules that say when a feature of the
 * dataset is the same thing as a feature on the map (`ConflationSettings.rules`).
 * Every dataset's can be changed, including a dataset from a service.
 */
export class UiRapidDatasetMatch extends UiRapidDatasetStep {

  // Child components
  public RulesTable: UiRapidRulesTable<MatchRow>;

  /** Whether the dataset is matched against OpenStreetMap, as the user has the switch */
  protected _conflated: boolean;
  /** Unique ID for field identifiers */
  protected _uuid: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'match');
    this._conflated = false;
    this._uuid = crypto.randomUUID().slice(0, 8);

    // Child components
    this.RulesTable = new UiRapidRulesTable<MatchRow>(context, {
      className: 'match-table',
      prefix: 'rapid_dataset_settings.match',
      columns: [
        { id: 'source', field: 'source', type: 'side' },
        { id: 'target', field: 'target', type: 'side' },
        { id: 'samekeys', field: 'sameKeys', type: 'text', hasPlaceholder: true },
        { id: 'samepreset', field: 'samePreset', type: 'checkbox' },
        { id: 'samedist', field: 'sameDist', type: 'number' },
        { id: 'sameangle', field: 'sameAngle', type: 'number', max: 180 },
        { id: 'minoverlap', field: 'minOverlap', type: 'number', max: 100 }
      ],
      newRow: () => this._rowFromRule({ source: { geometry: 'line' }, target: { geometry: 'line' }, sameDist: 3 }),
      defaultRows: () => conflationDefaults().rules.map(rule => this._rowFromRule(rule))
    });

    // Setup event handlers
    this.RulesTable.on('change', () => { this.emit('change'); });
  }


  /**
   * Starts over: copies the dataset's switch and its rules, before any changes.
   */
  public reset(): void {
    const ds = this.dataset;
    this._conflated = !!ds?.conflated;
    this.RulesTable.rows = (ds?.conflation.rules ?? []).map(rule => this._rowFromRule(rule));
  }


  /**
   * Checks the rules. Each row is validated, and the invalid fields are noted on the row.
   * @return a MatchInfo result set
   */
  public check(): MatchInfo {
    const result: MatchInfo = { isOk: true, conflated: this._conflated, rules: [] };

    const isNumber = (s: string, max: number): boolean => {
      const n = Number(s);
      return s.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= max;
    };

    for (const row of this.RulesTable.rows) {
      row.invalid = new Set<string>();
      const source = UiRapidRulesTable.checkSide(row, 'source', row.rule.source);
      const target = UiRapidRulesTable.checkSide(row, 'target', row.rule.target);
      if (!isNumber(row.sameDist, Infinity))   row.invalid.add('sameDist');   // required
      if (row.sameAngle.trim() && !isNumber(row.sameAngle, 180))  row.invalid.add('sameAngle');
      if (row.minOverlap.trim() && !isNumber(row.minOverlap, 100))  row.invalid.add('minOverlap');

      if (row.invalid.size || !source || !target) {
        result.isOk = false;
        continue;
      }

      // Start from the original rule, so that the parts this table doesn't edit are kept.
      const rule: ConflationRule = structuredClone(row.rule);
      rule.source = source;
      rule.target = target;
      rule.sameDist = Number(row.sameDist);

      const sameKeys = row.sameKeys.split(',').map(s => s.trim()).filter(Boolean);
      if (sameKeys.length) rule.sameKeys = sameKeys;            else delete rule.sameKeys;
      if (row.samePreset) rule.samePreset = true;               else delete rule.samePreset;
      if (row.sameAngle.trim()) rule.sameAngle = Number(row.sameAngle); else delete rule.sameAngle;
      if (row.minOverlap.trim()) rule.minOverlap = Number(row.minOverlap) / 100; else delete rule.minOverlap;

      result.rules.push(rule);
    }

    return result;
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.summary';  // prefix for text strings
    const info = this.check();
    const n = this.RulesTable.rows.length;

    let summary: string;
    if (!info.conflated) {
      summary = l10n.t(`${prefix}.off`);
    } else if (!n) {
      summary = l10n.t(`${prefix}.none`);
    } else {
      summary = l10n.t(`${prefix}.rules`, { n: n });
    }
    return { isOk: info.isOk, isOff: !info.conflated, summary: summary };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match';  // prefix for text strings
    const uuid = this._uuid;

    // Check the rules (this notes what isn't valid on the rows).
    const info = this.check();
    const rows = this.RulesTable.rows;

    let $match: D3Selection = $parent.selectAll('.dataset-match')
      .data([0]);

    // enter
    const $$match: D3EnterSelection = $match
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-match');

    $$match
      .call(this._renderAbout);

    // The switch
    const $$switch: D3EnterSelection = $$match
      .append('div')
      .attr('class', 'field-row row-conflated');

    $$switch
      .append('input')
      .attr('id', `conflated-${uuid}`)
      .attr('class', 'field-input')
      .attr('type', 'checkbox')
      .call(utilNoAuto)
      .on('input', (e: InputEvent) => {
        this._conflated = (e.currentTarget as HTMLInputElement).checked;
        this.emit('change');
      });

    $$switch
      .append('label')
      .attr('for', `conflated-${uuid}`)
      .attr('class', 'field-label');

    $$match
      .append('p')
      .attr('class', 'field-help conflated-help');

    $$match
      .append('h4')
      .attr('class', 'match-rules-heading');

    $$match
      .append('p')
      .attr('class', 'match-rules-instructions');

    // update
    $match = $match.merge($$match);

    $match
      .call(this._renderAbout);

    $match.selectAll(`#conflated-${uuid}`)
      .property('checked', info.conflated);
    $match.selectAll('.row-conflated .field-label')
      .text(l10n.t(`${prefix}.conflated.label`));
    $match.selectAll('.conflated-help')
      .text(l10n.t(`${prefix}.conflated.help`));
    $match.selectAll('.match-rules-heading')
      .text(l10n.t(`${prefix}.rules_heading`));
    $match.selectAll('.match-rules-instructions')
      .text(l10n.t(`${prefix}.rules_instruction`) + (rows.length ? '' : ' ' + l10n.t(`${prefix}.no_rules`)));

    // The rules still show while matching is off, so they can be set up before it's turned on.
    this.RulesTable.disabled = !info.conflated;
    $match
      .call(this.RulesTable.render);

    // Under the table, what its columns mean.
    $match.call($selection => this._renderHelp($selection, 'match-help', [
      `${prefix}.help.sides`,
      `${prefix}.help.conditions`,
      `${prefix}.help.samekeys`,
      `${prefix}.help.samepreset`,
      `${prefix}.help.samedist`,
      `${prefix}.help.sameangle`,
      `${prefix}.help.minoverlap`
    ]));
  }


  /**
   * Makes a row of the rules table from a matching rule.
   * @param rule - The rule
   * @return a row for the table
   */
  protected _rowFromRule(rule: ConflationRule): MatchRow {
    const str = (n: number | undefined): string => (n === undefined ? '' : String(n));
    return {
      ...UiRapidRulesTable.rowOf(rule.source, rule.target),
      rule: structuredClone(rule),
      sameKeys: (rule.sameKeys ?? []).join(', '),
      samePreset: !!rule.samePreset,
      sameDist: str(rule.sameDist),
      sameAngle: str(rule.sameAngle),
      minOverlap: str(rule.minOverlap === undefined ? undefined : Math.round(rule.minOverlap * 1000) / 10)   // (as a percent)
    };
  }
}
