import { selection } from 'd3-selection';

import { AbstractUiCard } from './AbstractUiCard.ts';
import { ABSORBED_COLOR, CIRCLE_ALPHA, CUT_COLOR, JOIN_COLOR, SHAPE_OPACITY, STATUS_COLORS } from '../../pixi/PixiLayerDebug.ts';
import { uiIcon } from '../icon.ts';
import { utilCmd } from '../../util/cmd.ts';

import type { Context } from '../../Context.ts';
import type { D3Selection } from 'd3-selection';


/** The debug views the card offers, one at a time. Each but `none` is a debug flag (see `Context.setDebug`). */
const VIEWS = ['none', 'conflation', 'label'] as const;
type DebugView = typeof VIEWS[number];

/** One line of a legend: a swatch drawn like what's on the map, and what it means */
interface LegendItem {
  id: string;
  /**
   * `dot`: a small marker; `circle`: a translucent disc; `ring`: a circle's edge; `line`: a translucent
   * line; `square`: a marker; `chip`: a color; `box`: a translucent box; `area`: a dot over a bar, partly filled
   */
  shape: 'dot' | 'circle' | 'ring' | 'line' | 'square' | 'chip' | 'box' | 'area';
  color: number;
  alpha?: number;
}

/** A part of a legend, with a heading (or none, for a legend of one part) */
interface LegendSection {
  id: string | null;
  items: LegendItem[];
}

/** The color of a test's shape in the legend: its color on the map says the result, explained below it */
const TEST_COLOR = 0xffffff;

/** What each debug view draws, in the order to explain it */
const LEGENDS: Record<DebugView, LegendSection[]> = {
  none: [],
  conflation: [   // (see `PixiLayerDebug`)
    { id: 'tests', items: [         // the shape of each kind of feature's test..
      { id: 'point',     shape: 'ring',   color: TEST_COLOR, alpha: SHAPE_OPACITY },
      { id: 'line',      shape: 'line',   color: TEST_COLOR, alpha: SHAPE_OPACITY },
      { id: 'area',      shape: 'area',   color: TEST_COLOR }
    ]},
    { id: 'results', items: [       // ..and its color, for what it found
      { id: 'matched',   shape: 'chip',   color: STATUS_COLORS.matched },
      { id: 'unmatched', shape: 'chip',   color: STATUS_COLORS.unmatched },
      { id: 'absorbed',  shape: 'chip',   color: ABSORBED_COLOR },
      { id: 'unknown',   shape: 'chip',   color: STATUS_COLORS.unknown }
    ]},
    { id: 'details', items: [
      { id: 'join',      shape: 'dot',    color: JOIN_COLOR },
      { id: 'cut',       shape: 'square', color: CUT_COLOR },
      { id: 'search',    shape: 'circle', color: JOIN_COLOR, alpha: CIRCLE_ALPHA },
      { id: 'link',      shape: 'line',   color: STATUS_COLORS.matched, alpha: SHAPE_OPACITY }
    ]}
  ],
  label: [        // (see `PixiLayerLabels`, which tints its debug boxes these colors)
    { id: null, items: [
      { id: 'ok',        shape: 'box', color: 0x00ff00, alpha: 0.65 },
      { id: 'collision', shape: 'box', color: 0xff0000, alpha: 0.65 },
      { id: 'short',     shape: 'box', color: 0xffff33, alpha: 0.65 },
      { id: 'bendy',     shape: 'box', color: 0xff33ff, alpha: 0.65 }
    ]}
  ]
};


/**
 * `UiDebuggingCard` turns on one of the map's debug views at a time, and shows a legend for it:
 * - `conflation` shows how conflation sees the Rapid datasets (the `debug` layer, `PixiLayerDebug`)
 * - `label` shows where labels can and can't go (`PixiLayerLabels`)
 *
 * The views are debug flags on the context (`context.setDebug`). Showing more than one at a time
 * would mix up their colors, so choosing one here turns the others off.
 */
export class UiDebuggingCard extends AbstractUiCard {
  public id: string;

  protected _keys: string[] | null;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'debugging';

    const l10n = context.systems.l10n!;

    this._keys = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this._chooseView = this._chooseView.bind(this);
    this._setupKeybinding = this._setupKeybinding.bind(this);

    // Event listeners
    l10n.on('localechange', this._setupKeybinding);

