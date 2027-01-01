import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../../lib/Expression.ts';
import { UiFormulaHelp } from './UiFormulaHelp.ts';
import { uiHighlight, uiHighlightScroll } from '../highlight.ts';
import { uiIcon } from '../icon.ts';
import { UiModal } from '../UiModal.ts';
import { uiRenderNames } from './formula_names.ts';
import { uiValueNode, uiVisibleNodes } from '../UiRapidSourceFields.ts';
import { utilNoAuto } from '../../util/index.ts';

import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FormulaName } from './formula_names.ts';
import type { FormulaStep } from './UiFormulaHelp.ts';


// How much of the room the top part gets, at first, and at least and at most (the bottom part, Formula Help, gets the rest)
const SPLIT_DEFAULT = 0.6;
const SPLIT_MIN = 0.2;
const SPLIT_MAX = 0.8;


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
  /** The parts of a condition, and whether each holds, if it has more than one (`null` if that isn't known yet) */
  parts?: Array<{ text: string, holds: boolean | null }>;
}

/**
 * Tries a formula on each of the features it's tested on, one at a time, for the count at the bottom
 * of Test Result (see `AbstractUiFormulaEditor._count`).
 */
export interface FormulaCounter {
  /**
   * What a hit is: `true` for a condition that's true, `tags` for a rule that gives tags, `match`
   * for a match rule that holds, `applies` for a match rule that could, before there's a candidate,
   * `filter` for a feature that belongs to a filter
   */
  kind: 'true' | 'tags' | 'match' | 'applies' | 'filter';
  /** How many features there are to try it on */
  total: number;
  /** Tries it on the feature at an index: `hit`, `miss`, or `failed` (an error, like a function given a field of the wrong type) */
  test: (index: number) => 'hit' | 'miss' | 'failed';
}

/** How many of the features a formula hits, as the bottom of Test Result says */
interface FormulaCount {
  /** What a hit is (see `FormulaCounter.kind`) */
  kind: FormulaCounter['kind'];
  /** How many features it hits */
  hits: number;
  /** How many it fails for */
  failed: number;
  /** How many features it was tried on */
  total: number;
}

/** While a count is under way, the work goes in slices of a tick: what's left of it, and no less than this (ms).. */
const COUNT_SLICE_MIN_MS = 4;
/** ..or more than this (ms) */
const COUNT_SLICE_MAX_MS = 12;
/** A count starts once the formula hasn't changed for this long (ms): not on every key */
const COUNT_WAIT_MS = 150;

/** A row of `vars` or `tables` in Environment: a variable or a table, or something inside an open one */
interface GroupRow {
  /** The row's key, and what says that it's open: how a formula reads it, or for what's in a table, its place in it */
  id: string;
  /** What it's called: its name, its place in a list (`[0]`), or a table's value */
  label: string;
  /** What's shown beside it: its value, or how many things it holds */
  value: string;
  /** How deep it is (a variable or a table is 0) */
  depth: number;
  /** `true` if it holds something, so it opens */
  isGroup: boolean;
  /** What a click on it puts in the formula, or `null` if nothing */
  reference: string | null;
}


/**
 * `AbstractUiFormulaEditor` is the base class of the Formula Editor, where a formula is written: on
 * top of the Dataset Settings screen, an exclude rule of the Clean step, a rule of the Transform
 * step, or a rule of the Match step; or, from the Filters pane, a map filter. It has two parts, one
 * over the other. In the top part, left to right, as the data goes: what the formula is tested on
 * (Environment: each name it can use, which opens to show what it holds), then the formula, and what
 * it gives them. In the bottom part, Formula Help: what a formula can use (see `UiFormulaHelp`).
 *
 * Its subclasses say what the names are, how a formula is read, and what it gives them (see
 * `UiExcludeFormulaEditor`, `UiTransformFormulaEditor`, `UiMatchFormulaEditor` and
 * `UiFilterFormulaEditor`): everything else is the same in each.
 *
 * Events available:
 * - `save`:  Fires when the user presses OK, with the formula
 */
