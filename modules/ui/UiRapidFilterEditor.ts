import { Expression } from '../lib/Expression.ts';
import { FilterFormula } from '../lib/FilterFormula.ts';
import { rapidRenderSampleNav } from './UiRapidSourceFields.ts';
import { rapidRenderTags } from './rapid_names.ts';
import { uiIcon } from './icon.ts';
import { UiModal } from './UiModal.ts';
import { UiRapidFormulaEditor } from './UiRapidFormulaEditor.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FormulaCounter, FormulaEditorOptions, FormulaTestResult } from './UiRapidFormulaEditor.ts';
import type { FormulaStep } from './UiRapidFormulaHelp.ts';
import type { OsmTags } from '../data/types.ts';
import type { RapidName, RapidTagRow } from './rapid_names.ts';


/** A feature to test a filter on: what its formula reads */
export interface FilterTestFeature {
  id: EntityID;
  tags: OsmTags;
  geometry: GeometryType;
}

/** What the editor shows: the filter, and what to test it on */
export interface FilterEditorOptions extends FormulaEditorOptions {
  /** The filter, or `null` for a new one */
  filterID: FilterID | null;
  /** What the user calls it */
  name: string;
  /** What it's for, in the user's words */
  description: string;
  /** The features in the view: the count at the bottom of Test Result tries the formula on them all */
  features: FilterTestFeature[];
  /** The feature that the test starts on, if it's one of them. Otherwise, it's the first that the filter matches */
  sampleID: EntityID | null;
}


/**
 * `UiRapidFilterEditor` is the formula editor (see `UiRapidFormulaEditor`) of a filter of the user's
 * own (see `FilterSystem` and `design/filter-system.md` section 7). On the left, in Environment, are
 * the `tags` and `geometry` of a feature in the view (a click puts one in the formula); on the
 * right, the filter's name and description, its formula, and whether the feature belongs to the
 * filter, part by part. The filter can be deleted here too. See `UiSectionMapFilters`.
 *
 * Events available:
 * - `save`:    Fires when the user presses OK, with the filter's `id` (none if it's new), `name`, `description` and `formula`
 * - `delete`:  Fires when the user deletes the filter, with its ID
 */
export class UiRapidFilterEditor extends UiRapidFormulaEditor<FilterEditorOptions> {
  /** The "Are you sure?" modal, while it's shown */
  public AreYouSureModal: UiModal | null;

