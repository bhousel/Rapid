import { descending, ascending } from 'd3-array';
import { select } from 'd3-selection';
import { AbstractUiSection } from './AbstractUiSection.ts';
import { UiTooltip } from '../UiTooltip.ts';

import type { Context } from '../../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { ImagerySource } from '../../lib/ImagerySource.ts';


/**
 * `UiSectionOverlayList` renders a checkbox list of background overlays.
 *  It lives in the Background Settings pane.
 *  ```
 *  ⋁ Overlays
 *    ◻ Locator Overlay
 *    ◻ OpenRailwayMap Maxspeeds
 *    ◻ TIGER Roads 2022
 *    …
 *  ```
 */
export class UiSectionOverlayList extends AbstractUiSection {
  protected _overlayList: D3Selection;
  public rerender: () => void;

  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'overlay-list');

    const gfx = context.systems.gfx!;
    const imagery = context.systems.imagery!;

    this._overlayList = select(null);

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._drawListItems = this._drawListItems.bind(this);
    this._setTooltips = this._setTooltips.bind(this);
    this._updateLayerSelections = this._updateLayerSelections.bind(this);
    this._chooseOverlay = this._chooseOverlay.bind(this);
    this._onMapDraw = this._onMapDraw.bind(this);
    this._deferredOnMapDraw = this._deferredOnMapDraw.bind(this);
    this.rerender = () => this.renderInner();

    imagery.on('imagerychange', this.rerender);
    gfx.on('draw', this._deferredOnMapDraw);
  }


  /**
   * The section's heading label.
   * @return Localized section title
   */
  public override label(): string {
    const l10n = this.context.systems.l10n!;
    return l10n.t('background.overlays');
  }


  /**
   * Filter predicate: whether an imagery source is an overlay.
   * @param d - the imagery source to test
   * @return `true` if the source is an overlay
   */
  protected _isOverlay(d: ImagerySource): boolean {
    return !!d.props.overlay;
  }

  /**
   * Render the overlay list.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const $container: D3Selection = $selection.selectAll('.layer-overlay-list')
      .data([0]);

    this._overlayList = $container.enter()
      .append('ul')
      .attr('class', 'layer-list layer-overlay-list')
      .merge($container);

    this._overlayList
      .call(this._drawListItems);
  }


  /**
   * Applies tooltips to the overlay list items.
   * @param $selection - d3-selection to the list `li` elements
   */
  protected _setTooltips($selection: D3Selection): void {
    const context = this.context;

    $selection.each((d: ImagerySource, i: number, nodes: ArrayLike<HTMLElement>) => {
      const item = select(nodes[i]).select('label');
      const span = item.select('span');
      const placement = (i < nodes.length / 2) ? 'bottom' : 'top';
      const isOverflowing = (span.property('clientWidth') !== span.property('scrollWidth'));

      item.call(new UiTooltip(context).destroyAny);

      if (d.description || isOverflowing) {
        item.call(new UiTooltip(context)
          .placement(placement)
          .title(d.description || d.name)
          .attach
        );
      }
    });
  }


  /**
   * Updates the active state / checkboxes for the overlay list items.
   * @param $selection - d3-selection to the overlay list `ul`
   */
  protected _updateLayerSelections($selection: D3Selection): void {
    const imagery = this.context.systems.imagery!;

    const isActive = (d: ImagerySource): boolean => imagery.showsLayer(d);

    $selection.selectAll('li')
      .classed('active', isActive)
      .call(this._setTooltips)
      .selectAll('input')
      .property('checked', isActive);
  }


  /**
   * Draws the checkbox list of overlay imagery sources.
   * @param $selection - d3-selection to the overlay list `ul`
   */
  protected _drawListItems($selection: D3Selection): void {
    const imagery = this.context.systems.imagery!;

    const sources = imagery
      .visibleSources()
      .filter((d: ImagerySource) => this._isOverlay(d));

    const sortSources = (a: ImagerySource, b: ImagerySource): number => {
      return descending(a.area, b.area) || ascending(a.name, b.name) || 0;
    };

    const $layerLinks: D3Selection = $selection.selectAll('li')
      .data(sources, (d: ImagerySource) => d.name);

    $layerLinks.exit()
      .remove();

    const $$layerLinks = $layerLinks.enter()
      .append('li');

    const $$label = $$layerLinks
      .append('label');

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .attr('name', 'layers')
      .on('change', this._chooseOverlay);

    $$label
      .append('span')
      .text((d: ImagerySource) => d.name);


    $selection.selectAll('li')
      .sort(sortSources);

    $selection
      .call(this._updateLayerSelections);
  }


  /**
   * Toggles an overlay layer on or off.
   * @param e - the change event
   * @param d        - ImagerySource being toggled
   */
  protected _chooseOverlay(e: Event, d: ImagerySource): void {
    const imagery = this.context.systems.imagery!;

    e.preventDefault();
    imagery.toggleOverlayLayer(d);
    this._overlayList.call(this._updateLayerSelections);
  }


  /**
   * Redraw the list sometimes if the map has moved.
   */
  protected _onMapDraw(): void {
    const scheduler = this.context.systems.scheduler;

    if (scheduler) {
      scheduler.scheduleIdleTask(() => this.renderInner())
        .catch((err: unknown) => {
          if ((err as any)?.name === 'AbortError') return;   // expected cancellation
          console.error(err);  // eslint-disable-line no-console
        });
    } else {
      this.renderInner();
    }
  }


  /**
   * Redraw the list after the map has stopped drawing (debounced), not while it moves.
   */
  protected _deferredOnMapDraw(): void {
    const scheduler = this.context.systems.scheduler;  // optional

    // scheduler waits until the map has stopped drawing; without it, just redraw immediately
    if (scheduler) {
      scheduler.debounce('OverlayList-mapDraw', this._onMapDraw, { ms: 1000 });
    } else {
      this._onMapDraw();
    }
  }
}
