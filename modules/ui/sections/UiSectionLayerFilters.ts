import { AbstractUiSection } from './AbstractUiSection.ts';
import { uiIcon } from '../icon.ts';
import { UiTooltip } from '../UiTooltip.ts';

import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FilterRange, RangeID, RangeMode } from '../../core/FilterSystem.ts';


const RANGE_MODES: RangeMode[] = ['combined', 'separate'];
const RANGE_ENDS: (keyof FilterRange)[] = ['min', 'max'];
const RANGE_STEPS: (1 | -1)[] = [1, -1];


/**
 * `UiSectionLayerFilters` is where the user picks which levels and layers to show, so that what's above
 *  and below doesn't clutter the map: one range for `level` and `layer` together, or one for each.
 *  A range has a field for each end (empty is "any"), and buttons that move it up and down.
 *  It lives on the Filters pane. See `FilterSystem.setRange`.
 */
export class UiSectionLayerFilters extends AbstractUiSection {
  public rerender: () => void;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'layer-filters');

    const filters = context.systems.filters!;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._drawModes = this._drawModes.bind(this);
    this._drawRanges = this._drawRanges.bind(this);
    this.rerender = () => this.renderInner();

    filters.on('filterchange', this.rerender);
  }


  /**
   * The section's heading label.
   * @return Localized section title
   */
  public override label(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t('filters.levels.title');
  }


  /**
   * Renders the choice of one range or two, the ranges, and a link to show everything again.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    let $container: D3Selection = $selection.selectAll('.level-filters')
      .data([0]);

    // Enter
    const $$container: D3EnterSelection = $container.enter()
      .append('div')
      .attr('class', 'level-filters');

    $$container
      .append('ul')
      .attr('class', 'layer-list level-filter-modes');

    const $$ranges: D3EnterSelection = $$container
      .append('div')
      .attr('class', 'level-filter-ranges');

    const $$header: D3EnterSelection = $$ranges
      .append('div')
      .attr('class', 'level-filter-header');

    $$header
      .append('span')
      .attr('class', 'level-filter-name');

    $$header.selectAll('.level-filter-end')
      .data(RANGE_ENDS)
      .enter()
      .append('span')
      .attr('class', 'level-filter-end');

    $$container
      .append('div')
      .attr('class', 'section-footer')
      .append('a')
      .attr('class', 'level-filter-clear')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.clearRanges();
      });

    // Update
    $container = $container.merge($$container);

    // Set localized text on the update selection so it re-localizes on language change.
    $container.selectAll('.level-filter-header .level-filter-end')
      .text((d: string) => l10n.t(`filters.levels.${d}`));

    $container.selectAll('.level-filter-clear')
      .classed('disabled', !filters.activeRangeIDs.length)
      .text(l10n.t('filters.levels.show_all'));

    $container.selectAll('.level-filter-modes')
      .call(this._drawModes);

    $container.selectAll('.level-filter-ranges')
      .call(this._drawRanges);
  }


  /**
   * Draws the choice between one range for `level` and `layer` together, and one for each.
   * @param $selection - d3-selection to the modes `ul`
   */
  protected _drawModes($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const isActive = (d: RangeMode): boolean => (d === filters.rangeMode);

    let $items: D3Selection = $selection.selectAll('li')
      .data(RANGE_MODES);

    // Enter
    const $$items: D3EnterSelection = $items.enter()
      .append('li')
      .call(new UiTooltip(context)
        .title((d: RangeMode) => l10n.t(`filters.levels.${d}.tooltip`))
        .placement('top')
        .attach
      );

    const $$label: D3EnterSelection = $$items
      .append('label');

    $$label
      .append('input')
      .attr('type', 'radio')
      .attr('name', 'level_filter_mode')
      .on('change', (e: Event, d: RangeMode) => { filters.rangeMode = d; });

    $$label
      .append('span');

    // Update
    $items = $items.merge($$items);

    $items
      .classed('active', isActive)
      .selectAll('input')
      .property('checked', isActive);

    $items
      .select('label > span')
      .text((d: RangeMode) => l10n.t(`filters.levels.${d}.title`));
  }


  /**
   * Draws a row for each range: its name, a field for each end, and buttons that move it up and down.
   * @param $selection - d3-selection to the element that holds the rows
   */
  protected _drawRanges($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const nameOf = (rangeID: RangeID): string => l10n.t(`filters.levels.name.${rangeID}`);

    let $rows: D3Selection = $selection.selectAll('.level-filter-row')
      .data(filters.rangeIDs, (d: RangeID) => d);

    // Exit
    $rows.exit()
      .remove();

    // Enter
    const $$rows: D3EnterSelection = $rows.enter()
      .append('div')
      .attr('class', (d: RangeID) => `level-filter-row level-filter-row-${d}`);

    $$rows
      .append('span')
      .attr('class', 'level-filter-name');

    $$rows.selectAll('.level-filter-end')
      .data((d: RangeID) => RANGE_ENDS.map(end => ({ rangeID: d, end: end })))
      .enter()
      .append('input')
      .attr('type', 'number')
      .attr('step', 'any')
      .attr('class', (d: any) => `level-filter-end level-filter-${d.end}`)
      .on('change', (e: Event, d: any) => {
        const value = (e.target as HTMLInputElement).value;
        filters.setRange(d.rangeID, { [d.end]: value === '' ? null : +value });
        this.renderInner();   // (in case that changed nothing, but the field says something else)
      });

    const $$steps: D3EnterSelection = $$rows.selectAll('.level-filter-step')
      .data((d: RangeID) => RANGE_STEPS.map(step => ({ rangeID: d, step: step })))
      .enter()
      .append('button')
      .attr('class', (d: any) => `level-filter-step ${d.step > 0 ? 'up' : 'down'}`)
      .on('click', (e: PointerEvent, d: any) => {
        e.preventDefault();
        filters.stepRange(d.rangeID, d.step);
      });

    $$steps
      .filter((d: any) => d.step > 0)
      .call(uiIcon('#fas-arrow-up'));
    $$steps
      .filter((d: any) => d.step < 0)
      .call(uiIcon('#fas-arrow-down'));

    // Update
    $rows = $rows.merge($$rows);

    $rows.select('.level-filter-name')
      .text(nameOf);

    $rows.selectAll('input.level-filter-end')
      .attr('placeholder', l10n.t('filters.levels.any'))
      .attr('aria-label', (d: any) => `${nameOf(d.rangeID)}: ${l10n.t(`filters.levels.${d.end}`)}`)
      .property('value', (d: any) => filters.getRange(d.rangeID)[d.end as keyof FilterRange] ?? '');

    $rows.selectAll('.level-filter-step')
      .attr('aria-label', (d: any) => `${nameOf(d.rangeID)}: ${l10n.t(`filters.levels.${d.step > 0 ? 'up' : 'down'}`)}`)
      .attr('title', (d: any) => l10n.t(`filters.levels.${d.step > 0 ? 'up' : 'down'}`));
  }
}
