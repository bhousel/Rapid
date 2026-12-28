import { Expression } from '../lib/Expression.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { ExpressionEnvironment } from '../lib/Expression.ts';
import type { FieldNode, SourceFieldsOptions } from './UiRapidSourceFields.ts';
import type { FormulaCounter, FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { FormulaStep } from './UiRapidFormulaHelp.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataDictionary, RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';
import type { RapidName } from './rapid_names.ts';

/** What the editor shows: the rule, and what to try it on */
export interface RuleEditorOptions extends FormulaEditorOptions {
  /**
   * Parses the f(x), and applies the rule, as the dataset's mapping does. `null` for an exclude rule
   * of the Clean step, which is parsed and tried as that step does (see `cleanLeavesOut`).
   */
  dict: RapidDataDictionary | null;
  /** The environment that an exclude rule of the Clean step is parsed in (with no `dict`), if it isn't the default one */
  environment?: ExpressionEnvironment;
  /** The features that the rule is tried on, one at a time (the first of those loaded) */
  features: GeoJSONData[];
  /** Every loaded feature: the count at the bottom of Test Result tries the rule on them all */
  allFeatures: GeoJSONData[];
  /** How many features are loaded (more than `features`, if only the first of them are tried) */
  loaded: number;
  /** While there are no features: whether data is loading, or failed to load (see `SourceFieldsOptions`) */
  loadState: SourceFieldsOptions['loadState'];
  /** Which of them the test is on */
  sampleIndex: number;
}


/**
 * `UiRapidTransformRuleEditor` is the formula editor (see `UiRapidFormulaEditor`) of a rule of the
 * Transform step. On the left, in Environment, is `source`: the source fields, as the screen under
 * it shows them, with the values of one feature (a click puts a field in the formula); on the
 * right, the formula, and the tags it gives that feature. See `UiRapidDatasetTransform`.
 *
 * It also edits an exclude rule of the Clean step (see `UiRapidDatasetClean`): then the test says
 * whether the feature is excluded, and whether each part of the rule holds, as the Match step's
 * editor does.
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
    this._openNames.add('source');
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
   * Renders which feature's values the source fields show, with buttons to step through the features.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderNav($parent: D3Selection): void {
    this.SourceFields.renderNav($parent, this._sourceOptions());
  }


  /**
   * @return `source`: the source fields, as the screen under it shows them, with the values of the
   *   feature the formula is tested on (a click puts one in the formula)
   */
  protected _variables(): RapidName[] {
    return [{
      name: 'source',
      render: ($parent: D3Selection) => {
        const $fields: D3Selection = $parent.selectAll('.rule-fields')
          .data([0])
          .join('div')
          .attr('class', 'rule-fields');
        this.SourceFields.renderTree($fields, this._sourceOptions());
      }
    }];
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
      canInsert: true,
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
    if (expr.error || !expr.reads.source.includes(d.field)) return false;
    return !d.depth || value.includes(d.path);
  }


  /**
   * Parses an f(x): a transform rule's by the dataset's mapping, and an exclude rule as the Clean
   * step does (in its environment, see `cleanConditions`).
   * @param  value - The f(x)
   * @return The expression
   */
  protected _parse(value: string): Expression {
    const dict = this._options?.dict;
    return dict ? dict.expression(value) : new Expression(value, { environment: this._options?.environment });
  }


  /**
   * Tries the f(x) on the feature shown: a transform rule gives tags, and an exclude rule excludes
   * a feature when it's true (one that fails for a feature, or gives something other than `true`,
   * keeps it, as `cleanLeavesOut` does). An exclude rule's parts (its top-level `&&`s) are tried
   * one by one too, so the editor can say which of them holds.
   * @param  expr - The f(x), parsed (without an error)
   * @return What it gives the feature shown, or `null` with no feature to try it on
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const dict = options.dict;
    const features = options.features;
    const sample = features[options.sampleIndex];
    if (!sample) return null;

    // An exclude rule of the Clean step
    if (!dict) {
      const prefix = 'rapid_dataset_settings.clean.exclude.rule';  // prefix for text strings
      const values = { source: sample.properties };
      const parts = expr.conjuncts().map(part => {
        let holds = false;
        try {
          holds = this._parse(part.text).evaluate(values) === true;
        } catch {
          holds = false;   // (it fails for this feature)
        }
        return { text: part.text, holds: holds };
      });
      const shown = (parts.length > 1) ? parts : [];

      let result: unknown;
      try {
        result = expr.evaluate(values);
      } catch (err) {
        const error = (err instanceof Error) ? err.message.split('\n')[0] : String(err);
        return { text: l10n.t(`${prefix}.fails`, { error: error }), status: 'error', parts: shown };
      }
      if (result === true) {
        return { text: l10n.t(`${prefix}.excluded`), status: 'holds', parts: shown };
      } else if (result === false || result === null) {
        return { text: l10n.t(`${prefix}.kept`), status: 'fails', parts: shown };
      } else {
        return { text: l10n.t(`${prefix}.not_boolean`), status: 'error', parts: shown };
      }
    }

    // A rule of the Transform step
    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const transform: RapidDataTransform = { order: 0, value: expr.text };
    const result: RapidTransformResult = dict.applyRow(transform, sample.properties);
    if (result.error) {
      return { text: result.error, status: 'error' };
    } else if (result.missing) {
      return { text: l10n.t(`${prefix}.result.missing`, { field: result.missing }), status: 'nothing' };
    }
    const tags = Object.entries(result.tags).map(([k, v]) => ({ key: k, value: v }));
    const skipped = result.removes ?? [];
    if (!tags.length && !skipped.length) {
      return { text: l10n.t(`${prefix}.result.nothing`), status: 'nothing' };
    }
    const lines = [
      ...tags.map(tag => `${JSON.stringify(tag.key)}: ${JSON.stringify(tag.value)}`),
      ...skipped.map(k => l10n.t(`${prefix}.result.skipped`, { key: k }))
    ];
    return { text: lines.join('\n'), status: 'value', tags: tags, skipped: skipped };
  }


  /**
   * Returns what tries the f(x) on every loaded feature: whether a transform rule gives it tags, or
   * an exclude rule excludes it. (All of them, not only the first that Environment steps through:
   * a file in some order can have none of what's looked for in its first 1,000.)
   * @param  expr - The f(x), parsed (without an error)
   * @return The counter, or `null` with no features
   */
  protected _counter(expr: Expression): FormulaCounter | null {
    const options = this._options!;
    const dict = options.dict;
    const features = options.allFeatures ?? options.features;
    if (!features.length) return null;

    if (dict) {
      const transform: RapidDataTransform = { order: 0, value: expr.text };
      return {
        kind: 'tags',
        total: features.length,
        test: (index: number) => {
          const result = dict.applyRow(transform, features[index].properties);
          if (result.error) return 'failed';
          return Object.keys(result.tags).length ? 'hit' : 'miss';
        }
      };
    }

    return {
      kind: 'true',
      total: features.length,
      test: (index: number) => {
        try {
          return (expr.evaluate({ source: features[index].properties }) === true) ? 'hit' : 'miss';
        } catch {
          return 'failed';
        }
      }
    };
  }


  /**
   * @return The placeholder of an empty formula, localized
   */
  protected _placeholder(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t(this._options?.dict ? 'rapid_dataset_settings.transform.fields.value.placeholder' : 'rapid_dataset_settings.clean.exclude.placeholder');
  }


  /**
   * @return The step whose formula it is: Transform for a transform rule, Clean for an exclude rule
   */
  protected _step(): FormulaStep {
    return this._options?.dict ? 'transform' : 'clean';
  }
}
