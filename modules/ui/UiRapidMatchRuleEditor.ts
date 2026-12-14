import { rapidRenderSampleNav } from './UiRapidSourceFields.ts';
import { tagsToText, textToTags } from './UiRapidLookupTableEditor.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Expression } from '../lib/Expression.ts';
import type { FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { RuleTestResult } from '../core/ConflationSystem.ts';


/** A pair of features to test a rule on: a source feature of the dataset, and a candidate near it */
export interface MatchSample {
  /** The source feature's source fields (`source`) */
  fields: Record<string, unknown>;
  /** The source feature's tags, after the data mapping (`tags`) */
  tags: Record<string, string>;
  /** The tags of an OSM feature near it that a rule says is the same thing, or `null` if there's none */
  candidate: Record<string, string> | null;
}

/** What the editor shows: the rule, and what to test it on */
export interface MatchRuleEditorOptions extends FormulaEditorOptions {
  /** How many source features there are to test the rule on */
  sampleCount: number;
  /** Which of them the test starts from */
  sampleIndex: number;
  /** Returns one of them, and a candidate near it */
  sampleAt: (index: number) => MatchSample;
  /** Parses a condition, as the rules are */
  parse: (text: string) => Expression;
  /** Tests a formula on a source (its fields and tags) and a candidate's tags (see `ConflationSystem.testRule`), or `null` if it can't be tested here */
  test: ((formula: string, source: { fields: Record<string, unknown>, tags: Record<string, string> }, candidate: Record<string, string>) => RuleTestResult) | null;
}


/**
 * `UiRapidMatchRuleEditor` is the formula editor (see `UiRapidFormulaEditor`) of a rule of the
 * Match step: whether, by their tags, a feature of the dataset (the source) and a feature on the
 * map (the candidate) can be the same thing (see `ConflationRule.formula`). On the left are the
 * tags it's tested on (a feature of the dataset's, after its data mapping, and an OSM feature near
 * it that a rule says is the same thing; both can be changed); on the right, the condition, and
 * whether it holds for them, part by part. See `UiRapidDatasetMatch`.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the condition
 */
export class UiRapidMatchRuleEditor extends UiRapidFormulaEditor<MatchRuleEditorOptions> {

  /** Which source feature the test is on */
  protected _sampleIndex: number;
  /** The tags that the rule is tested on, as they're typed (`null` until they're changed: the sample's) */
  protected _sourceText: string | null;
  protected _candidateText: string | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-match-rule';
    this._sampleIndex = 0;
    this._sourceText = null;
    this._candidateText = null;
  }


  /**
   * Starts the test over, from the feature the options say.
   */
  protected _willShow(): void {
    const options = this._options!;
    this._sampleIndex = Math.max(0, Math.min(options.sampleIndex, options.sampleCount - 1));
    this._sourceText = null;
    this._candidateText = null;
  }


  /**
   * Renders the tags that the rule is tested on: a feature of the dataset's, and a candidate near
   * it, with buttons to step through the features. Both can be changed.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderInputs($parent: D3Selection): void {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.rule';  // prefix for text strings
    const sample = options.sampleCount ? options.sampleAt(this._sampleIndex) : null;

    if ($parent.select('.rule-side-head').empty()) {
      const $$sideHead: D3EnterSelection = $parent
        .append('div')
        .attr('class', 'rule-side-head');

      $$sideHead
        .append('h4')
        .attr('class', 'rule-side-heading');

      $$sideHead
        .append('div')
        .attr('class', 'rule-side-tools');

      for (const which of ['source', 'candidate']) {
        const $$head: D3EnterSelection = $parent
          .append('div')
          .attr('class', 'rule-test-head');

        $$head
          .append('label')
          .attr('class', `rule-label match-${which}-label`);

        if (which === 'source') {
          $$head
            .append('a')
            .attr('href', '#')
            .attr('class', 'rule-test-reset')
            .on('click', (e: PointerEvent) => {
              e.preventDefault();
              this._sourceText = null;
              this._candidateText = null;
              this.render();
            });
        }

        $parent
          .append('textarea')
          .attr('class', `field-input match-tags match-${which}-tags`)
          .attr('rows', '4')
          .attr('spellcheck', 'false')
          .call(utilNoAuto)
          .on('input', (e: Event) => {
            const text = (e.currentTarget as HTMLTextAreaElement).value;
            if (which === 'source') {
              this._sourceText = text;
            } else {
              this._candidateText = text;
            }
            this._renderResult();
          });

        $parent
          .append('div')
          .attr('class', `rule-note match-${which}-note`);
      }
    }

    $parent.select('.rule-side-heading')
      .text(l10n.t(`${prefix}.test_heading`));
    $parent.select('.match-source-label')
      .text(l10n.t(`${prefix}.source_tags`));
    $parent.select('.match-candidate-label')
      .text(l10n.t(`${prefix}.candidate_tags`));
    $parent.select('.rule-test-reset')
      .classed('hide', !sample)
      .attr('title', l10n.t(`${prefix}.reset_title`, { n: this._sampleIndex + 1 }))
      .text(l10n.t(`${prefix}.reset`, { n: this._sampleIndex + 1 }));
    $parent.selectAll('.match-tags')
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.tables.tags_placeholder'));
    $parent.select('.match-source-tags')
      .property('value', this._sourceText ?? tagsToText(sample?.tags ?? {}));
    $parent.select('.match-candidate-tags')
      .property('value', this._candidateText ?? tagsToText(sample?.candidate ?? {}));
    $parent.select('.match-source-note')
      .classed('hide', !!sample)
      .text(l10n.t('rapid_dataset_settings.transform.sources.no_data'));
    $parent.select('.match-candidate-note')
      .classed('hide', !sample || !!sample.candidate || this._candidateText !== null)
      .text(l10n.t(`${prefix}.no_candidate`));

    // Another source feature: its tags, but a candidate's tags that the user typed stay as they are
    rapidRenderSampleNav(context, $parent.select('.rule-side-tools'), { total: options.sampleCount, loaded: options.sampleCount, sampleIndex: this._sampleIndex }, (index: number) => {
      this._sampleIndex = index;
      this._sourceText = null;
      this.render();
    });
  }


  /**
   * Returns the tags typed in a box on the left.
   * @param  which - Which box: the source's tags, or the candidate's
   * @return The tags, or `null` if they can't be read
   */
  protected _tagsIn(which: 'source' | 'candidate'): Record<string, string> | null {
    const textarea = this.Modal?.$content?.select(`.match-${which}-tags`).node() as HTMLTextAreaElement | null | undefined;
    return textToTags(textarea?.value ?? '');
  }


  /**
   * Marks the boxes of tags that can't be read.
   * @param _expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _updateInputs(_expr: Expression | null): void {
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    $content?.select('.match-source-tags')
      .classed('invalid', !this._tagsIn('source'));
    $content?.select('.match-candidate-tags')
      .classed('invalid', !this._tagsIn('candidate'));
  }


  /**
   * Parses a condition, as the rules are.
   * @param  value - The condition
   * @return The expression
   */
  protected _parse(value: string): Expression {
    return this._options!.parse(value);
  }


  /**
   * Tests the condition on the tags on the left: whether it holds for them, and whether each of
   * its parts does.
   * @param  expr - The condition, parsed (without an error)
   * @return Whether it holds, or `null` with nothing to test (the tags can't be read, or there's no candidate)
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.rule';  // prefix for text strings
    const source = this._tagsIn('source');
    const candidate = this._tagsIn('candidate');
    if (!options.test || !source || !candidate || !Object.keys(candidate).length) return null;

    const sample = options.sampleCount ? options.sampleAt(this._sampleIndex) : null;
    const result = options.test(expr.text, { fields: sample?.fields ?? {}, tags: source }, candidate);
    if (result.error) {
      return { text: result.error, status: 'error' };
    }
    return {
      text: result.holds ? l10n.t(`${prefix}.holds`) : l10n.t(`${prefix}.fails`),
      status: result.holds ? 'holds' : 'fails',
      parts: (result.parts.length > 1) ? result.parts : []
    };
  }


  /**
   * @return The placeholder of an empty condition, localized
   */
  protected _placeholder(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t('rapid_dataset_settings.match.rule.placeholder');
  }


  /**
   * @return The strings of the help under the editor, what a condition can be
   */
  protected _helpIDs(): string[] {
    return [
      'rapid_dataset_settings.match.help.rule',
      'rapid_dataset_settings.match.help.same',
      'rapid_dataset_settings.match.help.samekind'
    ];
  }
}
