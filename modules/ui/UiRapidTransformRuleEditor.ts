import { EventEmitter } from 'tseep/lib/ee-safe';
import { rapidRenderHelp } from './UiRapidDatasetStep.ts';
import { UiModal } from './UiModal.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataDictionary, RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';


/** A field that a rule can name, as the editor lists it */
export interface RuleEditorField {
  /** How an expression names it: `SURFACE`, `fields["addr:street"]`, `names.primary` */
  path: string;
  /** `true` if it's inside another field (one that holds JSON) */
  isNested: boolean;
  /** A value it has, as text (empty for a group or a list) */
  example: string;
}

/** What the editor shows: the rule, and what to try it on */
export interface RuleEditorOptions {
  /** The editor's heading, localized */
  heading: string;
  /** The rule's f(x) */
  value: string;
  /** The rule's target tag (empty for a group of tags) */
  target: string;
  /** `true` if the rule can't be changed (it can still be read) */
  isLocked: boolean;
  /** Why it can't be changed, localized, or `null` */
  lockedNote: string | null;
  /** Parses the f(x), and applies the rule, as the dataset's mapping does */
  dict: RapidDataDictionary;
  /** The features that the rule is tried on */
  features: GeoJSONData[];
  /** Which of them the result is shown for */
  sampleIndex: number;
  /** The fields that the rule can name */
  fields: RuleEditorField[];
}


/**
 * `UiRapidTransformRuleEditor` is where one rule of the Transform step is written, on top of the
 * Dataset Settings screen: its f(x) and its target tag, the fields it can name (a click puts one
 * in the f(x)), and what the rule gives as it's written. See `UiRapidDatasetTransform`.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the rule's f(x) and target tag
 */