    this._setupKeybinding();
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   */
  public override render($parent: D3Selection | null = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    if (!this.visible) return;

    const context = this.context;
    const l10n = context.systems.l10n!;
    const view = this._currentView();

    // .card-container
    let $wrap: D3Selection = $parent.selectAll('.card-container')
      .data([this.id], d => d);

    // enter
    const $$wrap = $wrap.enter()
      .append('div')
      .attr('class', d => `fillD2 card-container card-container-${d}`);

    const $$title = $$wrap
      .append('div')
      .attr('class', 'fillD2 card-title');

    $$title
      .append('h3');

    $$title
      .append('button')
      .attr('class', 'close')
      .on('click', this.toggle)
      .call(uiIcon('#rapid-icon-close'));

    const $$content = $$wrap
      .append('div')
      .attr('class', d => `card-content card-content-${d}`);

    $$content
      .append('ul')
      .attr('class', 'debugging-views');

    $$content
      .append('div')
      .attr('class', 'debugging-legend');


    // update
    this.$wrap = $wrap = $wrap.merge($$wrap);

    $wrap.selectAll('h3')
      .text(l10n.t('info_panels.debugging.title'));

    const $content: D3Selection = $wrap.selectAll('.card-content');


    // .debugging-view (a radio button for each)
    let $views: D3Selection = $content.selectAll('.debugging-views').selectAll('.debugging-view')
      .data(VIEWS, d => d);

    const $$views = $views.enter()
      .append('li')
      .attr('class', d => `debugging-view debugging-view-${d}`);

    const $$label = $$views
      .append('label');

    $$label
      .append('input')
      .attr('type', 'radio')
      .attr('name', 'debugging-view')
      .attr('value', d => d)
      .on('change', this._chooseView);

    $$label
      .append('span')
      .attr('class', 'debugging-view-label');

    $views = $views.merge($$views);

    $views.selectAll('.debugging-view-label')
      .text(d => l10n.t(`info_panels.debugging.views.${d}`));

    $views.selectAll('input')
      .property('checked', d => d === view);


    // .debugging-legend-section (what the chosen view draws, in parts)
    let $sections: D3Selection = $content.selectAll('.debugging-legend').selectAll('.debugging-legend-section')
      .data(LEGENDS[view], d => `${view}-${d.id}`);

    $sections.exit()
      .remove();

    const $$sections = $sections.enter()
      .append('div')
      .attr('class', 'debugging-legend-section');

    $$sections
      .filter(d => d.id)
      .append('h4');

    $$sections
      .append('ul');

    $sections = $sections.merge($$sections).order();

    $sections.selectAll('h4')
      .text(d => l10n.t(`info_panels.debugging.legend.${view}.${d.id}.title`));


    // .debugging-legend-item (a swatch, and what it means)
    let $items: D3Selection = $sections.selectAll('ul').selectAll('.debugging-legend-item')
      .data(d => {
        const section = d as LegendSection;
        return section.items.map(item => ({ ...item, section: section.id }));
      }, d => (d as LegendItem).id);

    $items.exit()
      .remove();

    const $$items = $items.enter()
      .append('li')
      .attr('class', 'debugging-legend-item');

    $$items
      .append('span')
      .attr('class', d => `debugging-swatch debugging-swatch-${d.shape}`)
      .style('background-color', d => colorCSS(d.color, d.alpha))
      .style('color', d => colorCSS(d.color, d.alpha));   // (a ring's edge, an area's dot and bar)

    $$items
      .append('span')
      .attr('class', 'debugging-legend-label');

    $items = $items.merge($$items).order();

    $items.selectAll('.debugging-legend-label')
      .text(d => {
        const key = d.section ? `${view}.${d.section}.${d.id}` : `${view}.${d.id}`;
        return l10n.t(`info_panels.debugging.legend.${key}`);
      });
  }


  /**
   * Returns the debug view that's on now: the first of the card's views whose debug flag is set.
   * @return The view, or `none`
   */
  protected _currentView(): DebugView {
    const context = this.context;
    return VIEWS.find(view => view !== 'none' && context.getDebug(view)) ?? 'none';
  }


  /**
   * Turns on the debug view that the user chose, and turns the others off.
   * @param e - The change event of a radio button
   * @param chosen - The view it stands for
   */
  protected _chooseView(e: Event, chosen: DebugView): void {
    const context = this.context;

    for (const view of VIEWS) {
      if (view === 'none') continue;
      const isOn = (view === chosen);
      if (context.getDebug(view) !== isOn) {
        context.setDebug(view, isOn);
      }
    }
    this.render();
  }


  /**
   * This sets up the keybinding, replacing existing if needed
   */
  protected _setupKeybinding(): void {
    const context = this.context;
    const keyboard = context.systems.keyboard!;
    const l10n = context.systems.l10n!;

    if (Array.isArray(this._keys)) {
      keyboard.global.off(this._keys);
    }

    this._keys = [utilCmd('⌘⇧' + l10n.t('shortcuts.command.toggle_debugging_card.key'))];
    keyboard.global.on(this._keys, this.toggle);
  }

}


/**
 * Returns a color as a CSS color.
 * @param color - The color, as a number (e.g. `0xff33ff`)
 * @param alpha - How opaque it is, 0–1 (default 1)
 * @return The CSS color, e.g. `rgba(255, 51, 255, 1)`
 */
function colorCSS(color: number, alpha: number = 1): string {
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
