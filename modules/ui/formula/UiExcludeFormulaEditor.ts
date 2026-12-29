import { AbstractUiFormulaEditor } from './AbstractUiFormulaEditor.ts';
import { Expression } from '../../lib/Expression.ts';
import { UiRapidSourceFields } from '../UiRapidSourceFields.ts';

import type { Context } from '../../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { ExpressionEnvironment } from '../../lib/Expression.ts';
import type { FieldNode, SourceFieldsOptions } from '../UiRapidSourceFields.ts';
import type { FormulaCounter, FormulaEditorOptions, FormulaTestResult } from './AbstractUiFormulaEditor.ts';
import type { FormulaName } from './formula_names.ts';
import type { FormulaStep } from './UiFormulaHelp.ts';
import type { GeoJSONData } from '../../data/GeoJSONData.ts';


/** What the editor shows: the rule, and what to try it on */
export interface ExcludeFormulaEditorOptions extends FormulaEditorOptions, Pick<SourceFieldsOptions, 'loaded' | 'loadState' | 'sampleIndex'> {
  /** The environment that the rules are parsed in (see `FormulaSystem.environment`) */
  environment: ExpressionEnvironment;
  /** The features that the rule is tried on, one at a time (the first of those loaded) */
  features: GeoJSONData[];
  /** Every loaded feature: the count at the bottom of Test Result tries the rule on them all */
  allFeatures: GeoJSONData[];
}


/**
 * `UiExcludeFormulaEditor` is the formula editor (see `AbstractUiFormulaEditor`) of an exclude rule
 * of the Clean step. On the left, in Environment, is `source`: the source fields, with the values of
 * one feature (a click puts a field in the formula); on the right, the formula, whether it excludes
 * that feature, and whether each part of it holds. See `UiRapidDatasetClean`.
 *
 * Events available:
 * - `save`:    Fires when the user presses OK, with the rule's f(x)
 * - `sample`:  Fires with the index of the feature to show, from the buttons of the source fields
 * - `load`:    Fires when the user asks to load some data, while there's none
 */
export class UiExcludeFormulaEditor extends AbstractUiFormulaEditor<ExcludeFormulaEditorOptions> {
  /** The tree of the loaded features' fields (a tree of its own, with its own fields opened) */
  public SourceFields: UiRapidSourceFields;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-exclude-rule';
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
    this.SourceFields.renderNav($parent, this._options!);
  }


  /**
   * @return `source`: the source fields, as the screen under it shows them, with the values of the
   *   feature the formula is tested on, and those that the rule reads marked
   */
  protected _variables(): FormulaName[] {
    const expr = this._expression();
    const isMarked = (d: FieldNode): boolean => UiRapidSourceFields.isRead(d, expr);
    return [this.SourceFields.formulaName({ ...this._options!, isMarked: isMarked })];
  }


  /**
   * Marks the source fields that the rule reads, as it's written.
   * @param expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _updateInputs(expr: Expression | null): void {
    this.Modal?.$content?.selectAll('.rule-fields .tree-row')
      .classed('related', (d: FieldNode) => UiRapidSourceFields.isRead(d, expr));
  }


  /**
   * Parses an f(x), as the Clean step does (in its environment, see `cleanConditions`).
   * @param  value - The f(x)
   * @return The expression
   */
  protected _parse(value: string): Expression {
    return new Expression(value, this._options!.environment);
  }


  /**
   * Tries the f(x) on the feature shown: it excludes the feature when it's true (one that fails for a
   * feature, or gives something other than `true`, keeps it, as `cleanLeavesOut` does). Its parts
   * (its top-level `&&`s) are tried one by one too, so the editor can say which of them holds.
   * @param  expr - The f(x), parsed (without an error)
   * @return Whether it excludes the feature shown, or `null` with no feature to try it on
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const sample = options.features[options.sampleIndex];
    if (!sample) return null;

    const prefix = 'rapid_dataset_settings.clean.exclude.rule';  // prefix for text strings
    const result = expr.test({ source: sample.properties });
    if (result.error) {
      return { text: l10n.t(`${prefix}.fails`, { error: result.error }), status: 'error', parts: result.parts };
    } else if (result.value === true) {
      return { text: l10n.t(`${prefix}.excluded`), status: 'holds', parts: result.parts };
    } else if (result.value === false || result.value === null) {
      return { text: l10n.t(`${prefix}.kept`), status: 'fails', parts: result.parts };
    } else {
      return { text: l10n.t(`${prefix}.not_boolean`), status: 'error', parts: result.parts };
    }
  }


  /**
   * Returns what tries the f(x) on every loaded feature: whether it excludes it. (All of them, not
   * only the first that Environment steps through: a file in some order can have none of what's
   * looked for in its first 1,000.)
   * @param  expr - The f(x), parsed (without an error)
   * @return The counter, or `null` with no features
   */
  protected _counter(expr: Expression): FormulaCounter | null {
    const options = this._options!;
    const features = options.allFeatures ?? options.features;
    if (!features.length) return null;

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
    return l10n.t('rapid_dataset_settings.clean.exclude.placeholder');
  }


  /**
   * @return The step whose formula it is: Clean
   */
  protected _step(): FormulaStep {
    return 'clean';
  }
}
