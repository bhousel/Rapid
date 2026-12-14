import { conflationDefaults, RULE_MAPS } from '../core/ConflationSystem.ts';
import { Expression } from '../lib/Expression.ts';
import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidMatchRuleEditor } from './UiRapidMatchRuleEditor.ts';
import { UiRapidRulesTable } from './UiRapidRulesTable.ts';
import { utilNoAuto } from '../util/index.ts';

import type { ConflationGeometry, ConflationResult, ConflationRule } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { MatchSample } from './UiRapidMatchRuleEditor.ts';
import type { RuleRow } from './UiRapidRulesTable.ts';


/**
 * A row in the table of matching rules, as the user is editing it.
 * `rule` is the rule the row started from, so that whatever the table doesn't show is kept.
 */
interface MatchRow extends RuleRow {
  /** The rule this row started from */
  rule: ConflationRule;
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


// How many of the dataset's loaded features the editor of a rule's condition can be tested on
const MAX_SAMPLES = 1000;


/**
 * Returns the OSM feature that a conflation result says is the same thing as its feature: a point's
 * or an area's first candidate, or what the first matched sample of a line is beside.
 * @param result - The result, if there is one
 * @return The OSM feature's ID, or `undefined` if there's none
 */
function candidateOf(result: ConflationResult | undefined): EntityID | undefined {
  return result?.candidates[0]?.entityID ?? result?.samples?.find(sample => sample.status === 'matched' && sample.entityIDs?.length)?.entityIDs[0];
}


/**
 * `UiRapidDatasetMatch` is the Match step of the Dataset Settings screen: the switch that turns
 * matching on (`RapidDataset.conflated`), and the table of rules that say when a feature of the
 * dataset is the same thing as a feature on the map (`ConflationSettings.rules`). Each rule's
 * condition on the two features' tags is behind an f(x) button, and written in an editor of its
 * own (`UiRapidMatchRuleEditor`).
 * Every dataset's can be changed, including a dataset from a service.
 */
export class UiRapidDatasetMatch extends UiRapidDatasetStep {

