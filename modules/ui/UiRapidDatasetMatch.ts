import { matchRulesFor, RULE_MAPS } from '../core/ConflationSystem.ts';
import { Expression, NO_LISTS, NO_TABLES } from '../lib/Expression.ts';
import { rapidRenderNames, rapidRenderTags } from './rapid_names.ts';
import { rapidRenderRulePart } from './UiRapidFormulaEditor.ts';
import { select } from 'd3-selection';
import { UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidMatchRuleEditor } from './UiRapidMatchRuleEditor.ts';
import { UiRapidRulesTable } from './UiRapidRulesTable.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';
import { utilNoAuto } from '../util/index.ts';

import type { ConflationGeometry, ConflationResult, ConflationRule, RuleSourceTest } from '../core/ConflationSystem.ts';
import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataDictionary } from '../lib/RapidDataDictionary.ts';
import type { RapidName, RapidTagRow } from './rapid_names.ts';
import type { RuleRow } from './UiRapidRulesTable.ts';
import type { SourceFieldsOptions } from './UiRapidSourceFields.ts';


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

/** What a rule makes of the feature shown, before it's compared with anything, for the preview */
interface PreviewRule {
  /** The rule's row */
  uuid: string;
  /** The rule's place in the table */
  order: number;
  /** Whether the rule can apply to the feature */
  applies: boolean;
  /** Why it can't be tested, localized: its formula can't be read, or it's for another geometry */
  note: string | null;
  /** The parts of its condition, and whether each holds */
  parts: RuleSourceTest['parts'];
}

/** Something on the map that the feature shown matches, for the preview */
interface PreviewMatch {
  entityID: EntityID;
  /** What it's called, localized */
  label: string;
}


// How many of the dataset's loaded features the step (and the editor of a rule's condition) can show
const MAX_SAMPLES = 1000;
// How many of the features on the map that the feature shown matches are listed, the best first
const MAX_MATCHES = 5;
/** The type of a feature's shape that each geometry of a rule is for */
const GEOJSON_TYPES: Record<ConflationGeometry, string> = { point: 'Point', line: 'LineString', area: 'Polygon' };


/**
 * `UiRapidDatasetMatch` is the Match step of the Dataset Settings screen: the switch that turns
 * matching on (`RapidDataset.conflated`), and the table of rules that say when a feature of the
 * dataset is the same thing as a feature on the map (`ConflationSettings.rules`). Each rule's
 * condition on the two features' tags is behind an f(x) button, and written in an editor of its
 * own (`UiRapidMatchRuleEditor`).
 * Every dataset's can be changed, including a dataset from a service.
 *
 * It has three columns, left to right as the data goes, like the Transform step: one of the loaded
 * features, with its fields and tags; the rules, and how many of the features each can apply to;
 * and what the rules make of the feature shown, compared with what's on the map.
 */
export class UiRapidDatasetMatch extends UiRapidDatasetStep {

  // Child components
  public RulesTable: UiRapidRulesTable<MatchRow>;
  public RuleEditor: UiRapidMatchRuleEditor;
  public SourceFields: UiRapidSourceFields;
  /**
   * The data dictionary, as the Transform step has it now (`null` for none). The screen sets this
   * before each render: it may not be saved yet. Until it's set, the dataset's own is used.
   */
  public dictionary: RapidDataDictionary | null | undefined;

  /** The row whose condition the editor is open for */
  protected _ruleUUID: string | null;

