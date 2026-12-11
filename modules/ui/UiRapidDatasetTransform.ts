import { Expression } from '../lib/Expression.ts';
import { RapidDataDictionary } from '../lib/RapidDataDictionary.ts';
import { RapidLookupTable } from '../lib/RapidLookupTable.ts';
import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';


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
}

/** A field of the loaded features, or a path into one that holds JSON (see `_fieldPaths`) */
interface FieldPath {
  /** How an expression names it: `SURFACE`, `fields["addr:street"]`, `names.primary` */
  path: string;
  /** The source field it's in */
  field: string;
  /** The tag that a row for it would give, at first: the last name in its path */
  target: string;
  /** A value it has, as text (empty if it holds an object or a list) */
  example: string;
  /** How many of the features tried have it */
  count: number;
}

/** What a row gives, for the sample feature and for the features tried (see `_results`) */
interface RowResult {
  /** What it gives the sample feature */
  sample: RapidTransformResult | null;
  /** How many of the features tried it gives a tag to */
  given: number;
}

// How many of the loaded features each row is tried on, to count what it gives, and to find fields
const MAX_TRIED = 1000;
// How many fields and paths the list of fields shows, and how deep into JSON its paths go
const MAX_PATHS = 200;
const MAX_DEPTH = 4;
// How many values a lookup table gets from the loaded features at once
const MAX_TABLE_VALUES = 200;


/**
 * Returns a group of tags as text, one to a line: `key=value`.
 * @param  tags - The tags
 * @return The text
 */
function tagsToText(tags: Record<string, string>): string {
  return Object.entries(tags).map(([k, v]) => `${k}=${v}`).join('\n');
}


/**
 * Reads a group of tags from text, one to a line: `key=value`. Empty lines are skipped.
 * @param  text - The text
 * @return The tags, or `null` if a line isn't a tag (it has no `=`, or no key or value)
 */
function textToTags(text: string): Record<string, string> | null {
  const tags: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const i = line.indexOf('=');
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (i < 1 || !k || !v) return null;
    tags[k] = v;
  }
  return tags;
}


/**
 * `UiRapidDatasetTransform` is the Transform step of the Dataset Settings screen: the table that
 * says how the dataset's attributes become OSM tags (its data dictionary, see `RapidDataDictionary`
 * and `design/transform.md`). Each row reads some source fields, computes with its f(x), and gives
 * a target tag, or a group of tags. The table shows what each row gives a feature of the loaded
 * data, and under it are the fields that the loaded data has.
 * Only a custom dataset's can be changed.
 */
export class UiRapidDatasetTransform extends UiRapidDatasetStep {

