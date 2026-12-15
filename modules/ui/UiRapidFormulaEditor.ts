import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { select } from 'd3-selection';
import { uiHighlight, uiHighlightScroll } from './highlight.ts';
import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidFormulaHelp } from './UiRapidFormulaHelp.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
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

/** A name that a formula can use, as Source Data on the left lists it: `source`, `tags`, `candidate` */
export interface FormulaVariable {
  /** Its name in a formula */
  name: string;
  /** Renders what it holds, under its name (it's rendered while it's closed too, hidden) */
  render: ($parent: D3Selection) => void;
}


/**
 * `UiRapidFormulaEditor` is where a formula is written, on top of the Dataset Settings screen: a
 * rule of the Transform step, a condition of the Clean step, or a rule of the Match step. It has two
 * parts, one over the other. In the top part, left to right, as the data goes: what the formula is
 * tested on (Source Data: each name it can use, which opens to show what it holds), then the
 * formula, and what it gives them. In the bottom part, Formula Help: what a formula can use (see
 * `UiRapidFormulaHelp`).
 *
 * Its subclasses say what the names are, how a formula is read, and what it gives them (see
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
  /** The names in Source Data that are open (they stay open for the next formula) */
  protected _openNames: Set<string>;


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
    this._openNames = new Set<string>();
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
      .attr('class', 'modal-section rule-body');

    $$body
      .append('div')
      .attr('class', 'step-note rule-locked');

    // Left to right: what it's tested on, then the formula and what it gives them.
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

    $$side
      .append('div')
      .attr('class', 'rule-fields-hint');

    $$side
      .append('div')
      .attr('class', 'transform-tree rule-names');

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
      .attr('class', 'highlight-wrap rule-expression-wrap');

    $$expression
      .append('pre')
      .attr('class', 'highlight rule-expression-highlight')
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
        const pre = this.Modal?.$content?.select('.rule-expression-highlight').node() as HTMLElement | null | undefined;
        uiHighlightScroll(e.currentTarget as HTMLTextAreaElement, pre);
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
    $body.select('.rule-side-heading')
      .text(l10n.t(`${prefix}.environment`));
    $body.select('.rule-fields-hint')
      .classed('hide', isLocked)
      .text(l10n.t(`${prefix}.fields`));

    this._renderNav($body.select('.rule-side-tools'));
    this._renderNames($body.select('.rule-names'));

    /* Help: under the rest, what a formula can use */
    let $help: D3Selection = $content.selectAll('.rule-help')
      .data([0]);

    const $$help: D3EnterSelection = $help
      .enter()
      .append('div')
      .attr('class', 'modal-section rule-help');

    $help = $help.merge($$help);

    this.FormulaHelp.render($help, { step: this._step(), canInsert: !isLocked });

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

    // (as JSON writes them: `"highway": "footway",`)
    tags.forEach((tag, i) => {
      const $tag: D3Selection = $result
        .append('div')
        .attr('class', 'preview-tag');
      $tag.append('span').attr('class', 'preview-tag-key').text(JSON.stringify(tag.key));
      $tag.append('span').attr('class', 'preview-tag-colon').text(': ');
      $tag.append('span').attr('class', 'preview-tag-value').text(JSON.stringify(tag.value));
      $tag.append('span').attr('class', 'preview-tag-comma').text((i < tags.length - 1) ? ',' : '');
    });
    for (const key of skipped) {
      $result
        .append('div')
        .attr('class', 'rule-skipped')
        .text(l10n.t('rapid_dataset_settings.transform.result.skipped', { key: key }));
    }
  }


  /**
   * Renders the names that a formula can use, each as an object of a browser's developer tools
   * shows: `source: {…}` opens to show what it holds. A click on a name puts it in the formula.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderNames($parent: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const isLocked = !!this._options?.isLocked;
    const openNames = this._openNames;

    const toggle = (_e: PointerEvent, d: FormulaVariable): void => {
      if (openNames.has(d.name)) {
        openNames.delete(d.name);
      } else {
        openNames.add(d.name);
      }
      this.render();
    };

    let $names: D3Selection = $parent.selectAll('.rule-name')
      .data(this._variables(), (d: FormulaVariable) => d.name);

    // exit
    $names.exit()
      .remove();

    // enter
    const $$names: D3EnterSelection = $names
      .enter()
      .append('div')
      .attr('class', 'rule-name');

    const $$head: D3EnterSelection = $$names
      .append('div')
      .attr('class', 'tree-row rule-name-head');

    $$head
      .append('span')
      .attr('class', 'tree-toggle')
      .on('click', toggle)
      .call(uiIcon('#fas-caret-right'));

    $$head
      .append('span')
      .attr('class', 'tree-key rule-name-key')
      .on('click', (e: PointerEvent, d: FormulaVariable) => {
        if (this._options?.isLocked) {
          toggle(e, d);
        } else {
          this._insert(d.name);
        }
      });

    $$head
      .append('span')
      .attr('class', 'tree-value summary rule-name-summary')
      .on('click', toggle);

    $$names
      .append('div')
      .attr('class', 'rule-name-body');

    $$names
      .append('div')
      .attr('class', 'rule-name-end')
      .text('}');

    // update
    $names = $names.merge($$names).order();

    const isOpen = (d: FormulaVariable): boolean => openNames.has(d.name);

    $names.select('.rule-name-head')
      .classed('open', isOpen)
      .classed('insertable', !isLocked);
    $names.select('.rule-name-key')
      .attr('title', isLocked ? null : l10n.t('rapid_dataset_settings.formula.help.insert_title'))
      .text((d: FormulaVariable) => d.name);
    $names.select('.rule-name-summary')
      .text((d: FormulaVariable) => isOpen(d) ? '{' : '{…}');
    $names.select('.rule-name-end')
      .classed('hide', (d: FormulaVariable) => !isOpen(d));
    $names.select('.rule-name-body')
      .classed('hide', (d: FormulaVariable) => !isOpen(d))
      .each((d: FormulaVariable, i: number, nodes: ArrayLike<HTMLElement>) => d.render(select(nodes[i])));
  }


  /**
   * Renders the formula in colors, under the textarea where it's written (see `Expression.tokens`).
   */
  protected _renderHighlight(): void {
    const $pre: D3Selection | undefined = this.Modal?.$content?.select('.rule-expression-highlight');
    if (!$pre || $pre.empty()) return;

    uiHighlight($pre, Expression.tokens(this._value), true);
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
   * Renders which feature the formula is tested on, beside the heading of Source Data, with
   * buttons to step through the features.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected abstract _renderNav($parent: D3Selection): void;

  /**
   * @return The names that the formula can use, as Source Data lists them, each with what it holds
   */
  protected abstract _variables(): FormulaVariable[];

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
