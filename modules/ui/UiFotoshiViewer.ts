import { actionChangeTags } from '../actions/change_tags.ts';
import { select, selection } from 'd3-selection';
import { uiIcon } from './icon.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { FotoshiImage, FotoshiService } from '../services/FotoshiService.ts';

/** Provider content inside Rapid's existing, resizable photo viewer. */
export class UiFotoshiViewer {
  public $parent: D3Selection | null;
  protected _context: Context;
  protected _service: FotoshiService;
  protected _image: FotoshiImage | null;

  /**
   * @param context - Shared application context
   * @param service - Owning photo service
   */
  public constructor(context: Context, service: FotoshiService) {
    this.$parent = null;
    this._context = context;
    this._service = service;
    this._image = null;
  }

  /**
   * Update provider content while keeping the same image element on OSM edits.
   * @param $parent - Parent selection, retained after the first render
   * @param image - Current immutable photo record
   */
  public render($parent: D3Selection | null = this.$parent, image: FotoshiImage | null = this._image): void {
    const context = this._context;
    const editor = context.systems.editor;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;
    const schema = context.systems.schema;
    if (!($parent instanceof selection) || !image) return;
    this.$parent = $parent;
    this._image = image;
    const place = this._service.getPlace(image.props.placeID);
    if (!place) return;

    let $wrap: D3Selection = $parent.selectAll('.fotoshi-wrapper').data([0]);
    const $$wrap = $wrap.enter().append('div').attr('class', 'photo-wrapper fotoshi-wrapper hide');
    $$wrap.on('pointerdown pointerup click dblclick', (event: Event) => event.stopPropagation());
    $$wrap.append('div').attr('class', 'fotoshi-image-wrap').append('img').attr('referrerpolicy', 'no-referrer');
    const $$body = $$wrap.append('div').attr('class', 'fotoshi-body');
    $$body.append('strong').attr('class', 'fotoshi-title');
    $$body.append('div').attr('class', 'fotoshi-source');
    $$body.append('div').attr('class', 'fotoshi-attribution');
    $$body.append('div').attr('class', 'fotoshi-references');
    $$body.append('div').attr('class', 'fotoshi-gallery');
    $$body.append('div').attr('class', 'fotoshi-status').attr('role', 'status');
    $wrap = $wrap.merge($$wrap);

    const source = image.props.source;
    const url = source.display_url;
    $wrap.select('.fotoshi-image-wrap img')
      .attr('src', url?.startsWith('https://') ? url : null)
      .attr('alt', l10n.t('fotoshi.image_alt'));
    const type = place.osm_type?.slice(0, 1);
    const entityID = type && place.osm_id ? `${type}${place.osm_id}` : null;
    const graph = editor?.staging.graph;
    const entity = entityID ? graph?.hasEntity(entityID) : undefined;
    const preset = entity && graph ? schema?.match(entity, graph) : null;
    const name = entity ? (l10n.displayName(entity.tags) || preset?.name || l10n.t('fotoshi.linked_feature'))
      : entityID ? l10n.t('fotoshi.linked_feature') : place.name ?? place.category ?? 'Fotoshi';
    $wrap.select('.fotoshi-title').text(name);
    $wrap.select('.fotoshi-source').text(entityID ? `OSM: ${entityID}` : l10n.t('fotoshi.unmapped'));

    const attribution = [source.username ? `@${source.username}` : source.creator_name, source.captured_at?.slice(0, 10), source.license].filter(Boolean).join(' · ');
    $wrap.select('.fotoshi-attribution').selectAll('a').data([0]).join('a')
      .attr('href', `https://fotoshi.com/photo/${encodeURIComponent(image.id)}`)
      .attr('target', '_blank').attr('rel', 'noopener noreferrer').text(attribution || 'Fotoshi');

    const $refs: D3Selection = $wrap.select('.fotoshi-references');
    const references = [
      { key: 'fotoshi', value: image.id, label: 'photo_id', existing: ['fotoshi', 'fotoshi:photo', 'image:fotoshi'] },
      { key: 'ref:fotoshi', value: place.fid, label: 'feature_id', existing: ['ref:fotoshi', 'fotoshi:feature', 'fotoshi:place'] }
    ];
    $refs.selectAll('button').data(references, d => d.key).join('button')
      .attr('type', 'button')
      .attr('title', d => `${d.key}=${d.value}`)
      .text(d => l10n.t(`fotoshi.${entity && !d.existing.some((key: string) => key in entity.tags) ? d.label : 'copy_' + d.label}`))
      .on('click', async (_event, d) => {
        const current = entityID ? editor?.staging.graph.hasEntity(entityID) : undefined;
        const existing = current && d.existing.some((key: string) => key in current.tags);
        if (!editor || !current || existing) {
          try {
            await navigator.clipboard.writeText(d.value);
            $wrap.select('.fotoshi-status').text(l10n.t('fotoshi.copied'));
          } catch { $wrap.select('.fotoshi-status').text(`${d.key}=${d.value}`); }
          return;
        }
        editor.perform(actionChangeTags(current.id, { ...current.tags, [d.key]: d.value }));
        editor.commit({ stringID: 'fotoshi.attach_annotation' });
      });
    const hasPhoto = entity && ['fotoshi', 'fotoshi:photo', 'image:fotoshi'].some(key => key in entity.tags);
    $wrap.select('.fotoshi-status').text(hasPhoto ? l10n.t('fotoshi.existing_photo') : '');

    const images = place.images ?? (place.preview ? [place.preview] : []);
    const $gallery: D3Selection = $wrap.select('.fotoshi-gallery');
    let $buttons: D3Selection = $gallery.selectAll('button').data(images.length > 1 ? [-1, 1] : []);
    const $$buttons = $buttons.enter().append('button').attr('type', 'button');
    $buttons.exit().remove();
    $buttons = $buttons.merge($$buttons);
    $buttons.attr('title', step => l10n.t(step < 0 ? 'fotoshi.previous' : 'fotoshi.next'))
      .on('click', (_event, step: number) => {
        const index = images.findIndex(d => d.oid === image.id);
        const next = images[(index + step + images.length) % images.length];
        if (next) photos.selectPhoto('fotoshi', next.oid);
      })
      .each(function(this: Element, step: number) {
        select(this).call(uiIcon(step < 0 ? '#rapid-icon-backward' : '#rapid-icon-forward'));
      });
  }

  /**
   * Show only this wrapper and let PhotoSystem own provider selection.
   * @param imageID - Reject stale content while another photo is loading
   */
  public show(imageID: PhotoID | null = this._image?.id ?? null): void {
    const $viewer: D3Selection = this._context.container().select('.photoviewer').classed('hide', false);
    $viewer.selectAll('.photo-wrapper').classed('hide', true);
    if (!imageID || imageID !== this._image?.id) return;
    $viewer.select('.fotoshi-wrapper').classed('hide', false);
  }

  /** Hide Fotoshi without changing other providers' selection or visibility. */
  public hide(): void { this.$parent?.select('.fotoshi-wrapper').classed('hide', true); }

  /** Report a failed gallery request without an unhandled rejection. */
  public error(): void {
    const l10n = this._context.systems.l10n!;
    this.$parent?.select('.fotoshi-status').text(l10n.t('fotoshi.load_error'));
  }
}

