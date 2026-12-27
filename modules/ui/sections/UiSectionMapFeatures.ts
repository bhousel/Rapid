import { AbstractUiSection } from './AbstractUiSection.ts';
import { UiRapidFilterEditor } from '../UiRapidFilterEditor.ts';
import { UiTooltip } from '../UiTooltip.ts';

import type { Context } from '../../Context.ts';
import type { CustomFilterProps } from '../../core/FilterSystem.ts';
import type { D3Selection } from 'd3-selection';
import type { FilterTestFeature } from '../UiRapidFilterEditor.ts';


/**
 * `UiSectionMapFeatures` renders the list of filtering checkboxes: Rapid's filters, then the user's
 *  own, each with an f(x) button that opens its formula in the Formula Editor.
 *  It should really be renamed to have something to do with "filters".
 *  It lives on the Map Data panel, but should probably be on it's own panel.
 */
export class UiSectionMapFeatures extends AbstractUiSection {
  public rerender: () => void;
  /** Where the user writes a filter of their own */
  public FilterEditor: UiRapidFilterEditor;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'filters');

    const filters = context.systems.filters!;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._drawListItems = this._drawListItems.bind(this);
    this.rerender = () => this.renderInner();

    this.FilterEditor = new UiRapidFilterEditor(context);
    this.FilterEditor.on('save', (props: Partial<CustomFilterProps>) => { filters.saveCustomFilterAsync(props); });
    this.FilterEditor.on('delete', (filterID: FilterID) => { filters.deleteCustomFilterAsync(filterID); });

    filters.on('filterchange', this.rerender);
  }


  /**
   * The section's heading label.
   * @return Localized section title
   */
  public override label(): string {
    const l10n = this.context.systems.l10n!;
    return l10n.t('filters.title');
  }


  /**
   * Renders the feature filter list into the disclosure body.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    let $container: D3Selection = $selection.selectAll('.layer-feature-list-container')
      .data([0]);

    const $$container = $container.enter()
      .append('div')
      .attr('class', 'layer-feature-list-container');

    $$container
      .append('ul')
      .attr('class', 'layer-list layer-feature-list');

    const $$footer = $$container
      .append('div')
      .attr('class', 'feature-list-links section-footer');

    $$footer
      .append('a')
      .attr('class', 'feature-list-link add-filter')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._editFilter(null);
      });

    $$footer
      .append('a')
      .attr('class', 'feature-list-link disable-all')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.disableAll();
      });

    $$footer
      .append('a')
      .attr('class', 'feature-list-link enable-all')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.enableAll();
      });

    // Update
    $container = $container
      .merge($$container);

    // Set localized link text on the update selection so it re-localizes on language change.
    $container.select('.feature-list-link.add-filter')
      .text(l10n.t('filters.custom.add'));
    $container.select('.feature-list-link.disable-all')
      .text(l10n.t('issues.disable_all'));
    $container.select('.feature-list-link.enable-all')
      .text(l10n.t('issues.enable_all'));

    $container.selectAll('.layer-feature-list')
      .call(this._drawListItems);

    this.FilterEditor.render();   // (if it's open, in case the language changed)
  }


  /**
   * Draws the list of toggleable map feature filters.
   * @param $selection - d3-selection to the feature list `ul`
   */
  protected _drawListItems($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const showsFeature = (d: string): boolean => filters.isEnabled(d);

    let $items: D3Selection = $selection.selectAll('li')
      .data(filters.keys, (d: string) => d);

    // Exit
    $items.exit()
      .remove();

    // Enter
    const $$items = $items.enter()
      .append('li')
      .call(new UiTooltip(context)
        .heading((d: string) => filters.getCustomFilter(d)?.formula ?? '')   // (a heading is text, a title is html)
        .title((d: string) => filters.getCustomFilter(d) ? '' : l10n.t(`filters.${d}.tooltip`))
        .placement('top')
        .attach
      );

    const $$label = $$items
      .append('label');

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .attr('name', 'feature')
      .on('change', (e: Event, d: string) => filters.toggle(d));

    $$label
      .append('span')
      .attr('class', 'feature-list-name');

    $$items
      .filter((d: string) => !!filters.getCustomFilter(d))
      .append('button')
      .attr('class', 'filter-fx')
      .text('f(x)')
      .on('click', (e: PointerEvent, d: string) => {
        e.preventDefault();
        this._editFilter(d);
      });

    // Update
    $items = $items
      .merge($$items);

    $items
      .classed('active', showsFeature)
      .selectAll('input')
      .property('checked', showsFeature);

    $items
      .select('.feature-list-name')
      .text((d: string) => filters.displayName(d));

    $items
      .select('.filter-fx')
      .attr('aria-label', l10n.t('rapid_dataset_settings.rules.edit_formula'))
      .attr('title', l10n.t('rapid_dataset_settings.rules.edit_formula'));
  }


  /**
   * Opens the Formula Editor for one of the user's own filters, to test on the features in the view.
   * @param filterID - The filter, or `null` for a new one
   */
  protected _editFilter(filterID: FilterID | null): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const filter = filterID ? filters.getCustomFilter(filterID) : null;
    const selectedIDs = context.selectedIDs();

    this.FilterEditor.show({
      subtitle: filter ? filters.displayName(filter.id) : l10n.t('filters.custom.new'),
      value: filter?.formula ?? '',
      isLocked: false,
      lockedNote: null,
      filterID: filter?.id ?? null,
      name: filter?.name ?? '',
      features: this._featuresInView(),
      sampleID: (selectedIDs.length === 1) ? selectedIDs[0] : null
    });
  }


  /**
   * Returns the OSM features in the map view that a filter can match, hidden or not.
   * @return What a filter's formula reads of each
   */
  protected _featuresInView(): FilterTestFeature[] {
    const context = this.context;
    const editor = context.systems.editor!;
    const filters = context.systems.filters!;
    const graph = editor.staging.graph;

    const results: FilterTestFeature[] = [];
    for (const entity of editor.intersects(graph)) {
      const geometry = entity.geometry(graph) as GeometryType;
      if (!filters.canMatch(entity, geometry)) continue;
      results.push({ id: entity.id, tags: entity.tags, geometry: geometry });
    }
    return results;
  }
}