export abstract class AbstractUiFormulaEditor<O extends FormulaEditorOptions = FormulaEditorOptions> extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;
  /** What a formula can use, under the formula */
  public FormulaHelp: UiFormulaHelp;

  /** What the editor shows, while it's open */
  protected _options: O | null;
  /** The formula as it's written (it's kept until OK or Cancel) */
  protected _value: string;
  /** Classes of the modal, besides the ones every formula editor has */
  protected _modalClass: string;
  /** The names in Environment that are open (they stay open for the next formula) */
  protected _openNames: Set<string>;
  /** What's open in `vars` and `tables`, by how a formula reads it: `vars.path_highway_values`, `tables.road_types` (they stay open too) */
  protected _openGroups: Set<string>;
  /** How much of the room the top part gets, as it's dragged (kept in `ui.formulaEditor.split` too, if there are settings) */
  protected _split: number;
  /** While the handle between the parts is dragged: where it started, and how much room there is */
  protected _drag: { y: number, top: number, total: number, min: number, max: number } | null;
  /** Goes up by one for each count of the features the formula hits, so an older one that's under way stops (see `_count`) */
  protected _countGeneration: number;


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
    this._openGroups = new Set<string>();
    this._split = SPLIT_DEFAULT;
    this._drag = null;
    this._countGeneration = 0;
    this.FormulaHelp = new UiFormulaHelp(context);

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

    // Start at the end of the formula, or at the start of one with several lines, so what's over it stays in view
    const input = this.Modal.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null;
    if (this._value.includes('\n')) {
      input?.setSelectionRange(0, 0);
    }
    input?.focus({ preventScroll: true });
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
      .attr('class', 'rule-card rule-side');

    const $$sideHead: D3EnterSelection = $$side
      .append('div')
      .attr('class', 'rule-side-head');

    $$sideHead
      .append('h4')
      .attr('class', 'rule-card-heading rule-side-heading');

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

    const $$test: D3EnterSelection = $$editor
      .append('div')
      .attr('class', 'rule-card rule-test');

    $$test
      .append('h4')
      .attr('class', 'rule-card-heading rule-test-result-label');

    $$test
      .append('div')
      .attr('class', 'rule-result');

    $$test
      .append('ul')
      .attr('class', 'rule-parts');

    $$test
      .append('p')
      .attr('class', 'rule-count');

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

    /* Between the parts, a handle to drag: how much of the room each gets */
    let $split: D3Selection = $content.selectAll('.rule-split')
      .data([0]);

    const $$split: D3EnterSelection = $split
      .enter()
      .append('div')
      .attr('class', 'rule-split')
      .attr('role', 'separator')
      .attr('aria-orientation', 'horizontal')
      .attr('aria-valuemin', SPLIT_MIN * 100)
      .attr('aria-valuemax', SPLIT_MAX * 100)
      .attr('tabindex', '0')
      .on('pointerdown', (e: PointerEvent) => this._splitDown(e))
      .on('pointermove', (e: PointerEvent) => this._splitMove(e))
      .on('pointerup lostpointercapture', () => this._splitUp())
      .on('dblclick', () => this._setSplit(SPLIT_DEFAULT, true))
      .on('keydown', (e: KeyboardEvent) => {
        const by = (e.key === 'ArrowUp') ? -0.05 : (e.key === 'ArrowDown') ? 0.05 : 0;
        if (!by) return;
        e.preventDefault();
        this._setSplit(this._currentSplit() + by, true);
      });

    $$split
      .append('div')
      .attr('class', 'rule-split-grip');

    $split = $split.merge($$split);

    $split
      .attr('title', l10n.t(`${prefix}.resize`))
      .attr('aria-label', l10n.t(`${prefix}.resize`));

    /* Help: under the rest, what a formula can use */
    let $help: D3Selection = $content.selectAll('.rule-help')
      .data([0]);

    const $$help: D3EnterSelection = $help
      .enter()
      .append('div')
      .attr('class', 'modal-section rule-help');

    $help = $help.merge($$help);

    this.FormulaHelp.render($help, { step: this._step(), canInsert: !isLocked });
    this._setSplit(this._currentSplit(), false);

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
        this._save(value);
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

    this._renderMore($content);
    this._renderResult();
  }


  /**
   * Enables the OK button if what's written can be saved.
   * @param expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _renderOK(expr: Expression | null): void {
    const canSave = this._canSave(expr);
    this.Modal?.$content?.select('.ok-button')
      .classed('secondary disabled', !canSave)
      .property('disabled', !canSave);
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
    this._renderOK(isValid ? expr : null);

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
      .call(uiRenderRulePart);

    this._count(isValid ? expr : null);
  }


  /**
   * Counts how many of the features the formula hits, for the bottom of Test Result: it's tried on
   * every feature it can be tested on. With a scheduler, the count starts when the formula hasn't
   * changed for a moment, and goes a slice of a tick at a time, so typing never waits for it (a
   * Match rule that asks what kind of thing each feature is takes half a second for 1,000 places,
   * the first time). Until it's done, the last count shows, faded. Without a scheduler, it's counted at once.
   * @param expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _count(expr: Expression | null): void {
    const context = this.context;
    const scheduler = context.systems.scheduler;   // optional

    const generation = ++this._countGeneration;
    const $count: D3Selection | undefined = this.Modal?.$content?.select('.rule-count');
    const counter = expr ? this._counter(expr) : null;
    if (!$count || !counter) {
      $count?.classed('hide', true).classed('counting', false).text('');
      return;
    }

    const count: FormulaCount = { kind: counter.kind, hits: 0, failed: 0, total: counter.total };
    let next = 0;
    const countUntil = (deadline: number): void => {
      while (next < counter.total && performance.now() < deadline) {
        const result = counter.test(next++);
        if (result === 'hit') count.hits++;
        else if (result === 'failed') count.failed++;
      }
    };
    const show = (): void => {
      $count
        .classed('hide', false)
        .classed('counting', false)
        .text(this._countText(count));
    };

    if (!scheduler) {
      countUntil(Infinity);
      show();
      return;
    }

    $count.classed('counting', true);
    const isCurrent = (): boolean => generation === this._countGeneration && this.isShown;
    const slice = (): void => {
      if (!isCurrent()) return;
      const ms = Math.min(COUNT_SLICE_MAX_MS, Math.max(COUNT_SLICE_MIN_MS, scheduler.timeRemaining()));
      countUntil(performance.now() + ms);
      if (next < counter.total) {
        scheduler.schedule(slice).catch(() => {});   // (cancelled by a reset)
      } else {
        show();
      }
    };
    scheduler.debounce(`formula-count-${this._modalClass}`, slice, { ms: COUNT_WAIT_MS });
  }


  /**
   * Says how many of the features a formula hits, and how many it fails for, if any.
   * @param  count - The count
   * @return The text, localized
   */
  protected _countText(count: FormulaCount): string {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.formula.count';  // prefix for text strings
    // (`total` is the number that picks the plural form: "of 1 feature", "of 1,000 features")
    const hits = l10n.t(`${prefix}.${count.kind}`, { total: count.total, hits: count.hits.toLocaleString(l10n.localeCode) });
    if (!count.failed) return hits;
    return `${hits} ${l10n.t(`${prefix}.failed`, { n: count.failed })}`;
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
   * @return How much of the room the top part gets: as it was last dragged, here or in another
   *   formula editor (kept in the settings)
   */
  protected _currentSplit(): number {
    const context = this.context;
    const settings = context.systems.settings;   // optional

    const saved = Number(settings?.get('ui.formulaEditor.split'));
    return (Number.isFinite(saved) && saved > 0) ? saved : this._split;
  }


  /**
   * Gives the top part some of the room, and Formula Help the rest.
   * @param share - How much of the room the top part gets (it's kept between `SPLIT_MIN` and `SPLIT_MAX`)
   * @param save - `true` to keep it in the settings, for the next formula editor
   */
  protected _setSplit(share: number, save: boolean): void {
    const context = this.context;
    const settings = context.systems.settings;   // optional

    const $content: D3Selection | null | undefined = this.Modal?.$content;
    this._split = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, share));
    if (save) {
      settings?.set('ui.formulaEditor.split', this._split.toFixed(3));
    }
    if (!$content) return;

    $content.select('.rule-body')
      .style('flex-grow', this._split);
    $content.select('.rule-help')
      .style('flex-grow', 1 - this._split);
    $content.select('.rule-split')
      .attr('aria-valuenow', Math.round(this._split * 100));
  }


  /**
   * Starts dragging the handle between the parts.
   * @param e - The pointerdown event
   */
  protected _splitDown(e: PointerEvent): void {
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    const top = $content?.select('.rule-body').node() as HTMLElement | null | undefined;
    const bottom = $content?.select('.rule-help').node() as HTMLElement | null | undefined;
    if (!top || !bottom || e.button !== 0) return;

    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);

    // (neither part can be shorter than its least height, so the share stops where they do)
    const topHeight = top.getBoundingClientRect().height;
    const total = topHeight + bottom.getBoundingClientRect().height;
    const minHeight = (el: HTMLElement): number => parseFloat(getComputedStyle(el).minHeight) || 0;
    if (!total) return;

    this._drag = {
      y: e.clientY,
      top: topHeight,
      total: total,
      min: Math.max(SPLIT_MIN, minHeight(top) / total),
      max: Math.min(SPLIT_MAX, 1 - minHeight(bottom) / total)
    };
    this.Modal?.$content?.select('.rule-split').classed('dragging', true);
  }


  /**
   * Moves the handle between the parts, as it's dragged.
   * @param e - The pointermove event
   */
  protected _splitMove(e: PointerEvent): void {
    const drag = this._drag;
    if (!drag) return;

    const share = (drag.top + e.clientY - drag.y) / drag.total;
    this._setSplit(Math.max(drag.min, Math.min(drag.max, share)), false);
  }


  /**
   * Stops dragging the handle between the parts, and keeps where it is for the next formula editor.
   */
  protected _splitUp(): void {
    if (!this._drag) return;
    this._drag = null;
    this.Modal?.$content?.select('.rule-split').classed('dragging', false);
    this._setSplit(this._split, true);
  }


  /**
   * Renders the names that a formula can use, each as an object of a browser's developer tools
   * shows: `source: {…}` opens to show what it holds. A click on a name puts it in the formula.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderNames($parent: D3Selection): void {
    const openNames = this._openNames;
    const names: FormulaName[] = [
      ...this._names(),
      ...this._groups().map(which => ({ name: which, render: ($body: D3Selection) => this._renderGroups($body, which) }))
    ];

    uiRenderNames(this.context, $parent, names, {
      isOpen: name => openNames.has(name),
      onToggle: name => {
        if (openNames.has(name)) {
          openNames.delete(name);
        } else {
          openNames.add(name);
        }
        this.render();
      },
      onInsert: this._options?.isLocked ? null : name => this._insert(name)
    });
  }


  /**
   * Renders what `vars` or `tables` holds, in Environment, as the formula's environment has them
   * (see `ExpressionEnvironment`): the variables, or the lookup tables. What holds something starts
   * closed, with how much it has, and opens to show it: a list's items, one to a line, or a
   * table's tags for each value. A click on a name puts it in the formula
   * (`vars.path_highway_values`, `tables.road_types`).
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param which - `vars` or `tables`
   */
  protected _renderGroups($parent: D3Selection, which: 'vars' | 'tables'): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const tagsText = (tags: Record<string, string>): string => {
      const entries = Object.entries(tags).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
      return entries.length ? `{ ${entries.join(', ')} }` : '{}';
    };

    const isLocked = !!this._options?.isLocked;
    const environment = this._parse('').environment;
    const openGroups = this._openGroups;

    // A row for each variable or table, and one for each thing in the open ones
    const rows: GroupRow[] = [];
    if (which === 'vars') {
      const nodes = Object.keys(environment.vars).sort()
        .map(name => uiValueNode(name, Expression.variableReference(name), environment.vars[name]));
      for (const node of uiVisibleNodes(nodes, openGroups)) {
        const summary = (node.kind === 'list') ? 'list' : 'group';
        const text = node.isText ? JSON.stringify(node.example) : node.example;
        rows.push({
          id: node.path, label: node.label, depth: node.depth, isGroup: node.kind !== 'value', reference: node.path,
          value: (node.kind === 'value') ? text : l10n.t(`rapid_dataset_settings.transform.sources.${summary}`, { n: node.size })
        });
      }
    } else {
      const tables = environment.tables();
      for (const name of [...tables.keys()].sort()) {
        const table = tables.get(name)!;
        const path = Expression.tableReference(name);
        rows.push({
          id: path, label: name, depth: 0, isGroup: true, reference: path,
          value: l10n.t('rapid_dataset_settings.formula.table_values', { n: table.size })
        });
        if (!openGroups.has(path)) continue;
        for (const [value, tags] of table) {
          const label = JSON.stringify(value);
          rows.push({ id: `${path}[${label}]`, label: label, depth: 1, isGroup: false, reference: null, value: tagsText(tags) });
        }
      }
    }

    const toggle = (d: GroupRow): void => {
      if (!d.isGroup) return;
      if (openGroups.has(d.id)) {
        openGroups.delete(d.id);
      } else {
        openGroups.add(d.id);
      }
      this.render();
    };

    const $tree: D3Selection = $parent.selectAll(`.rule-${which}`)
      .data([0])
      .join('div')
      .attr('class', `transform-tree rule-groups rule-${which}`);

    let $rows: D3Selection = $tree.selectAll('.tree-row')
      .data(rows, (d: GroupRow) => d.id);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('div')
      .attr('class', 'tree-row')

    const $$name: D3EnterSelection = $$rows
      .append('div')
      .attr('class', 'tree-name');

    $$name
      .append('span')
      .attr('class', 'tree-toggle')
      .on('click', (_e: PointerEvent, d: GroupRow) => toggle(d))
      .call(uiIcon('#fas-caret-right'));

    // (a variable's or table's name goes in the formula; while it's locked, it opens and closes it)
    $$name
      .append('span')
      .attr('class', 'tree-key')
      .on('click', (_e: PointerEvent, d: GroupRow) => {
        if (this._options?.isLocked) {
          toggle(d);
        } else if (d.reference !== null) {
          this._insert(d.reference);
        }
      });

    $$name
      .append('span')
      .attr('class', 'tree-value')
      .on('click', (_e: PointerEvent, d: GroupRow) => toggle(d));

    // update
    $rows = $rows.merge($$rows).order();

    const isInsertable = (d: GroupRow): boolean => d.reference !== null && !isLocked;

    $rows
      .classed('leaf', (d: GroupRow) => !d.isGroup)
      .classed('nested', (d: GroupRow) => d.depth > 0)
      .classed('open', (d: GroupRow) => d.isGroup && openGroups.has(d.id))
      .classed('insertable', isInsertable)
      .style('--tree-depth', (d: GroupRow) => d.depth);
    $rows.select('.tree-key')
      .attr('title', (d: GroupRow) => isInsertable(d) ? l10n.t('rapid_dataset_settings.formula.help.insert_title') : null)
      .text((d: GroupRow) => d.label);
    $rows.select('.tree-value')
      .classed('summary', (d: GroupRow) => d.isGroup)
      .classed('text', (d: GroupRow) => !d.isGroup)
      .text((d: GroupRow) => d.value);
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
   * @return The formula as it's written, parsed, or `null` while it's empty or can't be read
   */
  protected _expression(): Expression | null {
    const value = this._value.trim();
    const expr = value ? this._parse(value) : null;
    return expr?.error ? null : expr;
  }


  /**
   * Gets ready to show a formula, before the editor is rendered: a subclass starts its inputs over.
   */
  protected _willShow(): void {
    // (nothing to start over, unless a subclass has inputs of its own)
  }


  /**
   * Renders what a subclass has besides the formula, once the rest of the editor is rendered.
   * @param _$content - The modal's content
   */
  protected _renderMore(_$content: D3Selection): void {
    // (nothing more, unless a subclass has it)
  }


  /**
   * Returns `true` if the formula, as it's written, can be saved: any can, unless a subclass says no.
   * @param  _expr - The formula, parsed, or `null` while it's empty or can't be read
   * @return `true` if OK can be pressed
   */
  protected _canSave(_expr: Expression | null): boolean {
    return true;
  }


  /**
   * Hands the formula over, when the user presses OK (the editor is closed by then).
   * @param value - The formula
   */
  protected _save(value: string): void {
    this.emit('save', value);
  }


  /**
   * @return What comes after `_names` in Environment: the variables, and the lookup tables
   */
  protected _groups(): Array<'vars' | 'tables'> {
    return ['vars', 'tables'];
  }


  /**
   * Renders which feature the formula is tested on, beside the heading of Environment, with
   * buttons to step through the features.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected abstract _renderNav($parent: D3Selection): void;

  /**
   * @return The names that the formula can use, as Environment lists them, each with what it holds
   *   (`vars` and `tables` come after them, see `_groups`)
   */
  protected abstract _names(): FormulaName[];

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
   * Returns what tries a formula on each feature it can be tested on, for how many it hits.
   * @param  expr - The formula, parsed (without an error)
   * @return The counter, or `null` if there's nothing to try it on
   */
  protected abstract _counter(expr: Expression): FormulaCounter | null;

  /**
   * @return The placeholder of an empty formula, localized
   */
  protected abstract _placeholder(): string;

  /**
   * @return The step whose formula it is: Formula Help lists what that step's formulas can use
   */
  protected abstract _step(): FormulaStep;
}


/**
 * Renders the parts of a condition, each with a mark: whether it holds, doesn't, or isn't known yet.
 * @param $parts - The parts' elements, each with its part as its datum
 */
export function uiRenderRulePart($parts: D3Selection): void {
  type RulePart = NonNullable<FormulaTestResult['parts']>[number];
  const stateOf = (d: RulePart): string => (d.holds === null) ? 'waits' : d.holds ? 'holds' : 'fails';
  const MARKS: Record<string, string> = { holds: '✓', fails: '✗', waits: '…' };
  $parts
    .attr('class', (d: RulePart) => `rule-part ${stateOf(d)}`)
    .text((d: RulePart) => `${MARKS[stateOf(d)]} ${d.text}`);
}
