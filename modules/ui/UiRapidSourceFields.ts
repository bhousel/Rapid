import { EventEmitter } from 'tseep/lib/ee-safe';
import { Expression } from '../lib/Expression.ts';
import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FormulaName } from './formula/formula_names.ts';
import type { GeoJSONData } from '../data/GeoJSONData.ts';


/**
 * A field of the loaded features, or a place inside one that holds JSON, as the tree of Source
 * Fields shows it (see `UiRapidSourceFields.fieldTree` and `valueTree`).
 */
export interface FieldNode {
  /** How an expression names it: `source.SURFACE`, `source["addr:street"]`, `source.names.primary` */
  path: string;
  /** The source field it's in */
  field: string;
  /** The tag that a rule for it would give, at first: the last name in its path */
  tag: string;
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
  /** How many different values it has in the features tried (0 for a group or a list) */
  distinct: number;
  /** What it holds, by label, in the order they're first seen */
  children: Map<string, FieldNode>;
}

/** What a formula editor says about the tree, to list it as `source` (see `UiRapidSourceFields.formulaName`) */
export type FormulaSourceOptions = Pick<SourceFieldsOptions, 'features' | 'loaded' | 'loadState' | 'sampleIndex' | 'isLocked' | 'isMarked'>;

/** What the tree shows, and what its rows can do */
export interface SourceFieldsOptions {
  /** The features whose fields it shows (only their `properties` are read) */
  features: Pick<GeoJSONData, 'properties'>[];
  /** How many features are loaded (more than `features`, if only the first of them are tried) */
  loaded: number;
  /** While there are no features: `loading` if data is loading, `failed` if it failed to load, else `null` */
  loadState: 'loading' | 'failed' | null;
  /** Which of the features the values are shown for */
  sampleIndex: number;
  /** The rules that read each source field, by their order, for the Rules column, or `null` for no such column */
  readBy: Map<string, number[]> | null;
  /** The rules that read every source field (the whole of `source`), by their order */
  readAll: number[];
  /** `true` to show how many features have each field, and how many different values (and a header) */
  showCounts: boolean;
  /** `true` to put a field of values in the formula being written when it's clicked (in a formula's editor) */
  canInsert: boolean;
  /** `true` if the rules can't be changed (a click puts nothing in the formula) */
  isLocked: boolean;
  /** `true` to show the one feature as it is, with every item of its lists (the Rapid inspector does) */
  isOneFeature?: boolean;
  /** Returns `true` for a field to mark (one the rule being written reads), if any are marked */
  isMarked?: (node: FieldNode) => boolean;
}


// How many fields and paths the tree shows, how deep into JSON it goes, and how many items of a list it shows for one feature
const MAX_PATHS = 200;
const MAX_DEPTH = 4;
const MAX_ITEMS = 50;


/**
 * `UiRapidSourceFields` shows the fields that a dataset's loaded features have, as a tree, like a
 * browser's developer tools show an object: a field that holds JSON opens to show what it holds.
 * Each shows its value in one of the features (buttons step through them), how many of the
 * features have it, and how many different values they have. The Transform step shows it (see `UiRapidDatasetTransform`), and so do the
 * editors of its formulas (see `formulaName`) and the Rapid inspector (see
 * `UiRapidInspector`), each with a tree of its own.
 *
 * It's handed the selections to render into, with what to show, on each render: its owner renders
 * it again when something changes.
 *
 * Events available:
 * - `change`:  Fires when a field is opened or closed: the owner renders again
 * - `sample`:  Fires with the index of the feature to show the values of, from the buttons
 * - `hover`:   Fires with the row's element and its field as the pointer comes over a row, and with `null` as it leaves
 * - `insert`:  Fires with a field, to put it in the rule being written
 * - `load`:    Fires when the user asks to load some data, while there's none
 */
export class UiRapidSourceFields extends EventEmitter {
  public context: Context;

