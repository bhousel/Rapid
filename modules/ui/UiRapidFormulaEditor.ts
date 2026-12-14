import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidFormulaHelp } from './UiRapidFormulaHelp.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { ExpressionToken } from '../lib/Expression.ts';
import type { FormulaStep } from './UiRapidFormulaHelp.ts';


/** What every formula editor shows */
export interface FormulaEditorOptions {
  /** Which formula it is, localized, shown beside the editor's name: "Rule 0" */
  subtitle: string;
  /** The formula */
  value: string;
  /** `true` if the formula can't be changed (it can still be read) */
  isLocked: boolean;
  /** Why it can't be changed, localized, or `null` */
  lockedNote: string | null;
}

/** What a formula gives what it's tested on, as the editor shows it */
export interface FormulaTestResult {
  /** What it gives, localized: tags, or whether a condition holds */
  text: string;
  /** How it reads: `error` if it fails, `nothing` if it gives nothing, `holds` or `fails` for a condition, else `value` */
  status: 'value' | 'nothing' | 'error' | 'holds' | 'fails';
  /** The tags it gives, if it gives tags: they're shown as tags are elsewhere, in place of `text` */
  tags?: Array<{ key: string, value: string }>;
  /** The keys of the tags it gives no value (`null` or `""`): they're shown after the tags */
  skipped?: string[];
  /** The parts of a condition, and whether each holds, if it has more than one */
  parts?: Array<{ text: string, holds: boolean }>;
}


/**
 * `UiRapidFormulaEditor` is where a formula is written, on top of the Dataset Settings screen: a
 * rule of the Transform step, a condition of the Clean step, or a rule of the Match step. Left to
 * right, as the data goes: what the formula is tested on (the inputs), then the formula, and what
 * it gives them, and under them, Formula Help: what a formula can use (see `UiRapidFormulaHelp`).
 *
 * Its subclasses say what the inputs are, how a formula is read, and what it gives them (see
 * `UiRapidTransformRuleEditor` and `UiRapidMatchRuleEditor`): everything else is the same in each.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the formula
 */
