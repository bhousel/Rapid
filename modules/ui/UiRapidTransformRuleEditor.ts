import { cleanLeavesOut } from '../geo/clean.ts';
import { Expression } from '../lib/Expression.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FieldNode, SourceFieldsOptions } from './UiRapidSourceFields.ts';
import type { FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataDictionary, RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';

/** What the editor shows: the rule, and what to try it on */
export interface RuleEditorOptions extends FormulaEditorOptions {
  /**
   * Parses the f(x), and applies the rule, as the dataset's mapping does. `null` for a condition of
   * the Clean step that leaves features out, which is parsed and tried as that step does (see `cleanLeavesOut`).
   */
  dict: RapidDataDictionary | null;
  /** The features that the rule is tried on */
  features: GeoJSONData[];
  /** How many features are loaded (more than `features`, if only the first of them are tried) */
  loaded: number;
  /** While there are no features: whether data is loading, or failed to load (see `SourceFieldsOptions`) */
  loadState: SourceFieldsOptions['loadState'];
  /** Which of them the test is on */
  sampleIndex: number;
}


/**
 * `UiRapidTransformRuleEditor` is the formula editor (see `UiRapidFormulaEditor`) of a rule of the
 * Transform step. On the left are the source fields, as the screen under it shows them, with the
 * values of one feature (a click puts a field in the formula); on the right, the formula, and the
 * tags it gives that feature. See `UiRapidDatasetTransform`.
 *
 * It also edits a condition of the Clean step that leaves features out (see `UiRapidDatasetClean`):
 * then the test says whether the feature is left out.
 *
 * Events available:
 * - `save`:    Fires when the user presses OK, with the rule's f(x)
 * - `sample`:  Fires with the index of the feature to show, from the buttons of the source fields
 * - `load`:    Fires when the user asks to load some data, while there's none
 */
export class UiRapidTransformRuleEditor extends UiRapidFormulaEditor<RuleEditorOptions> {
  /** The tree of the loaded features' fields (a tree of its own, with its own fields opened) */
  public SourceFields: UiRapidSourceFields;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-transform-rule';
    this.SourceFields = new UiRapidSourceFields(context);

    this.SourceFields.on('change', () => this.render());
    this.SourceFields.on('insert', (d: FieldNode) => this._insert(d.path));
    this.SourceFields.on('load', () => { this.emit('load'); });
    this.SourceFields.on('sample', (index: number) => {
      this.update({ sampleIndex: index });
      this.emit('sample', index);
    });
  }


  /**
   * Renders the source fields, as the screen under it shows them, with the values of the feature
   * the formula is tested on: a click puts one in the formula.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderInputs($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const isLocked = this._options!.isLocked;

    const $$head: D3EnterSelection = $parent.selectAll('.rule-side-head')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'rule-side-head');

    $$head
      .append('h4')
      .attr('class', 'rule-side-heading');

    $$head
      .append('div')
      .attr('class', 'rule-side-tools');

    $parent.selectAll('.rule-fields-hint')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'rule-fields-hint');

    $parent.selectAll('.rule-fields')
      .data([0])
      .enter()
      .append('div')
      .attr('class', 'rule-fields');

    $parent.select('.rule-side-heading')
      .text(l10n.t('rapid_dataset_settings.transform.sources.heading'));
    $parent.select('.rule-fields-hint')
      .classed('hide', isLocked)
      .text(l10n.t('rapid_dataset_settings.formula.fields'));

    const sourceOptions = this._sourceOptions();
    this.SourceFields.renderNav($parent.select('.rule-side-tools'), sourceOptions);
    this.SourceFields.renderTree($parent.select('.rule-fields'), sourceOptions);
  }


  /**
   * Returns what the source fields show: the features' fields, with the values of the feature
   * shown, and the fields that the rule reads marked. (No counts: the editor has less room.)
   * @return The options for `UiRapidSourceFields`
   */
  protected _sourceOptions(): SourceFieldsOptions {
    const options = this._options!;
    return {
      features: options.features,
      loaded: options.loaded,
      loadState: options.loadState,
      sampleIndex: options.sampleIndex,
      readBy: null,
      readAll: [],
      showCounts: false,
      actions: 'insert',
      isLocked: options.isLocked,
      isMarked: (d: FieldNode) => this._reads(d)
    };
  }


  /**
   * Marks the source fields that the rule reads, as it's written.
   * @param _expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _updateInputs(_expr: Expression | null): void {
    this.Modal?.$content?.selectAll('.rule-fields .tree-row')
      .classed('related', (d: FieldNode) => this._reads(d));
  }


  /**
   * Returns `true` if the rule, as it's written, reads a field (or, inside JSON, names its path).
   * @param  d - The field
   * @return `true` if it reads it
   */
  protected _reads(d: FieldNode): boolean {
    const options = this._options;
    const value = this._value.trim();
    if (!options || !value) return false;

    const expr = this._parse(value);
    if (expr.error || !expr.fields.includes(d.field)) return false;
    return !d.depth || value.includes(d.path);
  }


  /**
   * Parses an f(x): a transform rule's by the dataset's mapping, and a condition as the Clean step does.
   * @param  value - The f(x)
   * @return The expression
   */
  protected _parse(value: string): Expression {
    const dict = this._options?.dict;
    return dict ? dict.expression(value) : new Expression(value);
  }


  /**
   * Tries the f(x) on the feature shown, and on each of the features: a rule gives tags, and a
   * condition leaves a feature out when it's true (a condition that fails for a feature, or gives
   * something other than `true`, keeps it, as `cleanLeavesOut` does).
   * @param  expr - The f(x), parsed (without an error)
   * @return What it gives the feature shown, and how many of the features it gives a tag to (or
   *   leaves out), or `null` with no feature to try it on
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const dict = options.dict;
    const features = options.features;
    const sample = features[options.sampleIndex];
    if (!sample) return null;

    // A condition of the Clean step
    if (!dict) {
      const prefix = 'rapid_dataset_settings.clean.leave_out.rule';  // prefix for text strings
      const given = features.reduce((count, feature) => count + (cleanLeavesOut([expr], feature.properties) ? 1 : 0), 0);
      const note = l10n.t(`${prefix}.count`, { given: given.toLocaleString(l10n.localeCode), total: features.length.toLocaleString(l10n.localeCode) });

      let result: unknown;
      try {
        result = expr.evaluate({ source: sample.properties });
      } catch (err) {
        const error = (err instanceof Error) ? err.message.split('\n')[0] : String(err);
        return { text: l10n.t(`${prefix}.fails`, { error: error }), status: 'error', note: note };
      }
      if (result === true) {
        return { text: l10n.t(`${prefix}.leaves_out`), status: 'value', note: note };
      } else if (result === false || result === null) {
        return { text: l10n.t(`${prefix}.keeps`), status: 'nothing', note: note };
      } else {
        return { text: l10n.t(`${prefix}.not_boolean`), status: 'error', note: note };
      }
    }

    // A rule of the Transform step
    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const transform: RapidDataTransform = { order: 0, value: expr.text };
    let given = 0;
    for (const feature of features) {
      const result = dict.applyRow(transform, feature.properties);
      if (Object.keys(result.tags).length || result.removes?.length) given++;
    }
    const note = l10n.t(`${prefix}.rule.count`, { given: given.toLocaleString(l10n.localeCode), total: features.length.toLocaleString(l10n.localeCode) });

    const result: RapidTransformResult = dict.applyRow(transform, sample.properties);
    if (result.error) {
      return { text: result.error, status: 'error', note: note };
    } else if (result.missing) {
      return { text: l10n.t(`${prefix}.result.missing`, { field: result.missing }), status: 'nothing', note: note };
    }
    const lines = Object.entries(result.tags).map(([k, v]) => `${k}=${v}`);
    for (const k of result.removes ?? []) {
      lines.push(l10n.t(`${prefix}.result.removes`, { key: k }));
    }
    return { text: lines.join('\n') || l10n.t(`${prefix}.result.nothing`), status: lines.length ? 'value' : 'nothing', note: note };
  }


  /**
   * @return The placeholder of an empty formula, localized
   */
  protected _placeholder(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t(this._options?.dict ? 'rapid_dataset_settings.transform.fields.value.placeholder' : 'rapid_dataset_settings.clean.leave_out.placeholder');
  }


  /**
   * @return The strings of the help under the editor: a rule's, or a condition's
   */
  protected _helpIDs(): string[] {
    if (!this._options?.dict) {
      return ['rapid_dataset_settings.clean.leave_out.rule.help'];
    }
    return [
      'rapid_dataset_settings.transform.help.value',
      'rapid_dataset_settings.transform.help.condition',
      'rapid_dataset_settings.transform.help.lookup'
    ];
  }
}