  /** The paths that are open in the tree */
  protected _expanded: Set<string>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super();
    this.context = context;
    this._expanded = new Set<string>();
  }


  /**
   * Closes every field that's open.
   */
  public reset(): void {
    this._expanded.clear();
  }


  /**
   * Renders which feature the values are shown for, with buttons to show the one before or after it.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param options - What to show
   */
  public renderNav($parent: D3Selection, options: Pick<SourceFieldsOptions, 'features' | 'loaded' | 'sampleIndex'>): void {
    const nav = { total: options.features.length, loaded: options.loaded, sampleIndex: options.sampleIndex };
    uiRenderSampleNav(this.context, $parent, nav, (index: number) => { this.emit('sample', index); });
  }


  /**
   * Renders the tree of the features' fields. Each shows its value in the feature shown, how many
   * of the features have it, how many different values they have, and (with `readBy`) which rules
   * read it. With no features, it says
   * so, and offers to load some data.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param options - What to show
   */
  public renderTree($parent: D3Selection, options: SourceFieldsOptions): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
    const expanded = this._expanded;
    const features = options.features;
    const nodes = (options.isOneFeature && features.length) ? UiRapidSourceFields.valueTree(features[0].properties)
      : UiRapidSourceFields.fieldTree(features);
    const shown = uiVisibleNodes(nodes.values(), expanded);
    const readBy = options.readBy;
    const readAll = options.readAll;
    const isInsert = options.canInsert;
    const isLocked = options.isLocked;
    const showCounts = options.showCounts;
    let columns = ['name'];
    if (showCounts) {
      columns = readBy ? ['name', 'count', 'distinct', 'used'] : ['name', 'count', 'distinct'];
    }

    // The values of the feature shown, by their paths
    const values = new Map<string, FieldNode>();
    const sample = features[options.sampleIndex];
    if (sample) {
      const visit = (node: FieldNode): void => {
        values.set(node.path, node);
        for (const child of node.children.values()) visit(child);
      };
      for (const node of UiRapidSourceFields.valueTree(sample.properties).values()) visit(node);
    }

    this._renderLoadNote($parent, options);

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

    $$tree
      .append('div')
      .attr('class', 'tree-header');

    // update
    $tree = $tree.merge($$tree)
      .classed('no-used', !readBy)
      .classed('no-counts', !showCounts);

    $tree.select('.tree-header').selectAll('span')
      .data(columns, (d: string) => d)
      .join('span')
      .attr('class', (d: string) => `tree-header-${d}`)
      .text((d: string) => l10n.t(`${prefix}.header.${d}`));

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
      .on('mouseenter', (e: PointerEvent, d: FieldNode) => this.emit('hover', e.currentTarget as HTMLElement, d))
      .on('mouseleave', (e: PointerEvent) => this.emit('hover', e.currentTarget as HTMLElement, null));

    const $$name: D3EnterSelection = $$rows
      .append('div')
      .attr('class', 'tree-name');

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
      .attr('class', 'tree-distinct');

    $$rows
      .append('span')
      .attr('class', 'tree-used');

    // update
    $rows = $rows.merge($$rows).order();

    // A field that holds JSON opens or closes; a field of values goes in the rule, in the rule's editor.
    $rows.select('.tree-name')
      .on('click', (e: PointerEvent, d: FieldNode) => {
        if (d.kind === 'value') {
          if (isInsert && !isLocked) this.emit('insert', d);
          return;
        }
        if (expanded.has(d.path)) {
          expanded.delete(d.path);
        } else {
          expanded.add(d.path);
        }
        this.emit('change');
      });

    // The rules that read a field: those that name it, and those that read every field
    const ordersOf = (d: FieldNode): number[] => {
      if (!readBy) return [];
      return [...new Set<number>([...(readBy.get(d.field) ?? []), ...readAll])].sort((a, b) => a - b);
    };
    const isRead = (d: FieldNode): boolean => ordersOf(d).length > 0;

    $rows
      .classed('nested', (d: FieldNode) => d.depth > 0)
      .classed('open', (d: FieldNode) => expanded.has(d.path))
      .classed('leaf', (d: FieldNode) => d.kind === 'value')
      .classed('insertable', (d: FieldNode) => isInsert && !isLocked && d.kind === 'value')
      .classed('absent', (d: FieldNode) => !!sample && !values.has(d.path))
      .classed('unread', (d: FieldNode) => !!readBy && !d.depth && !isRead(d))
      .classed('related', (d: FieldNode) => !!options.isMarked?.(d))
      .style('--tree-depth', (d: FieldNode) => d.depth);

    $rows.select('.tree-key')
      .text((d: FieldNode) => d.label);

    // The value in the feature shown (the feature may not have it)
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

    $rows.select('.tree-distinct')
      .text((d: FieldNode) => (d.kind === 'value') ? d.distinct.toLocaleString(l10n.localeCode) : '');

    $rows.select('.tree-used')
      .text((d: FieldNode) => {
        if (d.depth || !readBy) return '';
        return ordersOf(d).join(', ');
      });
  }


  /**
   * Returns the tree as `source`, one of the names that a formula can use, for the Environment of a
   * formula editor. A click on a field puts it in the formula. (No counts: the editor has less room.)
   * @param  options - The features, and which of them the formula is tested on
   * @return The name, which opens to show the tree
   */
  public formulaName(options: FormulaSourceOptions): FormulaName {
    return {
      name: 'source',
      render: ($parent: D3Selection) => {
        const $fields: D3Selection = $parent.selectAll('.rule-fields')
          .data([0])
          .join('div')
          .attr('class', 'rule-fields');
        this.renderTree($fields, { ...options, readBy: null, readAll: [], showCounts: false, canInsert: true });
      }
    };
  }


  /**
   * Returns `true` if a formula reads a field (or, inside JSON, names its path).
   * @param  node - The field
   * @param  expr - The formula, parsed, or `null` while it's empty or can't be read
   * @return `true` if it reads it
   */
  public static isRead(node: FieldNode, expr: Expression | null): boolean {
    if (!expr?.reads.source.includes(node.field)) return false;
    return !node.depth || expr.text.includes(node.path);
  }


  /**
   * Renders the note that no data is loaded, with a link that loads some, or says that it's loading.
   * @param $parent - Parent D3Selection that this content should render itself into
   * @param options - What to show
   */
  protected _renderLoadNote($parent: D3Selection, options: SourceFieldsOptions): void {
    const context = this.context;
    const l10n = context.systems.l10n!;

    const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
    const loadState = options.loadState;

    let $note: D3Selection = $parent.selectAll('.sources-no-data')
      .data(options.features.length ? [] : [0]);

    // exit
    $note.exit()
      .remove();

    // enter
    const $$note: D3EnterSelection = $note
      .enter()
      .insert('div', ':first-child')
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
        this.emit('load');
      });

    // update
    $note = $note.merge($$note);

    let text = l10n.t(`${prefix}.no_data`);
    if (loadState === 'loading') {
      text = l10n.t(`${prefix}.loading`);
    } else if (loadState === 'failed') {
      text = l10n.t(`${prefix}.failed`);
    }
    $note.select('.sources-no-data-text')
      .text(text + ' ');
    $note.select('.sources-load')
      .classed('hide', loadState === 'loading')
      .text(l10n.t(`${prefix}.load`));
  }


  /**
   * Finds the fields that the features have, and what's inside those that hold JSON, as a tree.
   * The items of a list are put together as its first item (`[0]`), which stands for all of them.
   * @param  features - The features to look at
   * @return The source fields, in the order they're first seen, each holding what's inside it
   */
  public static fieldTree(features: Pick<GeoJSONData, 'properties'>[]): Map<string, FieldNode> {
    const roots = new Map<string, FieldNode>();
    const distinct = new Map<FieldNode, Set<string>>();
    let size = 0;

    const visit = (seen: Set<string>, siblings: Map<string, FieldNode>, label: string, path: string, field: string, tag: string, val: unknown, depth: number): void => {
      if (val === null || val === undefined || val === '') return;

      const kind = Array.isArray(val) ? 'list' : (typeof val === 'object') ? 'object' : 'value';
      let node = siblings.get(label);
      if (!node) {
        if (size >= MAX_PATHS) return;
        size++;
        node = { path: path, field: field, tag: tag, label: label, depth: depth, kind: kind, example: '', isText: false, size: 0, count: 0, distinct: 0, children: new Map() };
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
      if (kind === 'value') {
        let values = distinct.get(node);
        if (!values) {
          values = new Set<string>();
          distinct.set(node, values);
        }
        values.add(String(val));
      }

      if (depth >= MAX_DEPTH || kind === 'value') return;
      if (Array.isArray(val)) {
        node.size = Math.max(node.size, val.length);
        for (const item of val) {
          visit(seen, node.children, '[0]', `${path}[0]`, field, tag, item, depth + 1);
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
      const values = Expression.sourceValues(feature.properties);
      for (const [k, v] of Object.entries(values)) {
        visit(seen, roots, k, Expression.fieldReference(k), k, k, v, 0);
      }
    }

    for (const [node, values] of distinct) {
      node.distinct = values.size;
    }
    return roots;
  }


  /**
   * Returns one feature's fields as a tree: each value as it is, and every item of a list (up to
   * `MAX_ITEMS`).
   * @param  properties - The feature's source values
   * @return The source fields, each holding what's inside it
   */
  public static valueTree(properties: Record<string, unknown>): Map<string, FieldNode> {
    const values = Expression.sourceValues(properties);

    const roots = new Map<string, FieldNode>();
    for (const [k, v] of Object.entries(values)) {
      if (v === null || v === undefined || v === '') continue;
      roots.set(k, uiValueNode(k, Expression.fieldReference(k), v, MAX_ITEMS));
    }
    return roots;
  }
}


/**
 * Returns a value as a node of a tree, holding what's inside it: each value as it is, and the items of
 * each list. (Source Fields shows a feature's fields this way, and the Formula Editor the variables.)
 * @param  name - What the tree calls it
 * @param  path - How an expression names it, like `source.SURFACE`
 * @param  value - The value
 * @param  maxItems - How many items of a list it has, at most
 * @return The node
 */
export function uiValueNode(name: string, path: string, value: unknown, maxItems = Infinity): FieldNode {
  const make = (label: string, path: string, tag: string, val: unknown, depth: number): FieldNode => {
    const kind = Array.isArray(val) ? 'list' : (val !== null && typeof val === 'object') ? 'object' : 'value';
    const node: FieldNode = {
      path: path, field: name, tag: tag, label: label, depth: depth, kind: kind,
      example: (kind === 'value') ? String(val) : '', isText: (typeof val === 'string'), size: 0, count: 1,
      distinct: (kind === 'value') ? 1 : 0, children: new Map()
    };
    if (Array.isArray(val)) {
      node.size = val.length;
      val.slice(0, maxItems).forEach((item, i) => {
        node.children.set(`[${i}]`, make(`[${i}]`, `${path}[${i}]`, tag, item, depth + 1));
      });
    } else if (kind === 'object') {
      const entries = Object.entries(val as Record<string, unknown>);
      node.size = entries.length;
      for (const [k, v] of entries) {
        const step = Expression.isIdentifier(k) ? `.${k}` : `[${JSON.stringify(k)}]`;
        node.children.set(k, make(k, path + step, k, v, depth + 1));
      }
    }
    return node;
  };

  return make(name, path, name, value, 0);
}


/**
 * Returns the nodes of a tree that are showing: each node, then what it holds if it's open.
 * @param  nodes - The nodes at the top of the tree
 * @param  expanded - The paths of the nodes that are open
 * @return The nodes, in the order they're shown
 */
export function uiVisibleNodes(nodes: Iterable<FieldNode>, expanded: Set<string>): FieldNode[] {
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
 * Renders which of some features is shown, "2 of 1,000", with buttons to show the one before or
 * after it. (Source Fields shows one, and so does the editor of a matching rule.)
 * @param context - Global shared application context
 * @param $parent - Parent D3Selection that this content should render itself into
 * @param nav - How many features there are, how many are loaded (if only the first of them are
 *   tried), and which is shown
 * @param onSample - Called with the index of the feature to show, from the buttons
 */
export function uiRenderSampleNav(
  context: Context,
  $parent: D3Selection,
  nav: { total: number, loaded: number, sampleIndex: number },
  onSample: (index: number) => void
): void {
  const l10n = context.systems.l10n!;

  const prefix = 'rapid_dataset_settings.transform.sources';  // prefix for text strings
  const total = nav.total;
  const loaded = Math.max(total, nav.loaded);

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

  $$nav
    .append('button')
    .attr('class', 'minor transform-sample-prev')
    .call(uiIcon('#fas-chevron-left'));

  $$nav
    .append('button')
    .attr('class', 'minor transform-sample-next')
    .call(uiIcon('#fas-chevron-right'));

  // update
  $nav = $nav.merge($$nav);

  // (the handlers are set on each render, so they step from the index shown now)
  const step = (by: number) => (e: PointerEvent) => {
    (e?.currentTarget as HTMLElement | undefined)?.blur();
    if (!total) return;
    onSample((nav.sampleIndex + by + total) % total);
  };

  const n = (nav.sampleIndex + 1).toLocaleString(l10n.localeCode);
  $nav
    .classed('hide', !total);
  $nav.select('.transform-sample-label')
    .text(l10n.t((loaded > total) ? `${prefix}.sample_some` : `${prefix}.sample`, { n: n, total: total.toLocaleString(l10n.localeCode) }));
  $nav.selectAll('button')
    .classed('hide', total < 2);
  $nav.select('.transform-sample-prev')
    .on('click', step(-1))
    .attr('title', l10n.t(`${prefix}.previous`));
  $nav.select('.transform-sample-next')
    .on('click', step(1))
    .attr('title', l10n.t(`${prefix}.next`));
}