export abstract class UiRapidFormulaEditor<O extends FormulaEditorOptions = FormulaEditorOptions> extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;
  /** What a formula can use, under the formula */
  public FormulaHelp: UiRapidFormulaHelp;

  /** What the editor shows, while it's open */
  protected _options: O | null;
  /** The formula as it's written (it's kept until OK or Cancel) */
  protected _value: string;
  /** Classes of the modal, besides the ones every formula editor has */
  protected _modalClass: string;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.Modal = null;
    this._options = null;
    this._value = '';
    this._modalClass = '';
    this.FormulaHelp = new UiRapidFormulaHelp(context);

    this.FormulaHelp.on('insert', (text: string) => this._insert(text));

    this.close = this.close.bind(this);
  }


  /**
   * @return `true` if the editor is open
   */
  public get isShown(): boolean {
    return !!this.Modal?.isShown;
  }


  /**
   * Opens the editor for a formula, unless it's open already.
   * @param options - The formula, and what to test it on
   */
  public show(options: O): void {
    const context = this.context;
    if (this.isShown) return;

    this._options = options;
    this._value = options.value;
    this._willShow();

    this.Modal = new UiModal(context).show();
    this.Modal.$modal!
      .attr('class', `modal rapid-modal scroll-middle modal-formula-editor ${this._modalClass}`);

    this.Modal.once('close', () => {
      this.Modal = null;
      this._options = null;
    });

    this.render();
    (this.Modal.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null)?.focus();
  }


  /**
   * Shows what changed on the screen under the editor, keeping the formula as it's written.
   * @param options - What changed
   */
  public update(options: Partial<Omit<O, 'value'>>): void {
    if (!this._options) return;
    this._options = { ...this._options, ...options };
    this.render();
  }


  /**
   * Closes the editor, leaving the formula as it was.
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

    const prefix = 'rapid_dataset_settings.formula';  // prefix for text strings
    const isLocked = options.isLocked;

    /* Heading */
    let $heading: D3Selection = $content.selectAll('.modal-heading')
      .data([0]);

    const $$heading: D3EnterSelection = $heading
      .enter()
      .append('div')
      .attr('class', 'modal-section modal-heading');

    $$heading
      .append('div')
      .attr('class', 'modal-heading-icon')
      .append('span')
      .attr('class', 'formula-icon')
      .text('f(x)');

    const $$text: D3EnterSelection = $$heading
      .append('h1')
      .attr('class', 'modal-heading-text');

    $$text
      .append('span')
      .attr('class', 'formula-editor-title');

    $$text
      .append('span')
      .attr('class', 'formula-editor-subtitle');

    $heading = $heading.merge($$heading);

    $heading.select('.formula-editor-title')
      .text(l10n.t(`${prefix}.heading`));
    $heading.select('.formula-editor-subtitle')
      .text(options.subtitle);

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

    // Left to right: what it's tested on, then the formula and what it gives them.
    $$body
      .append('div')
      .attr('class', 'rule-side');

    const $$editor: D3EnterSelection = $$body
      .append('div')
      .attr('class', 'rule-editor');

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-expression-label');

    // The formula, in colors: the textarea's own text can't be colored, so its text is clear,
    // over the same text in colors.
    const $$expression: D3EnterSelection = $$editor
      .append('div')
      .attr('class', 'rule-expression-wrap');

    $$expression
      .append('pre')
      .attr('class', 'rule-expression-highlight')
      .attr('aria-hidden', 'true');

    $$expression
      .append('textarea')
      .attr('class', 'field-input rule-expression')
      .attr('rows', '5')
      .attr('spellcheck', 'false')
      .call(utilNoAuto)
      .on('input', (e: Event) => {
        this._value = (e.currentTarget as HTMLTextAreaElement).value;
        this._renderHighlight();
        this._renderResult();
      })
      .on('scroll', (e: Event) => {
        const textarea = e.currentTarget as HTMLTextAreaElement;
        const pre = this.Modal?.$content?.select('.rule-expression-highlight').node() as HTMLElement | null | undefined;
        if (!pre) return;
        pre.scrollTop = textarea.scrollTop;
        pre.scrollLeft = textarea.scrollLeft;
      });

    $$editor
      .append('div')
      .attr('class', 'rule-error');

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-test-result-label');

    $$editor
      .append('div')
      .attr('class', 'rule-result');

    $$editor
      .append('ul')
      .attr('class', 'rule-parts');

    // Under the formula, what it can use
    $$editor
      .append('div')
      .attr('class', 'rule-help-wrap');

    $body = $body.merge($$body);

    $body.select('.rule-locked')
      .classed('hide', !options.lockedNote)
      .text(options.lockedNote ?? '');
    $body.select('.rule-expression-label')
      .text(l10n.t(`${prefix}.value`));
    $body.select('.rule-expression-wrap')
      .classed('locked', isLocked);
    $body.select('.rule-expression')
      .property('disabled', isLocked)
      .attr('placeholder', this._placeholder())
      .property('value', this._value);
    this._renderHighlight();
    $body.select('.rule-test-result-label')
      .text(l10n.t(`${prefix}.result`));

    this._renderInputs($body.select('.rule-side'));

    this.FormulaHelp.render($body.select('.rule-help-wrap'), { step: this._step(), canInsert: !isLocked });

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
      .classed('hide', isLocked)
      .text(l10n.t('text.okay'));
    $buttons.select('.cancel-button')
      .text(isLocked ? l10n.t(`${prefix}.close`) : l10n.t('text.cancel'));

    this._renderResult();
  }


  /**
   * Renders what the formula gives, as it's written: whether it can be read, and what it gives
   * what it's tested on.
   */
  protected _renderResult(): void {
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!options || !$content) return;

    const value = this._value.trim();
    const expr = value ? this._parse(value) : null;
    const isValid = !!expr && !expr.error;

    $content.select('.rule-expression')
      .classed('invalid', !!expr?.error);
    $content.select('.rule-error')
      .classed('hide', !expr?.error)
      .text(expr?.error ?? '');

    this._updateInputs(isValid ? expr : null);

    const result = isValid ? this._test(expr) : null;
    const status = result?.status;

    const $result: D3Selection = $content.select('.rule-result')
      .classed('error', status === 'error')
      .classed('nothing', status === 'nothing')
      .classed('holds', status === 'holds')
      .classed('fails', status === 'fails')
      .classed('tags', !!(result?.tags || result?.skipped));

    if (result?.tags || result?.skipped) {
      this._renderTags($result, result.tags ?? [], result.skipped ?? []);
    } else {
      $result.text(result?.text ?? '');
    }

    $content.select('.rule-parts').selectAll('li')
      .data(result?.parts ?? [])
      .join('li')
      .attr('class', d => d.holds ? 'rule-part holds' : 'rule-part fails')
      .text(d => `${d.holds ? '✓' : '✗'} ${d.text}`);
  }


  /**
   * Renders the tags that the formula gives, as Tag Preview shows them, and the ones it skips.
   * @param $result - The result's element
   * @param tags - The tags it gives
   * @param skipped - The keys of the tags it gives no value
   */
  protected _renderTags($result: D3Selection, tags: Array<{ key: string, value: string }>, skipped: string[]): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    $result.text('');   // (it's made again each time: a few lines, as the formula is typed)

    for (const tag of tags) {
      const $tag: D3Selection = $result
        .append('div')
        .attr('class', 'preview-tag');
      $tag.append('span').attr('class', 'preview-tag-key').text(tag.key);
      $tag.append('span').attr('class', 'preview-tag-eq').text('=');
      $tag.append('span').attr('class', 'preview-tag-value').text(tag.value);
    }
    for (const key of skipped) {
      $result
        .append('div')
        .attr('class', 'rule-skipped')
        .text(l10n.t('rapid_dataset_settings.transform.result.skipped', { key: key }));
    }
  }


  /**
   * Renders the formula in colors, under the textarea where it's written (see `Expression.tokens`).
   */
  protected _renderHighlight(): void {
    const $pre: D3Selection | undefined = this.Modal?.$content?.select('.rule-expression-highlight');
    if (!$pre || $pre.empty()) return;

    // (a last empty line shows only if something follows it)
    const tokens: ExpressionToken[] = [...Expression.tokens(this._value), { text: '\u200b', kind: 'space' }];
    $pre.selectAll('span')
      .data(tokens)
      .join('span')
      .attr('class', d => `cel-${d.kind}`)
      .text(d => d.text);
  }


  /**
   * Puts some text in the formula, where the cursor is (as a click on a field does). After a
   * function, `lookup()`, the cursor is between its parentheses.
   * @param text - The text
   */
  protected _insert(text: string): void {
    const textarea = this.Modal?.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null | undefined;
    if (!textarea || textarea.disabled) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    textarea.focus();
    textarea.setSelectionRange(start, end);

    // `insertText` types the text as the user would, so Undo takes it away again.
    // It's deprecated, but nothing else puts an edit on the browser's undo stack.
    const typed = globalThis.document?.execCommand?.('insertText', false, text) ?? false;
    if (!typed) {
      textarea.setRangeText(text, start, end, 'end');
    }
    if (text.endsWith('()')) {
      const caret = start + text.length - 1;
      textarea.setSelectionRange(caret, caret);
    }
    if (!typed) {
      textarea.dispatchEvent(new Event('input'));   // (`insertText` sends its own)
    }
  }


  /**
   * Gets ready to show a formula, before the editor is rendered: a subclass starts its inputs over.
   */
  protected _willShow(): void {
    // (nothing to start over, unless a subclass has inputs of its own)
  }


  /**
   * Renders what the formula is tested on, on the left.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected abstract _renderInputs($parent: D3Selection): void;

  /**
   * Shows on the inputs what the formula, as it's written, does with them (the fields it reads).
   * @param _expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _updateInputs(_expr: Expression | null): void {
    // (nothing to show, unless a subclass's inputs show it)
  }

  /**
   * Reads a formula, as the place it's from reads it.
   * @param  value - The formula
   * @return The expression
   */
  protected abstract _parse(value: string): Expression;

  /**
   * Tests a formula on what it's tested on.
   * @param  expr - The formula, parsed (without an error)
   * @return What it gives, or `null` if there's nothing to test it on
   */
  protected abstract _test(expr: Expression): FormulaTestResult | null;

  /**
   * @return The placeholder of an empty formula, localized
   */
  protected abstract _placeholder(): string;

  /**
   * @return The step whose formula it is: Formula Help lists what that step's formulas can use
   */
  protected abstract _step(): FormulaStep;
}
