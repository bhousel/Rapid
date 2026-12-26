import { select } from 'd3-selection';
import { AbstractUiSection } from './AbstractUiSection.ts';
import { UiTooltip } from '../UiTooltip.ts';
import { utilGetSetValue, utilNoAuto } from '../../util/index.ts';

import type { AbstractPixiLayer } from '../../pixi/AbstractPixiLayer.ts';
import type { Context } from '../../Context.ts';
import type { D3EnterSelection, D3Selection } from 'd3-selection';


/**
 * `UiSectionPhotoOverlays` renders various checkboxes for toggleable photo layers.
 *  (and some other fields below it to set filtering options)
 *  It lives in the Map Data pane.
 *  ```
 *  ⋁ Photo Overlays
 *    ◻ Bing Streetside
 *    ◻ Mapillary
 *      ◻ Map Features
 *      ◻ Traffic Signs
 *    ◻ KartaView
 *
 *    ◻ Flat Photos
 *    ◻ Panoramic Photos
 *
 *    From  mm/dd/yyyy
 *    To    mm/dd/yyyy
 *  ```
 */
export class UiSectionPhotoOverlays extends AbstractUiSection {
  public rerender: () => void;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context, 'photo-overlays');

    const photos = context.systems.photos!;
    const scene = context.systems.gfx!.scene!;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._drawPhotoItems = this._drawPhotoItems.bind(this);
    this._drawPhotoTypeItems = this._drawPhotoTypeItems.bind(this);
    this._drawDateFilter = this._drawDateFilter.bind(this);
    this.rerender = () => this.renderInner();

    // Add or replace event handlers
    scene.on('layerchange', this.rerender);
    photos.on('photochange', this.rerender);
  }


  /**
   * The section's heading label.
   * @return Localized section title
   */
  public override label(): string {
    const l10n = this.context.systems.l10n!;
    return l10n.t('photo_overlays.title');
  }


  /**
   * Render the photo overlay list and its filter options.
   * Show this section if there is a `PhotoSystem`.
   * @param $selection - A d3-selection to the disclosure content, owned by the parent `UiDisclosure`
   */
  public renderDisclosureContent($selection: D3Selection): void {
    const photos = this.context.systems.photos;

    const $container: D3Selection = $selection.selectAll('.photo-overlay-container')
      .data(photos ? [0] : []);

    $container.exit()
      .remove();

    $container.enter()
      .append('div')
      .attr('class', 'photo-overlay-container')
      .merge($container)
      .call(this._drawPhotoItems)
      .call(this._drawPhotoTypeItems)
      .call(this._drawDateFilter);
  }


  /**
   * Enables or disables the given photo layer.
   * @param layerID - the layer to change
   * @param val     - `true` to enable, `false` to disable
   */
  protected _setLayer(layerID: LayerID, val: boolean): void {
    const context = this.context;
    const scene = context.systems.gfx!.scene!;

    // Don't allow layer changes while drawing - iD#6584
    const mode = context.mode;
    if (mode && /^draw/.test(mode.id)) return;

    if (val) {
      scene.enableLayers(layerID);
    } else {
      scene.disableLayers(layerID);
    }
  }


  /**
   * Toggles the given photo layer's enabled state.
   * @param layerID - the layer to toggle
   */
  protected _toggleLayer(layerID: LayerID): void {
    const photos = this.context.systems.photos!;
    this._setLayer(layerID, !photos.isLayerEnabled(layerID));
  }


  /**
   * Draws the photo layer checkboxes (Streetside/Mapillary/KartaView, etc).
   * @param $selection - d3-selection to render the list into
   */
  protected _drawPhotoItems($selection: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;
    const scene = context.systems.gfx!.scene!;

    const items: AbstractPixiLayer[] = [];
    for (const layerID of photos.layerIDs) {
      const layer = scene.layers.get(layerID);
      if (layer?.supported) {
        items.push(layer);
      }
    }

    let $ul: D3Selection = $selection
      .selectAll('.layer-list-photos')
      .data([0]);

    $ul = $ul.enter()
      .append('ul')
      .attr('class', 'layer-list layer-list-photos')
      .merge($ul);

    const $li: D3Selection = $ul.selectAll('.list-item-photos')
      .data(items);

    $li.exit()
      .remove();

    const $$li: D3EnterSelection = $li.enter()
      .append('li')
      .attr('class', (d: AbstractPixiLayer) => {
        let classes = `list-item-photos list-item-${d.id}`;
        if (d.id.includes('-') && photos.photoLayerIDs.includes(d.id.split('-')[0])) {
          classes += ' indented';   // indent provider sublayers (detections or visibility scopes)
        }
        return classes;
      });

    const $$label: D3EnterSelection = $$li
      .append('label')
      .each((d: AbstractPixiLayer, i, nodes) => {
        const stringID = d.id.replace(/-/g, '_') + '.tooltip';
        select(nodes[i])
          .call(new UiTooltip(context)
            .title(l10n.t(stringID))
            .placement('top')
            .attach
          );
      });

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .on('change', (e: Event, d: AbstractPixiLayer) => this._toggleLayer(d.id));

    $$label
      .append('span')
      .text((d: AbstractPixiLayer) => {
        const stringID = d.id.replace(/-/g, '_') + '.title';
        return l10n.t(stringID);
      });

    // Update
    $li
      .merge($$li)
      .classed('active', (d: AbstractPixiLayer) => d.enabled)
      .selectAll('input')
      .property('checked', (d: AbstractPixiLayer) => d.enabled);
  }


  /**
   * Draws the photo-type filter checkboxes (flat / panoramic).
   * @param $selection - d3-selection to render the list into
   */
  protected _drawPhotoTypeItems($selection: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;

    const photoTypes = photos.photoTypes;

    function isTypeEnabled(d: PhotoType): boolean {
      return photos.showsPhotoType(d);
    }

    let $ul: D3Selection = $selection
      .selectAll('.layer-list-photo-types')
      .data([0]);

    $ul.exit()
      .remove();

    $ul = $ul.enter()
      .append('ul')
      .attr('class', 'layer-list layer-list-photo-types')
      .merge($ul);

    const $li: D3Selection = $ul.selectAll('.list-item-photo-types')
      .data(photos.shouldFilterByPhotoType() ? photoTypes : []);

    $li.exit()
      .remove();

    const $$li: D3EnterSelection = $li.enter()
      .append('li')
      .attr('class', (d: PhotoType) => `list-item-photo-types list-item-${d}`);

    const $$label: D3EnterSelection = $$li
      .append('label')
      .each((d: PhotoType, i, nodes) => {
        select(nodes[i])
          .call(new UiTooltip(context)
            .title(l10n.t(`photo_overlays.photo_type.${d}.tooltip`))
            .placement('top')
            .attach
          );
      });

    $$label
      .append('input')
      .attr('type', 'checkbox')
      .on('change', (e: Event, d: PhotoType) => photos.togglePhotoType(d));

    $$label
      .append('span')
      .text((d: PhotoType) => l10n.t(`photo_overlays.photo_type.${d}.title`));

    // Update
    $li
      .merge($$li)
      .classed('active', isTypeEnabled)
      .selectAll('input')
      .property('checked', isTypeEnabled);
  }


  /**
   * Draws the date-range filter inputs.
   * @param $selection - d3-selection to render the list into
   */
  protected _drawDateFilter($selection: D3Selection): void {
    const context = this.context;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;

    const dateFilterTypes = photos.dateFilters;

    function isFilterEnabled(d: string): boolean {
      return !!photos.dateFilterValue(d as any);
    }

    let $ul: D3Selection = $selection
      .selectAll('.layer-list-date-filter')
      .data([0]);

    $ul.exit()
      .remove();

    $ul = $ul.enter()
      .append('ul')
      .attr('class', 'layer-list layer-list-date-filter')
      .merge($ul);

    let $li: D3Selection = $ul.selectAll('.list-item-date-filter')
      .data(photos.shouldFilterByDate() ? dateFilterTypes : []);

    $li.exit()
      .remove();

    const $$li: D3EnterSelection = $li.enter()
      .append('li')
      .attr('class', 'list-item-date-filter');

    const $$label: D3EnterSelection = $$li
      .append('label')
      .each((d: string, i, nodes) => {
        select(nodes[i])
          .call(new UiTooltip(context)
            .title(l10n.t(`photo_overlays.date_filter.${d}.tooltip`))
            .placement('top')
            .attach
          );
      });

    $$label
      .append('span')
      .text((d: string) => l10n.t(`photo_overlays.date_filter.${d}.title`));

    $$label
      .append('input')
      .attr('type', 'date')
      .attr('class', 'list-item-input')
      .attr('placeholder', l10n.t('units.year_month_day'))
      .call(utilNoAuto)
      .each((d: string, i, nodes) => {
        utilGetSetValue(select(nodes[i]), photos.dateFilterValue(d as any) || '');
      })
      .on('change', (e: Event, d: string) => {
        const value = (utilGetSetValue(select(e.currentTarget as HTMLInputElement)) as string).trim();
        photos.setDateFilter(d as any, value);
        // reload the displayed dates
        $li.selectAll('input')
          .each((d: string, i, nodes) => {
            utilGetSetValue(select(nodes[i]), photos.dateFilterValue(d as any) || '');
          });
      });

    $li = $li
      .merge($$li)
      .classed('active', isFilterEnabled);
  }
}
