import { select, selection } from 'd3-selection';
import { uiIcon } from './icon.ts';
import { UiTooltip } from './UiTooltip.ts';
import { utilEscapeHTML } from '../util/index.ts';

import type { Context } from '../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/** One of the chips in the footer */
interface FilterChip {
  /** `features`, `levels` or `dates` */
  id: string;
  icon: string;
  text: string;
  /** What it says for a screen reader, which can't see the icon */
  label: string;
  /** Text of the tooltip, as html */
  tooltip: string;
}


/**
 * `UiFilterStatus` adds up to 3 chips to the footer section, for what's being filtered:
 * - the number of features that are hidden, whatever hides them
 * - the range of levels (or layers) that's shown, if the user set one, even when it hides nothing in the view
 * - the range of dates that's shown, likewise
 * (was named "feature_info")
 */
export class UiFilterStatus {
  public context: Context;

  // Child components
  public Tooltip: UiTooltip;

  // D3 selections
  public $parent: D3Selection | null;

  public deferredRender: () => void;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;

    const gfx = context.systems.gfx!;
    const scheduler = context.systems.scheduler;  // optional

    // Create child components
    this.Tooltip = new UiTooltip(context).placement('top')
      .title((d: FilterChip) => d.tooltip);

    // D3 selections
    this.$parent = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this.click = this.click.bind(this);
    this.deferredRender = () => {
      // scheduler throttles the redraw; without it, just redraw immediately
      if (scheduler) {
        scheduler.throttle('UiFilterStatus-render', () => this.render(), { ms: 1000 });
      } else {
        this.render();
      }
    };

    // Event listeners
    gfx.on('draw', this.deferredRender);
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   */
  public render($parent = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    // Create/remove wrapper div if necessary
    let $wrap: D3Selection = $parent.selectAll('.filter-info')
      .data([0]);

    const $$wrap = $wrap.enter()
      .append('div')
      .attr('class', 'filter-info');

    // update
    $wrap = $wrap.merge($$wrap);

    const chips = this._getChips();

    $wrap
      .classed('hide', !chips.length);

    let $chips: D3Selection = $wrap.selectAll('.chip')
      .data(chips, (d: FilterChip) => d.id);

    // exit
    $chips.exit()
      .remove();

    // enter
    const $$chips: D3EnterSelection = $chips.enter()
      .append('a')
      .attr('class', (d: FilterChip) => `chip chip-${d.id}`)
      .attr('href', '#')
      .on('click', this.click)
      .call(this.Tooltip.attach)
      .each((d: FilterChip, i, nodes) => {
        select(nodes[i])
          .call(uiIcon(d.icon));
      });

    $$chips
      .append('span')
      .attr('class', 'count');

    // update
    $chips = $chips.merge($$chips)
      .order();

    $chips
      .attr('aria-label', (d: FilterChip) => d.label);

    $chips
      .select('.count')  // propagate bound data to child
      .text((d: FilterChip) => d.text);
  }


  /**
   * Gathers what to show: a chip for each kind of filtering that's going on.
   * @return The chips, in order
   */
  protected _getChips(): FilterChip[] {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const chips: FilterChip[] = [];
    const levelIDs = filters.activeLevelIDs;
    const levelsLabel = levelIDs
      .map(levelID => l10n.t(`filters.levels.status.${levelID}`, { range: filters.displayLevelRange(levelID) }))
      .join(', ');
    const dates = filters.displayDateRange();
    const datesLabel = dates && l10n.t('filters.dates.status', { range: dates });

    // Gather stats about what features are currently filtered
    const counts: [string, number][] = Object.entries(filters.getStats())
      .map(([filterID, filter]) => [filters.displayName(filterID), filter.count]);
    counts.push([levelsLabel, filters.levelCount], [datesLabel, filters.dateCount]);

    let total = 0;
    const details: string[] = [];
    for (const [title, count] of counts) {
      if (!count) continue;
      total += count;
      details.push(utilEscapeHTML(l10n.t('inspector.title_count', { title: title, count: count })));   // (a title is html, and the user can write this)
    }

    if (total) {
      chips.push({
        id: 'features',
        icon: '#fas-filter',
        text: total.toString(),
        label: `${l10n.t('filters.active')} ${total}`,
        tooltip: l10n.t('filters.active') + '<br/>' + details.join('<br/>')
      });
    }
    if (levelsLabel) {
      chips.push({
        id: 'levels',
        icon: '#pinhead-triangles_up_down',
        text: levelIDs.includes('layer') ? levelsLabel : filters.displayLevelRange(levelIDs[0]),   // a layer has to say so
        label: levelsLabel,
        tooltip: utilEscapeHTML(levelsLabel)
      });
    }
    if (datesLabel) {
      chips.push({
        id: 'dates',
        icon: '#pinhead-calendar',
        text: dates,
        label: datesLabel,
        tooltip: utilEscapeHTML(datesLabel)
      });
    }
    return chips;
  }


  /**
   * When clicking on a status chip, toggle the Filters pane.
   * @param [e] - the triggering event, if any
   */
  public click(e?: Event): void {
    e?.preventDefault();

    const context = this.context;
    const ui = context.systems.ui;

    this.Tooltip.hide();

    ui?.Overmap.MapPanes.Filters.togglePane();
  }

}

