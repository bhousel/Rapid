import { Expression } from '../lib/Expression.ts';
import { RapidDataDictionary } from '../lib/RapidDataDictionary.ts';
import { RapidLookupTable } from '../lib/RapidLookupTable.ts';
import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';
import { rapidServiceName, UiRapidDatasetStep } from './UiRapidDatasetStep.ts';
import { UiRapidLookupTableEditor } from './UiRapidLookupTableEditor.ts';
import { UiRapidTransformRuleEditor } from './UiRapidTransformRuleEditor.ts';
import { utilNoAuto } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DatasetStepStatus } from './UiRapidDatasetStep.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';
import type { LookupTableEditorOptions } from './UiRapidLookupTableEditor.ts';
import type { RapidDataTransform, RapidTransformResult } from '../lib/RapidDataDictionary.ts';
import type { RuleEditorField } from './UiRapidTransformRuleEditor.ts';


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
}

/**
 * A field of the loaded features, or a place inside one that holds JSON, as the tree of Sources
 * (and the feature in Preview) shows it (see `_fieldTree` and `_valueTree`).
 */
interface FieldNode {
  /** How an expression names it: `SURFACE`, `fields["addr:street"]`, `names.primary` */
  path: string;
  /** The source field it's in */
  field: string;
  /** The tag that a rule for it would give, at first: the last name in its path */
  target: string;
  /** What the tree calls it: its name, or its place in a list (`[0]`) */
  label: string;
  /** How deep in the tree it is (a source field is 0) */
  depth: number;
  /** Whether it holds a value, a group of named values, or a list */
  kind: 'value' | 'object' | 'list';
  /** A value it has, as text (empty for a group or a list) */
  example: string;
  /** `true` if that value is text (it's shown in quotes) */
  isText: boolean;
  /** How many values a group or list holds */
  size: number;
  /** How many of the features tried have it */
  count: number;
  /** What it holds, by label, in the order they're first seen */
  children: Map<string, FieldNode>;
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

// How many of the loaded features each rule is tried on, to count what it gives, and to find fields
const MAX_TRIED = 1000;
// How many fields and paths Sources shows, how deep into JSON it goes, and how many items of a list Preview shows
const MAX_PATHS = 200;
const MAX_DEPTH = 4;
const MAX_ITEMS = 50;
// How close the map comes to load a service's tiles, and how many times (half a second apart) the screen checks for them
const LOAD_ZOOM = 17;
const MAX_LOAD_TRIES = 40;
// How many values a lookup table gets from the loaded features at once
const MAX_TABLE_VALUES = 200;


/**
 * Returns the nodes of a tree that are showing: each node, then what it holds if it's open.
 * @param  nodes - The nodes at the top of the tree
 * @param  expanded - The paths of the nodes that are open
 * @return The nodes, in the order they're shown
 */
function visibleNodes(nodes: Iterable<FieldNode>, expanded: Set<string>): FieldNode[] {
  const result: FieldNode[] = [];
  const visit = (node: FieldNode): void => {
    result.push(node);
    if (expanded.has(node.path)) {
      for (const child of node.children.values()) visit(child);
    }
  };
  for (const node of nodes) visit(node);
  return result;
}


/**
 * `UiRapidDatasetTransform` is the Transform step of the Dataset Settings screen: the rules that
 * say how the dataset's attributes become OSM tags (its data dictionary, see `RapidDataDictionary`
 * and `design/transform.md`). It's three columns, left to right as the data goes:
 * - Sources: the fields that the loaded data has, as a tree that opens into the ones holding JSON,
 *   with the values of one loaded feature (buttons step through them)
 * - Rules: each reads some source fields, computes with its f(x), and gives a target tag, or a
 *   group of tags. The f(x) is written in an editor of its own, opened from the rule.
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
  /** The paths that are open in the tree of Sources */
  protected _expanded: Set<string>;
  /** The timer that checks for data being loaded (see `_loadSomeData`), while it's waiting */
  protected _loadTimer: ReturnType<typeof setTimeout> | null;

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
    this._expanded = new Set<string>();
    this._loadTimer = null;

    this.RuleEditor = new UiRapidTransformRuleEditor(context);
    this._ruleUUID = null;
    this.TableEditor = new UiRapidLookupTableEditor(context);
    this._dict.tableOverrides = this.TableEditor.tables;   // (the rules give the tags of the tables as they're changed)