  /** The filter that's edited, or `null` for a new one */
  protected _filterID: FilterID | null;
  /** The filter's name, as it's typed */
  protected _name: string;
  /** The filter's description, as it's typed */
  protected _description: string;
  /** The features to step through: those in the view that have tags */
  protected _samples: FilterTestFeature[];
  /** Which of them the test is on */
  protected _sampleIndex: number;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this._modalClass = 'modal-filter-rule';
    this._openNames.add('tags');
    this.AreYouSureModal = null;
    this._filterID = null;
    this._name = '';
    this._description = '';
    this._samples = [];
    this._sampleIndex = 0;
  }


  /**
   * Opens the editor for a filter, unless it's open already.
   * @param options - The filter, and what to test it on
   */
  public show(options: FilterEditorOptions): void {
    if (this.isShown) return;
    super.show(options);

    this.Modal?.once('close', () => this.AreYouSureModal?.close());
  }


  /**
   * Starts over: the filter's name and description, and the feature that the test is on.
   */
  protected _willShow(): void {
    const options = this._options!;
    this._filterID = options.filterID;
    this._name = options.name;
    this._description = options.description;
    this._samples = options.features.filter(feature => Object.keys(feature.tags).length);

    let index = this._samples.findIndex(feature => feature.id === options.sampleID);
    if (index === -1 && options.value.trim()) {
      const formula = this._formula(options.value);
      index = this._samples.findIndex(feature => formula.matches({ tags: { ...feature.tags }, geometry: feature.geometry }));
    }
    this._sampleIndex = Math.max(0, index);
  }


  /**
   * Renders the filter's name and description over its formula, and a button to delete it.
   * @param $content - The modal's content
   */
  protected _renderMore($content: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'filters.custom';  // prefix for text strings

    /* Name and Description */
    const $editor: D3Selection = $content.select('.rule-editor');
    if ($editor.select('.filter-fields').empty()) {
      const $$fields: D3EnterSelection = $editor
        .insert('div', '.rule-expression-label')
        .attr('class', 'filter-fields');

      for (const field of ['name', 'description']) {
        const $$field: D3EnterSelection = $$fields
          .append('label')
          .attr('class', `filter-field filter-${field}`);

        $$field
          .append('span')
          .attr('class', 'rule-label');

        $$field
          .append('input')
          .attr('class', `field-input filter-${field}-input`)
          .attr('type', 'text')
          .call(utilNoAuto);
      }

      $$fields.select('.filter-name-input')
        .on('input', (e: Event) => { this._name = (e.currentTarget as HTMLInputElement).value; });
      $$fields.select('.filter-description-input')
        .on('input', (e: Event) => { this._description = (e.currentTarget as HTMLInputElement).value; });
    }

    $editor.select('.filter-name .rule-label')
      .text(l10n.t(`${prefix}.name`));
    $editor.select('.filter-name-input')
      .attr('placeholder', l10n.t(`${prefix}.name_placeholder`))
      .property('value', this._name);
    $editor.select('.filter-description .rule-label')
      .text(l10n.t(`${prefix}.description`));
    $editor.select('.filter-description-input')
      .attr('placeholder', l10n.t(`${prefix}.description_placeholder`))
      .property('value', this._description);

    /* Delete (a new filter has nothing to delete) */
    const $buttons: D3Selection = $content.select('.modal-section.buttons');
    let $delete: D3Selection = $buttons.selectAll('.delete-button')
      .data(this._filterID ? [this._filterID] : []);

    const $$delete: D3EnterSelection = $delete
      .enter()
      .append('button')
      .attr('class', 'button delete-button action danger')
      .call(uiIcon('#fas-trash-can'))
      .on('click', () => this._clickedDelete());

    $$delete
      .append('div')
      .attr('class', 'button-label');

    $delete = $delete.merge($$delete);

    $delete.select('.button-label')
      .text(l10n.t(`${prefix}.delete.label`));

    this._renderAreYouSure();
  }


  /**
   * Asks whether to delete the filter: there's no way to get it back.
   */
  protected _clickedDelete(): void {
    const context = this.context;
    if (!this._filterID || this.AreYouSureModal?.isShown) return;

    this.AreYouSureModal = new UiModal(context, true /*isBlocking*/ ).show();
    this.AreYouSureModal.$modal!
      .attr('class', 'modal rapid-modal');
    this.AreYouSureModal.once('close', () => { this.AreYouSureModal = null; });

    this._renderAreYouSure();
    (this.AreYouSureModal.$content!.select('.cancel-button').node() as HTMLElement | null)?.focus();
  }


  /**
   * Renders the "Are you sure?" modal, if it's shown.
   */
  protected _renderAreYouSure(): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const $content: D3Selection | null | undefined = this.AreYouSureModal?.$content;
    const filterID = this._filterID;
    if (!$content || !filterID) return;

    const prefix = 'filters.custom.delete';  // prefix for text strings

    if ($content.select('.modal-heading').empty()) {
      $content
        .append('div')
        .attr('class', 'modal-section modal-heading')
        .append('h1')
        .attr('class', 'modal-heading-text');

      $content
        .append('div')
        .attr('class', 'modal-section modal-text');

      const $$buttons: D3EnterSelection = $content
        .append('div')
        .attr('class', 'modal-section buttons');

      $$buttons
        .append('button')
        .attr('class', 'button ok-button action danger')
        .call(uiIcon('#fas-trash-can'))
        .on('click', () => {
          this.close();   // (which closes this one too)
          this.emit('delete', filterID);
        })
        .append('div')
        .attr('class', 'button-label');

      $$buttons
        .append('button')
        .attr('class', 'button cancel-button action')
        .on('click', () => this.AreYouSureModal?.close())
        .append('div')
        .attr('class', 'button-label');
    }

    $content.select('.modal-heading-text')
      .text(l10n.t(`${prefix}.heading`));
    $content.select('.modal-text')
      .text(l10n.t(`${prefix}.instructions`, { name: filters.displayName(filterID) }));
    $content.select('.ok-button .button-label')
      .text(l10n.t(`${prefix}.ok`));
    $content.select('.cancel-button .button-label')
      .text(l10n.t(`${prefix}.cancel`));
  }


  /**
   * Renders which feature in the view the formula is tested on, with buttons to step through them.
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  protected _renderNav($parent: D3Selection): void {
    const context = this.context;

    const total = this._samples.length;
    rapidRenderSampleNav(context, $parent, { total: total, loaded: total, sampleIndex: this._sampleIndex }, (index: number) => {
      this._sampleIndex = index;
      this.render();
    });
  }


  /**
   * @return `tags` and `geometry`, of the feature that the formula is tested on
   */
  protected _variables(): RapidName[] {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const sample = this._sample();
    return [{
      name: 'tags',
      hint: sample ? undefined : l10n.t('filters.custom.no_tags'),
      render: ($parent: D3Selection) => {
        if (!sample) return;
        const onInsert = (key: string): void => this._insert(Expression.fieldReference(key, 'tags'));
        rapidRenderTags(context, $parent, sample.tags, [], this._options?.isLocked ? null : onInsert);
      }
    }, {
      name: 'geometry',
      value: sample?.geometry ?? ''
    }];
  }


  /**
   * @return The lists only: a filter's formula has no lookup tables (they turn a dataset's fields into tags)
   */
  protected _groups(): Array<'lists' | 'tables'> {
    return ['lists'];
  }


  /**
   * @return The feature that the formula is tested on, if there is one
   */
  protected _sample(): FilterTestFeature | undefined {
    return this._samples[this._sampleIndex];
  }


  /**
   * Marks the tags that the formula reads, as it's written.
   * @param expr - The formula, parsed, or `null` while it's empty or can't be read
   */
  protected _updateInputs(expr: Expression | null): void {
    const keys = new Set<string>(expr?.reads.tags);
    this.Modal?.$content?.selectAll('.rule-name-body .tree-row.leaf:not(.nested)')
      .classed('related', (d: RapidTagRow) => keys.has(d.key));
  }


  /**
   * Parses a formula as `FilterSystem` does.
   * @param  value - The formula
   * @return The filter's formula
   */
  protected _formula(value: string): FilterFormula {
    const context = this.context;
    const filters = context.systems.filters!;
    return new FilterFormula(value, filters.environment);
  }


  /**
   * Parses a formula, as the filter does.
   * @param  value - The formula
   * @return The expression
   */
  protected _parse(value: string): Expression {
    return this._formula(value).expression;
  }


  /**
   * Tests the formula on the feature on the left: whether it belongs to the filter, and whether each
   * part of the formula holds for it.
   * @param  expr - The formula, parsed (without an error)
   * @return Whether it matches, or `null` with no feature to test it on
   */
  protected _test(expr: Expression): FormulaTestResult | null {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const sample = this._sample();
    if (!sample) return null;

    const prefix = 'filters.custom.result';  // prefix for text strings
    // (a copy of the tags, so nothing is kept for the feature, see `Expression.evaluate`)
    const values = { tags: { ...sample.tags }, geometry: sample.geometry };
    const parts = expr.conjuncts().map(part => ({ text: part.text, holds: this._formula(part.text).matches(values) }));
    const shown = (parts.length > 1) ? parts : [];

    let result: unknown;
    try {
      result = expr.evaluate(values);
    } catch (err) {
      const error = (err instanceof Error) ? err.message.split('\n')[0] : String(err);
      return { text: l10n.t(`${prefix}.fails`, { error: error }), status: 'error', parts: shown };
    }
    if (result === true) {
      return { text: l10n.t(`${prefix}.matches`), status: 'holds', parts: shown };
    } else if (result === false) {
      return { text: l10n.t(`${prefix}.not_matches`), status: 'fails', parts: shown };
    } else {
      return { text: l10n.t(`${prefix}.not_boolean`), status: 'error', parts: shown };
    }
  }


  /**
   * Returns what tries the formula on every feature in the view: how many belong to the filter.
   * @param  expr - The formula, parsed (without an error)
   * @return The counter, or `null` with no features
   */
  protected _counter(expr: Expression): FormulaCounter | null {
    const features = this._options!.features;
    if (!features.length) return null;

    return {
      kind: 'filter',
      total: features.length,
      test: (index: number) => {
        const { tags, geometry } = features[index];
        try {
          return (expr.evaluate({ tags: { ...tags }, geometry: geometry }) === true) ? 'hit' : 'miss';
        } catch {
          return 'failed';
        }
      }
    };
  }


  /**
   * Returns `true` if the filter can be saved: it needs a formula that can be read.
   * @param  expr - The formula, parsed, or `null` while it's empty or can't be read
   * @return `true` if OK can be pressed
   */
  protected _canSave(expr: Expression | null): boolean {
    return !!expr;
  }


  /**
   * Hands the filter over, when the user presses OK.
   * @param value - The formula
   */
  protected _save(value: string): void {
    this.emit('save', {
      id: this._filterID ?? undefined,
      name: this._name.trim(),
      description: this._description.trim(),
      formula: value.trim()
    });
  }


  /**
   * @return The placeholder of an empty formula, localized
   */
  protected _placeholder(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t('filters.custom.placeholder');
  }


  /**
   * @return What the formula is for: a filter
   */
  protected _step(): FormulaStep {
    return 'filter';
  }
}
