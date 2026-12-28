import { tagsTokens, tagsToText, textToTags } from './UiRapidLookupTableEditor.ts';
import { uiHighlight, uiHighlightScroll } from './highlight.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Expression, ExpressionTest } from '../lib/Expression.ts';
import type { FieldNode, SourceFieldsOptions } from './UiRapidSourceFields.ts';
import type { FormulaCounter, FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { FormulaStep } from './UiRapidFormulaHelp.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidName } from './rapid_names.ts';
import type { RuleSourceTest } from '../core/ConflationSystem.ts';


/** What the editor shows: the rule, and what to test it on */
export interface MatchRuleEditorOptions extends FormulaEditorOptions {
  /** The source features to test the rule on, one at a time: the dataset's first loaded features of the rule's geometry */
  features: GeoJSONData[];
  /** Every loaded feature of the rule's geometry: the count at the bottom of Test Result tries the rule on them all */
  allFeatures: GeoJSONData[];
  /** Which of them the test starts from */
  sampleIndex: number;
  /** Returns a source feature's tags, after the data mapping */
  tagsOf: (feature: GeoJSONData) => Record<string, string>;
  /** Parses a condition, as the rules are */
  parse: (text: string) => Expression;
  /** Tests a formula on a source (its fields and tags) and a candidate's tags (see `ConflationSystem.testRule`), or `null` if it can't be tested here */
  test: ((formula: string, source: { fields: Record<string, unknown>, tags: Record<string, string> }, candidate: Record<string, string>) => ExpressionTest) | null;
  /**
   * Returns what tests a formula on a source with a candidate's tags, for many sources (see
   * `ConflationSystem.ruleTester`), or `null` if it can't be tested here
   */
  tester: ((formula: string, candidate: Record<string, string>) => ((source: { fields: Record<string, unknown>, tags: Record<string, string> }) => boolean) | null) | null;
  /** Returns what tests a formula on a source alone (see `ConflationSystem.sourceTester`), or `null` if it can't be tested here */
  sourceTester: ((formula: string) => ((source: { fields: Record<string, unknown>, tags: Record<string, string> }) => RuleSourceTest) | null) | null;
}


/**
 * `UiRapidMatchRuleEditor` is the formula editor (see `UiRapidFormulaEditor`) of a rule of the
 * Match step: whether, by their tags, a feature of the dataset (the source) and a feature on the
 * map (the candidate) can be the same thing (see `ConflationRule.formula`). On the left, in Source
 * Data, is what it's tested on: `source`, the fields of a feature of the dataset; `tags`, its tags
 * after its data mapping; and `candidate`, the candidate's tags, as the user types them (both sets
 * of tags can be changed). On the right, the condition, and whether it holds for them, part by
 * part. See `UiRapidDatasetMatch`.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the condition
 */
export class UiRapidMatchRuleEditor extends UiRapidFormulaEditor<MatchRuleEditorOptions> {
  /** The tree of the source features' fields, `source` */
  public SourceFields: UiRapidSourceFields;

  /** Which source feature the test is on */
  protected _sampleIndex: number;
  /** The source's tags that the rule is tested on, as they're typed (`null` until they're changed: the sample's) */
  protected _sourceText: string | null;
  /** The candidate's tags, as they're typed: they stay as the editor opens for another rule */
  protected _candidateText: string;
  /** The source features with their tags (see `MatchRuleEditorOptions.tagsOf`), made when they're first counted */
  protected _sources: Array<{ fields: Record<string, unknown>, tags: Record<string, string> }> | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-match-rule';
    this._openNames.add('tags');
    this._openNames.add('candidate');
    this._sampleIndex = 0;
    this._sourceText = null;
    this._candidateText = '';
    this._sources = null;
    this.SourceFields = new UiRapidSourceFields(context);

    this.SourceFields.on('change', () => this.render());
    this.SourceFields.on('insert', (d: FieldNode) => this._insert(d.path));
    this.SourceFields.on('sample', (index: number) => {
      // Another source feature: its tags (the candidate's tags that were typed stay as they are)
      this._sampleIndex = index;
      this._sourceText = null;
      this.render();
    });
  }


  /**
   * Starts the test over, from the feature the options say (the candidate's tags that were typed stay).
   */
  protected _willShow(): void {
    const options = this._options!;
    this._sampleIndex = Math.max(0, Math.min(options.sampleIndex, options.features.length - 1));
    this._sourceText = null;
    this._sources = null;   // (the data mapping may have changed since)
  }


  /**
   * Renders which source feature the rule is tested on, with buttons to step through the features.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderNav($parent: D3Selection): void {
    this.SourceFields.renderNav($parent, this._sourceOptions());
  }


  /**
   * @return What the rule is tested on: `source`, the source feature's fields (a click puts one in
   *   the rule); `tags`, its tags; and `candidate`, the candidate's tags, as they're typed
   */
  protected _variables(): RapidName[] {
    const context = this.context;
    const l10n = context.systems.l10n!;

    return [{
      name: 'source',
      render: ($parent: D3Selection) => {
        const $fields: D3Selection = $parent.selectAll('.rule-fields')
          .data([0])
          .join('div')
          .attr('class', 'rule-fields');
        this.SourceFields.renderTree($fields, this._sourceOptions());
      }
    }, {
      name: 'tags',
      render: ($parent: D3Selection) => this._renderTagsBox($parent, 'source')
    }, {
      name: 'candidate',
      hint: l10n.t('rapid_dataset_settings.match.rule.candidate_help'),
      render: ($parent: D3Selection) => this._renderTagsBox($parent, 'candidate')
    }];
  }


  /**
   * Returns what the tree of the source fields shows: the features' fields, with the values of the
   * feature the rule is tested on.
   * @return The options for `UiRapidSourceFields`
   */
  protected _sourceOptions(): SourceFieldsOptions {
    const options = this._options!;
    return {
      features: options.features,
      loaded: options.features.length,
      loadState: null,
      sampleIndex: this._sampleIndex,
      readBy: null,
      readAll: [],
      showCounts: false,
      canInsert: true,
      isLocked: options.isLocked
    };
  }


  /**
   * Renders a box of tags that the rule is tested on: the source feature's, or the candidate's, as
   * they're typed. Both can be changed.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param which - Which box: the source's tags, or the candidate's
   */
  protected _renderTagsBox($parent: D3Selection, which: 'source' | 'candidate'): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const hasSample = !!this._sample();

    if ($parent.select('.match-tags-wrap').empty()) {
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
        .on('change', (e: Event) => {
          // As the box is left, its tags are written as JSON (some may have been typed `key=value`)
          const textarea = e.currentTarget as HTMLTextAreaElement;
          const tags = textToTags(textarea.value);
          if (!tags) return;
          const text = tagsToText(tags);
          if (text === textarea.value) return;
          textarea.value = text;
          if (which === 'source') {
            this._sourceText = text;
          } else {
            this._candidateText = text;
          }
          this._renderTagsHighlight(which);
        })
        .on('scroll', (e: Event) => {
          const pre = this.Modal?.$content?.select(`.match-${which}-highlight`).node() as HTMLElement | null | undefined;
          uiHighlightScroll(e.currentTarget as HTMLTextAreaElement, pre);
        });

      if (which === 'source') {
        $parent
          .append('div')
          .attr('class', 'rule-note match-source-note');
      }
    }

    $parent.select('.match-tags')
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.tables.tags_placeholder'))
      .property('value', this._tagsText(which));
    this._renderTagsHighlight(which);

    $parent.select('.match-source-note')
      .classed('hide', hasSample)
      .text(l10n.t('rapid_dataset_settings.transform.sources.no_data'));
  }


  /**
   * @return The source feature that the rule is tested on, if there is one
   */
  protected _sample(): GeoJSONData | undefined {
    return this._options?.features[this._sampleIndex];
  }


  /**
   * Returns the tags in a box on the left, as they're typed.
   * @param  which - Which box: the source's tags (the feature's, until they're changed), or the candidate's
   * @return The text of the box
   */
  protected _tagsText(which: 'source' | 'candidate'): string {
    if (which === 'candidate') return this._candidateText;

    const options = this._options;
    const sample = this._sample();
    return this._sourceText ?? ((options && sample) ? tagsToText(options.tagsOf(sample)) : '');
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
    return textToTags(this._tagsText(which));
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
   * its parts does. Before there's a candidate, it says whether the rule can apply to the source at all.
   * @param  expr - The condition, parsed (without an error)
   * @return Whether it holds, or `null` with nothing to test (the tags can't be read)
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.rule';  // prefix for text strings
    const source = this._tagsIn('source');
    const candidate = this._tagsIn('candidate');
    if (!options.test || !source || !candidate) return null;

    const sample = this._sample();
    if (!Object.keys(candidate).length) {
      if (!sample && !Object.keys(source).length) return { text: l10n.t(`${prefix}.nothing`), status: 'nothing' };
      const tested = options.sourceTester?.(expr.text)?.({ fields: sample?.properties ?? {}, tags: source });
      if (!tested) return null;
      return {
        text: l10n.t(tested.applies ? `${prefix}.applies` : `${prefix}.not_applies`),
        status: tested.applies ? 'nothing' : 'fails',
        parts: tested.parts
      };
    }

    const result = options.test(expr.text, { fields: sample?.properties ?? {}, tags: source }, candidate);
    if (result.error) {
      return { text: l10n.t(`${prefix}.error`, { error: result.error }), status: 'error', parts: result.parts };
    } else if (result.value === true) {
      return { text: l10n.t(`${prefix}.holds`), status: 'holds', parts: result.parts };
    } else if (result.value === false || result.value === null) {
      return { text: l10n.t(`${prefix}.fails`), status: 'fails', parts: result.parts };
    } else {
      return { text: l10n.t(`${prefix}.not_boolean`), status: 'error', parts: result.parts };
    }
  }


  /**
   * Returns what tests the condition on every loaded source feature of the rule's geometry, with its
   * own fields and tags, and the candidate's tags on the left: how many of them the rule would take
   * to be that candidate. Before there's a candidate, it's how many the rule can apply to.
   * @param  expr - The condition, parsed (without an error)
   * @return The counter, or `null` with nothing to count (no features)
   */
  protected _counter(expr: Expression): FormulaCounter | null {
    const options = this._options!;
    const features = options.allFeatures ?? options.features;
    const candidate = this._tagsIn('candidate');
    if (!features.length || !candidate) return null;

    const hasCandidate = Object.keys(candidate).length > 0;
    const testSource = hasCandidate ? null : options.sourceTester?.(expr.text);
    const test = hasCandidate ? options.tester?.(expr.text, candidate)
      : testSource && ((source: { fields: Record<string, unknown>, tags: Record<string, string> }) => testSource(source).applies);
    if (!test) return null;

    // (Each feature's tags are worked out once, the first time they're asked for.)
    const sources = this._sources ??= [];
    return {
      kind: hasCandidate ? 'match' : 'applies',
      total: features.length,
      test: (index: number) => {
        const feature = features[index];
        const source = sources[index] ??= { fields: feature.properties, tags: options.tagsOf(feature) };
        try {
          return test(source) ? 'hit' : 'miss';
        } catch {
          return 'failed';
        }
      }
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