  // Child components
  public RulesTable: UiRapidRulesTable<MatchRow>;
  public RuleEditor: UiRapidMatchRuleEditor;
  /** The row whose condition the editor is open for */
  protected _ruleUUID: string | null;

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
        { id: 'source', field: 'source', type: 'geometry' },
        { id: 'candidate', field: 'candidate', type: 'geometry' },
        { id: 'formula', field: 'formula', type: 'fx' },
        { id: 'samedist', field: 'sameDist', type: 'number' },
        { id: 'sameangle', field: 'sameAngle', type: 'number', max: 180 },
        { id: 'minoverlap', field: 'minOverlap', type: 'number', max: 100 }
      ],
      newRow: () => this._rowFromRule({ source: { geometry: 'line' }, candidate: { geometry: 'line' }, sameDist: 3 }),
      defaultRows: () => conflationDefaults().rules.map(rule => this._rowFromRule(rule))
    });

    this.RuleEditor = new UiRapidMatchRuleEditor(context);
    this._ruleUUID = null;

    // Setup event handlers
    this.RulesTable.on('change', () => { this.emit('change'); });
    this.RulesTable.on('edit', (uuid: string) => this._openRule(uuid));
    this.RuleEditor.on('save', (value: string) => {
      const row = this.RulesTable.rows.find(row => row.uuid === this._ruleUUID);
      if (row) row.formula = value;
      this.emit('change');
    });
  }


  /**
   * Starts over: copies the dataset's switch and its rules, before any changes.
   */
  public reset(): void {
    const ds = this.dataset;
    this._conflated = !!ds?.conflated;
    this.RulesTable.rows = (ds?.conflation.rules ?? []).map(rule => this._rowFromRule(rule));
    this.RuleEditor.close();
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

    const environment = this._environment();
    for (const row of this.RulesTable.rows) {
      row.invalid = new Set<string>();
      const checked = UiRapidRulesTable.checkRow(row, environment);
      if (!isNumber(row.sameDist, Infinity))   row.invalid.add('sameDist');   // required
      if (row.sameAngle.trim() && !isNumber(row.sameAngle, 180))  row.invalid.add('sameAngle');
      if (row.minOverlap.trim() && !isNumber(row.minOverlap, 100))  row.invalid.add('minOverlap');

      if (row.invalid.size || !checked) {
        result.isOk = false;
        continue;
      }

      // Start from the original rule, so that the parts this table doesn't edit are kept. A rule of
      // before has its conditions in other fields, which its condition now holds (see `ruleCondition`).
      const rule: ConflationRule = structuredClone(row.rule);
      delete rule.sameKeys;
      delete rule.samePreset;
      rule.source = checked.source;
      rule.candidate = checked.candidate;
      if (checked.formula) rule.formula = checked.formula; else delete rule.formula;
      rule.sameDist = Number(row.sameDist);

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
      .append('p')
      .attr('class', 'match-rules-instructions');

    // The rules, in a card like the Transform step's
    $$match
      .append('div')
      .attr('class', 'match-rules')
      .append('div')
      .attr('class', 'match-rules-head')
      .append('h4')
      .attr('class', 'match-rules-heading');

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
    $match.selectAll('.match-rules')
      .call(this.RulesTable.render);

    // Under the table, what its columns mean.
    $match.call($selection => this._renderHelp($selection, 'match-help', [
      `${prefix}.help.sides`,
      `${prefix}.help.rule`,
      `${prefix}.help.samedist`,
      `${prefix}.help.sameangle`,
      `${prefix}.help.minoverlap`
    ]));
  }


  /**
   * Returns the environment that rules' conditions are parsed in: the conflation system's, which
   * knows the schema's lists and `sameKind()` (see `ConflationSystem.environment`).
   * @return The environment, or one without those if there's no conflation system (in tests)
   */
  protected _environment(): ExpressionEnvironment {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional

    return conflation?.environment ?? Expression.environment({ sameKind: () => true });
  }


  /**
   * Opens the editor of a rule's condition, on top of the screen. OK puts the condition in the row.
   * @param uuid - The row's uuid
   */
  protected _openRule(uuid: string): void {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const l10n = context.systems.l10n!;

    const rows = this.RulesTable.rows;
    const row = rows.find(row => row.uuid === uuid);
    if (!row) return;

    const environment = this._environment();
    const source = (row.source.trim() || 'line') as ConflationGeometry;
    const candidate = (row.candidate.trim() || 'line') as ConflationGeometry;
    const features = this._features(source);

    this._ruleUUID = uuid;
    this.RuleEditor.show({
      subtitle: l10n.t('rapid_dataset_settings.match.rule.heading', { order: rows.indexOf(row) }),
      value: row.formula,
      isLocked: false,
      lockedNote: null,
      sampleCount: features.length,
      sampleIndex: 0,
      sampleAt: (index: number) => this._sample(features[index]),
      parse: (text: string) => new Expression(text, { environment: environment, maps: RULE_MAPS }),
      test: conflation ? (formula, sample, candidateTags) => conflation.testRule(formula, { ...sample, geometry: source }, { tags: candidateTags, geometry: candidate }) : null
    });
  }


  /**
   * Returns the dataset's loaded features of a geometry, for the editor of a rule to be tested on.
   * Those that the rules say are the same thing as a feature on the map come first, so the test
   * starts on a pair.
   * @param geometry - The rule's source geometry
   * @return The first of them (none if no data is loaded)
   */
  protected _features(geometry: ConflationGeometry): GeoJSONData[] {
    const ds = this.dataset;
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const spatial = context.systems.spatial;         // (not on a screen without a map)
    if (!ds || !spatial) return [];

    const TYPES: Record<ConflationGeometry, string> = { point: 'Point', line: 'LineString', area: 'Polygon' };
    const paired: GeoJSONData[] = [];
    const others: GeoJSONData[] = [];
    for (const d of spatial.getAllItems<GeoJSONData>(ds.spatialID)) {
      if (!d?.properties || d.geoms?.parts[0]?.type !== TYPES[geometry]) continue;
      const hasCandidate = !!candidateOf(conflation?.cachedResult(ds, d));
      (hasCandidate ? paired : others).push(d);
      if (paired.length >= MAX_SAMPLES) break;
    }
    return [...paired, ...others].slice(0, MAX_SAMPLES);
  }


  /**
   * Returns a feature of the dataset to test a rule on, with its source fields and the tags it gets from its data mapping,
   * and an OSM feature near it that a rule says is the same thing (see `candidateOf`; as last worked
   * out: it isn't worked out here), if there is one.
   * @param datum - The feature
   * @return The two features' tags
   */
  protected _sample(datum: GeoJSONData | undefined): MatchSample {
    const ds = this.dataset;
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const editor = context.systems.editor;           // optional

    if (!datum || !ds) return { fields: {}, tags: {}, candidate: null };

    const toStrings = (tags: Record<string, unknown>): Record<string, string> => {
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(tags)) {
        if (v !== undefined && v !== null && v !== '') result[k] = String(v);
      }
      return result;
    };
    const tags = toStrings(ds.dictionary ? ds.dictionary.applyTransforms(datum.properties) : datum.properties);

    const entityID = candidateOf(conflation?.cachedResult(ds, datum));
    const entity = entityID ? editor?.stable.graph?.hasEntity(entityID) : undefined;
    return { fields: datum.properties, tags: tags, candidate: entity ? { ...entity.tags } : null };
  }


  /**
   * Makes a row of the rules table from a matching rule.
   * @param rule - The rule
   * @return a row for the table
   */
  protected _rowFromRule(rule: ConflationRule): MatchRow {
    const str = (n: number | undefined): string => (n === undefined ? '' : String(n));
    return {
      ...UiRapidRulesTable.rowOf(rule),
      rule: structuredClone(rule),
      sameDist: str(rule.sameDist),
      sameAngle: str(rule.sameAngle),
      minOverlap: str(rule.minOverlap === undefined ? undefined : Math.round(rule.minOverlap * 1000) / 10)   // (as a percent)
    };
  }
}
