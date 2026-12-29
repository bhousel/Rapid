import { select } from 'd3-selection';
import { uiIcon } from '../icon.ts';

import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/** A name that a formula can use, with what it holds: `source`, `tags`, `geometry`, `candidate`, `lists` or `tables` */
export interface FormulaName {
  /** Its name in a formula */
  name: string;
  /** A hint beside its name, localized, in grey (what to do with it: "Enter test tags here…"), if any */
  hint?: string;
  /** Its value, if it's just some text (`geometry`): it's shown beside its name, and there's nothing to open */
  value?: string;
  /** Renders what it holds, under its name (it's rendered while it's closed too, hidden) */
  render?: ($parent: D3Selection) => void;
}

/** What the names do (see `uiRenderNames`) */
export interface FormulaNamesOptions {
  /** Returns `true` if a name is open */
  isOpen: (name: string) => boolean;
  /** Called with a name to open or close */
  onToggle: (name: string) => void;
  /** Called with a name that's clicked, to put it in a formula, or `null` if a click opens or closes it */
  onInsert: ((name: string) => void) | null;
}


/**
 * Renders some names that a formula can use, each as an object of a browser's developer tools
 * shows: `source: {…}` opens to show what it holds. (The formula editor's Environment shows them,
 * and so does the Rapid inspector.)
 * @param context - Global shared application context
 * @param $parent - Parent D3Selection that this content should render itself into
 * @param names - The names, in order
 * @param options - Which are open, and what a click does
 */
export function uiRenderNames(context: Context, $parent: D3Selection, names: FormulaName[], options: FormulaNamesOptions): void {
  const l10n = context.systems.l10n!;

  const { onInsert, onToggle } = options;
  const isPlain = (d: FormulaName): boolean => d.value !== undefined;
  const isOpen = (d: FormulaName): boolean => !isPlain(d) && options.isOpen(d.name);
  const toggle = (_e: PointerEvent, d: FormulaName): void => { if (!isPlain(d)) onToggle(d.name); };

  let $names: D3Selection = $parent.selectAll('.rule-name')
    .data(names, (d: FormulaName) => d.name);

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
    .call(uiIcon('#fas-caret-right'));

  $$head
    .append('span')
    .attr('class', 'tree-key rule-name-key');

  $$head
    .append('span')
    .attr('class', 'tree-value rule-name-summary');

  $$head
    .append('span')
    .attr('class', 'rule-name-hint');

  $$names
    .append('div')
    .attr('class', 'rule-name-body');

  $$names
    .append('div')
    .attr('class', 'rule-name-end')
    .text('}');

  // update
  $names = $names.merge($$names).order();

  $names.select('.rule-name-head')
    .classed('open', isOpen)
    .classed('plain', isPlain)
    .classed('insertable', !!onInsert);
  $names.select('.tree-toggle')
    .on('click', toggle);
  $names.select('.rule-name-key')
    .attr('title', onInsert ? l10n.t('rapid_dataset_settings.formula.help.insert_title') : null)
    .text((d: FormulaName) => d.name)
    .on('click', onInsert ? (_e: PointerEvent, d: FormulaName) => onInsert(d.name) : toggle);
  $names.select('.rule-name-summary')
    .classed('summary', (d: FormulaName) => !isPlain(d))
    .classed('text', isPlain)
    .text((d: FormulaName) => isPlain(d) ? JSON.stringify(d.value) : isOpen(d) ? '{' : '{…}')
    .on('click', toggle);
  $names.select('.rule-name-hint')
    .classed('hide', (d: FormulaName) => !d.hint)
    .text((d: FormulaName) => d.hint ?? '');
  $names.select('.rule-name-end')
    .classed('hide', (d: FormulaName) => !isOpen(d));
  $names.select('.rule-name-body')
    .classed('hide', (d: FormulaName) => !isOpen(d))
    .each((d: FormulaName, i: number, nodes: ArrayLike<HTMLElement>) => d.render?.(select(nodes[i])));
}


/** A tag to show (see `uiRenderTags`): `value` is `null` for one that the feature doesn't have */
export interface FormulaTagRow {
  key: string;
  value: string | null;
}


/**
 * Renders a feature's tags, as a browser's developer tools show what an object holds. (The Rapid
 * inspector shows them under `tags`, and so do the Match step and the editor of a filter.)
 * @param context - Global shared application context
 * @param $parent - Parent D3Selection that this content should render itself into
 * @param tags - The tags
 * @param wanted - Keys to show even if the feature has no such tag: those that a rule reads
 * @param onInsert - Called with a key that's clicked, to put it in a formula, or `null` if a click does nothing
 */
export function uiRenderTags(
  context: Context,
  $parent: D3Selection,
  tags: Record<string, unknown>,
  wanted: string[] = [],
  onInsert: ((key: string) => void) | null = null
): void {
  const l10n = context.systems.l10n!;

  const rows: FormulaTagRow[] = Object.entries(tags).map(([key, value]) => ({ key: key, value: String(value) }));
  for (const key of wanted) {
    if (!Object.hasOwn(tags, key)) rows.push({ key: key, value: null });
  }

  const $tree: D3Selection = $parent.selectAll('.transform-tree')
    .data([0])
    .join('div')
    .attr('class', 'transform-tree');

  let $rows: D3Selection = $tree.selectAll('.tree-row')
    .data(rows, (d: FormulaTagRow) => d.key);

  // exit
  $rows.exit()
    .remove();

  // enter
  const $$rows: D3EnterSelection = $rows.enter()
    .append('div')
    .attr('class', 'tree-row leaf');

  const $$name: D3EnterSelection = $$rows
    .append('div')
    .attr('class', 'tree-name');

  $$name
    .append('span')
    .attr('class', 'tree-toggle');

  $$name
    .append('span')
    .attr('class', 'tree-key');

  $$name
    .append('span')
    .attr('class', 'tree-value');

  // update
  $rows = $rows.merge($$rows).order();

  $rows
    .classed('missing', (d: FormulaTagRow) => d.value === null)
    .classed('insertable', !!onInsert);
  $rows.select('.tree-key')
    .attr('title', onInsert ? l10n.t('rapid_dataset_settings.formula.help.insert_title') : null)
    .text((d: FormulaTagRow) => d.key)
    .on('click', onInsert ? (_e: PointerEvent, d: FormulaTagRow) => onInsert(d.key) : null);
  $rows.select('.tree-value')
    .classed('text', (d: FormulaTagRow) => d.value !== null)
    .text((d: FormulaTagRow) => (d.value === null) ? l10n.t('rapid_dataset_settings.transform.result.nothing') : JSON.stringify(d.value));

  $parent.selectAll('.no-tags')
    .data(rows.length ? [] : [0])
    .join('div')
    .attr('class', 'no-tags')
    .text(l10n.t('rapid_dataset_settings.transform.preview.nothing'));
}