    this.RuleEditor.on('save', (value: string, target: string) => this._saveRule(value, target));
    this.TableEditor.on('change', () => { this.emit('change'); });
    this.TableEditor.on('rename', (oldID: TableID, newID: TableID) => this._renameLookups(oldID, newID));
  }


  /**
   * Starts over: copies the dataset's transforms, before any changes, and forgets the changes to
   * the lookup tables.
   */
  public reset(): void {
    const orig = this.dataset?.dictionary?.transforms;
    this._transforms = (orig ? structuredClone(orig) : []);
    this._sampleIndex = 0;
    this._expanded.clear();
    if (this._loadTimer !== null) {
      globalThis.clearTimeout(this._loadTimer);
      this._loadTimer = null;
    }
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
      isOk: isOk && this.TableEditor.isOk,
      isDefault: isDefault,
      transforms: transforms,
      tables: this.TableEditor.changedTables(),
      deletedTables: this.TableEditor.deletedTableIDs()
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

    const features = this._features();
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
      .append('h3')
      .attr('class', 'step-heading');

    const $$intro: D3EnterSelection = $$transform
      .append('div')
      .attr('class', 'transform-intro');

    $$intro
      .append('div')
      .attr('class', 'transform-intro-icon')
      .call(uiIcon('#fas-circle-info'));

    $$intro
      .append('div')
      .attr('class', 'transform-intro-text');

    $$transform
      .append('div')
      .attr('class', 'transform-instructions-wrap');

    // Left to right, as the data goes: what's there, what's done to it, what comes out.
    const $$columns: D3EnterSelection = $$transform
      .append('div')
      .attr('class', 'transform-columns');

    for (const column of ['sources', 'rules', 'preview']) {
      const $$column = $$columns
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

    $$transform
      .append('div')
      .attr('class', 'transform-tables');

    // update
    $transform = $transform.merge($$transform);

    $transform.select('.step-heading')
      .text(l10n.t(`${prefix}.heading`));
    $transform.select('.transform-intro-text')
      .text(l10n.t(`${prefix}.about`) + ' ' + l10n.t(`${prefix}.intro`));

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

    this._renderSampleNav($transform.select('.transform-sources .transform-column-tools'), features);
    this._renderSources($transform.select('.transform-sources .transform-column-body'), features, isLocked);
    this._renderRules($transform.select('.transform-rules .transform-column-body'), features, results, info, isLocked);
    this._renderPreview($transform.select('.transform-preview .transform-column-body'), features, results);
    this._renderTableList($transform.select('.transform-tables'), isLocked);

    // The editors of a rule's f(x) and of a lookup table show what changed here too.
    if (this.RuleEditor.isShown) {
      this.RuleEditor.update({ dict: this._dict, features: features, sampleIndex: this._sampleIndex, fields: this._ruleFields(features) });
    }
    this.TableEditor.update(this._tableOptions());
  }


  /**
   * Returns the loaded features that the rules are tried on: the first of the dataset's loaded data.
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
   * Returns which rules read each source field.
   * @return The orders of the rules that read each field, by the field
   */
  protected _readBy(): Map<string, number[]> {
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
    return readBy;
  }


  /**
   * Renders which loaded feature Sources shows the values of (and Preview the tags of), with
   * buttons to show the one before or after it.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rules are tried on
   */
  protected _renderSampleNav($parent: D3Selection, features: GeoJSONData[]): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
    const total = features.length;
    const loaded = (total < MAX_TRIED) ? total : this._loaded().length;

    let $nav: D3Selection = $parent.selectAll('.transform-sample-row')
      .data([0]);

    // enter
    const $$nav: D3EnterSelection = $nav
      .enter()
      .append('div')
      .attr('class', 'transform-sample-row');

    $$nav
      .append('span')
      .attr('class', 'transform-sample-label');

    const step = (by: number) => (e: PointerEvent) => {
      (e?.currentTarget as HTMLElement | undefined)?.blur();
      const n = this._features().length;
      if (!n) return;
      this._sampleIndex = (this._sampleIndex + by + n) % n;
      this.emit('change');
    };

    $$nav
      .append('button')
      .attr('class', 'minor transform-sample-prev')
      .on('click', step(-1))
      .call(uiIcon('#fas-chevron-left'));

    $$nav
      .append('button')
      .attr('class', 'minor transform-sample-next')
      .on('click', step(1))
      .call(uiIcon('#fas-chevron-right'));

    // update
    $nav = $nav.merge($$nav);

    const n = (this._sampleIndex + 1).toLocaleString(l10n.localeCode);
    $nav
      .classed('hide', !total)
      .attr('title', (loaded > total) ? l10n.t(`${prefix}.sample_some`, { total: total.toLocaleString(l10n.localeCode), loaded: loaded.toLocaleString(l10n.localeCode) }) : null);
    $nav.select('.transform-sample-label')
      .text(l10n.t(`${prefix}.sample`, { n: n, total: total.toLocaleString(l10n.localeCode) }));
    $nav.selectAll('button')
      .classed('hide', total < 2);
    $nav.select('.transform-sample-prev')
      .attr('title', l10n.t(`${prefix}.previous`));
    $nav.select('.transform-sample-next')
      .attr('title', l10n.t(`${prefix}.next`));
  }


  /**
   * Renders Sources: the fields that the loaded features have, as a tree, like a browser's
   * developer tools show an object. A field that holds JSON opens to show what it holds. Each shows
   * its value in the feature that Preview is for, how many of the features have it, and which rules
   * read it. A rule for one can be added from here, or a lookup table made of its values.
   * With no data loaded, it offers to load some.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rules are tried on
   * @param isLocked - `true` if the rules can't be changed
   */
  protected _renderSources($parent: D3Selection, features: GeoJSONData[], isLocked: boolean): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
    const expanded = this._expanded;
    const shown = visibleNodes(this._fieldTree(features).values(), expanded);
    const readBy = this._readBy();
    const hasCopyAll = this._transforms.some(row => row.copyAll);
    const total = features.length.toLocaleString(l10n.localeCode);

    // The values of the feature that Preview is for, by their paths
    const values = new Map<string, FieldNode>();
    const sample = features[this._sampleIndex];
    if (sample) {
      const visit = (node: FieldNode): void => {
        values.set(node.path, node);
        for (const child of node.children.values()) visit(child);
      };
      for (const node of this._valueTree(sample.properties).values()) visit(node);
    }

    this._renderLoadNote($parent, features);

    let $tree: D3Selection = $parent.selectAll('.sources-tree')
      .data(shown.length ? [0] : []);

    // exit
    $tree.exit()
      .remove();

    // enter
    const $$tree: D3EnterSelection = $tree
      .enter()
      .append('div')
      .attr('class', 'transform-tree sources-tree');

    const $$header: D3EnterSelection = $$tree
      .append('div')
      .attr('class', 'tree-header');

    for (const column of ['name', 'count', 'used']) {
      $$header
        .append('span')
        .attr('class', `tree-header-${column}`);
    }

    // update
    $tree = $tree.merge($$tree);

    for (const column of ['name', 'count', 'used']) {
      $tree.select(`.tree-header-${column}`)
        .text(l10n.t(`${prefix}.header.${column}`));
    }
    $tree.select('.tree-header-name')
      .attr('title', l10n.t(`${prefix}.header.name_title`));

    let $rows: D3Selection = $tree.selectAll('.tree-row')
      .data(shown, (d: FieldNode) => d.path);

    // exit
    $rows.exit()
      .remove();

    // enter
    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('div')
      .attr('class', 'tree-row')
      .on('mouseenter', (e: PointerEvent, d: FieldNode) => this._highlight(e.currentTarget as HTMLElement, { source: d }))
      .on('mouseleave', (e: PointerEvent) => this._highlight(e.currentTarget as HTMLElement, null));

    const $$name: D3EnterSelection = $$rows
      .append('div')
      .attr('class', 'tree-name')
      .on('click', (e: PointerEvent, d: FieldNode) => {
        if (d.kind === 'value') return;
        if (expanded.has(d.path)) {
          expanded.delete(d.path);
        } else {
          expanded.add(d.path);
        }
        this.emit('change');
      });

    $$name
      .append('span')
      .attr('class', 'tree-toggle')
      .call(uiIcon('#fas-caret-right'));

    $$name
      .append('span')
      .attr('class', 'tree-key');

    $$name
      .append('span')
      .attr('class', 'tree-value');

    $$rows
      .append('span')
      .attr('class', 'tree-count');

    $$rows
      .append('span')
      .attr('class', 'tree-used');

    const $$actions: D3EnterSelection = $$rows
      .append('div')
      .attr('class', 'rapid-row-actions tree-actions');

    $$actions
      .append('label')
      .attr('class', 'sources-action-table rapid-row-action')
      .on('click', (e: PointerEvent, d: FieldNode) => {
        e.preventDefault();
        const tableID = this._makeTable(d, this._loaded());
        this.emit('change');
        this._openTable(tableID);
      })
      .call(uiIcon('#fas-th-list'));

    $$actions
      .append('label')
      .attr('class', 'sources-action-add rapid-row-action')
      .on('click', (e: PointerEvent, d: FieldNode) => {
        e.preventDefault();
        this._transforms.push({ order: 9999, value: d.path, target: d.target });
        this.emit('change');
      })
      .call(uiIcon('#fas-plus'));

    // update
    $rows = $rows.merge($$rows).order();

    const isRead = (d: FieldNode): boolean => readBy.has(d.field) || hasCopyAll;

    $rows
      .classed('nested', (d: FieldNode) => d.depth > 0)
      .classed('open', (d: FieldNode) => expanded.has(d.path))
      .classed('leaf', (d: FieldNode) => d.kind === 'value')
      .classed('absent', (d: FieldNode) => !!sample && !values.has(d.path))
      .classed('unread', (d: FieldNode) => !d.depth && !isRead(d))
      .style('--tree-depth', (d: FieldNode) => d.depth)
      .attr('title', (d: FieldNode) => {
        const lines = [l10n.t(`${prefix}.count`, { n: d.count.toLocaleString(l10n.localeCode), total: total })];
        if (!values.has(d.path)) lines.push(l10n.t(`${prefix}.absent`));
        if (d.depth) return lines.join('\n');
        const orders = readBy.get(d.field);
        if (orders) {
          lines.push(l10n.t(`${prefix}.read_by`, { rules: orders.join(', ') }));
        } else {
          lines.push(hasCopyAll ? l10n.t(`${prefix}.copied_title`) : l10n.t(`${prefix}.left_out`));
        }
        return lines.join('\n');
      });

    $rows.select('.tree-key')
      .text((d: FieldNode) => d.label);

    // The value in the feature that Preview is for (the feature may not have it)
    $rows.select('.tree-value')
      .each((d: FieldNode, i: number, nodes: ArrayLike<HTMLElement>) => {
        const value = values.get(d.path);
        let text = '';
        if (value?.kind === 'object') {
          text = l10n.t(`${prefix}.group`, { n: value.size });
        } else if (value?.kind === 'list') {
          text = l10n.t(`${prefix}.list`, { n: value.size });
        } else if (value) {
          text = value.isText ? JSON.stringify(value.example) : value.example;
        }
        select(nodes[i])
          .classed('text', !!value?.isText)
          .classed('summary', !!value && value.kind !== 'value')
          .text(text);
      });

    $rows.select('.tree-count')
      .text((d: FieldNode) => d.count.toLocaleString(l10n.localeCode));

    $rows.select('.tree-used')
      .text((d: FieldNode) => {
        if (d.depth) return '';
        const orders = readBy.get(d.field);
        if (orders) return orders.join(', ');
        return hasCopyAll ? l10n.t(`${prefix}.copied`) : '';
      });

    $rows.select('.tree-actions')
      .classed('locked', isLocked);   // (it keeps its room, so the columns line up with the header)
    $rows.select('.sources-action-table')
      .classed('hide', (d: FieldNode) => d.kind !== 'value')   // (only for a field of values, not one of groups)
      .attr('title', l10n.t(`${prefix}.make_table`));
    $rows.select('.sources-action-add')
      .attr('title', l10n.t(`${prefix}.add`));
  }


  /**
   * Renders the note that no data is loaded, with a link that loads some, or says that it's loading.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param features - The features that the rules are tried on
   */
  protected _renderLoadNote($parent: D3Selection, features: GeoJSONData[]): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
    const isLoading = this._loadTimer !== null || ds?.loadState === 'loading';

    let $note: D3Selection = $parent.selectAll('.sources-no-data')
      .data(features.length ? [] : [0]);

    // exit
    $note.exit()
      .remove();

    // enter
    const $$note: D3EnterSelection = $note
      .enter()
      .append('div')
      .attr('class', 'step-note sources-no-data');

    $$note
      .append('span')
      .attr('class', 'sources-no-data-text');

    $$note
      .append('a')
      .attr('href', '#')
      .attr('class', 'sources-load')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._loadSomeData();
      });

    // update
    $note = $note.merge($$note);

    let text = l10n.t(`${prefix}.no_data`);
    if (isLoading) {
      text = l10n.t(`${prefix}.loading`);
    } else if (ds?.loadState === 'failed') {
      text = l10n.t(`${prefix}.failed`);
    }
    $note.select('.sources-no-data-text')
      .text(text + ' ');
    $note.select('.sources-load')
      .classed('hide', isLoading)
      .text(l10n.t(`${prefix}.load`));
  }


  /**
   * Starts loading some of the dataset's data, so that the rules can be tried on it. Rapid loads a
   * dataset of a file or a url all at once. A service's data is loaded by tiles, near where the map
   * is (or where the dataset is, if its extent is known and the map isn't there), and the map moves
   * there, close enough to load them. The screen shows the data as it arrives.
   */
  protected _loadSomeData(): void {
    const ds = this.dataset;
    const context = this.context;
    const map = context.systems.map;   // (not on every screen in the tests)
    const viewport = context.viewport;
    if (!ds || this._loadTimer !== null) return;

    if (!ds.serviceID) {
      ds.setupCustomDatasetAsync()
        .catch((err: Error) => {
          if (err?.name === 'AbortError') return;   // ok, a newer load replaced it
          console.error(`Dataset setup failed for ${ds.id}:  `, err);  // eslint-disable-line no-console
        });

    } else if (map && viewport) {
      // A service loads the tiles in view: move to the data, close enough to load it.
      const view = viewport.visibleExtent();
      const zoom = viewport.transform.zoom;
      const extent = ds.extent;
      const isElsewhere = !!extent && isFinite(extent.min[0]) && !extent.intersects(view);
      if (isElsewhere || zoom < LOAD_ZOOM) {
        map.setMapParams(isElsewhere ? extent.center() : view.center(), Math.max(zoom, LOAD_ZOOM));
      }
    }

    this._waitForData(0, -1);
    this.emit('change');
  }


  /**
   * Shows the data as it arrives, after `_loadSomeData`: checks every half second, and stops when
   * the data has loaded (or stopped arriving), or after a while.
   * @param tries - How many times it has checked
   * @param count - How many features there were the last time it checked
   */
  protected _waitForData(tries: number, count: number): void {
    const ds = this.dataset;
    const context = this.context;
    if (!ds) return;

    // A service is asked for the tiles in view, in case the map doesn't ask (the dataset is off).
    if (ds.serviceID) {
      const service = context.services[ds.serviceID] as { started?: boolean, loadTiles?: (datasetID: DatasetID) => void } | undefined;
      if (service?.started) service.loadTiles?.(ds.id);
    }

    this._loadTimer = globalThis.setTimeout(() => {
      this._loadTimer = null;
      const n = this._loaded().length;
      const isDone = ds.serviceID ? (n > 0 && n === count) : (ds.loadState !== 'loading');
      if (isDone || tries >= MAX_LOAD_TRIES) {
        this.emit('change');
      } else {
        if (n !== count) this.emit('change');
        this._waitForData(tries + 1, n);
      }
    }, 500);
  }


  /**
   * Renders Rules: for each, its order, the fields it reads, a button that opens its f(x), and the
   * tag it gives. With no rules, it offers ways to start.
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
    const columns = ['order', 'sources', 'value', 'target'];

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

    if (!isLocked) {   // Add "Add a Rule", "Copy the Rest", "Remove All" buttons, if not locked.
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
          this._openRule(null);
        });

      $$tableActions
        .append('button')
        .attr('class', 'minor transform-add-copyall')
        .on('click', (e: PointerEvent) => {
          (e?.currentTarget as HTMLElement | undefined)?.blur();
          if (this._transforms.some(row => row.copyAll)) return;
          this._transforms.unshift({ order: -1, copyAll: true });   // (first, so the other rules override what it copies)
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
      .classed('disabled', isLocked)
      .classed('hide', !hasRules && isLocked);
    $table.select('thead')
      .style('display', hasRules ? '' : 'none');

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
        if (!d.copyAll) this._openRule(d.uuid!);
      })
      .append('span')
      .attr('class', 'transform-fx-text');

    const $$target: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'transform-target');

    $$target
      .append('input')
      .attr('class', 'field-input')
      .call(utilNoAuto)
      .on('change', (e: Event, d: PartialDataTransform) => {
        const row = this._transforms.find(row => row.uuid === d.uuid);
        if (row) row.target = (e.currentTarget as HTMLInputElement).value;
        this.emit('change');
      });

    $$target
      .append('div')
      .attr('class', 'transform-copyall-text');

    if (!isLocked) {
      $$rows
        .append('td')
        .attr('class', 'transform-actions')
        .append('div')
        .attr('class', 'rapid-row-actions')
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
    const errorOf = (d: PartialDataTransform): string | undefined => expressionOf(d)?.error ?? results.get(d.uuid!)?.sample?.error;

    $rows
      .classed('copyall', (d: PartialDataTransform) => !!d.copyAll);

    $rows.selectAll('.transform-order')
      .text((d: PartialDataTransform) => d.order);

    $rows.selectAll('.transform-sources')
      .text((d: PartialDataTransform) => d.copyAll ? l10n.t(`${prefix}.copy_all_row.sources`) : (expressionOf(d)?.fields.join(', ') ?? ''));

    $rows.selectAll('.transform-fx')
      .classed('invalid', (d: PartialDataTransform) => !!errorOf(d))
      .classed('empty', (d: PartialDataTransform) => !d.copyAll && !d.value?.trim())
      .property('disabled', (d: PartialDataTransform) => !!d.copyAll)
      .attr('title', (d: PartialDataTransform) => {
        if (d.copyAll) return l10n.t(`${prefix}.copy_all_row.value`);
        const lines = [d.value?.trim() || l10n.t(`${prefix}.rule.empty`)];
        const error = errorOf(d);
        if (error) lines.push(error);
        const result = results.get(d.uuid!);
        if (result && features.length) lines.push(l10n.t(`${prefix}.result.count`, { given: result.given, total: features.length }));
        return lines.join('\n\n');
      });

    $rows.selectAll('.transform-fx-text')
      .text((d: PartialDataTransform) => d.copyAll ? l10n.t(`${prefix}.copy_all_row.button`) : 'f(x)');

    $rows.selectAll('.transform-target .field-input')
      .classed('hide', (d: PartialDataTransform) => !!d.copyAll)
      .property('disabled', isLocked)
      .attr('placeholder', l10n.t(`${prefix}.fields.target.placeholder`))
      .property('value', (d: PartialDataTransform) => d.target ?? '');

    $rows.selectAll('.transform-target .transform-copyall-text')
      .classed('hide', (d: PartialDataTransform) => !d.copyAll)
      .text(l10n.t(`${prefix}.copy_all_row.target`));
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
    const readBy = this._readBy();

    // The fields a rule reads (a rule that copies the rest reads the fields no other rule reads)
    const fieldsOf = (row: PartialDataTransform): Set<string> => {
      if (row.copyAll) return new Set<string>();
      const value = row.value?.trim();
      return new Set<string>(value ? this._dict.expression(value).fields : []);
    };
    const reads = (row: PartialDataTransform, d: FieldNode): boolean => {
      if (row.copyAll) return !d.depth && !readBy.has(d.field);
      if (!fieldsOf(row).has(d.field)) return false;
      return !d.depth || !!row.value?.includes(d.path);   // (a field inside JSON: the rule names its path)
    };

    let rows: PartialDataTransform[] = [];
    if (from?.source) {
      const source = from.source;
      rows = this._transforms.filter(row => row.copyAll ? (!source.depth && !readBy.has(source.field)) : fieldsOf(row).has(source.field));
    } else if (from?.uuid) {
      rows = this._transforms.filter(row => row.uuid === from.uuid);
    }
    const uuids = new Set<string>(rows.map(row => row.uuid!));

    $panel.selectAll('.transform-row')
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

    // The tags that come out, each from the last rule that set it (as `applyTransforms` does)
    const out = new Map<string, OutTag>();
    const problems: { order: number, text: string }[] = [];
    for (const row of this._transforms) {
      const result = results.get(row.uuid!)?.sample;
      if (!result) continue;
      for (const [k, v] of Object.entries(result.tags)) {
        out.set(k, { key: k, value: v, uuid: row.uuid! });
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
      .attr('class', 'preview-tag-eq')
      .text('=');

    $$tags
      .append('span')
      .attr('class', 'preview-tag-value');

    // update
    $tags = $tags.merge($$tags).order();

    const orderOf = (uuid: string): number => this._transforms.find(row => row.uuid === uuid)?.order ?? 0;
    $tags
      .attr('title', (d: OutTag) => l10n.t(`${prefix}.from_rule`, { order: orderOf(d.uuid) }));
    $tags.select('.preview-tag-key')
      .text((d: OutTag) => d.key);
    $tags.select('.preview-tag-value')
      .text((d: OutTag) => d.value);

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
   * Opens the editor of a rule's f(x) (and its target tag), on top of the screen. It shows what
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
    const features = this._features();

    this._ruleUUID = row ? uuid : null;
    this.RuleEditor.show({
      heading: row ? l10n.t(`${prefix}.heading`, { order: row.order ?? 0 }) : l10n.t(`${prefix}.heading_new`),
      value: row?.value ?? '',
      target: row?.target ?? '',
      isLocked: !ds.custom,
      lockedNote: this._lockedNote(),
      dict: this._dict,
      features: features,
      sampleIndex: this._sampleIndex,
      fields: this._ruleFields(features)
    });
  }


  /**
   * Puts the rule written in the f(x) editor in the table.
   * @param value - Its f(x)
   * @param target - Its target tag
   */
  protected _saveRule(value: string, target: string): void {
    const uuid = this._ruleUUID;
    const row = uuid ? this._transforms.find(row => row.uuid === uuid) : undefined;
    if (row) {
      row.value = value;
      row.target = target;
    } else if (value.trim()) {
      this._transforms.push({ order: 9999, value: value, target: target });
    }
    this.emit('change');
  }


  /**
   * Returns the fields that a rule can name, for its editor: the source fields, and the values
   * inside those that hold JSON.
   * @param  features - The features that the rules are tried on
   * @return The fields
   */
  protected _ruleFields(features: GeoJSONData[]): RuleEditorField[] {
    return visibleNodes(this._fieldTree(features).values(), new Set(this._allPaths(features)))
      .filter(d => d.kind === 'value' || !d.depth)
      .map(d => ({ path: d.path, isNested: d.depth > 0, example: d.example }));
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
   * Renders the lookup tables: the ones the rules use, and the user's own. Each opens in an
   * editor of its own, and the user's can be deleted.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param isLocked - `true` if the tables can't be changed here
   */
  protected _renderTableList($parent: D3Selection, isLocked: boolean): void {
    const ds = this.dataset;
    const context = this.context;
    const l10n = context.systems.l10n!;
    const rapid = context.systems.rapid;   // (not on every screen in the tests)

    const prefix = 'rapid_dataset_settings.transform.tables';  // prefix for text strings
    const used = this._dict.tablesUsed();
    const userTables = [...(rapid?.tables.keys() ?? [])].filter(tableID => rapid?.isUserTable(tableID));
    const tableIDs = [...new Set<TableID>([...used, ...userTables, ...this.TableEditor.tables.keys()])]
      .filter(tableID => used.has(tableID) || !!this.TableEditor.table(tableID));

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
      .append('h4')
      .attr('class', 'transform-tables-heading');

    $$wrap
      .append('p')
      .attr('class', 'transform-tables-about');

    const $$table: D3EnterSelection = $$wrap
      .append('table')
      .attr('class', 'transform-tables-list');

    const $$headRow: D3EnterSelection = $$table
      .append('thead')
      .append('tr');

    for (const column of ['id', 'values', 'used']) {
      $$headRow
        .append('th')
        .attr('class', `tables-${column}`);
    }
    $$headRow
      .append('th')
      .attr('class', 'tables-actions shrink');

    $$table
      .append('tbody');

    $$wrap
      .append('button')
      .attr('class', 'minor tables-add')
      .on('click', (e: PointerEvent) => {
        (e?.currentTarget as HTMLElement | undefined)?.blur();
        const tableID = this._newTableID('table');
        this.TableEditor.addTable(new RapidLookupTable(tableID));
        this.emit('change');
        this._openTable(tableID);
      });

    $wrap = $wrap.merge($$wrap);

    $wrap.select('.transform-tables-heading')
      .text(l10n.t(`${prefix}.list_heading`));
    $wrap.select('.transform-tables-about')
      .text(l10n.t(`${prefix}.list_about`));
    for (const column of ['id', 'values', 'used']) {
      $wrap.select(`thead th.tables-${column}`)
        .text(l10n.t(`${prefix}.list.${column}`));
    }
    $wrap.select('.transform-tables-list')
      .classed('hide', !tableIDs.length);
    $wrap.select('.tables-add')
      .classed('hide', isLocked)
      .text(l10n.t(`${prefix}.add_table`));

    let $rows: D3Selection = $wrap.select('tbody').selectAll('.tables-row')
      .data(tableIDs, (d: TableID) => d);

    $rows.exit()
      .remove();

    const $$rows: D3EnterSelection = $rows
      .enter()
      .append('tr')
      .attr('class', 'tables-row');

    for (const column of ['id', 'values', 'used']) {
      $$rows
        .append('td')
        .attr('class', `tables-${column}`);
    }

    const $$actions: D3EnterSelection = $$rows
      .append('td')
      .attr('class', 'tables-actions')
      .append('div')
      .attr('class', 'rapid-row-actions');

    $$actions
      .append('label')
      .attr('class', 'tables-action-edit rapid-row-action')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        e.preventDefault();
        this._openTable(tableID);
      })
      .call(uiIcon('#fas-pen'));

    $$actions
      .append('label')
      .attr('class', 'tables-action-trash rapid-row-action')
      .on('click', (e: PointerEvent, tableID: TableID) => {
        e.preventDefault();
        this.TableEditor.deleteTable(tableID);
        this.emit('change');
      })
      .call(uiIcon('#fas-xmark'));

    $rows = $rows.merge($$rows).order();

    $rows.select('.tables-id')
      .text((tableID: TableID) => tableID);
    $rows.select('.tables-values')
      .classed('missing', (tableID: TableID) => !this.TableEditor.table(tableID))
      .text((tableID: TableID) => {
        const table = this.TableEditor.table(tableID);
        return table ? table.rows.size.toLocaleString(l10n.localeCode) : l10n.t(`${prefix}.list.missing`);
      });
    $rows.select('.tables-used')
      .text((tableID: TableID) => usersOf(tableID).join(', '));
    $rows.select('.tables-action-edit')
      .attr('title', isLocked ? l10n.t(`${prefix}.list.view`) : l10n.t(`${prefix}.list.edit`));
    $rows.select('.tables-action-trash')
      .classed('hide', (tableID: TableID) => isLocked || !this.TableEditor.canDelete(tableID))
      .attr('title', l10n.t(`${prefix}.list.delete`));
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
   * Renames a table in the rules that look up in it, after a new table was renamed.
   * @param oldID - The table's ID
   * @param newID - Its new ID
   */
  protected _renameLookups(oldID: TableID, newID: TableID): void {
    const oldRef = `lookup(${JSON.stringify(oldID)}`;
    const newRef = `lookup(${JSON.stringify(newID)}`;
    for (const row of this._transforms) {
      if (row.value?.includes(oldRef)) row.value = row.value.replaceAll(oldRef, newRef);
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
    const tableID = this._newTableID(field.target);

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

    this.TableEditor.addTable(new RapidLookupTable(tableID, values.map(([value]) => [value, {}])));
    this._transforms.push({ order: 9999, value: `lookup(${JSON.stringify(tableID)}, ${field.path})` });
    return tableID;
  }


  /**
   * Counts the values that the rules look up in a table, in the features: for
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
   * Finds the fields that the features have, and what's inside those that hold JSON, as a tree.
   * The items of a list are put together as its first item (`[0]`), which stands for all of them.
   * @param  features - The features to look at
   * @return The source fields, in the order they're first seen, each holding what's inside it
   */
  protected _fieldTree(features: GeoJSONData[]): Map<string, FieldNode> {
    const roots = new Map<string, FieldNode>();
    let size = 0;

    const visit = (seen: Set<string>, siblings: Map<string, FieldNode>, label: string, path: string, field: string, target: string, val: unknown, depth: number): void => {
      if (val === null || val === undefined || val === '') return;

      const kind = Array.isArray(val) ? 'list' : (typeof val === 'object') ? 'object' : 'value';
      let node = siblings.get(label);
      if (!node) {
        if (size >= MAX_PATHS) return;
        size++;
        node = { path: path, field: field, target: target, label: label, depth: depth, kind: kind, example: '', isText: false, size: 0, count: 0, children: new Map() };
        siblings.set(label, node);
      }
      if (!seen.has(path)) {
        seen.add(path);
        node.count++;
      }
      if (kind === 'value' && !node.example) {
        node.example = String(val);
        node.isText = (typeof val === 'string');
      }

      if (depth >= MAX_DEPTH || kind === 'value') return;
      if (Array.isArray(val)) {
        node.size = Math.max(node.size, val.length);
        for (const item of val) {
          visit(seen, node.children, '[0]', `${path}[0]`, field, target, item, depth + 1);
        }
      } else {
        const entries = Object.entries(val as Record<string, unknown>);
        node.size = Math.max(node.size, entries.length);
        for (const [k, v] of entries) {
          const step = Expression.isIdentifier(k) ? `.${k}` : `[${JSON.stringify(k)}]`;
          visit(seen, node.children, k, path + step, field, k, v, depth + 1);
        }
      }
    };

    for (const feature of features) {
      const seen = new Set<string>();    // (a feature counts once for each path)
      const values = Expression.activation(feature.properties).fields as Record<string, unknown>;
      for (const [k, v] of Object.entries(values)) {
        visit(seen, roots, k, Expression.fieldReference(k), k, k, v, 0);
      }
    }

    return roots;
  }


  /**
   * Returns the paths of every node in the tree of the features' fields.
   * @param  features - The features to look at
   * @return The paths
   */
  protected _allPaths(features: GeoJSONData[]): string[] {
    const paths: string[] = [];
    const visit = (node: FieldNode): void => {
      paths.push(node.path);
      for (const child of node.children.values()) visit(child);
    };
    for (const node of this._fieldTree(features).values()) visit(node);
    return paths;
  }


  /**
   * Returns one feature's fields as a tree: each value as it is, and every item of a list (up to
   * `MAX_ITEMS`).
   * @param  properties - The feature's source values
   * @return The source fields, each holding what's inside it
   */
  protected _valueTree(properties: Record<string, unknown>): Map<string, FieldNode> {
    const values = Expression.activation(properties).fields as Record<string, unknown>;

    const make = (label: string, path: string, field: string, target: string, val: unknown, depth: number): FieldNode => {
      const kind = Array.isArray(val) ? 'list' : (val !== null && typeof val === 'object') ? 'object' : 'value';
      const node: FieldNode = {
        path: path, field: field, target: target, label: label, depth: depth, kind: kind,
        example: (kind === 'value') ? String(val) : '', isText: (typeof val === 'string'), size: 0, count: 1, children: new Map()
      };
      if (Array.isArray(val)) {
        node.size = val.length;
        val.slice(0, MAX_ITEMS).forEach((item, i) => {
          node.children.set(`[${i}]`, make(`[${i}]`, `${path}[${i}]`, field, target, item, depth + 1));
        });
      } else if (kind === 'object') {
        const entries = Object.entries(val as Record<string, unknown>);
        node.size = entries.length;
        for (const [k, v] of entries) {
          const step = Expression.isIdentifier(k) ? `.${k}` : `[${JSON.stringify(k)}]`;
          node.children.set(k, make(k, path + step, field, k, v, depth + 1));
        }
      }
      return node;
    };

    const roots = new Map<string, FieldNode>();
    for (const [k, v] of Object.entries(values)) {
      if (v === null || v === undefined || v === '') continue;
      roots.set(k, make(k, Expression.fieldReference(k), k, k, v, 0));
    }
    return roots;
  }


  /**
   * Create a default transform.
   * This just adds a row that copies all source attributes directly to target tags.
   */
  protected _createDefault(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    this._transforms.push({ order: 0, copyAll: true });
  }


  /**
   * Makes a rule for each source field of the loaded data, which copies it to a tag of the same
   * name: a place to start, where each rule can then be changed or deleted.
   */
  protected _createForEachField(): void {
    if (this._transforms.length > 0) return;   // there are transforms already
    let order = 0;
    for (const node of this._fieldTree(this._features()).values()) {
      this._transforms.push({ order: order++, value: node.path, target: node.field });
    }
  }
}