export class UiRapidTransformRuleEditor extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;

  /** What the editor shows, while it's open */
  protected _options: RuleEditorOptions | null;
  /** The f(x) and the target tag as they're written (they're kept until OK or Cancel) */
  protected _value: string;
  protected _target: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.Modal = null;
    this._options = null;
    this._value = '';
    this._target = '';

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
   * @param options - The rule, and what to try it on
   */
  public show(options: RuleEditorOptions): void {
    const context = this.context;
    if (this.isShown) return;

    this._options = options;
    this._value = options.value;
    this._target = options.target;

    this.Modal = new UiModal(context).show();
    this.Modal.$modal!
      .attr('class', 'modal rapid-modal scroll-middle modal-transform-rule');

    this.Modal.once('close', () => {
      this.Modal = null;
      this._options = null;
    });

    this.render();
    (this.Modal.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null)?.focus();
  }


  /**
   * Shows what changed on the screen under the editor (the features, the fields), keeping the rule
   * as it's written.
   * @param options - What changed
   */
  public update(options: Partial<Omit<RuleEditorOptions, 'value' | 'target'>>): void {
    if (!this._options) return;
    this._options = { ...this._options, ...options };
    this.render();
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

    const prefix = 'rapid_dataset_settings.transform.rule';  // prefix for text strings
    const isLocked = options.isLocked;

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

    $$body
      .append('div')
      .attr('class', 'step-note rule-locked');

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
      .attr('class', 'rule-label rule-target-label');

    $$editor
      .append('input')
      .attr('class', 'field-input rule-target')
      .call(utilNoAuto)
      .on('input', (e: Event) => {
        this._target = (e.currentTarget as HTMLInputElement).value;
        this._renderResult();
      });

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-result-label');

    $$editor
      .append('div')
      .attr('class', 'rule-result');

    $$editor
      .append('div')
      .attr('class', 'rule-count');

    const $$side: D3EnterSelection = $$body
      .append('div')
      .attr('class', 'rule-side');

    $$side
      .append('label')
      .attr('class', 'rule-label rule-fields-label');

    $$side
      .append('div')
      .attr('class', 'rule-fields');

    $body = $body.merge($$body);

    $body.select('.rule-locked')
      .classed('hide', !options.lockedNote)
      .text(options.lockedNote ?? '');
    $body.select('.rule-expression-label')
      .text(l10n.t(`${prefix}.value`));
    $body.select('.rule-expression')
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.fields.value.placeholder'))
      .property('value', this._value);
    $body.select('.rule-target-label')
      .text(l10n.t(`${prefix}.target`));
    $body.select('.rule-target')
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t('rapid_dataset_settings.transform.fields.target.placeholder'))
      .property('value', this._target);
    $body.select('.rule-result-label')
      .text(l10n.t(`${prefix}.result`));
    $body.select('.rule-fields-label')
      .text(l10n.t(`${prefix}.fields`));

    // The fields it can name: a click adds one in the Rule Definition, where the cursor is.
    $body.select('.rule-fields').selectAll('.rule-field')
      .data(options.fields, (d: RuleEditorField) => d.path)
      .join(
        $$enter => $$enter
          .append('button')
          .attr('class', 'rule-field')
          .on('click', (e: PointerEvent, d: RuleEditorField) => {
            const textarea = $body.select('.rule-expression').node() as HTMLTextAreaElement | null;
            if (!textarea || textarea.disabled) return;
            textarea.setRangeText(d.path, textarea.selectionStart, textarea.selectionEnd, 'end');
            textarea.focus();
            textarea.dispatchEvent(new Event('input'));
          })
      )
      .classed('nested', (d: RuleEditorField) => d.isNested)
      .property('disabled', isLocked)
      .attr('title', (d: RuleEditorField) => d.example ? `${d.path}: ${d.example}` : d.path)
      .text((d: RuleEditorField) => d.path);

    // What the f(x) can be
    rapidRenderHelp(context, $body.select('.rule-editor'), 'rule-help', [
      'rapid_dataset_settings.transform.help.value',
      'rapid_dataset_settings.transform.help.group',
      'rapid_dataset_settings.transform.help.lookup'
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
        const target = this._target;
        this.close();
        this.emit('save', value, target);
      });

    $$buttons
      .append('button')
      .attr('class', 'button cancel-button action')
      .on('click', this.close);

    $buttons = $buttons.merge($$buttons);

    $buttons.select('.ok-button')
      .classed('hide', isLocked)
      .text(l10n.t('text.okay'));
    $buttons.select('.cancel-button')
      .text(isLocked ? l10n.t(`${prefix}.close`) : l10n.t('text.cancel'));

    this._renderResult();
  }


  /**
   * Renders what the rule gives, as it's written: whether its f(x) can be read, what it gives the
   * feature shown, and how many of the features it gives a tag to.
   */
  protected _renderResult(): void {
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!options || !$content) return;

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const dict = options.dict;
    const features = options.features;
    const value = this._value.trim();
    const expr = value ? dict.expression(value) : null;
    const sample = features[options.sampleIndex];

    let sampleResult: RapidTransformResult | null = null;
    let given = 0;
    if (expr && !expr.error) {
      const transform: RapidDataTransform = { order: 0, value: value, target: this._target.trim() || undefined };
      for (const feature of features) {
        if (Object.keys(dict.applyRow(transform, feature.properties).tags).length) given++;
      }
      if (sample) sampleResult = dict.applyRow(transform, sample.properties);
    }

    const error = expr?.error ?? sampleResult?.error;
    $content.select('.rule-expression')
      .classed('invalid', !!error);
    $content.select('.rule-error')
      .classed('hide', !error)
      .text(error ?? '');

    let text = '';
    if (!sample) {
      text = l10n.t(`${prefix}.preview.no_data`);
    } else if (sampleResult?.missing) {
      text = l10n.t(`${prefix}.result.missing`, { field: sampleResult.missing });
    } else if (sampleResult) {
      text = Object.entries(sampleResult.tags).map(([k, v]) => `${k}=${v}`).join('\n') || l10n.t(`${prefix}.result.nothing`);
    }
    $content.select('.rule-result')
      .classed('nothing', !sampleResult || !Object.keys(sampleResult.tags).length)
      .text(text);

    $content.select('.rule-count')
      .text((sample && expr && !expr.error) ? l10n.t(`${prefix}.rule.count`, { n: options.sampleIndex + 1, given: given, total: features.length }) : '');
  }
}