  /** Whether the dataset is matched against OpenStreetMap, as the user has the switch */
  protected _conflated: boolean;
  /** Unique ID for field identifiers */
  protected _uuid: string;
  /** Which of the features (see `_samples`) is shown */
  protected _sampleIndex: number;
  /** Whether `source` and `tags` are open */
  protected _openNames: Set<string>;
  /**
   * What was worked out from the loaded features, kept while the step is shown: the features, their tags,
   * and how many of them each rule can apply to, by its geometry and formula. They're worked out again
   * when more features have loaded (`loaded`), or the user has been to another step.
   */
  protected _tried: { loaded: number, features: GeoJSONData[], tags: Map<GeoJSONData, Record<string, string>>, applies: Map<string, number> } | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'match');
    this._conflated = false;
    this._uuid = crypto.randomUUID().slice(0, 8);
    this._sampleIndex = 0;
    this._openNames = new Set<string>(['tags']);
    this._tried = null;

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
        { id: 'minoverlap', field: 'minOverlap', type: 'number', max: 100 },
        { id: 'applies', field: 'applies', type: 'info', info: (uuid: string) => this._appliesInfo(uuid) }
      ],
      newRow: () => this._rowFromRule({ source: { geometry: 'line' }, candidate: { geometry: 'line' }, sameDist: 3 }),
      examples: (['addresses', 'footways', 'roads', 'buildings'] as const).map(id => {
        return { id: id, newRows: () => matchRulesFor(id).map(rule => this._rowFromRule(rule)) };
      }),
      defaultRows: () => (this.dataset?.defaultConflation?.rules ?? []).map(rule => this._rowFromRule(rule))
    });

    this.RuleEditor = new UiRapidMatchRuleEditor(context);
    this._ruleUUID = null;
    this.SourceFields = new UiRapidSourceFields(context);

    // Setup event handlers
    this.SourceFields.on('change', () => { this.emit('change'); });
    this.SourceFields.on('load', () => this._loadSomeData());
    this.SourceFields.on('sample', (index: number) => {
      this._sampleIndex = index;
      this.emit('change');
    });
    this.RulesTable.on('hover', (node: HTMLElement, uuid: string | null) => this._highlight(node, uuid ? { uuid: uuid } : null));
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
    this.SourceFields.reset();
    this._sampleIndex = 0;
    this._tried = null;
    this._stopLoading();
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

    // Left to right, as the data goes: what's there, the rules, what they make of it. (As the Transform step.)
    const $$columns: D3EnterSelection = $$match
      .append('div')
      .attr('class', 'transform-columns match-columns');

    for (const column of ['sources', 'rules', 'preview']) {
      const $$column = $$columns
        .append('div')
        .attr('class', `transform-column match-${column}`);

      const $$head = $$column
        .append('div')
        .attr('class', 'transform-column-head');

      $$head
        .append('h4')
        .attr('class', 'transform-column-heading');

      $$head
        .append('div')
        .attr('class', 'transform-column-tools');

      $$column
        .append('div')
        .attr('class', 'transform-column-body');
    }

    $$match.select('.match-rules .transform-column-body')
      .append('p')
      .attr('class', 'rules-about match-rules-instructions');

    if (!$$match.empty()) this._tried = null;   // (back from another step, which may have changed the tags)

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
    $match.select('.step-about').selectAll('.match-intro')
      .data([0])
      .join('p')
      .attr('class', 'step-instructions match-intro')
      .text(l10n.t(`${prefix}.intro`));

    $match.select('.match-sources .transform-column-heading')
      .text(l10n.t(`${prefix}.sources.heading`));
    $match.select('.match-rules .transform-column-heading')
      .text(l10n.t(`${prefix}.rules_heading`));
    $match.select('.match-preview .transform-column-heading')
      .text(l10n.t(`${prefix}.preview.heading`));
    $match.select('.match-rules-instructions')
      .text(l10n.t(`${prefix}.rules_instruction`) + (rows.length ? '' : ' ' + l10n.t(`${prefix}.no_rules`)));

    const { features } = this._samples();
    if (this._sampleIndex >= features.length) this._sampleIndex = 0;
    const sample = features[this._sampleIndex];

    this._renderSources($match.select('.match-sources'), features);

    // The rules still show while matching is off, so they can be set up before it's turned on.
    this.RulesTable.disabled = !info.conflated;
    const $rules: D3Selection = $match.select('.match-rules .transform-column-body');
    this._renderNote($rules, 'match-none-apply', info.conflated ? this._noneApplyNote() : null);
    $rules
      .call(this.RulesTable.render);

    // Under the table, what its columns mean.
    $rules.call($selection => this._renderHelp($selection, 'match-help', [
      `${prefix}.help.samedist`,
      `${prefix}.help.sameangle`,
      `${prefix}.help.minoverlap`,
      `${prefix}.help.applies`
    ]));

    this._renderPreview($match.select('.match-preview .transform-column-body'), sample, info);
  }


  /**
   * Returns the loaded features that the step shows, one at a time, with what was worked out from them
   * (see `_tried`). The ones in view come first: the map around them is loaded, so they can be
   * compared with it.
   * @return The features, and the rest of `_tried`
   */
  protected _samples(): NonNullable<UiRapidDatasetMatch['_tried']> {
    const context = this.context;
    const viewport = context.viewport;   // (not on every screen in the tests)

    const loaded = this._loaded();
    if (this._tried?.loaded === loaded.length) return this._tried;

    const view = viewport?.visibleExtent();
    const inView: GeoJSONData[] = [];
    const others: GeoJSONData[] = [];
    for (const d of loaded) {
      const extent = d.geoms?.orig?.extent;
      ((view && extent?.intersects(view)) ? inView : others).push(d);
    }
    return this._tried = {
      loaded: loaded.length,
      features: inView.concat(others).slice(0, MAX_SAMPLES),
      tags: new Map<GeoJSONData, Record<string, string>>(),
      applies: new Map<string, number>()
    };
  }


  /**
   * Returns the kind of geometry that a feature has, as the rules say it.
   * @param datum - The feature
   * @return The geometry, or `null` if rules have none like it
   */
  protected _geometryOf(datum: GeoJSONData): ConflationGeometry | null {
    const type = datum.geoms?.parts[0]?.type;
    return (['point', 'line', 'area'] as const).find(geometry => GEOJSON_TYPES[geometry] === type) ?? null;
  }


  /**
   * Counts the features that a rule can apply to: those with its geometry, whose fields and tags pass
   * what its formula asks of them, whatever they're compared with.
   * @param row - The rule's row
   * @return How many of the features there are, or `null` if it can't be counted (the rule isn't valid)
   */
  protected _appliesTo(row: MatchRow): number | null {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional

    const { features, applies } = this._samples();
    const key = `${row.source.trim()} ${row.formula}`;
    let count = applies.get(key);
    if (count === undefined) {
      const test = conflation?.sourceTester(row.formula);
      if (!test || row.invalid?.has('source')) return null;
      count = features.reduce((n, datum) => {
        if (this._geometryOf(datum) !== row.source.trim()) return n;
        return n + (test({ fields: datum.properties, tags: this._tagsOf(datum) }).applies ? 1 : 0);
      }, 0);
      applies.set(key, count);
    }
    return count;
  }


  /**
   * Returns what the Applies To column says of a rule.
   * @param uuid - The rule's row
   * @return How many of the loaded features the rule can apply to, localized, and whether that's none
   */
  protected _appliesInfo(uuid: string): { text: string, isWarning: boolean } {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const row = this.RulesTable.rows.find(row => row.uuid === uuid);
    const total = this._samples().features.length;
    const n = (row && total) ? this._appliesTo(row) : null;
    if (n === null) return { text: '', isWarning: false };

    const text = l10n.t('rapid_dataset_settings.match.fields.applies.count', {
      n: n.toLocaleString(l10n.localeCode),
      total: total.toLocaleString(l10n.localeCode)
    });
    return { text: text, isWarning: !n };
  }


  /**
   * Returns the keys of the tags that some rules read, in the order they read them.
   * @param rows - The rules' rows
   * @return The keys
   */
  protected _tagsRead(rows: MatchRow[]): string[] {
    const environment = this._environment();
    const keys = new Set<string>();
    for (const row of rows) {
      const formula = row.formula.trim();
      if (!formula) continue;
      const expr = new Expression(formula, { environment: environment, maps: RULE_MAPS });
      for (const key of expr.reads.tags ?? []) keys.add(key);
    }
    return [...keys];
  }


  /**
   * Returns the note for when no rule can apply to any of the loaded features, so nothing will match:
   * often the Transform step doesn't set a tag that the rules read.
   * @return The note, localized, or `null` if some rule can (or nothing is known yet)
   */
  protected _noneApplyNote(): string | null {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match';  // prefix for text strings
    const rows = this.RulesTable.rows;
    const { features } = this._samples();
    if (!rows.length || !features.length) return null;
    if (rows.some(row => this._appliesTo(row) !== 0)) return null;

    const note = l10n.t(`${prefix}.none_apply`, { total: features.length });
    const missing = this._tagsRead(rows).filter(key => !features.some(datum => Object.hasOwn(this._tagsOf(datum), key)));
    if (!missing.length) return note;
    return `${note} ${l10n.t(`${prefix}.none_have`, { keys: missing.join(', ') })}`;
  }


  /**
   * Renders Source Data: one of the loaded features, with its source fields and its tags, as the
   * Formula Editor's Environment shows them. A tag that a rule reads and the feature doesn't have is
   * listed too. With no features, it offers to load some.
   * @param $column - The column
   * @param features - The features (see `_samples`)
   */
  protected _renderSources($column: D3Selection, features: GeoJSONData[]): void {
    const context = this.context;

    const sample = features[this._sampleIndex];
    const options: SourceFieldsOptions = {
      features: features,
      loaded: this._loadedCount(features),
      loadState: this._loadState(),
      sampleIndex: this._sampleIndex,
      readBy: null,
      readAll: [],
      showCounts: false,
      canInsert: false,
      isLocked: true
    };
    this.SourceFields.renderNav($column.select('.transform-column-tools'), options);

    const $body: D3Selection = $column.select('.transform-column-body');
    const $empty: D3Selection = $body.selectAll('.match-no-data')
      .data(sample ? [] : [0])
      .join('div')
      .attr('class', 'match-no-data');
    if (!sample) this.SourceFields.renderTree($empty, options);

    const $names: D3Selection = $body.selectAll('.feature-data')
      .data(sample ? [0] : [])
      .join('div')
      .attr('class', 'feature-data');
    if (!sample) return;

    const geometry = this._geometryOf(sample);
    const wanted = this._tagsRead(this.RulesTable.rows.filter(row => row.source.trim() === geometry));
    const names: RapidName[] = [{
      name: 'source',
      render: ($parent: D3Selection) => {
        this.SourceFields.renderTree($parent, { ...options, features: [sample], loaded: 1, sampleIndex: 0, isOneFeature: true });
      }
    }, {
      name: 'tags',
      render: ($parent: D3Selection) => {
        rapidRenderTags(context, $parent, this._tagsOf(sample), wanted);
        $parent.selectAll('.tree-row')
          .on('mouseenter', (e: PointerEvent, d: RapidTagRow) => this._highlight(e.currentTarget as HTMLElement, { key: d.key }))
          .on('mouseleave', (e: PointerEvent) => this._highlight(e.currentTarget as HTMLElement, null));
      }
    }];

    rapidRenderNames(context, $names, names, {
      isOpen: (name: string) => this._openNames.has(name),
      onToggle: (name: string) => {
        if (!this._openNames.delete(name)) this._openNames.add(name);
        this.emit('change');
      },
      onInsert: null
    });
  }


  /**
   * Renders Match Preview: what becomes of the feature shown (it's new, or already mapped, or Rapid
   * can't tell yet), what on the map it matches, and what each rule makes of it.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param sample - The feature shown, if any data is loaded
   * @param info - The rules, as checked
   */
  protected _renderPreview($parent: D3Selection, sample: GeoJSONData | undefined, info: MatchInfo): void {
    const ds = this.dataset;
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.preview';  // prefix for text strings
    const rules = sample ? this._previewRules(sample) : [];

    // What becomes of it
    let result: ConflationResult | undefined;
    let outcome: 'off' | 'no_rules' | 'no_rule' | 'unknown' | 'matched' | 'partial' | 'unmatched' | null = null;
    let percent = 0;
    if (!sample) {
      outcome = null;
    } else if (!info.conflated) {
      outcome = 'off';
    } else if (!rules.length) {
      outcome = 'no_rules';
    } else if (!rules.some(rule => rule.applies)) {
      outcome = 'no_rule';
    } else if (info.isOk) {
      result = conflation?.previewFeature(sample, this._tagsOf(sample), { rules: info.rules, joinEnds: ds?.conflation.joinEnds ?? false });
      if (result) {
        outcome = result.partial ? 'partial' : result.status;
        const lengthOf = (status: string) => (result?.runs ?? []).reduce((sum, run) => sum + ((run.status === status) ? run.range[1] - run.range[0] : 0), 0);
        const mapped = lengthOf('matched');
        percent = Math.round(100 * mapped / ((mapped + lengthOf('unmatched')) || 1));
      }
    }

    const text = sample ? (outcome && l10n.t(`${prefix}.${outcome}`, { percent: percent })) : l10n.t('rapid_dataset_settings.transform.preview.no_data');
    $parent.selectAll('.match-outcome')
      .data(text ? [0] : [])
      .join('div')
      .attr('class', `match-outcome ${outcome ?? 'nothing'}`)
      .text(text ?? '');

    // What on the map it matches
    const matches = result ? this._previewMatches(result) : [];
    $parent.selectAll('.match-matches')
      .data(matches.length ? [0] : [])
      .join('div')
      .attr('class', 'match-matches')
      .call(($matches: D3Selection) => {
        $matches.selectAll('.match-matches-heading')
          .data([0])
          .join('div')
          .attr('class', 'match-matches-heading')
          .text(l10n.t(`${prefix}.matches`));
        $matches.selectAll('.match-entity')
          .data(matches, (d: PreviewMatch) => d.entityID)
          .join('div')
          .attr('class', 'match-entity')
          .text((d: PreviewMatch) => `${d.label} (${d.entityID})`);
      });

    // What each rule makes of it
    let $rules: D3Selection = $parent.selectAll('.preview-rule')
      .data(rules, (d: PreviewRule) => d.uuid);

    // exit
    $rules.exit()
      .remove();

    // enter
    const $$rules: D3EnterSelection = $rules
      .enter()
      .append('div')
      .on('mouseenter', (e: PointerEvent, d: PreviewRule) => this._highlight(e.currentTarget as HTMLElement, { uuid: d.uuid }))
      .on('mouseleave', (e: PointerEvent) => this._highlight(e.currentTarget as HTMLElement, null));

    const $$head: D3EnterSelection = $$rules
      .append('div')
      .attr('class', 'preview-rule-head');

    $$head
      .append('span')
      .attr('class', 'preview-rule-name');

    $$head
      .append('span')
      .attr('class', 'preview-rule-status');

    $$rules
      .append('div')
      .attr('class', 'preview-rule-note');

    $$rules
      .append('ul')
      .attr('class', 'rule-parts');

    // update
    $rules = $rules.merge($$rules).order();

    $rules
      .attr('class', (d: PreviewRule) => `preview-rule ${d.applies ? 'applies' : 'not-applies'}`)
      .classed('noted', (d: PreviewRule) => !!d.note)
      .classed('disabled', !info.conflated);
    $rules.select('.preview-rule-name')
      .text((d: PreviewRule) => l10n.t(`${prefix}.rule`, { order: d.order }));
    $rules.select('.preview-rule-status')
      .text((d: PreviewRule) => l10n.t(d.applies ? `${prefix}.applies` : `${prefix}.not_applies`));
    $rules.select('.preview-rule-note')
      .classed('hide', (d: PreviewRule) => !d.note)
      .text((d: PreviewRule) => d.note ?? '');
    $rules.select('.rule-parts')
      .each((d: PreviewRule, i: number, nodes: ArrayLike<HTMLElement>) => {
        select(nodes[i]).selectAll('li')
          .data(d.parts)
          .join('li')
          .call(rapidRenderRulePart);
      });
  }


  /**
   * Returns what each rule makes of a feature, before it's compared with anything.
   * @param sample - The feature
   * @return One for each rule, in order
   */
  protected _previewRules(sample: GeoJSONData): PreviewRule[] {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.preview';  // prefix for text strings
    const geometry = this._geometryOf(sample);

    return this.RulesTable.rows.map((row, order) => {
      const rule: PreviewRule = { uuid: row.uuid, order: order, applies: false, note: null, parts: [] };
      const expected = row.source.trim();
      if (row.invalid?.has('source') || row.invalid?.has('formula')) {
        return { ...rule, note: l10n.t(`${prefix}.invalid`) };
      }
      if (expected !== geometry) {
        return { ...rule, note: l10n.t(`${prefix}.geometry`, { expected: expected, actual: geometry ?? '?' }) };
      }
      const tested = conflation?.sourceTester(row.formula)?.({ fields: sample.properties, tags: this._tagsOf(sample) });
      return tested ? { ...rule, applies: tested.applies, parts: tested.parts } : rule;
    });
  }


  /**
   * Returns what's on the map that a feature matches, the best first: for a line, what's beside most
   * of it.
   * @param result - The feature's result
   * @return The features on the map
   */
  protected _previewMatches(result: ConflationResult): PreviewMatch[] {
    const context = this.context;
    const editor = context.systems.editor;   // (not on every screen in the tests)
    const l10n = context.systems.l10n!;

    const graph = editor?.stable.graph;
    if (!graph || (result.status !== 'matched' && !result.partial)) return [];

    let entityIDs = result.candidates.map(candidate => candidate.entityID);
    if (result.samples) {
      const counts = new Map<EntityID, number>();
      for (const sample of result.samples) {
        if (sample.status !== 'matched') continue;
        for (const entityID of sample.entityIDs) counts.set(entityID, (counts.get(entityID) ?? 0) + 1);
      }
      entityIDs = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);
    }
    return entityIDs.slice(0, MAX_MATCHES).flatMap(entityID => {
      const entity = graph.hasEntity(entityID);
      return entity ? [{ entityID: entityID, label: l10n.displayLabel(entity, graph) }] : [];
    });
  }


  /**
   * Marks how the step's parts connect while the pointer is over one of them: over a rule (in the table
   * or in the preview), the tags it reads; over a tag, the rules that read it.
   * @param node - An element in the step's panel
   * @param from - What the pointer is over: a rule (by its uuid) or a tag, or `null` for nothing
   */
  protected _highlight(node: HTMLElement, from: { uuid?: string, key?: string } | null): void {
    const $panel = select(node.closest('.dataset-match'));

    const rows = !from ? [] : this.RulesTable.rows.filter(row => {
      return from.uuid ? row.uuid === from.uuid : this._tagsRead([row]).includes(from.key!);
    });
    const uuids = new Set<string>(rows.map(row => row.uuid));
    const keys = new Set<string>(from?.key ? [from.key] : this._tagsRead(rows));

    $panel.selectAll('.match-table .rule-row')
      .classed('related', (d: MatchRow) => uuids.has(d.uuid));
    $panel.selectAll('.preview-rule')
      .classed('related', (d: PreviewRule) => uuids.has(d.uuid));
    $panel.selectAll('.rule-name').filter((d: RapidName) => d.name === 'tags').selectAll('.rule-name-body .tree-row')
      .classed('related', (d: RapidTagRow) => keys.has(d.key));
  }


  /**
   * Returns the environment that rules' conditions are parsed in: the conflation system's, which
   * knows the schema's lists and `sameKind()` (see `ConflationSystem.environment`).
   * @return The environment, or one with the schema's lists, the lookup tables and a `sameKind()` that's always true if there's no conflation system (in tests)
   */
  protected _environment(): ExpressionEnvironment {
    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const rapid = context.systems.rapid;             // (not in every test)
    const schema = context.systems.schema;           // optional

    return conflation?.environment ?? Expression.environment({
      lists: schema?.lists ?? NO_LISTS,
      tables: () => rapid?.tableRows ?? NO_TABLES,
      sameKind: () => true
    });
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
    const samples = this._samples().features;
    const features = samples.filter(datum => this._geometryOf(datum) === source);

    this._ruleUUID = uuid;
    this.RuleEditor.show({
      subtitle: l10n.t('rapid_dataset_settings.match.rule.heading', { order: rows.indexOf(row) }),
      value: row.formula,
      isLocked: false,
      lockedNote: null,
      features: features,
      allFeatures: this._loaded().filter(datum => this._geometryOf(datum) === source),
      sampleIndex: features.indexOf(samples[this._sampleIndex]),   // (the one shown here, if the rule is for its geometry)
      tagsOf: (feature: GeoJSONData) => this._tagsOf(feature),
      parse: (text: string) => new Expression(text, { environment: environment, maps: RULE_MAPS }),
      test: conflation ? (formula, sample, candidateTags) => conflation.testRule(formula, { ...sample, geometry: source }, { tags: candidateTags, geometry: candidate }) : null,
      tester: conflation ? (formula, candidateTags) => conflation.ruleTester(formula, source, { tags: candidateTags, geometry: candidate }) : null,
      sourceTester: conflation ? (formula) => conflation.sourceTester(formula) : null
    });
  }


  /**
   * Returns the tags that a feature of the dataset gets from its data mapping, to test a rule on.
   * @param datum - The feature
   * @return The feature's tags
   */
  protected _tagsOf(datum: GeoJSONData): Record<string, string> {
    const ds = this.dataset;
    if (!ds) return {};

    const known = this._tried?.tags.get(datum);
    if (known) return known;

    const dictionary = (this.dictionary === undefined) ? ds.dictionary : this.dictionary;
    const tags: Record<string, string> = {};
    for (const [k, v] of Object.entries(dictionary ? dictionary.applyTransforms(datum.properties) : datum.properties)) {
      if (v !== undefined && v !== null && v !== '') tags[k] = String(v);
    }
    this._tried?.tags.set(datum, tags);
    return tags;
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
