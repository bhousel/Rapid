import { AbstractUiSection } from './AbstractUiSection.ts';
import { UiTooltip } from '../UiTooltip.ts';
import { utilEscapeHTML } from '../../util/index.ts';
import { utilNoAuto } from '../../util/util.ts';

import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { DateRange } from '../../core/FilterSystem.ts';


const RANGE_ENDS: (keyof DateRange)[] = ['min', 'max'];


/**
 * `UiSectionDateFilters` is where the user picks a range of dates to show: what existed at some time in it, going
 *  by `start_date` and `end_date`. There's a field for each end (empty is "any"), that takes a year or a date.
 *  It lives on the Filters pane. See `FilterSystem.setDateRange`.
 */
export class UiSectionDateFilters extends AbstractUiSection {
  public rerender: () => void;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'date-filters');

    const filters = context.systems.filters!;

    // Ensure methods used as callbacks always have `this` bound correctly.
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
    return l10n.t('filters.dates.title');
  }


  /**
   * Renders the range of dates, and a link to show everything again.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    let $container: D3Selection = $selection.selectAll('.date-filters')
      .data([0]);

    // Enter
    const $$container: D3EnterSelection = $container.enter()
      .append('div')
      .attr('class', 'date-filters');

    const $$header: D3EnterSelection = $$container
      .append('div')
      .attr('class', 'range-filter-header');

    $$header
      .append('span')
      .attr('class', 'range-filter-name');

    $$header.selectAll('.range-filter-end')
      .data(RANGE_ENDS)
      .enter()
      .append('span')
      .attr('class', 'range-filter-end');

    const $$row: D3EnterSelection = $$container
      .append('div')
      .attr('class', 'range-filter-row')
      .call(new UiTooltip(context)
        .title(() => utilEscapeHTML(l10n.t('filters.dates.tooltip')))
        .placement('bottom')
        .attach
      );

    $$row
      .append('span')
      .attr('class', 'range-filter-name');

    $$row.selectAll('.range-filter-end')
      .data(RANGE_ENDS)
      .enter()
      .append('input')
      .attr('type', 'text')
      .attr('class', (d: string) => `range-filter-end range-filter-${d}`)
      .call(utilNoAuto)
      .on('change', (e: Event, d: string) => {
        filters.setDateRange({ [d]: (e.target as HTMLInputElement).value });
        this.renderInner();   // (in case that changed nothing, but the field says something else)
      });

    $$container
      .append('div')
      .attr('class', 'section-footer')
      .append('a')
      .attr('class', 'range-filter-clear')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.setDateRange({ min: null, max: null });
      });

    // Update
    $container = $container.merge($$container);

    const range = filters.dateRange;
    const name = l10n.t('filters.dates.name');

    // Set localized text on the update selection so it re-localizes on language change.
    $container.selectAll('.range-filter-header .range-filter-end')
      .text((d: string) => l10n.t(`filters.range.${d}`));

    $container.selectAll('.range-filter-row .range-filter-name')
      .text(name);

    $container.selectAll('input.range-filter-end')
      .attr('placeholder', l10n.t('filters.range.any'))
      .attr('aria-label', (d: string) => `${name}: ${l10n.t(`filters.range.${d}`)}`)
      .property('value', (d: string) => range[d as keyof DateRange] ?? '');

    $container.selectAll('.range-filter-clear')
      .classed('disabled', !range.min && !range.max)
      .text(l10n.t('filters.range.show_all'));
  }
}
