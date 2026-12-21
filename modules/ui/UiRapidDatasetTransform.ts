import { Expression } from '../lib/Expression.ts';
import { RapidDataDictionary } from '../lib/RapidDataDictionary.ts';
import { RapidLookupTable } from '../lib/RapidLookupTable.ts';
import { rapidAppendMoveActions, rapidMoveRow, rapidUpdateMoveActions } from './UiRapidRulesTable.ts';
import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidLookupTableEditor } from './UiRapidLookupTableEditor.ts';
import { UiRapidSourceFields } from './UiRapidSourceFields.ts';
import { UiRapidTransformRuleEditor } from './UiRapidTransformRuleEditor.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { LookupTableEditorOptions } from './UiRapidLookupTableEditor.ts';
import type { RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';
import type { FieldNode, SourceFieldsOptions } from './UiRapidSourceFields.ts';


/**
 * We create a "partial" type because on this screen the values may not be filled in completely.
 * The 'order' and 'uuid' fields are guaranteed by running the transforms through `check` */
interface PartialDataTransform extends Partial<RapidDataTransform> {
  /** Unique row identifier for the html table */
  uuid?:  string | undefined;
}

/**
 * Information about the transforms, along with information about whether
 * the field values are all present and have passed validation.
 */
export interface TransformInfo {
  /* `true` if we can continue (no errors), false if not */
  isOk: boolean
  /* `true` if this is a "default" dictionary that simply copies all source data to target tags */
  isDefault: boolean
  /* The transforms, in order (without empty rows). None means the dataset has no data dictionary. */
  transforms: RapidDataTransform[];
  /* The lookup tables that were changed or made, to save */
  tables: RapidLookupTable[];
  /* The user's lookup tables that were deleted, to delete */
  deletedTables: TableID[];
  /* The user's saved lookup tables that were renamed: for each, the ID it's saved under and its new ID */
  renamedTables: Array<[TableID, TableID]>;
}

/** What a rule gives, for the sample feature and for the features tried (see `_results`) */
interface RowResult {
  /** What it gives the sample feature */
  sample: RapidTransformResult | null;
  /** How many of the features tried it gives a tag to */
  given: number;
}

/** A tag that the rules give the sample feature, and the rule that gave it (the last to set it) */
interface OutTag {
  key: string;
  value: string;
  /** The rule's uuid */
  uuid: string;
}

// How many values a lookup table gets from the loaded features at once
const MAX_TABLE_VALUES = 200;


/**
 * `UiRapidDatasetTransform` is the Transform step of the Dataset Settings screen: the rules that
 * say how the dataset's attributes become OSM tags (its data dictionary, see `RapidDataDictionary`
 * and `design/transform.md`). It's three columns, left to right as the data goes:
 * - Sources: the fields that the loaded data has, as a tree that opens into the ones holding JSON,
 *   with the values of one loaded feature (buttons step through them)
 * - Rules: each reads some source fields, and computes with its f(x) a map of the tags it gives.
 *   The f(x) is written in an editor of its own, opened from the rule.
 * - Preview: the tags that the rules give that feature
 * With the pointer over a field, a rule or a tag, the others it's connected to are marked.
 * Under them are the lookup tables, each edited in an editor of its own.
 * Only a custom dataset's rules can be changed.
 */
export class UiRapidDatasetTransform extends UiRapidDatasetStep {

  /** A copy of the dataset dictionary transforms */
  protected _transforms: PartialDataTransform[];
  /** Works out what the rules give, as they are on this screen (it keeps their expressions parsed) */
  protected _dict: RapidDataDictionary;
  /** Which of the loaded features the Preview shows */
  protected _sampleIndex: number;

  /** The tree of the loaded features' fields, in Source Fields */
  public SourceFields: UiRapidSourceFields;
  /** The editor of a rule's f(x), and the rule it's open for (`null` for a new rule) */
  public RuleEditor: UiRapidTransformRuleEditor;
  protected _ruleUUID: string | null;
  /** The editor of a lookup table, which also keeps the changes to the tables until they're saved */
  public TableEditor: UiRapidLookupTableEditor;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'transform');
    this._transforms = [];
    this._dict = new RapidDataDictionary(context);
    this._sampleIndex = 0;

    this.SourceFields = new UiRapidSourceFields(context);
    this.RuleEditor = new UiRapidTransformRuleEditor(context);
    this._ruleUUID = null;
    this.TableEditor = new UiRapidLookupTableEditor(context);
    this._dict.tableOverrides = this.TableEditor.tables;   // (the rules give the tags of the tables as they're changed)

    this.SourceFields.on('change', () => { this.emit('change'); });
    this.SourceFields.on('sample', (index: number) => this._showSample(index));
    this.SourceFields.on('hover', (node: HTMLElement, d: FieldNode | null) => this._highlight(node, d ? { source: d } : null));
    this.SourceFields.on('load', () => this._loadSomeData());
    this.RuleEditor.on('save', (value: string) => this._saveRule(value));
    this.RuleEditor.on('sample', (index: number) => this._showSample(index));
    this.RuleEditor.on('load', () => this._loadSomeData());
    this.TableEditor.on('change', () => { this.emit('change'); });
    this.TableEditor.on('rename', (oldID: TableID, newID: TableID) => this._renameTables(oldID, newID));
  }


  /**
   * Starts over: copies the dataset's transforms, before any changes, and forgets the changes to
   * the lookup tables.
   */
  public reset(): void {
    const orig = this.dataset?.dictionary?.transforms;
    this._transforms = (orig ? structuredClone(orig) : []);
    this._sampleIndex = 0;
    this.SourceFields.reset();
    this._stopLoading();
    this.RuleEditor.close();
    this.TableEditor.reset();
  }


  /**
   * Checks the transforms: puts the rows in order, and checks that each row's expression can be
   * parsed. A row with no expression is left out of the result (it's one the user hasn't filled in).
   * @return a TransformInfo result set
   */
  public check(): TransformInfo {
    // Sort the rows by order ascending, then check each row.
    let counter = 0;
    let isOk = true;
    const transforms: RapidDataTransform[] = [];
    const rows = this._transforms   // sort in-place, send unordered rows to the end
      .sort((a: PartialDataTransform, b: PartialDataTransform) => (a.order ?? 9999) - (b.order ?? 9999));

    for (const row of rows) {
      // recompute order
      row.order = counter++;

      // generate row uuid
      if (!row.uuid) {
        row.uuid = crypto.randomUUID().slice(0, 8);
      }

      const value = row.value?.trim();
      if (!value) continue;
      if (this._dict.expression(value).error) {
        isOk = false;
      }
      transforms.push({ order: row.order, value: value });
    }

    // Is this a "default" data dictionary (one that copies source attributes directly to target tags)?
    const isDefault = (transforms.length === 1 && RapidDataDictionary.isCopy(transforms[0]));

    return {
      isOk: isOk && this.TableEditor.isOk,
      isDefault: isDefault,
      transforms: transforms,
      tables: this.TableEditor.changedTables(),
      deletedTables: this.TableEditor.deletedTableIDs(),
      renamedTables: this.TableEditor.renamedTables()
    };
  }


  /**
   * Returns how the step is set up now, for its box in the flow chart.
   * @return The step's status
   */
  public status(): DatasetStepStatus {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.summary';  // prefix for text strings
    const info = this.check();
    const n = info.transforms.length;

    let summary: string;
    if (!n) {
      summary = l10n.t(`${prefix}.none`);
    } else if (info.isDefault) {
      summary = l10n.t(`${prefix}.default`);
    } else {
      summary = l10n.t(`${prefix}.rows`, { n: n });
    }
    return { isOk: info.isOk, isOff: !n, summary: summary };
  }


  /**
   * Renders the step's panel.
   * (The screen hands over the selection on every render: see `UiRapidDatasetStep.render`.)
   * @param $parent - Parent D3Selection that this content should render itself into
   */
  public render($parent: D3Selection): void {
    const ds = this.dataset;
    if (!ds) return;   // need a dataset to do anything

    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const isLocked = !ds.custom;     // Can only change these details for custom datasets

    // Check the transforms (this puts them in order).
    const info = this.check();
    this._dict.transforms = info.transforms;

    const features = this._triedFeatures();
    if (this._sampleIndex >= features.length) this._sampleIndex = 0;
    const results = this._results(features);

    let $transform: D3Selection = $parent.selectAll('.dataset-transform')
      .data([0]);

    // enter
    const $$transform: D3EnterSelection = $transform
      .enter()
      .append('div')
      .attr('class', 'dataset-step dataset-transform');

    $$transform
      .call(this._renderAbout);

    $$transform
      .append('div')
      .attr('class', 'transform-instructions-wrap');

    // Left to right, as the data goes: what's there, what's done to it, what comes out.
    // The lookup tables that the rules use are under the rules.
    const $$columns: D3EnterSelection = $$transform
      .append('div')
      .attr('class', 'transform-columns');

    let $$stack: D3EnterSelection | null = null;
    for (const column of ['sources', 'rules', 'tables', 'preview']) {
      let $$into: D3EnterSelection = $$columns;
      if (column === 'rules' || column === 'tables') {
        $$stack ??= $$columns
          .append('div')
          .attr('class', 'transform-stack');
        $$into = $$stack!;
      }

      const $$column = $$into
        .append('div')
        .attr('class', `transform-column transform-${column}`);

      const $$head = $$column
        .append('div')
        .attr('class', 'transform-column-head');

      $$head
        .append('h4')
        .attr('class', 'transform-column-heading');

      $$head
        .append('div')
        .attr('class', 'transform-column-tools');

      $$column
        .append('div')
        .attr('class', 'transform-column-body');
    }

    // update
    $transform = $transform.merge($$transform);

    $transform
      .call(this._renderAbout);
    $transform.select('.step-about').selectAll('.transform-intro')
      .data([0])
      .join('p')
      .attr('class', 'step-instructions transform-intro')
      .text(l10n.t(`${prefix}.intro`));

    const $instructionsWrap: D3Selection = $transform.selectAll('.transform-instructions-wrap');
    $instructionsWrap.html('');  // clear
    if (isLocked) {
      $instructionsWrap
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.locked`, { name: rapidServiceName(context, ds.serviceID) }));
    }

    for (const column of ['sources', 'rules', 'preview']) {
      $transform.select(`.transform-${column} .transform-column-heading`)
        .text(l10n.t(`${prefix}.${column}.heading`));
    }
    $transform.select('.transform-tables .transform-column-heading')
      .text(l10n.t(`${prefix}.tables.list_heading`));

    const sourceOptions = this._sourceOptions(features, isLocked);
    const $sources: D3Selection = $transform.select('.transform-sources .transform-column-body');
    this.SourceFields.renderNav($transform.select('.transform-sources .transform-column-tools'), sourceOptions);
    this.SourceFields.renderTree($sources, sourceOptions);
    this._renderRules($transform.select('.transform-rules .transform-column-body'), features, results, info, isLocked);
    this._renderPreview($transform.select('.transform-preview .transform-column-body'), features, results);
    this._renderTableList($transform.select('.transform-tables .transform-column-body'), features, isLocked);

    // The editors of a rule's f(x) and of a lookup table show what changed here too.
    if (this.RuleEditor.isShown) {
      this.RuleEditor.update({ dict: this._dict, features: features, allFeatures: this._loaded(), loaded: sourceOptions.loaded, loadState: sourceOptions.loadState, sampleIndex: this._sampleIndex });
    }
    this.TableEditor.update(this._tableOptions());
  }


  /**
   * Returns which rules read each source field by name (see `_readAll` for those that read them all).
   * @return The orders of the rules that read each field, by the field
   */
  protected _readBy(): Map<string, number[]> {
    const readBy = new Map<string, number[]>();
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (!value) continue;
      for (const field of this._dict.expression(value).fields) {
        const orders = readBy.get(field) ?? [];
        orders.push(row.order ?? 0);
        readBy.set(field, orders);
      }
    }
    return readBy;
  }


  /**
   * Returns which rules read every source field: those that read the whole of `source`, like the
   * rule that copies every field (`source`).
   * @return The orders of the rules
   */
  protected _readAll(): number[] {
    const orders: number[] = [];
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (value && this._readsAll(value)) orders.push(row.order ?? 0);
    }
    return orders;
  }


  /**
   * Returns `true` if a rule's formula reads every source field (the whole of `source`).
   * @param  value - The formula
   * @return `true` if it does
   */
  protected _readsAll(value: string): boolean {
    const expr = this._dict.expression(value);
    return !expr.error && expr.wholeMaps.has('source');
  }


  /**
   * Shows the values of another of the loaded features, in Source Fields and in the rule's editor,
   * and its tags in Preview.
   * @param index - Which of the features
   */
  protected _showSample(index: number): void {
    this._sampleIndex = index;
    this.emit('change');
  }


  /**
   * Returns what Source Fields shows: the features' fields, with the values of the feature shown,
   * and the rules that read each.
   * @param  features - The features that the rules are tried on
   * @param  isLocked - `true` if the rules can't be changed
   * @return The options for `UiRapidSourceFields`
   */
  protected _sourceOptions(features: GeoJSONData[], isLocked: boolean): SourceFieldsOptions {
    return {
      features: features,
      loaded: this._loadedCount(features),
      loadState: this._loadState(),
      sampleIndex: this._sampleIndex,
      readBy: this._readBy(),
      readAll: this._readAll(),
      showCounts: true,
      canInsert: false,
      isLocked: isLocked
    };
  }


  /**
   * Renders Rules: a line on how they work, then for each, its order, the fields it reads, a button
   * that opens its f(x), and the tags it gives. With no rules, it offers ways to start.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rules are tried on
   * @param results - What each rule gives, by its uuid (see `_results`)
   * @param info - The rules, as checked
   * @param isLocked - `true` if the rules can't be changed
   */
  protected _renderRules($parent: D3Selection, features: GeoJSONData[], results: Map<string, RowResult>, info: TransformInfo, isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const transforms = this._transforms;
    const hasRules = transforms.length > 0;
    const columns = ['order', 'sources', 'value', 'tags'];

    $parent.selectAll('.rules-about')
      .data([0])
      .join(enter => enter.insert('p', ':first-child'))
      .attr('class', 'rules-about')
      .text(l10n.t(`${prefix}.rules.about`));

    // With no rules, ways to start.
    const $empty: D3Selection = $parent.selectAll('.rules-empty')
      .data([0])
      .join('div')
      .attr('class', 'rules-empty');
    $empty.html('');  // clear (makes control flow and localization easier)

    if (!hasRules) {
      $empty
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.is_missing`));

      if (!isLocked) {
        $empty
          .append('div')
          .text(l10n.t(`${prefix}.add_transform`));

        const $list: D3Selection = $empty
          .append('ul');

        $list
          .append('li')
          .append('a')
          .attr('href', '#')
          .attr('class', 'transform-create-default')
          .on('click', (e: PointerEvent) => {
            e.preventDefault();
            this._createDefault();
            this.emit('change');
          })
          .text(l10n.t(`${prefix}.default_transform`));

        $list
          .append('li')
          .append('a')
          .attr('href', '#')
          .attr('class', 'transform-create-each')
          .classed('disabled', !features.length)
          .on('click', (e: PointerEvent) => {
            e.preventDefault();
            this._createForEachField();
            this.emit('change');
          })
          .text(l10n.t(`${prefix}.for_each_field`));

        $empty
          .append('div')
          .text(l10n.t(`${prefix}.one_by_one`));
      }
    } else if (info.isDefault) {
      $empty
        .append('p')
        .text(l10n.t(`${prefix}.is_default`));
    }

    let $table: D3Selection = $parent.selectAll('.transform-table')
      .data((hasRules || !isLocked) ? [0] : []);

    // exit
    $table.exit()
      .remove();

    // enter
    const $$table: D3EnterSelection = $table.enter()
      .append('table')
      .attr('class', 'transform-table');

    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of columns) {
      $$headRow
        .append('th')
        .attr('class', `transform-${column}` + ((column === 'order' || column === 'value') ? ' shrink' : ''));
    }

    if (!isLocked) {
      $$headRow
        .append('th')
        .attr('class', 'transform-actions shrink');
    }

    $$table
      .append('tbody');

    // update
    $table = $table.merge($$table);

    $table
      .classed('disabled', isLocked)
      .classed('hide', !hasRules && isLocked);
    $table.select('thead')
      .style('display', hasRules ? '' : 'none');

    for (const column of columns) {
      $table.selectAll(`thead th.transform-${column}`)
        .text(l10n.t(`${prefix}.fields.${column}.label`));
    }

    // Under the table, links to add a rule, add the copy rule, or remove them all, if not locked.
    let $links: D3Selection = $parent.selectAll('.rules-actions')
      .data(isLocked ? [] : [0]);

    $links.exit()
      .remove();

    const $$links: D3EnterSelection = $links.enter()
      .append('div')
      .attr('class', 'rules-actions');

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'transform-add-more')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._openRule(null);
      });

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'transform-add-copyall')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        if (this._transforms.some(row => RapidDataDictionary.isCopy(row))) return;
        this._transforms.unshift({ order: -1, value: 'source' });   // (first, so the other rules override what it copies)
        this.emit('change');
      });

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'transform-remove-all')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._transforms = [];
        this.emit('change');
      });

    $links = $links.merge($$links);

    $links.selectAll('.transform-add-more')
      .text(l10n.t(`${prefix}.add_more`));
    $links.selectAll('.transform-add-copyall')
      .classed('hide', transforms.some(row => RapidDataDictionary.isCopy(row)))
      .text(l10n.t(`${prefix}.add_copy_all`));
    $links.selectAll('.transform-remove-all')
      .classed('hide', !hasRules)
      .text(l10n.t(`${prefix}.remove_all`));

    // Render the rows of the table..
    const $tbody: D3Selection = $table.selectAll('tbody');
    let $rows: D3Selection = $tbody.selectAll('.transform-row')
      .data(transforms, (d: PartialDataTransform) => d.uuid!);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'transform-row')
      .on('mouseenter', (e: PointerEvent, d: PartialDataTransform) => this._highlight(e.currentTarget as HTMLElement, { uuid: d.uuid! }))
      .on('mouseleave', (e: PointerEvent) => this._highlight(e.currentTarget as HTMLElement, null));

    $$rows
      .append('td')
      .attr('class', 'transform-order');

    $$rows
      .append('td')
      .attr('class', 'transform-sources');

    // The f(x) is behind a button: it opens in an editor of its own.
    $$rows
      .append('td')
      .attr('class', 'transform-value')
      .append('button')
      .attr('class', 'transform-fx')
      .on('click', (e: PointerEvent, d: PartialDataTransform) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        this._openRule(d.uuid!);
      })
      .append('span')
      .attr('class', 'transform-fx-text');

    $$rows
      .append('td')
      .attr('class', 'transform-tags');

    if (!isLocked) {
      const $$actions: D3EnterSelection = $$rows
        .append('td')
        .attr('class', 'transform-actions')
        .append('div')
        .attr('class', 'rapid-row-actions');

      rapidAppendMoveActions($$actions, (d: PartialDataTransform, by: number) => {
        this._transforms = rapidMoveRow(this._transforms, d.uuid, by);
        this._transforms.forEach((row, index) => row.order = index);
        this.emit('change');
      });

      $$actions
        .append('label')
        .attr('class', 'transform-action-trash rapid-row-action')
        .on('click', (e: PointerEvent, d: PartialDataTransform) => {
          e.preventDefault();
          this._transforms = this._transforms
            .filter((row: PartialDataTransform) => row.uuid !== d.uuid);   // remove current row
          this.emit('change');
        })
        .call(uiIcon('#fas-xmark'));
    }

    // update
    $rows = $rows.merge($$rows).order();

    const expressionOf = (d: PartialDataTransform): Expression | null => {
      const value = d.value?.trim();
      return value ? this._dict.expression(value) : null;
    };
    const errorOf = (d: PartialDataTransform): string | undefined => expressionOf(d)?.error ?? results.get(d.uuid!)?.sample?.error;
    const keysOf = (d: PartialDataTransform): string[] => {
      const expr = expressionOf(d);
      return (expr && !expr.error) ? this._dict.keysOf({ order: 0, value: expr.text }) : [];
    };

    $rows
      .classed('copyall', (d: PartialDataTransform) => RapidDataDictionary.isCopy(d));

    $rows.selectAll('.transform-order')
      .text((d: PartialDataTransform) => String(d.order));

    rapidUpdateMoveActions($rows, transforms.length, l10n);

    const readsNothing = (d: PartialDataTransform): boolean => {
      const expr = expressionOf(d);
      return !!expr && !expr.error && !expr.wholeMaps.has('source') && !expr.fields.length;
    };

    $rows.selectAll('.transform-sources')
      .classed('empty', readsNothing)
      .text((d: PartialDataTransform) => {
        const expr = expressionOf(d);
        if (expr && !expr.error && expr.wholeMaps.has('source')) return l10n.t(`${prefix}.fields.sources.every`);
        if (readsNothing(d)) return l10n.t(`${prefix}.fields.sources.none`);
        return expr?.fields.join(', ') ?? '';
      });

    const fxLabel = l10n.t(isLocked ? 'rapid_dataset_settings.rules.see_formula' : 'rapid_dataset_settings.rules.edit_formula');
    $rows.selectAll('.transform-fx')
      .attr('aria-label', fxLabel)
      .attr('title', fxLabel)
      .classed('invalid', (d: PartialDataTransform) => !!errorOf(d))
      .classed('empty', (d: PartialDataTransform) => !d.value?.trim());

    $rows.selectAll('.transform-fx-text')
      .text('f(x)');

    $rows.selectAll('.transform-tags')
      .classed('empty', (d: PartialDataTransform) => !keysOf(d).length)
      .text((d: PartialDataTransform) => {
        return keysOf(d).join(', ') || (expressionOf(d)?.error ? '' : l10n.t(`${prefix}.fields.tags.unknown`));
      });
  }


  /**
   * Marks how data flows through the step while the pointer is over one part of it: over a source
   * field, the rules that read it and the tags they give; over a rule, the fields it reads and the
   * tags it gives; over a tag, the rule that gave it and the fields that rule reads.
   * @param node - An element in the step's panel
   * @param from - What the pointer is over: a rule (by its uuid) or a source field, or `null` for nothing
   */
  protected _highlight(node: HTMLElement, from: { uuid?: string, source?: FieldNode } | null): void {
    const $panel = select(node.closest('.dataset-transform'));

    // The fields a rule reads by name (a rule that reads the whole of `source` reads every field)
    const fieldsOf = (row: PartialDataTransform): Set<string> => {
      const value = row.value?.trim();
      return new Set<string>(value ? this._dict.expression(value).fields : []);
    };
    const readsAll = (row: PartialDataTransform): boolean => {
      const value = row.value?.trim();
      return !!value && this._readsAll(value);
    };
    const reads = (row: PartialDataTransform, d: FieldNode): boolean => {
      if (readsAll(row)) return !d.depth;
      if (!fieldsOf(row).has(d.field)) return false;
      return !d.depth || !!row.value?.includes(d.path);   // (a field inside JSON: the rule names its path)
    };

    let rows: PartialDataTransform[] = [];
    if (from?.source) {
      const source = from.source;
      rows = this._transforms.filter(row => readsAll(row) ? !source.depth : fieldsOf(row).has(source.field));
    } else if (from?.uuid) {
      rows = this._transforms.filter(row => row.uuid === from.uuid);
    }
    const uuids = new Set<string>(rows.map(row => row.uuid!));

    $panel.selectAll('.transform-rules .transform-row')
      .classed('related', (d: PartialDataTransform) => uuids.has(d.uuid!));
    $panel.selectAll('.preview-tag')
      .classed('related', (d: OutTag) => uuids.has(d.uuid));
    $panel.selectAll('.sources-tree .tree-row')
      .classed('related', (d: FieldNode) => {
        if (from?.source) return d.path === from.source.path;
        return rows.some(row => reads(row, d));
      });
  }


  /**
   * Works out what each rule gives the sample feature, and how many of the features tried it gives
   * a tag to.
   * @param  features - The features that the rules are tried on
   * @return What each rule gives, by its uuid (none for a rule the user hasn't filled in)
   */
  protected _results(features: GeoJSONData[]): Map<string, RowResult> {
    const results = new Map<string, RowResult>();
    const dict = this._dict;
    const sample = features[this._sampleIndex];

    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (!value || dict.expression(value).error) continue;

      const transform: RapidDataTransform = { order: row.order ?? 0, value: value };

      let given = 0;
      for (const feature of features) {
        const result = dict.applyRow(transform, feature.properties);
        if (Object.keys(result.tags).length || result.removes?.length) given++;
      }
      results.set(row.uuid!, {
        sample: sample ? dict.applyRow(transform, sample.properties) : null,
        given: given
      });
    }
    return results;
  }


  /**
   * Renders Preview: the tags that the rules give the feature that Sources shows the values of. A
   * rule that fails for it says so under the tags.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rules are tried on
   * @param results - What each rule gives, by its uuid (see `_results`)
   */
  protected _renderPreview($parent: D3Selection, features: GeoJSONData[], results: Map<string, RowResult>): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.preview';  // prefix for text strings
    const sample = features[this._sampleIndex];

    // The tags that come out, each from the last rule that set it, less the ones a later rule took away (as `applyTransforms` does)
    const out = new Map<string, OutTag>();
    const problems: { order: number, text: string }[] = [];
    for (const row of this._transforms) {
      const result = results.get(row.uuid!)?.sample;
      if (!result) continue;
      for (const [k, v] of Object.entries(result.tags)) {
        out.set(k, { key: k, value: v, uuid: row.uuid! });
      }
      for (const k of result.removes ?? []) {
        out.delete(k);
      }
      if (result.error) {
        problems.push({ order: row.order ?? 0, text: result.error });
      }
    }
    const tags = [...out.values()];

    let $tags: D3Selection = $parent.selectAll('.preview-tag')
      .data(tags, (d: OutTag) => d.key);

    // exit
    $tags.exit()
      .remove();

    // enter
    const $$tags: D3EnterSelection = $tags
      .enter()
      .append('div')
      .attr('class', 'preview-tag')
      .on('mouseenter', (e: PointerEvent, d: OutTag) => this._highlight(e.currentTarget as HTMLElement, { uuid: d.uuid }))
      .on('mouseleave', (e: PointerEvent) => this._highlight(e.currentTarget as HTMLElement, null));

    $$tags
      .append('span')
      .attr('class', 'preview-tag-key');

    $$tags
      .append('span')
      .attr('class', 'preview-tag-colon')
      .text(': ');

    $$tags
      .append('span')
      .attr('class', 'preview-tag-value');

    $$tags
      .append('span')
      .attr('class', 'preview-tag-comma');

    // update
    $tags = $tags.merge($$tags).order();

    // (as JSON writes them: `"highway": "footway",`)
    $tags.select('.preview-tag-key')
      .text((d: OutTag) => JSON.stringify(d.key));
    $tags.select('.preview-tag-value')
      .text((d: OutTag) => JSON.stringify(d.value));
    $tags.select('.preview-tag-comma')
      .text((_d: OutTag, i: number) => (i < tags.length - 1) ? ',' : '');

    let nothing: string | null = null;
    if (!sample) {
      nothing = l10n.t(`${prefix}.no_data`);
    } else if (!tags.length) {
      nothing = l10n.t(`${prefix}.nothing`);
    }
    this._renderNote($parent, 'preview-nothing', nothing);

    $parent.selectAll('.preview-problem')
      .data(problems)
      .join('div')
      .attr('class', 'preview-problem')
      .text(d => l10n.t(`${prefix}.problem`, { order: d.order, error: d.text }));
  }


  /**
   * Opens the editor of a rule's f(x), on top of the screen. It shows what
   * the rule gives the feature shown as it's written. OK puts the rule in the table.
   * @param uuid - The rule's uuid, or `null` to write a new rule
   */
  protected _openRule(uuid: string | null): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    if (!ds) return;

    const prefix = 'rapid_dataset_settings.transform.rule';  // prefix for text strings
    const row = uuid ? this._transforms.find(row => row.uuid === uuid) : undefined;
    const features = this._triedFeatures();

    this._ruleUUID = row ? uuid : null;
    this.RuleEditor.show({
      subtitle: row ? l10n.t(`${prefix}.heading`, { order: row.order ?? 0 }) : l10n.t(`${prefix}.heading_new`),
      value: row?.value ?? '',
      isLocked: !ds.custom,
      lockedNote: this._lockedNote(),
      dict: this._dict,
      features: features,
      allFeatures: this._loaded(),
      loaded: this._loadedCount(features),
      loadState: this._loadState(),
      sampleIndex: this._sampleIndex
    });
  }


  /**
   * Puts the rule written in the f(x) editor in the table.
   * @param value - Its f(x)
   */
  protected _saveRule(value: string): void {
    const uuid = this._ruleUUID;
    const row = uuid ? this._transforms.find(row => row.uuid === uuid) : undefined;
    if (row) {
      row.value = value;
    } else if (value.trim()) {
      this._transforms.push({ order: 9999, value: value });
    }
    this.emit('change');
  }


  /**
   * Returns why the rules and tables can't be changed, if they can't.
   * @return The note, localized, or `null` if they can be changed
   */
  protected _lockedNote(): string | null {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;

    if (!ds || ds.custom) return null;
    return l10n.t('rapid_dataset_settings.transform.locked', { name: rapidServiceName(context, ds.serviceID) });
  }


  /**
   * Renders the lookup tables: the ones the rules use, and the user's own, in a table like the
   * rules' one. Each opens in an editor of its own, from its button in the Edit column, and the
   * user's can be deleted, from the other end of the row. Under it, links to add a table: an empty
   * one, or one of a field's values, with a rule that looks them up.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that Source Fields shows, for the fields to offer
   * @param isLocked - `true` if the tables can't be changed here
   */
  protected _renderTableList($parent: D3Selection, features: GeoJSONData[], isLocked: boolean): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const columns = ['name', 'edit', 'values', 'used'];
    const used = this._dict.tablesUsed();
    const userTables = [...(rapid?.tables.keys() ?? [])].filter(tableID => rapid?.isUserTable(tableID));
    const tableIDs = [...new Set<TableID>([...used, ...userTables, ...this.TableEditor.tables.keys()])]
      .filter(tableID => used.has(tableID) || !!this.TableEditor.table(tableID));
    const fields = this._fieldsForTables(features);

    // The datasets that use each table
    const usersOf = (tableID: TableID): string[] => {
      const names: string[] = used.has(tableID) ? [l10n.t(`${prefix}.this_dataset`)] : [];
      for (const other of rapid?.catalog.values() ?? []) {
        if (other.id !== ds?.id && other.dictionary?.tablesUsed().has(tableID)) names.push(other.getLabel());
      }
      return names;
    };

    let $wrap: D3Selection = $parent.selectAll('.transform-tables-wrap')
      .data([0]);

    const $$wrap: D3EnterSelection = $wrap
      .enter()
      .append('div')
      .attr('class', 'transform-tables-wrap');

    $$wrap
      .append('p')
      .attr('class', 'transform-tables-about');

    const $$table: D3EnterSelection = $$wrap
      .append('table')
      .attr('class', 'transform-table transform-tables-list');

    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of columns) {
      $$headRow
        .append('th')
        .attr('class', `tables-${column}` + ((column === 'edit') ? ' shrink' : ''));
    }
    $$headRow
      .append('th')
      .attr('class', 'tables-actions shrink');

    $$table
      .append('tbody');

    // Under the table: add an empty table, or one of a field's values
    const $$links: D3EnterSelection = $$wrap
      .append('div')
      .attr('class', 'rules-actions');

    $$links
      .append('a')
      .attr('href', '#')
      .attr('class', 'tables-add')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        const tableID = this._newTableID('table');
        this.TableEditor.addTable(new RapidLookupTable(tableID));
        this.emit('change');
        this._openTable(tableID);
      });

    // ("Add a lookup table for [a field]": the words open the list, and picking a field makes the table.)
    const $$addFor: D3EnterSelection = $$links
      .append('div')
      .attr('class', 'tables-add-for');

    $$addFor
      .append('a')
      .attr('href', '#')
      .attr('class', 'tables-add-for-link')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        const node = (e.currentTarget as HTMLElement).parentElement?.querySelector('select');
        if (!node || node.disabled) return;
        try {
          node.showPicker();
        } catch {
          node.focus();   // (a browser that can't open the list from here)
        }
      });

    $$addFor
      .append('select')
      .attr('class', 'tables-field-select');

    $wrap = $wrap.merge($$wrap);

    $wrap.select('.transform-tables-about')
      .text(l10n.t(`${prefix}.list_about`));
    for (const column of columns) {
      $wrap.select(`thead th.tables-${column}`)
        .text(l10n.t(`${prefix}.list.columns.${column}`));
    }
    $wrap.select('.transform-tables-list')
      .classed('disabled', isLocked)
      .classed('hide', !tableIDs.length);
    $wrap.select('.rules-actions')
      .classed('hide', isLocked);
    $wrap.select('.tables-add')
      .text(l10n.t(`${prefix}.add_table`));
    $wrap.select('.tables-add-for')
      .classed('disabled', !fields.length);
    $wrap.select('.tables-add-for-link')
      .text(l10n.t(`${prefix}.add_table_for`));

    // The fields to offer, after a first option that says to pick one (it comes back after a pick)
    const $select: D3Selection = $wrap.select('.tables-field-select')
      .property('disabled', !fields.length)
      .attr('aria-label', l10n.t(`${prefix}.add_table_for`))
      .on('change', (e: Event) => {
        const node = e.currentTarget as HTMLSelectElement;
        const field = fields.find(field => field.path === node.value);
        node.value = '';
        if (!field) return;
        const tableID = this._makeTable(field, this._loaded());
        this.emit('change');
        this._openTable(tableID);
      });

    const options = [{ value: '', text: l10n.t(fields.length ? `${prefix}.pick_field` : `${prefix}.no_fields`) }]
      .concat(fields.map(field => ({ value: field.path, text: UiRapidDatasetTransform._fieldName(field) })));
    $select.selectAll('option')
      .data(options, (d: { value: string }) => d.value)
      .join('option')
      .attr('value', (d: { value: string }) => d.value)
      .property('disabled', (d: { value: string }) => !d.value)
      .property('hidden', (d: { value: string }) => !d.value)
      .text((d: { text: string }) => d.text);
    $select.property('value', '');

    let $rows: D3Selection = $wrap.select('tbody').selectAll('.tables-row')
      .data(tableIDs, (d: TableID) => d);

    $rows.exit()
      .remove();

    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'transform-row tables-row');

    $$rows
      .append('td')
      .attr('class', 'tables-name');

    // A table opens behind a button, as a rule's f(x) does: far from the button that deletes it.
    $$rows
      .append('td')
      .attr('class', 'tables-edit')
      .append('button')
      .attr('class', 'transform-fx tables-edit-button')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        this._openTable(tableID);
      })
      .call(uiIcon('#fas-table-list'));

    for (const column of ['values', 'used']) {
      $$rows
        .append('td')
        .attr('class', `tables-${column}`);
    }

    $$rows
      .append('td')
      .attr('class', 'tables-actions')
      .append('div')
      .attr('class', 'rapid-row-actions')
      .append('label')
      .attr('class', 'tables-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        e.preventDefault();
        if ((e.currentTarget as HTMLElement).classList.contains('blocked')) return;   // (another dataset uses it)
        this.TableEditor.deleteTable(tableID);
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    $rows = $rows.merge($$rows).order();

    $rows.select('.tables-name')
      .text((tableID: TableID) => tableID);

    const editLabel = isLocked ? l10n.t(`${prefix}.list.view`) : l10n.t(`${prefix}.list.edit`);
    $rows.select('.tables-edit-button')
      .attr('aria-label', editLabel)
      .attr('title', editLabel)
      .classed('empty', (tableID: TableID) => !this.TableEditor.table(tableID));   // (a rule names it, and there's no table yet)

    $rows.select('.tables-values')
      .classed('missing', (tableID: TableID) => !this.TableEditor.table(tableID))
      .text((tableID: TableID) => {
        const table = this.TableEditor.table(tableID);
        return table ? table.rows.size.toLocaleString(l10n.localeCode) : l10n.t(`${prefix}.list.missing`);
      });
    $rows.select('.tables-used')
      .text((tableID: TableID) => usersOf(tableID).join(', '));

    // A table that another dataset uses can't be deleted from here: its rules would give nothing.
    const othersOf = (tableID: TableID): string[] => usersOf(tableID).slice(used.has(tableID) ? 1 : 0);
    $rows.select('.tables-actions')
      .classed('hide', isLocked);
    $rows.select('.tables-action-trash')
      .classed('hide', (tableID: TableID) => isLocked || !this.TableEditor.canDelete(tableID))
      .classed('blocked', (tableID: TableID) => othersOf(tableID).length > 0)
      .attr('title', (tableID: TableID) => {
        const others = othersOf(tableID);
        return others.length ? l10n.t(`${prefix}.list.delete_used`, { names: others.join(', ') }) : l10n.t(`${prefix}.list.delete`);
      });
    $wrap.select('thead th.tables-actions')
      .classed('hide', isLocked);
  }


  /**
   * Returns the source fields that a lookup table can be made for: the fields of values (and the
   * values in a group of fields, but not in a list), in the order Source Fields shows them, except
   * the ones that a rule looks up in a table already.
   * @param features - The features that Source Fields shows
   * @return The fields
   */
  protected _fieldsForTables(features: GeoJSONData[]): FieldNode[] {
    // What the rules look up: the fields of a lookup's value, and the value as it's written
    const lookedUpFields = new Set<string>();
    const lookedUpPaths = new Set<string>();
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (!value) continue;
      for (const lookup of this._dict.expression(value).lookups) {
        lookedUpPaths.add(lookup.value.trim());
        for (const field of this._dict.expression(lookup.value).fields) lookedUpFields.add(field);
      }
    }

    const fields: FieldNode[] = [];
    const visit = (node: FieldNode): void => {
      if (node.kind === 'list') return;
      if (node.kind === 'value') {
        const hasTable = lookedUpPaths.has(node.path) || (!node.depth && lookedUpFields.has(node.field));
        if (!hasTable) fields.push(node);
        return;
      }
      for (const child of node.children.values()) visit(child);
    };
    for (const node of UiRapidSourceFields.fieldTree(features).values()) visit(node);
    return fields;
  }


  /**
   * Returns how the list of fields names a field: by itself if it's a source field, or by its path
   * if it's in a group of fields (`names.primary`).
   * @param field - The field
   * @return The name
   */
  protected static _fieldName(field: FieldNode): string {
    return field.depth ? field.path.replace(/^source\.?/, '') : field.field;
  }


  /**
   * Returns an ID for a new table, from a name: the name, or the name with a number after it.
   * @param  name - The name
   * @return An ID no table has yet
   */
  protected _newTableID(name: string): TableID {
    const base = name.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'table';
    let tableID = base;
    for (let i = 2; this.TableEditor.table(tableID) || this._dict.tablesUsed().has(tableID); i++) {
      tableID = `${base}_${i}`;
    }
    return tableID;
  }


  /**
   * Opens the editor of a lookup table, on top of the screen.
   * @param tableID - The table
   */
  protected _openTable(tableID: TableID): void {
    this.TableEditor.show(tableID, this._tableOptions());
  }


  /**
   * Returns what the lookup table editor needs to know about this step.
   * @return The options
   */
  protected _tableOptions(): LookupTableEditorOptions {
    const ds = this.dataset;
    const context = this.context;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    return {
      isLocked: !ds?.custom,
      lockedNote: this._lockedNote(),
      countValues: (tableID: TableID) => this._lookedUp(tableID, this._loaded()),
      usersOf: (tableID: TableID) => [...(rapid?.catalog.values() ?? [])]
        .filter(other => other.id !== ds?.id && other.dictionary?.tablesUsed().has(tableID))
        .map(other => other.getLabel())
    };
  }


  /**
   * Renames a table in the rules that use it, after a table was renamed.
   * @param oldID - The table's ID
   * @param newID - Its new ID
   */
  protected _renameTables(oldID: TableID, newID: TableID): void {
    for (const row of this._transforms) {
      if (row.value) row.value = Expression.renameTables(row.value, oldID, newID);
    }
  }


  /**
   * Makes a lookup table for a field: a row for each value that the features have (the most common
   * first), with no tags yet. It's named after the field, and a rule that uses it is added, to give
   * its tags.
   * @param  field - The field
   * @param  features - The features to find its values in
   * @return The new table's ID
   */
  protected _makeTable(field: FieldNode, features: GeoJSONData[]): TableID {
    const tableID = this._newTableID(field.tag);

    // The values the features have, the most common first
    const expr = this._dict.expression(field.path);
    const counts = new Map<string, number>();
    for (const feature of features) {
      let key: string | undefined;
      try {
        key = RapidLookupTable.keyOf(expr.evaluate({ source: feature.properties }));
      } catch {
        key = undefined;   // (the feature doesn't have the field)
      }
      if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const values = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TABLE_VALUES);

    this.TableEditor.addTable(new RapidLookupTable(tableID, values.map(([value]) => [value, {}])));
    this._transforms.push({ order: 9999, value: `lookup(${Expression.tableReference(tableID)}, ${field.path})` });
    return tableID;
  }


  /**
   * Counts the values that the rules look up in a table, in the features: for
   * `lookup(tables.road_types, source.road_type)`, how many features have each `road_type`.
   * @param  tableID - The table
   * @param  features - The features to count in
   * @return How many features look up each value
   */
  protected _lookedUp(tableID: TableID, features: GeoJSONData[]): Map<string, number> {
    const counts = new Map<string, number>();
    const valueExprs = new Set<string>();
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (!value) continue;
      for (const lookup of this._dict.expression(value).lookups) {
        if (lookup.table === tableID) valueExprs.add(lookup.value);
      }
    }

    for (const text of valueExprs) {
      const expr = this._dict.expression(text);
      if (expr.error) continue;
      for (const feature of features) {
        let key: string | undefined;
        try {
          key = RapidLookupTable.keyOf(expr.evaluate({ source: feature.properties }));
        } catch {
          key = undefined;   // (the feature doesn't have the field)
        }
        if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }


  /**
   * Create a default transform.
   * This just adds a row that copies all source attributes directly to target tags.
   */
  protected _createDefault(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    this._transforms.push({ order: 0, value: 'source' });
  }


  /**
   * Makes a rule for each source field of the loaded data, which copies it to a tag of the same
   * name: a place to start, where each rule can then be changed or deleted.
   */
  protected _createForEachField(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    let order = 0;
    for (const node of UiRapidSourceFields.fieldTree(this._triedFeatures()).values()) {
      this._transforms.push({ order: order++, value: RapidDataDictionary.tagExpression(node.field, node.path) });
    }
  }
}
