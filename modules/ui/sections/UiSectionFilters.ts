import { AbstractUiSection } from './AbstractUiSection.ts';
import { UiAreYouSure } from '../UiAreYouSure.ts';
import { UiFilterFormulaEditor } from '../formula/UiFilterFormulaEditor.ts';
import { uiIcon } from '../icon.ts';
import { UiTooltip } from '../UiTooltip.ts';
import { utilEscapeHTML } from '../../util/index.ts';

import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';
import type { FilterProps } from '../../core/FilterSystem.ts';
import type { FilterTestFeature } from '../formula/UiFilterFormulaEditor.ts';


/**
 * `UiSectionFilters` renders the list of filtering checkboxes: the filters that come with Rapid,
 *  then the user's own, then "Everything Else". Each has an f(x) button that opens its formula in the
 *  Formula Editor (except "Everything Else", which has none), and one that deletes it.
 */
export class UiSectionFilters extends AbstractUiSection {
  public rerender: () => void;
  /** Where the user writes a filter */
  public FilterEditor: UiFilterFormulaEditor;
  /** Asks before a filter is deleted, or the defaults are restored */
  public AreYouSure: UiAreYouSure;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'filters');

    const filters = context.systems.filters!;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._drawListItems = this._drawListItems.bind(this);
    this.rerender = () => this.renderInner();

    this.FilterEditor = new UiFilterFormulaEditor(context);
    this.FilterEditor.on('save', (props: Partial<FilterProps>) => { filters.saveFilterAsync(props); });
    this.FilterEditor.on('delete', (filterID: FilterID) => this._askDelete(filterID));
    this.AreYouSure = new UiAreYouSure(context);

    filters.on('filterchange', this.rerender);
  }


  /**
   * The section's heading label.
   * @return Localized section title
   */
  public override label(): string {
    const context = this.context;
    const l10n = context.systems.l10n!;
    return l10n.t('filters.features.title');
  }


  /**
   * Renders the list of filters, and the links under it, into the disclosure body.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    let $container: D3Selection = $selection.selectAll('.filter-list-container')
      .data([0]);

    const $$container: D3EnterSelection = $container.enter()
      .append('div')
      .attr('class', 'filter-list-container');

    $$container
      .append('ul')
      .attr('class', 'layer-list filter-list');

    const $$footer: D3EnterSelection = $$container
      .append('div')
      .attr('class', 'filter-list-links section-footer');

    $$footer
      .append('a')
      .attr('class', 'filter-list-link disable-all')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.disableAll();
      });

    $$footer
      .append('a')
      .attr('class', 'filter-list-link enable-all')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        filters.enableAll();
      });

    $$footer
      .append('a')
      .attr('class', 'filter-list-link add-filter')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._editFilter(null);
      });

    $$footer
      .append('a')
      .attr('class', 'filter-list-link restore-defaults')
      .attr('href', '#')
      .on('click', (e: PointerEvent) => {
        e.preventDefault();
        this._askRestore();
      });

    // Update
    $container = $container
      .merge($$container);

    // Set localized link text on the update selection so it re-localizes on language change.
    $container.select('.filter-list-link.disable-all')
      .text(l10n.t('issues.disable_all'));
    $container.select('.filter-list-link.enable-all')
      .text(l10n.t('issues.enable_all'));
    $container.select('.filter-list-link.add-filter')
      .text(l10n.t('filters.editor.add'));
    $container.select('.filter-list-link.restore-defaults')
      .text(l10n.t('filters.restore.label'));

    $container.selectAll('.filter-list')
      .call(this._drawListItems);

    this.FilterEditor.render();   // (if they're open, in case the language changed)
    this.AreYouSure.render();
  }


  /**
   * Draws the list of toggleable filters.
   * @param $selection - d3-selection to the filter list `ul`
   */
  protected _drawListItems($selection: D3Selection): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const isFilterEnabled = (d: string): boolean => filters.isEnabled(d);

    let $items: D3Selection = $selection.selectAll('li')
      .data(filters.keys, (d: string) => d);

    // Exit
    $items.exit()
      .remove();

    // Enter
    const $$items: D3EnterSelection = $items.enter()
      .append('li')
      .call(new UiTooltip(context)
        .title((d: string) => {
          const filter = filters.getFilter(d);
          return utilEscapeHTML(filter?.description || filter?.formula || '');   // (a title is html, and the user can write this)
        })
        .placement('top')
        .attach
      );

    const $$label: D3EnterSelection = $$items
      .append('label');

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .attr('name', 'filter')
      .on('change', (e: Event, d: string) => filters.toggle(d));

    $$label
      .append('span')
      .attr('class', 'filter-list-name');

    $$items
      .filter((d: string) => filters.getFilter(d)?.formula !== null)
      .append('button')
      .attr('class', 'filter-fx')
      .text('f(x)')
      .on('click', (e: PointerEvent, d: string) => {
        e.preventDefault();
        this._editFilter(d);
      });

    $$items
      .append('button')
      .attr('class', 'filter-delete')
      .call(uiIcon('#fas-xmark'))
      .on('click', (e: PointerEvent, d: string) => {
        e.preventDefault();
        this._askDelete(d);
      });

    // Update
    $items = $items
      .merge($$items);

    $items
      .classed('active', isFilterEnabled)
      .selectAll('input')
      .property('checked', isFilterEnabled);

    $items
      .select('.filter-list-name')
      .text((d: string) => filters.displayName(d));

    $items
      .select('.filter-fx')
      .attr('aria-label', l10n.t('rapid_dataset_settings.rules.edit_formula'))
      .attr('title', l10n.t('rapid_dataset_settings.rules.edit_formula'));

    $items
      .select('.filter-delete')
      .attr('aria-label', l10n.t('filters.editor.delete'))
      .attr('title', l10n.t('filters.editor.delete'));
  }


  /**
   * Deletes a filter, if the user is sure. (If it's open in the Formula Editor, that closes.)
   * @param filterID - The filter
   */
  protected _askDelete(filterID: FilterID): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const isBuiltin = filters.getFilter(filterID)?.isBuiltin;
    const name = filters.displayName(filterID);

    this.AreYouSure.show({
      icon: '#fas-trash-can',
      text: () => ({
        heading: l10n.t('filters.delete.heading'),
        instructions: l10n.t(`filters.delete.${isBuiltin ? 'instructions_builtin' : 'instructions'}`, { name: name }),
        ok: l10n.t('filters.delete.ok'),
        cancel: l10n.t('filters.delete.cancel')
      }),
      onOK: () => {
        this.FilterEditor.close();
        filters.deleteFilterAsync(filterID);
      }
    });
  }


  /**
   * Puts the filters that come with Rapid back as they were at first, if the user is sure.
   */
  protected _askRestore(): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    this.AreYouSure.show({
      icon: '#fas-arrow-rotate-left',
      text: () => ({
        heading: l10n.t('filters.restore.heading'),
        instructions: l10n.t('filters.restore.instructions'),
        ok: l10n.t('filters.restore.ok'),
        cancel: l10n.t('filters.restore.cancel')
      }),
      onOK: () => { filters.restoreDefaultsAsync(); }
    });
  }


  /**
   * Opens the Formula Editor for a filter, to test on the features in the view.
   * @param filterID - The filter, or `null` for a new one
   */
  protected _editFilter(filterID: FilterID | null): void {
    const context = this.context;
    const filters = context.systems.filters!;
    const l10n = context.systems.l10n!;

    const filter = filterID ? filters.getFilter(filterID) : null;
    const selectedIDs = context.selectedIDs();

    this.FilterEditor.show({
      subtitle: filter ? filters.displayName(filter.id) : l10n.t('filters.editor.new'),
      value: filter?.formula ?? '',
      isLocked: false,
      lockedNote: null,
      filterID: filter?.id ?? null,
      name: filter?.name ?? '',
      description: filter?.description ?? '',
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
