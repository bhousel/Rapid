import { select } from 'd3-selection';
import { uiIcon } from './icon.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/** A name that a formula can use, with what it holds: `source`, `tags`, `candidate`, `lists` or `tables` */
export interface RapidName {
  /** Its name in a formula */
  name: string;
  /** A hint beside its name, localized, in grey (what to do with it: "Enter test tags here…"), if any */
  hint?: string;
  /** Renders what it holds, under its name (it's rendered while it's closed too, hidden) */
  render: ($parent: D3Selection) => void;
}

/** What the names do (see `rapidRenderNames`) */
export interface RapidNamesOptions {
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
export function rapidRenderNames(context: Context, $parent: D3Selection, names: RapidName[], options: RapidNamesOptions): void {
  const l10n = context.systems.l10n!;

  const { onInsert, onToggle } = options;
  const isOpen = (d: RapidName): boolean => options.isOpen(d.name);
  const toggle = (_e: PointerEvent, d: RapidName): void => onToggle(d.name);

  let $names: D3Selection = $parent.selectAll('.rule-name')
    .data(names, (d: RapidName) => d.name);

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
    .attr('class', 'tree-value summary rule-name-summary');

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
    .classed('insertable', !!onInsert);
  $names.select('.tree-toggle')
    .on('click', toggle);
  $names.select('.rule-name-key')
    .attr('title', onInsert ? l10n.t('rapid_dataset_settings.formula.help.insert_title') : null)
    .text((d: RapidName) => d.name)
    .on('click', onInsert ? (_e: PointerEvent, d: RapidName) => onInsert(d.name) : toggle);
  $names.select('.rule-name-summary')
    .text((d: RapidName) => isOpen(d) ? '{' : '{…}')
    .on('click', toggle);
  $names.select('.rule-name-hint')
    .classed('hide', (d: RapidName) => !d.hint)
    .text((d: RapidName) => d.hint ?? '');
  $names.select('.rule-name-end')
    .classed('hide', (d: RapidName) => !isOpen(d));
  $names.select('.rule-name-body')
    .classed('hide', (d: RapidName) => !isOpen(d))
    .each((d: RapidName, i: number, nodes: ArrayLike<HTMLElement>) => d.render(select(nodes[i])));
}
