import { cleanLeavesOut } from '../geo/clean.ts';
import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { rapidRenderHelp } from './UiRapidDatasetStep.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { FieldNode, SourceFieldsOptions } from './UiRapidSourceFields.ts';
import type { RapidDataDictionary, RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';

/** What the editor shows: the rule, and what to try it on */
export interface RuleEditorOptions {
  /** The editor's heading, localized */
  heading: string;
  /** The rule's f(x) */
  value: string;
  /** `true` if the rule can't be changed (it can still be read) */
  isLocked: boolean;
  /** Why it can't be changed, localized, or `null` */
  lockedNote: string | null;
  /**
   * Parses the f(x), and applies the rule, as the dataset's mapping does. `null` for a condition of
   * the Clean step that leaves features out, which is parsed and tried as that step does (see `cleanLeavesOut`).
   */
  dict: RapidDataDictionary | null;
  /** The features that the rule is tried on */
  features: GeoJSONData[];
  /** How many features are loaded (more than `features`, if only the first of them are tried) */
  loaded: number;
  /** While there are no features: whether data is loading, or failed to load (see `SourceFieldsOptions`) */
  loadState: SourceFieldsOptions['loadState'];
  /** Which of them the test starts from */
  sampleIndex: number;
}


/**
 * `UiRapidTransformRuleEditor` is where one rule of the Transform step is written, on top of the
 * Dataset Settings screen. Left to right, as the data goes: the source fields, as the screen
 * under it shows them (a click puts one in the f(x)), then the rule's f(x), and a test of the
 * rule: the values of the fields it reads (from the feature shown, and they can be changed), and
 * the tags it gives them. See `UiRapidDatasetTransform`.
 *
 * It also edits a condition of the Clean step that leaves features out (see `UiRapidDatasetClean`):
 * then the test says whether the feature is left out.
 *
 * Events available:
 * - `save`:    Fires when the user presses OK, with the rule's f(x)
 * - `sample`:  Fires with the index of the feature to show, from the buttons of the source fields
 * - `load`:    Fires when the user asks to load some data, while there's none
 */
export class UiRapidTransformRuleEditor extends EventEmitter {
  public context: Context;
  public Modal: UiModal | null;
  /** The tree of the loaded features' fields (a tree of its own, with its own fields opened) */
  public SourceFields: UiRapidSourceFields;

  /** What the editor shows, while it's open */
  protected _options: RuleEditorOptions | null;
  /** The f(x) as it's written (it's kept until OK or Cancel) */
  protected _value: string;
  /** The values that the rule is tested on, as they're typed, by field (see `_testSource`) */
  protected _testValues: Map<string, string>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this.Modal = null;
    this.SourceFields = new UiRapidSourceFields(context);
    this._options = null;
    this._value = '';
    this._testValues = new Map<string, string>();

    this.close = this.close.bind(this);

    this.SourceFields.on('change', () => this.render());
    this.SourceFields.on('insert', (d: FieldNode) => this._insert(d.path));
    this.SourceFields.on('load', () => { this.emit('load'); });
    this.SourceFields.on('sample', (index: number) => {
      this.update({ sampleIndex: index });
      this.emit('sample', index);
    });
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
    this._testValues.clear();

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
   * Shows what changed on the screen under the editor (the features, the feature shown), keeping
   * the rule as it's written. Another feature starts the test over from its values.
   * @param options - What changed
   */
  public update(options: Partial<Omit<RuleEditorOptions, 'value'>>): void {
    if (!this._options) return;
    if (options.sampleIndex !== undefined && options.sampleIndex !== this._options.sampleIndex) {
      this._testValues.clear();
    }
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
    const conditionPrefix = 'rapid_dataset_settings.clean.leave_out';  // prefix for the strings of a condition
    const isCondition = !options.dict;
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

    // Left to right: the source fields, then the rule and its test.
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
      .attr('class', 'rule-fields');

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

    // The test: values going in, then the tags coming out
    const $$testHead: D3EnterSelection = $$editor
      .append('div')
      .attr('class', 'rule-test-head');

    $$testHead
      .append('label')
      .attr('class', 'rule-label rule-test-source-label');

    $$testHead
      .append('a')
      .attr('href', '#')
      .attr('class', 'rule-test-reset')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._testValues.clear();
        this._renderResult();
      });

    $$editor
      .append('div')
      .attr('class', 'rule-test-fields');

    $$editor
      .append('label')
      .attr('class', 'rule-label rule-test-result-label');

    $$editor
      .append('div')
      .attr('class', 'rule-result');

    $$editor
      .append('div')
      .attr('class', 'rule-count');

    // Under everything, what a rule can be
    $$body
      .append('div')
      .attr('class', 'rule-help-wrap');

    $body = $body.merge($$body);

    $body.select('.rule-locked')
      .classed('hide', !options.lockedNote)
      .text(options.lockedNote ?? '');
    $body.select('.rule-expression-label')
      .text(l10n.t(`${prefix}.value`));
    $body.select('.rule-expression')
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t(isCondition ? `${conditionPrefix}.placeholder` : 'rapid_dataset_settings.transform.fields.value.placeholder'))
      .property('value', this._value);
    $body.select('.rule-test-source-label')
      .text(l10n.t(`${prefix}.test_source`));
    $body.select('.rule-test-reset')
      .classed('hide', !options.features[options.sampleIndex])
      .attr('title', l10n.t(`${prefix}.test_reset_title`, { n: options.sampleIndex + 1 }))
      .text(l10n.t(`${prefix}.test_reset`, { n: options.sampleIndex + 1 }));
    $body.select('.rule-test-result-label')
      .text(l10n.t(`${prefix}.test_result`));
    $body.select('.rule-side-heading')
      .text(l10n.t('rapid_dataset_settings.transform.sources.heading'));
    $body.select('.rule-fields-hint')
      .classed('hide', isLocked)
      .text(l10n.t(`${prefix}.fields`));

    // The source fields, as the screen under it shows them: a click adds one to the Rule Definition.
    const sourceOptions = this._sourceOptions();
    this.SourceFields.renderNav($body.select('.rule-side-tools'), sourceOptions);
    this.SourceFields.renderTree($body.select('.rule-fields'), sourceOptions);

    // What the f(x) can be
    rapidRenderHelp(context, $body.select('.rule-help-wrap'), 'rule-help', isCondition ? [
      `${conditionPrefix}.rule.help`
    ] : [
      'rapid_dataset_settings.transform.help.value',
      'rapid_dataset_settings.transform.help.condition',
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
   * Returns what the source fields show: the features' fields, with the values of the feature
   * shown, and the fields that the rule reads marked.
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
      actions: 'insert',
      isLocked: options.isLocked,
      isMarked: (d: FieldNode) => this._reads(d)
    };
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
    if (expr.error || !expr.fields.includes(d.field)) return false;
    return !d.depth || value.includes(d.path);
  }


  /**
   * Parses an f(x): a transform rule's by the dataset's mapping, and a condition as the Clean step does.
   * @param  value - The f(x)
   * @return The expression
   */
  protected _parse(value: string): Expression {
    const dict = this._options?.dict;
    return dict ? dict.expression(value) : new Expression(value);
  }


  /**
   * Puts a field in the Rule Definition, where the cursor is.
   * @param path - How the rule names the field
   */
  protected _insert(path: string): void {
    const textarea = this.Modal?.$content?.select('.rule-expression').node() as HTMLTextAreaElement | null | undefined;
    if (!textarea || textarea.disabled) return;
    textarea.setRangeText(path, textarea.selectionStart, textarea.selectionEnd, 'end');
    textarea.focus();
    textarea.dispatchEvent(new Event('input'));
  }


  /**
   * Returns the value that a field of the feature shown has, as text to test the rule with: text as
   * it is, a number by its digits, and a group or a list as JSON.
   * @param  field - The field
   * @return The text (empty if the feature doesn't have the field)
   */
  protected _sampleText(field: string): string {
    const options = this._options;
    const val = options?.features[options.sampleIndex]?.properties[field];
    if (val === null || val === undefined) return '';
    return (typeof val === 'object') ? JSON.stringify(val) : String(val);
  }


  /**
   * Returns the values that the rule is tested on: the fields it reads, each as typed in the test
   * (or as the feature shown has it, until it's changed). A field left empty isn't there. A field
   * whose value is a number in the feature stays a number while it's typed as one.
   * @param  fields - The fields the rule reads
   * @return The source values
   */
  protected _testSource(fields: string[]): Record<string, unknown> {
    const options = this._options;
    const sample = options?.features[options.sampleIndex];
    const source: Record<string, unknown> = {};

    for (const field of fields) {
      const text = this._testValues.get(field) ?? this._sampleText(field);
      if (text === '') continue;
      const original = sample?.properties[field];
      if (typeof original === 'number' && text.trim() !== '' && isFinite(Number(text))) {
        source[field] = Number(text);
      } else if (typeof original === 'boolean' && (text === 'true' || text === 'false')) {
        source[field] = (text === 'true');
      } else {
        source[field] = text;   // (text that holds JSON is read as JSON, see `Expression`)
      }
    }
    return source;
  }


  /**
   * Renders what the rule gives, as it's written: whether its f(x) can be read (and a warning for a
   * tag's key that isn't in quotes), the source fields it reads, the values it's tested on and the
   * tags it gives them, and how many of the loaded features it gives a tag to. (For a condition,
   * whether it leaves the feature out, and how many of the loaded features it leaves out.)
   */
  protected _renderResult(): void {
    const options = this._options;
    const $content: D3Selection | null | undefined = this.Modal?.$content;
    if (!options || !$content) return;

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const features = options.features;
    const value = this._value.trim();
    const expr = value ? this._parse(value) : null;
    const isValid = !!expr && !expr.error;

    // The fields it reads, each with a value to test it on
    const fields = isValid ? expr.fields : [];
    const $fields: D3Selection = $content.select('.rule-test-fields');

    let $rows: D3Selection = $fields.selectAll('.rule-test-row')
      .data(fields, (d: string) => d);

    $rows.exit()
      .remove();

    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('div')
      .attr('class', 'rule-test-row');

    $$rows
      .append('span')
      .attr('class', 'rule-test-key');

    $$rows
      .append('textarea')
      .attr('class', 'field-input rule-test-value')
      .attr('rows', '2')
      .attr('spellcheck', 'false')
      .call(utilNoAuto)
      .on('input', (e: Event, field: string) => {
        this._testValues.set(field, (e.currentTarget as HTMLTextAreaElement).value);
        this._renderResult();
      });

    $rows = $rows.merge($$rows).order();

    $rows.select('.rule-test-key')
      .text((field: string) => field);
    $rows.select('.rule-test-value')
      .attr('placeholder', l10n.t(`${prefix}.rule.test_missing`))
      .each((field: string, i: number, nodes: ArrayLike<HTMLTextAreaElement>) => {
        const node = nodes[i];
        if (node === document.activeElement) return;   // (leave what's being typed alone)
        node.value = this._testValues.get(field) ?? this._sampleText(field);
      });

    this._renderNote($fields, 'rule-test-none', (isValid && !fields.length) ? l10n.t(`${prefix}.rule.test_none`) : null);

    // What it gives those values: tags, or whether the feature is left out
    const tried = (isValid ? this._try(expr, fields) : null);

    $content.select('.rule-expression')
      .classed('invalid', !!expr?.error);
    $content.select('.rule-error')
      .classed('hide', !expr?.error)
      .text(expr?.error ?? '');

    $content.select('.rule-result')
      .classed('error', !!tried?.isError)
      .classed('nothing', !tried || tried.isNothing)
      .text(tried?.text ?? '');

    // The source fields that it reads, as it's written
    $content.selectAll('.rule-fields .tree-row')
      .classed('related', (d: FieldNode) => this._reads(d));

    const countID = options.dict ? `${prefix}.rule.count` : 'rapid_dataset_settings.clean.leave_out.rule.count';
    $content.select('.rule-count')
      .text((tried && features.length) ? l10n.t(countID, { given: tried.given.toLocaleString(l10n.localeCode), total: features.length.toLocaleString(l10n.localeCode) }) : '');
  }


  /**
   * Tries the f(x) on the values it's tested on, and on each of the features: a rule gives tags,
   * and a condition leaves a feature out when it's true (a condition that fails for a feature, or
   * gives something other than `true`, keeps it, as `cleanLeavesOut` does).
   * @param  expr - The f(x), parsed (without an error)
   * @param  fields - The fields it reads
   * @return What it gives the test values, localized, whether that's an error or nothing, and how
   *   many of the features it gives a tag to (or leaves out)
   */
  protected _try(expr: Expression, fields: string[]): { text: string, isError: boolean, isNothing: boolean, given: number } {
    const options = this._options!;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const dict = options.dict;
    const features = options.features;
    const source = this._testSource(fields);

    // A condition of the Clean step
    if (!dict) {
      const prefix = 'rapid_dataset_settings.clean.leave_out.rule';  // prefix for text strings
      const given = features.reduce((count, feature) => count + (cleanLeavesOut([expr], feature.properties) ? 1 : 0), 0);
      let result: unknown;
      try {
        result = expr.evaluate({ source: source });
      } catch (err) {
        const error = (err instanceof Error) ? err.message.split('\n')[0] : String(err);
        return { text: l10n.t(`${prefix}.fails`, { error: error }), isError: true, isNothing: false, given: given };
      }
      if (result === true) {
        return { text: l10n.t(`${prefix}.leaves_out`), isError: false, isNothing: false, given: given };
      } else if (result === false || result === null) {
        return { text: l10n.t(`${prefix}.keeps`), isError: false, isNothing: true, given: given };
      } else {
        return { text: l10n.t(`${prefix}.not_boolean`), isError: true, isNothing: false, given: given };
      }
    }

    // A rule of the Transform step
    const prefix = 'rapid_dataset_settings.transform.result';  // prefix for text strings
    const transform: RapidDataTransform = { order: 0, value: expr.text };
    let given = 0;
    for (const feature of features) {
      const result = dict.applyRow(transform, feature.properties);
      if (Object.keys(result.tags).length || result.removes?.length) given++;
    }

    const result: RapidTransformResult = dict.applyRow(transform, source);
    if (result.error) {
      return { text: result.error, isError: true, isNothing: false, given: given };
    } else if (result.missing) {
      return { text: l10n.t(`${prefix}.missing`, { field: result.missing }), isError: false, isNothing: true, given: given };
    }
    const lines = Object.entries(result.tags).map(([k, v]) => `${k}=${v}`);
    for (const k of result.removes ?? []) {
      lines.push(l10n.t(`${prefix}.removes`, { key: k }));
    }
    return { text: lines.join('\n') || l10n.t(`${prefix}.nothing`), isError: false, isNothing: !lines.length, given: given };
  }


  /**
   * Renders a note, or takes it away.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param className - A class for the note
   * @param text - The note's text, localized, or `null` for no note
   */
  protected _renderNote($parent: D3Selection, className: string, text: string | null): void {
    $parent.selectAll(`.${className}`)
      .data(text ? [text] : [])
      .join('div')
      .attr('class', `rule-note ${className}`)
      .text(d => d);
  }
}