  /** A copy of the dataset dictionary transforms */
  protected _transforms: PartialDataTransform[];
  /** Works out what the rows give, as they are on this screen (it keeps their expressions parsed) */
  protected _dict: RapidDataDictionary;
  /** Which of the loaded features the results are shown for */
  protected _sampleIndex: number;
  /** Copies of the lookup tables that were changed or made here, by their ID, until they're saved */
  protected _tables: Map<TableID, RapidLookupTable>;
  /** The text of a value's tags that can't be read yet, by `${tableID}\n${value}` (it's kept as typed) */
  protected _badTags: Map<string, string>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'transform');
    this._transforms = [];
    this._dict = new RapidDataDictionary(context);
    this._sampleIndex = 0;
    this._tables = new Map<TableID, RapidLookupTable>();
    this._badTags = new Map<string, string>();
    this._dict.tableOverrides = this._tables;
  }


  /**
   * Starts over: copies the dataset's transforms, before any changes, and forgets the changes to
   * the lookup tables.
   */
  public reset(): void {
    const orig = this.dataset?.dictionary?.transforms;
    this._transforms = (orig ? structuredClone(orig) : []);
    this._sampleIndex = 0;
    this._tables.clear();
    this._badTags.clear();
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

      if (row.copyAll) {
        transforms.push({ order: row.order, copyAll: true });
        continue;
      }

      const value = row.value?.trim();
      if (!value) continue;
      if (this._dict.expression(value).error) {
        isOk = false;
      }
      const transform: RapidDataTransform = { order: row.order, value: value };
      const target = row.target?.trim();
      if (target) transform.target = target;
      transforms.push(transform);
    }

    // Is this a "default" data dictionary (one that copies source attributes directly to target tags)?
    const isDefault = (transforms.length === 1 && !!transforms[0].copyAll);

    return {
      isOk: isOk && !this._badTags.size,
      isDefault: isDefault,
      transforms: transforms,
      tables: [...this._tables.values()].map(table => new RapidLookupTable(table.id, [...table.rows].filter(([value]) => value !== '')))   // (without a value not filled in)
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
    const transforms = this._transforms;
    const hasTransforms = transforms.length > 0;
    this._dict.transforms = info.transforms;

    const features = this._features();
    if (this._sampleIndex >= features.length) this._sampleIndex = 0;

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

    // (The sections keep their order: each renders into its own.)
    for (const section of ['transform-sample', 'transform-rows', 'transform-tables', 'transform-data']) {
      $$transform
        .append('div')
        .attr('class', section);
    }

    // update
    $transform = $transform.merge($$transform);

    $transform
      .call(this._renderAbout);

    // Render what there is to say about the transforms as they are now.
    // Replace content on each render (makes control flow and localization easier)
    const $instructionsWrap: D3Selection = $transform.selectAll('.transform-instructions-wrap');
    $instructionsWrap.html('');  // clear

    if (isLocked) {
      $instructionsWrap
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.locked`, { name: rapidServiceName(context, ds.serviceID) }));
    }

    if (!hasTransforms) {
      $instructionsWrap
        .append('div')
        .attr('class', 'step-note')
        .text(l10n.t(`${prefix}.is_missing`));

      if (!isLocked) {
        $instructionsWrap
          .append('div')
          .text(l10n.t(`${prefix}.add_transform`));

        const $list: D3Selection = $instructionsWrap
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
          .text(l10n.t(`${prefix}.one_by_one`));
      }

    } else if (info.isDefault) {
      $instructionsWrap
        .append('p')
        .text(l10n.t(`${prefix}.is_default`));
    }

    this._renderSample($transform.selectAll('.transform-sample'), features);
    this._renderTable($transform.selectAll('.transform-rows'), features, isLocked);
    this._renderTables($transform.selectAll('.transform-tables'), this._loaded(), isLocked);   // (a table's values: all of them)
    this._renderFields($transform.selectAll('.transform-data'), features, isLocked);

    // Under the table, what its columns mean.
    $transform.call($selection => this._renderHelp($selection, 'transform-help', (hasTransforms || !isLocked) ? [
      `${prefix}.help.value`,
      `${prefix}.help.group`,
      `${prefix}.help.copy_all`,
      `${prefix}.help.order`,
      `${prefix}.help.result`,
      `${prefix}.help.lookup`
    ] : []));
  }


  /**
   * Returns the loaded features that the rows are tried on: the first of the dataset's loaded data.
   * @return The features (none if no data is loaded)
   */
  protected _features(): GeoJSONData[] {
    return this._loaded().slice(0, MAX_TRIED);
  }


  /**
   * Returns the dataset's loaded features.
   * @return The features (none if no data is loaded)
   */
  protected _loaded(): GeoJSONData[] {
    const ds = this.dataset;
    const context = this.context;
    const spatial = context.systems.spatial;   // (not on a screen without a map)
    if (!ds || !spatial) return [];

    return spatial.getAllItems<GeoJSONData>(ds.spatialID).filter(d => !!d?.properties);
  }


  /**
   * Renders the line that says which loaded feature the results are for, with buttons to show
   * the one before or after it.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rows are tried on
   */
  protected _renderSample($parent: D3Selection, features: GeoJSONData[]): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sample';  // prefix for text strings
    const total = features.length;
    const loaded = (total < MAX_TRIED) ? total : this._loaded().length;

    let $sample: D3Selection = $parent.selectAll('.transform-sample-row')
      .data([0]);

    // enter
    const $$sample: D3EnterSelection = $sample
      .enter()
      .append('div')
      .attr('class', 'transform-sample-row');

    $$sample
      .append('span')
      .attr('class', 'transform-sample-label');

    const step = (by: number) => (e: PointerEvent) => {
      (e?.currentTarget as HTMLElement | undefined)?.blur();
      const n = this._features().length;
      if (!n) return;
      this._sampleIndex = (this._sampleIndex + by + n) % n;
      this.emit('change');
    };

    $$sample
      .append('button')
      .attr('class', 'minor transform-sample-prev')
      .on('click', step(-1))
      .call(uiIcon('#fas-chevron-left'));

    $$sample
      .append('button')
      .attr('class', 'minor transform-sample-next')
      .on('click', step(1))
      .call(uiIcon('#fas-chevron-right'));

    // update
    $sample = $sample.merge($$sample);

    let label = l10n.t(`${prefix}.no_data`);
    if (loaded > total) {
      label = l10n.t(`${prefix}.label_some`, { n: this._sampleIndex + 1, total: total, loaded: loaded });
    } else if (total) {
      label = l10n.t(`${prefix}.label`, { n: this._sampleIndex + 1, total: total });
    }
    $sample.select('.transform-sample-label')
      .text(label);
    $sample.selectAll('button')
      .classed('hide', total < 2);
    $sample.select('.transform-sample-prev')
      .attr('title', l10n.t(`${prefix}.previous`));
    $sample.select('.transform-sample-next')
      .attr('title', l10n.t(`${prefix}.next`));
  }


  /**
   * Renders the table of rows: for each, the fields it reads, its f(x), the tag it gives, and what
   * it gives the sample feature.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rows are tried on
   * @param isLocked - `true` if the rows can't be changed
   */
  protected _renderTable($parent: D3Selection, features: GeoJSONData[], isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform';  // prefix for text strings
    const transforms = this._transforms;
    const showTable = transforms.length > 0 || !isLocked;
    const results = this._results(features);
    const columns = ['order', 'sources', 'value', 'target', 'result'];

    let $table: D3Selection = $parent.selectAll('.transform-table')
      .data(showTable ? [0] : []);

    // exit
    $table.exit()
      .remove();

    // enter
    const $$table: D3EnterSelection = $table.enter()
      .append('table')
      .attr('class', 'transform-table');

    /* Table Heading */
    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of columns) {
      $$headRow
        .append('th')
        .attr('class', `transform-${column}` + (column === 'order' ? ' shrink' : ''));
    }

    if (!isLocked) {
      $$headRow
        .append('th')
        .attr('class', 'transform-actions shrink');
    }

    /* Table Body */
    $$table
      .append('tbody');

    /* Table Footer */
    if (!isLocked) {   // Add "Add a Row", "Copy the Rest", "Remove All" buttons, if not locked.
      const $$tableActions: D3EnterSelection = $$table
        .append('tfoot')
        .append('tr')
        .append('td')
        .attr('colspan', '9999');   // span all columns

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-add-more')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
          this._transforms.push({ order: 9999 } as PartialDataTransform);
          this.emit('change');
        });

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-add-copyall')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();
          if (this._transforms.some(row => row.copyAll)) return;
          this._transforms.unshift({ order: -1, copyAll: true });   // (first, so the other rows override what it copies)
          this.emit('change');
        });

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-remove-all')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();    // avoid keeping focus on the button - iD#4641
          this._transforms = [];
          this.emit('change');
        });
    }

    // update
    $table = $table.merge($$table);

    $table
      .classed('disabled', isLocked);

    for (const column of columns) {
      $table.selectAll(`thead th.transform-${column}`)
        .text(l10n.t(`${prefix}.fields.${column}.label`));
    }

    $table.selectAll('tfoot .transform-add-more')
      .text(l10n.t(`${prefix}.add_more`));
    $table.selectAll('tfoot .transform-add-copyall')
      .classed('hide', transforms.some(row => row.copyAll))
      .text(l10n.t(`${prefix}.add_copy_all`));
    $table.selectAll('tfoot .transform-remove-all')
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
      .attr('class', 'transform-row');

    $$rows
      .append('td')
      .attr('class', 'transform-order');

    $$rows
      .append('td')
      .attr('class', 'transform-sources');

    // Sets a field of the row that an input belongs to, from the input.
    const changed = (field: 'value' | 'target') => (e: Event, d: PartialDataTransform) => {
      const val = (e.currentTarget as HTMLInputElement).value;
      const row = this._transforms.find(row => row.uuid === d.uuid);
      if (row) row[field] = val;
      this.emit('change');
    };

    // (A textarea, so that a long expression wraps, and all of it can be read.)
    const $$value: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'transform-value');

    $$value
      .append('textarea')
      .attr('class', 'field-input transform-expression')
      .attr('rows', '1')
      .call(utilNoAuto)
      .on('change', changed('value'));

    $$value
      .append('div')
      .attr('class', 'transform-copyall-text');

    const $$target: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'transform-target');

    $$target
      .append('input')
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', changed('target'));

    $$target
      .append('div')
      .attr('class', 'transform-copyall-text');

    const $$result: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'transform-result');

    $$result
      .append('div')
      .attr('class', 'transform-result-tags');

    $$result
      .append('div')
      .attr('class', 'transform-result-count');

    if (!isLocked) {
      const $$actions: D3EnterSelection = $$rows
        .append('td')
        .attr('class', 'transform-actions')
        .append('div')
        .attr('class', 'rapid-row-actions');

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
      return (!d.copyAll && value) ? this._dict.expression(value) : null;
    };

    $rows
      .classed('copyall', (d: PartialDataTransform) => !!d.copyAll);

    $rows.selectAll('.transform-order')
      .text((d: PartialDataTransform) => d.order);

    $rows.selectAll('.transform-sources')
      .text((d: PartialDataTransform) => d.copyAll ? l10n.t(`${prefix}.copy_all_row.sources`) : (expressionOf(d)?.fields.join(', ') ?? ''));

    $rows.selectAll('.transform-value .field-input')
      .classed('hide', (d: PartialDataTransform) => !!d.copyAll)
      .classed('invalid', (d: PartialDataTransform) => !!expressionOf(d)?.error)
      .property('disabled', isLocked)
      .attr('title', (d: PartialDataTransform) => expressionOf(d)?.error ?? null)
      .attr('placeholder', l10n.t(`${prefix}.fields.value.placeholder`))
      .property('value', (d: PartialDataTransform) => d.value ?? '');

    $rows.selectAll('.transform-target .field-input')
      .classed('hide', (d: PartialDataTransform) => !!d.copyAll)
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t(`${prefix}.fields.target.placeholder`))
      .property('value', (d: PartialDataTransform) => d.target ?? '');

    $rows.selectAll('.transform-value .transform-copyall-text')
      .classed('hide', (d: PartialDataTransform) => !d.copyAll)
      .text(l10n.t(`${prefix}.copy_all_row.value`));
    $rows.selectAll('.transform-target .transform-copyall-text')
      .classed('hide', (d: PartialDataTransform) => !d.copyAll)
      .text(l10n.t(`${prefix}.copy_all_row.target`));

    // What the row gives the sample feature, and how many of the features tried it gives a tag to.
    const resultOf = (d: PartialDataTransform): RowResult | undefined => results.get(d.uuid!);
    const errorOf = (d: PartialDataTransform): string | undefined => expressionOf(d)?.error ?? resultOf(d)?.sample?.error;

    $rows.selectAll('.transform-result-tags')
      .classed('error', (d: PartialDataTransform) => !!errorOf(d))
      .classed('nothing', (d: PartialDataTransform) => {
        const sample = resultOf(d)?.sample;
        return !errorOf(d) && !!sample && !Object.keys(sample.tags).length;
      })
      .text((d: PartialDataTransform) => {
        const error = errorOf(d);
        if (error) return error;
        const sample = resultOf(d)?.sample;
        if (!sample) return '';
        if (sample.missing) return l10n.t(`${prefix}.result.missing`, { field: sample.missing });
        const tags = Object.entries(sample.tags).map(([k, v]) => `${k}=${v}`);
        return tags.length ? tags.join('\n') : l10n.t(`${prefix}.result.nothing`);
      });

    $rows.selectAll('.transform-result-count')
      .attr('title', l10n.t(`${prefix}.result.title`))
      .text((d: PartialDataTransform) => {
        const result = resultOf(d);
        return (result && features.length) ? l10n.t(`${prefix}.result.count`, { given: result.given, total: features.length }) : '';
      });
  }


  /**
   * Works out what each row gives the sample feature, and how many of the features tried it gives
   * a tag to.
   * @param  features - The features that the rows are tried on
   * @return What each row gives, by its uuid (none for a row the user hasn't filled in)
   */
  protected _results(features: GeoJSONData[]): Map<string, RowResult> {
    const results = new Map<string, RowResult>();
    const dict = this._dict;
    const sample = features[this._sampleIndex];

    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (!row.copyAll && (!value || dict.expression(value).error)) continue;

      const transform: RapidDataTransform = row.copyAll ? { order: row.order ?? 0, copyAll: true } : { order: row.order ?? 0, value: value, target: row.target?.trim() || undefined };
      const read = row.copyAll ? dict.fieldsRead() : undefined;

      let given = 0;
      for (const feature of features) {
        const result = dict.applyRow(transform, feature.properties, read);
        if (Object.keys(result.tags).length) given++;
      }
      results.set(row.uuid!, {
        sample: sample ? dict.applyRow(transform, sample.properties, read) : null,
        given: given
      });
    }
    return results;
  }


  /**
   * Renders the list of the fields that the loaded features have (and the paths into those that
   * hold JSON), with a value of each, how many features have it, and which rows read it.
   * A row for one can be added from here.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rows are tried on
   * @param isLocked - `true` if the rows can't be changed
   */
  protected _renderFields($parent: D3Selection, features: GeoJSONData[], isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.data_fields';  // prefix for text strings
    const paths = this._fieldPaths(features);
    const hasCopyAll = this._transforms.some(row => row.copyAll);

    // Which rows read each field
    const readBy = new Map<string, number[]>();
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (row.copyAll || !value) continue;
      for (const field of this._dict.expression(value).fields) {
        const orders = readBy.get(field) ?? [];
        orders.push(row.order ?? 0);
        readBy.set(field, orders);
      }
    }

    let $wrap: D3Selection = $parent.selectAll('.transform-fields-wrap')
      .data(paths.length ? [0] : []);

    // exit
    $wrap.exit()
      .remove();

    // enter
    const $$wrap: D3EnterSelection = $wrap
      .enter()
      .append('div')
      .attr('class', 'transform-fields-wrap');

    $$wrap
      .append('h4')
      .attr('class', 'transform-fields-heading');

    $$wrap
      .append('p')
      .attr('class', 'transform-fields-about');

    const $$headRow: D3EnterSelection = $$wrap
      .append('table')
      .attr('class', 'transform-fields')
      .append('thead')
      .append('tr');

    for (const column of ['path', 'example', 'count', 'rows']) {
      $$headRow
        .append('th')
        .attr('class', `fields-${column}`);
    }
    $$headRow
      .append('th')
      .attr('class', 'fields-actions shrink');

    $$wrap.select('table')
      .append('tbody');

    // update
    $wrap = $wrap.merge($$wrap);

    $wrap.select('.transform-fields-heading')
      .text(l10n.t(`${prefix}.heading`));
    $wrap.select('.transform-fields-about')
      .text(l10n.t(`${prefix}.about`, { n: features.length }));
    for (const column of ['path', 'example', 'count', 'rows']) {
      $wrap.selectAll(`thead th.fields-${column}`)
        .text(l10n.t(`${prefix}.${column}`));
    }

    let $rows: D3Selection = $wrap.select('tbody').selectAll('.fields-row')
      .data(paths, (d: FieldPath) => d.path);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'fields-row');

    for (const column of ['path', 'example', 'count', 'rows']) {
      $$rows
        .append('td')
        .attr('class', `fields-${column}`);
    }

    const $$actions: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'fields-actions')
      .append('div')
      .attr('class', 'rapid-row-actions');

    $$actions
      .append('label')
      .attr('class', 'fields-action-table rapid-row-action')
      .on('click', (e: PointerEvent, d: FieldPath) => {
        e.preventDefault();
        this._makeTable(d, this._loaded());
        this.emit('change');
      })
      .call(uiIcon('#fas-th-list'));

    $$actions
      .append('label')
      .attr('class', 'fields-action-add rapid-row-action')
      .on('click', (e: PointerEvent, d: FieldPath) => {
        e.preventDefault();
        this._transforms.push({ order: 9999, value: d.path, target: d.target });
        this.emit('change');
      })
      .call(uiIcon('#fas-plus'));

    // update
    $rows = $rows.merge($$rows).order();

    const isTopLevel = (d: FieldPath): boolean => d.path === Expression.fieldReference(d.field);
    const rowsOf = (d: FieldPath): string => {
      const orders = readBy.get(d.field);
      if (orders) return orders.join(', ');
      if (!isTopLevel(d)) return '';
      return hasCopyAll ? l10n.t(`${prefix}.copied`) : l10n.t(`${prefix}.left_out`);
    };

    $rows
      .classed('nested', (d: FieldPath) => !isTopLevel(d))
      .classed('unread', (d: FieldPath) => !readBy.has(d.field) && !hasCopyAll);
    $rows.select('.fields-path')
      .text((d: FieldPath) => d.path);
    $rows.select('.fields-example')
      .attr('title', (d: FieldPath) => d.example || null)
      .text((d: FieldPath) => d.example);
    $rows.select('.fields-count')
      .text((d: FieldPath) => d.count.toLocaleString(l10n.localeCode));
    $rows.select('.fields-rows')
      .text(rowsOf);
    $rows.select('.fields-actions')
      .classed('hide', isLocked);
    $rows.select('.fields-action-add')
      .attr('title', l10n.t(`${prefix}.add`));
    $rows.select('.fields-action-table')
      .classed('hide', (d: FieldPath) => !d.example)   // (only for a field of values, not one of groups)
      .attr('title', l10n.t(`${prefix}.make_table`));
  }


  /**
   * Returns a lookup table as it is on this screen: the copy being changed here, or the saved one.
   * @param  tableID - The table
   * @return The table, or `undefined` if there's no such table
   */
  protected _table(tableID: TableID): RapidLookupTable | undefined {
    const context = this.context;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    return this._tables.get(tableID) ?? rapid?.tables.get(tableID);
  }


  /**
   * Returns the copy of a lookup table that this screen changes, made from the saved one the first
   * time it's asked for (or made empty, if there's no such table).
   * @param  tableID - The table
   * @return The copy
   */
  protected _editTable(tableID: TableID): RapidLookupTable {
    let table = this._tables.get(tableID);
    if (!table) {
      const saved = this._table(tableID);
      table = new RapidLookupTable(tableID, saved ? structuredClone([...saved.rows]) : []);
      this._tables.set(tableID, table);
    }
    return table;
  }


  /**
   * Makes a lookup table for a field: a row for each value that the features have (the most common
   * first), with no tags yet. It's named after the field, and a row of the mapping that uses it is
   * added, to give its tags.
   * @param field - The field
   * @param features - The features to find its values in
   */
  protected _makeTable(field: FieldPath, features: GeoJSONData[]): void {
    // A name of its own, from the field's
    const base = field.target.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'table';
    let tableID = base;
    for (let i = 2; this._table(tableID); i++) {
      tableID = `${base}_${i}`;
    }

    // The values the features have, the most common first
    const expr = this._dict.expression(field.path);
    const counts = new Map<string, number>();
    for (const feature of features) {
      let key: string | undefined;
      try {
        key = RapidLookupTable.keyOf(expr.evaluate(feature.properties));
      } catch {
        key = undefined;   // (the feature doesn't have the field)
      }
      if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const values = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TABLE_VALUES);

    this._tables.set(tableID, new RapidLookupTable(tableID, values.map(([value]) => [value, {}])));
    this._transforms.push({ order: 9999, value: `lookup(${JSON.stringify(tableID)}, ${field.path})` });
  }


  /**
   * Counts the values that the rows look up in a table, in the features: for
   * `lookup("road_types", road_type)`, how many features have each `road_type`.
   * @param  tableID - The table
   * @param  features - The features to count in
   * @return How many features look up each value
   */
  protected _lookedUp(tableID: TableID, features: GeoJSONData[]): Map<string, number> {
    const counts = new Map<string, number>();
    const valueExprs = new Set<string>();
    for (const row of this._transforms) {
      const value = row.value?.trim();
      if (row.copyAll || !value) continue;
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
          key = RapidLookupTable.keyOf(expr.evaluate(feature.properties));
        } catch {
          key = undefined;   // (the feature doesn't have the field)
        }
        if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }


  /**
   * Renders the lookup tables that the rows use: for each, its values and the tags each gives, and
   * how many of the loaded features have each value. A value's tags are written one to a line,
   * `key=value`.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The loaded features (all of them, so that no value is missed)
   * @param isLocked - `true` if the tables can't be changed here
   */
  protected _renderTables($parent: D3Selection, features: GeoJSONData[], isLocked: boolean): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const tableIDs = [...this._dict.tablesUsed()];

    // The other datasets that use each table
    const usersOf = (tableID: TableID): string[] => [...(rapid?.catalog.values() ?? [])]
      .filter(other => other.id !== ds?.id && other.dictionary?.tablesUsed().has(tableID))
      .map(other => other.getLabel());

    let $tables: D3Selection = $parent.selectAll('.transform-lookup')
      .data(tableIDs, (d: TableID) => d);

    // exit
    $tables.exit()
      .remove();

    // enter
    const $$tables: D3EnterSelection = $tables
      .enter()
      .append('div')
      .attr('class', 'transform-lookup');

    $$tables
      .append('h4')
      .attr('class', 'transform-lookup-heading');

    $$tables
      .append('p')
      .attr('class', 'transform-lookup-about');

    const $$table: D3EnterSelection = $$tables
      .append('table')
      .attr('class', 'transform-lookup-table');

    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of ['value', 'tags', 'count']) {
      $$headRow
        .append('th')
        .attr('class', `lookup-${column}`);
    }
    $$headRow
      .append('th')
      .attr('class', 'lookup-actions shrink');

    $$table
      .append('tbody');

    const $$footer: D3EnterSelection = $$table
      .append('tfoot')
      .append('tr')
      .append('td')
      .attr('colspan', '9999');

    $$footer
      .append('button')
      .attr('class', 'minor lookup-add-value')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        const table = this._editTable(tableID);
        if (!table.rows.has('')) table.rows.set('', {});   // (a value to fill in)
        this.emit('change');
      });

    $$footer
      .append('button')
      .attr('class', 'minor lookup-add-missing')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        const counts = this._lookedUp(tableID, this._loaded());
        const table = this._editTable(tableID);
        const missing = [...counts.entries()].filter(([value]) => !table.rows.has(value)).sort((a, b) => b[1] - a[1]);
        for (const [value] of missing.slice(0, MAX_TABLE_VALUES)) {
          table.rows.set(value, {});
        }
        this.emit('change');
      });

    // update
    $tables = $tables.merge($$tables).order();

    $tables.each((tableID: TableID, i: number, nodes: ArrayLike<HTMLElement>) => {
      const $table: D3Selection = select(nodes[i]);
      const table = this._table(tableID);
      const counts = this._lookedUp(tableID, features);
      const users = usersOf(tableID);
      const missing = table ? [...counts.keys()].filter(value => !table.rows.has(value)).length : counts.size;

      $table.select('.transform-lookup-heading')
        .text(l10n.t(`${prefix}.heading`, { id: tableID }));

      let about = table ? l10n.t(`${prefix}.about`) : l10n.t(`${prefix}.no_table`);
      if (users.length) {
        about += ' ' + l10n.t(`${prefix}.also_used`, { names: users.join(', ') });
      }
      $table.select('.transform-lookup-about')
        .classed('step-note', !table)
        .text(about);

      for (const column of ['value', 'tags', 'count']) {
        $table.selectAll(`thead th.lookup-${column}`)
          .text(l10n.t(`${prefix}.${column}`));
      }

      $table.select('tfoot')
        .classed('hide', isLocked);
      $table.select('.lookup-add-value')
        .text(l10n.t(`${prefix}.add_value`));
      $table.select('.lookup-add-missing')
        .classed('hide', !missing)
        .text(l10n.t(`${prefix}.add_missing`, { n: missing }));

      this._renderTableRows($table.select('tbody'), tableID, table, counts, isLocked);
    });
  }


  /**
   * Renders the rows of a lookup table: each value, its tags, and how many features have it.
   * @param $parent - The table's body, which this content should render itself into
   * @param tableID - The table
   * @param table - The table as it is on this screen, or `undefined` if there's no such table
   * @param counts - How many of the features look up each value
   * @param isLocked - `true` if the table can't be changed here
   */
  protected _renderTableRows($parent: D3Selection, tableID: TableID, table: RapidLookupTable | undefined, counts: Map<string, number>, isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const values = table ? [...table.rows.keys()] : [];
    const badKey = (value: string) => `${tableID}\n${value}`;

    let $rows: D3Selection = $parent.selectAll('.lookup-row')
      .data(values, (d: string) => d);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'lookup-row');

    // A value renamed: its tags go with it (unless the new value is empty, or is in the table already).
    $$rows
      .append('td')
      .attr('class', 'lookup-value')
      .append('input')
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', (e: Event, value: string) => {
        const next = (e.currentTarget as HTMLInputElement).value.trim();
        const edited = this._editTable(tableID);
        if (next && next !== value && !edited.rows.has(next)) {
          const rows = [...edited.rows].map(([k, tags]): [string, Record<string, string>] => [k === value ? next : k, tags]);
          edited.rows.clear();
          for (const [k, tags] of rows) edited.rows.set(k, tags);
          const bad = this._badTags.get(badKey(value));
          if (bad !== undefined) {
            this._badTags.delete(badKey(value));
            this._badTags.set(badKey(next), bad);
          }
        }
        this.emit('change');
      });

    $$rows
      .append('td')
      .attr('class', 'lookup-tags')
      .append('textarea')
      .attr('class', 'field-input lookup-tags-text')
      .attr('rows', '1')
      .call(utilNoAuto)
      .on('change', (e: Event, value: string) => {
        const text = (e.currentTarget as HTMLTextAreaElement).value;
        const tags = textToTags(text);
        if (tags) {
          this._editTable(tableID).rows.set(value, tags);
          this._badTags.delete(badKey(value));
        } else {
          this._badTags.set(badKey(value), text);
        }
        this.emit('change');
      });

    $$rows
      .append('td')
      .attr('class', 'lookup-count');

    $$rows
      .append('td')
      .attr('class', 'lookup-actions')
      .append('div')
      .attr('class', 'rapid-row-actions')
      .append('label')
      .attr('class', 'lookup-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, value: string) => {
        e.preventDefault();
        this._editTable(tableID).rows.delete(value);
        this._badTags.delete(badKey(value));
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    // update
    $rows = $rows.merge($$rows).order();

    $rows.select('.lookup-value .field-input')
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t(`${prefix}.value_placeholder`))
      .property('value', (value: string) => value);

    $rows.select('.lookup-tags-text')
      .property('disabled', isLocked)
      .classed('invalid', (value: string) => this._badTags.has(badKey(value)))
      .attr('placeholder', l10n.t(`${prefix}.tags_placeholder`))
      .property('value', (value: string) => this._badTags.get(badKey(value)) ?? tagsToText(table?.rows.get(value) ?? {}));

    $rows.select('.lookup-count')
      .text((value: string) => (counts.get(value) ?? 0).toLocaleString(l10n.localeCode));

    $rows.select('.lookup-actions')
      .classed('hide', isLocked);
  }


  /**
   * Finds the fields that the features have, and the paths into those that hold JSON (a list's
   * first item stands for all of them), in the order they're first seen.
   * @param  features - The features to look at
   * @return The fields and paths (at most `MAX_PATHS`)
   */
  protected _fieldPaths(features: GeoJSONData[]): FieldPath[] {
    const found = new Map<string, FieldPath>();

    for (const feature of features) {
      const seen = new Set<string>();    // (a feature counts once for each path)
      const values = Expression.activation(feature.properties).fields as Record<string, unknown>;

      const visit = (path: string, field: string, target: string, val: unknown, depth: number): void => {
        if (val === null || val === undefined || val === '') return;

        let item = found.get(path);
        if (!item) {
          if (found.size >= MAX_PATHS) return;
          item = { path: path, field: field, target: target, example: '', count: 0 };
          found.set(path, item);
        }
        if (!seen.has(path)) {
          seen.add(path);
          item.count++;
        }
        if (!item.example && typeof val !== 'object') {
          item.example = String(val);
        }

        if (depth >= MAX_DEPTH || typeof val !== 'object') return;
        if (Array.isArray(val)) {
          visit(`${path}[0]`, field, target, val[0], depth + 1);
        } else {
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            const step = Expression.isIdentifier(k) ? `.${k}` : `[${JSON.stringify(k)}]`;
            visit(path + step, field, k, v, depth + 1);
          }
        }
      };

      for (const [k, v] of Object.entries(values)) {
        visit(Expression.fieldReference(k), k, k, v, 0);
      }
    }

    return [...found.values()];
  }


  /**
   * Create a default transform.
   * This just adds a row that copies all source attributes directly to target tags.
   */
  protected _createDefault(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    this._transforms.push({ order: 0, copyAll: true });
  }
}
