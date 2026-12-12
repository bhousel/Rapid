import { EventEmitter } from 'tseep/lib/ee-safe';
import { rapidRenderHelp } from './UiRapidDatasetStep.ts';
import { rapidRenderSampleNav } from './UiRapidSourceFields.ts';
import { tagsToText, textToTags } from './UiRapidLookupTableEditor.ts';
import { UiModal } from './UiModal.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { Expression } from '../lib/Expression.ts';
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
export interface MatchRuleEditorOptions {
  /** The editor's heading, localized */
  heading: string;
  /** The rule's formula (see `ConflationRule.formula`) */
  value: string;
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
 * `UiRapidMatchRuleEditor` is where the condition of one rule of the Match step is written, on top of
 * the Dataset Settings screen: whether, by their tags, a feature of the dataset (the source) and a
 * feature on the map (the candidate) can be the same thing (see `ConflationRule.formula`). Left to right:
 * the tags it's tested on (a feature of the dataset's, after its data mapping, and an OSM feature
 * near it that a rule says is the same thing; both can be changed), then the condition, and whether
 * it holds for them, part by part. See `UiRapidDatasetMatch`.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the condition
 */
export class UiRapidMatchRuleEditor extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;

  /** What the editor shows, while it's open */
  protected _options: MatchRuleEditorOptions | null;
  /** The condition as it's written (it's kept until OK or Cancel) */
  protected _value: string;
  /** Which source feature the test is on */
  protected _sampleIndex: number;
  /** The tags that the rule is tested on, as they're typed (`null` until they're changed: the sample's) */
  protected _sourceText: string | null;
  protected _candidateText: string | null;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.Modal = null;
    this._options = null;
    this._value = '';
    this._sampleIndex = 0;
    this._sourceText = null;
    this._candidateText = null;

    this.close = this.close.bind(this);
  }


  /**
   * @return `true` if the editor is open
   */
  public get isShown(): boolean {
    return !!this.Modal?.isShown;
  }


  /**
   * Opens the editor for a rule, unless it's open already.
   * @param options - The rule, and what to test it on
   */
  public show(options: MatchRuleEditorOptions): void {
    const context = this.context;
    if (this.isShown) return;

    this._options = options;
    this._value = options.value;
    this._sampleIndex = Math.max(0, Math.min(options.sampleIndex, options.sampleCount - 1));
    this._sourceText = null;
    this._candidateText = null;

    this.Modal = new UiModal(context).show();
    this.Modal.$modal!
      .attr('class', 'modal rapid-modal scroll-middle modal-transform-rule modal-match-rule');

    this.Modal.once('close', () => {
      this.Modal = null;
      this._options = null;
    });

    this.render();
    (this.Modal.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null)?.focus();
  }


  /**
   * Closes the editor, leaving the rule as it was.
   */
  public close(): void {
    this.Modal?.close();
  }


  /**
   * Renders the editor, if it's open.
   * (It renders into its own modal, which `show` makes.)
   */
  public render(): void {
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!options || !$content) return;

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.rule';  // prefix for text strings
    const sample = options.sampleCount ? options.sampleAt(this._sampleIndex) : null;

    /* Heading */
    let $heading: D3Selection = $content.selectAll('.modal-heading')
      .data([0]);

    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    $heading = $heading.merge($$heading);

    $heading.select('.modal-heading-text')
      .text(options.heading);

    /* Body */
    let $body: D3Selection = $content.selectAll('.rule-body')
      .data([0]);

    const $$body: D3EnterSelection = $body
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-scroll rule-body');

    // Left to right: the tags it's tested on, then the condition and what it gives them.
    const $$side: D3EnterSelection = $$body
      .append('div')
      .attr('class', 'rule-side');

    const $$sideHead: D3EnterSelection = $$side
      .append('div')
      .attr('class', 'rule-side-head');

    $$sideHead
      .append('h4')
      .attr('class', 'rule-side-heading');

    $$sideHead
      .append('div')
      .attr('class', 'rule-side-tools');

    for (const which of ['source', 'candidate']) {
      const $$head: D3EnterSelection = $$side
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

      $$side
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

      $$side
        .append('div')
        .attr('class', `rule-note match-${which}-note`);
    }

    const $$editor: D3EnterSelection = $$body
      .append('div')
      .attr('class', 'rule-editor');

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-expression-label');

    $$editor
      .append('textarea')
      .attr('class', 'field-input rule-expression')
      .attr('rows', '5')
      .attr('spellcheck', 'false')
      .call(utilNoAuto)
      .on('input', (e: Event) => {
        this._value = (e.currentTarget as HTMLTextAreaElement).value;
        this._renderResult();
      });

    $$editor
      .append('div')
      .attr('class', 'rule-error');

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-test-result-label');

    $$editor
      .append('div')
      .attr('class', 'rule-result match-result');

    $$editor
      .append('ul')
      .attr('class', 'match-parts');

    // Under everything, what a condition can be
    $$body
      .append('div')
      .attr('class', 'rule-help-wrap');

    $body = $body.merge($$body);

    $body.select('.rule-side-heading')
      .text(l10n.t(`${prefix}.test_heading`));
    $body.select('.match-source-label')
      .text(l10n.t(`${prefix}.source_tags`));
    $body.select('.match-candidate-label')
      .text(l10n.t(`${prefix}.candidate_tags`));
    $body.select('.rule-test-reset')
      .classed('hide', !sample)
      .attr('title', l10n.t(`${prefix}.reset_title`, { n: this._sampleIndex + 1 }))
      .text(l10n.t('rapid_dataset_settings.transform.rule.test_reset', { n: this._sampleIndex + 1 }));
    $body.selectAll('.match-tags')
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.tables.tags_placeholder'));
    $body.select('.match-source-tags')
      .property('value', this._sourceText ?? tagsToText(sample?.tags ?? {}));
    $body.select('.match-candidate-tags')
      .property('value', this._candidateText ?? tagsToText(sample?.candidate ?? {}));
    $body.select('.match-source-note')
      .classed('hide', !!sample)
      .text(l10n.t('rapid_dataset_settings.transform.sources.no_data'));
    $body.select('.match-candidate-note')
      .classed('hide', !sample || !!sample.candidate || this._candidateText !== null)
      .text(l10n.t(`${prefix}.no_candidate`));
    $body.select('.rule-expression-label')
      .text(l10n.t(`${prefix}.value`));
    $body.select('.rule-expression')
      .attr('placeholder', l10n.t(`${prefix}.placeholder`))
      .property('value', this._value);
    $body.select('.rule-test-result-label')
      .text(l10n.t(`${prefix}.result`));

    rapidRenderSampleNav(context, $body.select('.rule-side-tools'), { total: options.sampleCount, loaded: options.sampleCount, sampleIndex: this._sampleIndex }, (index: number) => {
      this._sampleIndex = index;
      this._sourceText = null;
      this._candidateText = null;
      this.render();
    });

    // What a condition can be
    rapidRenderHelp(context, $body.select('.rule-help-wrap'), 'rule-help', [
      'rapid_dataset_settings.match.help.rule',
      'rapid_dataset_settings.match.help.same',
      'rapid_dataset_settings.match.help.samekind'
    ]);

    /* Buttons */
    let $buttons: D3Selection = $content.selectAll('.modal-section.buttons')
      .data([0]);

    const $$buttons: D3EnterSelection = $buttons
      .enter()
      .append('div')
      .attr('class', 'modal-section buttons');

    $$buttons
      .append('button')
      .attr('class', 'button ok-button action')
      .on('click', () => {
        const value = this._value;
        this.close();
        this.emit('save', value);
      });

    $$buttons
      .append('button')
      .attr('class', 'button cancel-button action')
      .on('click', this.close);

    $buttons = $buttons.merge($$buttons);

    $buttons.select('.ok-button')
      .text(l10n.t('text.okay'));
    $buttons.select('.cancel-button')
      .text(l10n.t('text.cancel'));

    this._renderResult();
  }


  /**
   * Renders what the formula gives, as it's written: whether it can be read, whether it holds for
   * the features it's tested on, and whether each of its parts does.
   */
  protected _renderResult(): void {
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!options || !$content) return;

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.match.rule';  // prefix for text strings
    const value = this._value.trim();
    const expr = value ? options.parse(value) : null;

    const source = textToTags(($content.select('.match-source-tags').node() as HTMLTextAreaElement | null)?.value ?? '');
    const candidate = textToTags(($content.select('.match-candidate-tags').node() as HTMLTextAreaElement | null)?.value ?? '');
    $content.select('.match-source-tags')
      .classed('invalid', !source);
    $content.select('.match-candidate-tags')
      .classed('invalid', !candidate);

    $content.select('.rule-expression')
      .classed('invalid', !!expr?.error);
    $content.select('.rule-error')
      .classed('hide', !expr?.error)
      .text(expr?.error ?? '');

    // Whether it holds for the tags (none to test while they can't be read, or there's no candidate)
    const hasCandidate = !!candidate && Object.keys(candidate).length > 0;
    const sample = options.sampleCount ? options.sampleAt(this._sampleIndex) : null;
    const fields = sample?.fields ?? {};
    const result = (options.test && source && candidate && hasCandidate && !expr?.error) ? options.test(value, { fields: fields, tags: source }, candidate) : null;

    let text = '';
    if (result?.error) {
      text = result.error;
    } else if (result) {
      text = result.holds ? l10n.t(`${prefix}.holds`) : l10n.t(`${prefix}.fails`);
    }
    $content.select('.match-result')
      .classed('error', !!result?.error)
      .classed('holds', !!result?.holds)
      .classed('fails', !!result && !result.holds && !result.error)
      .text(text);

    $content.select('.match-parts').selectAll('li')
      .data((result && result.parts.length > 1) ? result.parts : [])
      .join('li')
      .attr('class', d => d.holds ? 'match-part holds' : 'match-part fails')
      .text(d => `${d.holds ? '✓' : '✗'} ${d.text}`);
  }
}
