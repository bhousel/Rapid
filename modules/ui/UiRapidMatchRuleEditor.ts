import { rapidRenderSampleNav } from './UiRapidSourceFields.ts';
import { tagsTokens, tagsToText, textToTags } from './UiRapidLookupTableEditor.ts';
import { uiHighlight, uiHighlightScroll } from './highlight.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Expression } from '../lib/Expression.ts';
import type { FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { FormulaStep } from './UiRapidFormulaHelp.ts';
import type { RuleTestResult } from '../core/ConflationSystem.ts';


/** A source feature of the dataset to test a rule on */
export interface MatchSample {
  /** The source feature's source fields (`source`) */
  fields: Record<string, unknown>;
  /** The source feature's tags, after the data mapping (`tags`) */
  tags: Record<string, string>;
}

/** What the editor shows: the rule, and what to test it on */
export interface MatchRuleEditorOptions extends FormulaEditorOptions {
  /** How many source features there are to test the rule on */
  sampleCount: number;
  /** Which of them the test starts from */
  sampleIndex: number;
  /** Returns one of them */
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
 * tags it's tested on (a feature of the dataset's, after its data mapping, and the candidate's tags,
 * as the user types them; both can be changed); on the right, the condition, and whether it holds
 * for them, part by part. See `UiRapidDatasetMatch`.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the condition
 */
export class UiRapidMatchRuleEditor extends UiRapidFormulaEditor<MatchRuleEditorOptions> {

  /** Which source feature the test is on */
  protected _sampleIndex: number;
  /** The source's tags that the rule is tested on, as they're typed (`null` until they're changed: the sample's) */
  protected _sourceText: string | null;
  /** The candidate's tags, as they're typed: they stay as the editor opens for another rule */
  protected _candidateText: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-match-rule';
    this._sampleIndex = 0;
    this._sourceText = null;
    this._candidateText = '';
  }


  /**
   * Starts the test over, from the feature the options say (the candidate's tags that were typed stay).
   */
  protected _willShow(): void {
    const options = this._options!;
    this._sampleIndex = Math.max(0, Math.min(options.sampleIndex, options.sampleCount - 1));
    this._sourceText = null;
  }


  /**
   * Renders the tags that the rule is tested on: a feature of the dataset's, with buttons to step
   * through the features, and the candidate's, as they're typed. Both can be changed.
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

      for (const which of ['source', 'candidate'] as const) {
        const $$head: D3EnterSelection = $parent
          .append('div')
          .attr('class', 'rule-test-head');

        $$head
          .append('label')
          .attr('class', `rule-label match-${which}-label`);

        // The tags, in colors, as the formula is: the textarea's text is clear, over the same text in colors
        const $$wrap: D3EnterSelection = $parent
          .append('div')
          .attr('class', 'highlight-wrap match-tags-wrap');

        $$wrap
          .append('pre')
          .attr('class', `highlight match-${which}-highlight`)
          .attr('aria-hidden', 'true');

        $$wrap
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
            this._renderTagsHighlight(which);
            this._renderResult();
          })
          .on('scroll', (e: Event) => {
            const pre = this.Modal?.$content?.select(`.match-${which}-highlight`).node() as HTMLElement | null | undefined;
            uiHighlightScroll(e.currentTarget as HTMLTextAreaElement, pre);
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
    $parent.selectAll('.match-tags')
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.tables.tags_placeholder'));
    $parent.select('.match-source-tags')
      .property('value', this._sourceText ?? tagsToText(sample?.tags ?? {}));
    $parent.select('.match-candidate-tags')
      .property('value', this._candidateText);
    this._renderTagsHighlight('source');
    this._renderTagsHighlight('candidate');
    $parent.select('.match-source-note')
      .classed('hide', !!sample)
      .text(l10n.t('rapid_dataset_settings.transform.sources.no_data'));
    $parent.select('.match-candidate-note')
      .text(l10n.t(`${prefix}.candidate_help`));

    // Another source feature: its tags (the candidate's tags that were typed stay as they are)
    rapidRenderSampleNav(context, $parent.select('.rule-side-tools'), { total: options.sampleCount, loaded: options.sampleCount, sampleIndex: this._sampleIndex }, (index: number) => {
      this._sampleIndex = index;
      this._sourceText = null;
      this.render();
    });
  }


  /**
   * Renders the tags in a box on the left in colors, under the textarea where they're typed (see `tagsTokens`).
   * @param which - Which box: the source's tags, or the candidate's
   */
  protected _renderTagsHighlight(which: 'source' | 'candidate'): void {
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    const $pre: D3Selection | undefined = $content?.select(`.match-${which}-highlight`);
    const textarea = $content?.select(`.match-${which}-tags`).node() as HTMLTextAreaElement | null | undefined;
    if (!$pre || $pre.empty() || !textarea) return;

    uiHighlight($pre, tagsTokens(textarea.value), true);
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
   * @return The step whose formula it is: Match
   */
  protected _step(): FormulaStep {
    return 'match';
  }
}
