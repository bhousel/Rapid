import { createHostedFotoshiUI } from './HostedFotoshiUI.js';
import { fotoshiPreset } from '../fotoshi/presets.ts';
import { ocrLabels } from '../fotoshi/ocr.ts';
import { fotoshiPhotoTypeOptions, fotoshiPhotosByType } from '../fotoshi/photo_types.js';
import { uiFotoshiPhotoTypes } from './fotoshi/photo_types.js';
import { selection } from 'd3-selection';
import { zoomIdentity } from 'd3-zoom';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { FotoshiImage, FotoshiService, FotoshiSourceImage } from '../services/FotoshiService.ts';
import type { FotoshiGalleryPhoto, FotoshiViewerBridge, FotoshiViewerPhoto, FotoshiViewerPlace, FotoshiViewerState } from './fotoshi/types.ts';

/** Hosted Fotoshi presentation, with Rapid's graph, history and selection underneath. */
export class UiFotoshiViewer {
  public $parent: D3Selection | null;
  protected _context: Context;
  protected _service: FotoshiService;
  protected _image: FotoshiImage | null;
  protected _state: FotoshiViewerState;
  protected _ui: ReturnType<typeof createHostedFotoshiUI>;
  protected _adapter: FotoshiViewerBridge;
  protected _evidence: string[] | null;
  protected _photoTypes: Set<string> | null = null;
  protected _loadingEntity: string | null;
  protected _upgrading: string | null;

  /**
   * @param context - Native application context
   * @param service - Owning provider
   */
  public constructor(context: Context, service: FotoshiService) {
    const editor = context.systems.editor;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;
    this.$parent = null;
    this._context = context;
    this._service = service;
    this._image = null;
    this._state = { selectedImage: null, isViewerOpen: false, photoKeysBound: false };
    this._evidence = null;
    this._loadingEntity = null;
    this._upgrading = null;
    const t = (key: string, replacements = {}) => l10n.t(key, replacements);
    this._ui = createHostedFotoshiUI({ t, svgIcon: this._icon, closeViewer: () => photos.hideViewer(),
      onEdit: (callback: () => void) => editor?.on?.('stablechange', callback),
      ocrEndpoint: service.apiURL.replace(/\/overlay$/, '/ocr') });
    this._adapter = {
      stepPhoto: (_ctx: Context, delta: number) => this._stepPhoto(delta),
      upgradeStageImage: () => this._upgradeImage(), refreshPlaceReferences: () => this.render(),
      mountViewerTools: (ctx: Context, $wrap: D3Selection, $stage: D3Selection, state: FotoshiViewerState, options: { isFotoshiPreview: boolean }) =>
        this._ui.uiFotoshiMappingViewer(ctx, $wrap, $stage, state, this._adapter, options)
    };
  }

  /**
   * Update the hosted components without rebuilding their stage or resetting open panels.
   * @param $parent - Native viewer parent, retained for subsequent renders
   * @param image - Current immutable photo
   */
  public render($parent: D3Selection | null = this.$parent, image: FotoshiImage | null = this._image): void {
    const context = this._context;
    const editor = context.systems.editor;
    const l10n = context.systems.l10n!;
    const photos = context.systems.photos!;
    const schema = context.systems.schema;
    if (!($parent instanceof selection) || !image) return;
    const source = this._service.getPlace(image.props.placeID);
    if (!source) return;
    this.$parent = $parent;
    const changedImage = this._image?.id !== image.id;
    if (this._image?.props.placeID !== image.props.placeID) {
      this._evidence = null; this._photoTypes = null;
    }
    this._image = image;
    if (this._evidence && !this._evidence.includes(image.id)) this._evidence = null;
    const adapt = (value: FotoshiSourceImage): FotoshiGalleryPhoto => ({ ...value, id: value.oid, displayURL: value.display_url, thumbnailURL: value.thumbnail_url, fotoshiURL: value.fotoshi_url });
    const place: FotoshiViewerPlace = { ...source, placeKey: source.fid, overtureId: source.overture_id,
      images: (source.images ?? (source.preview ? [source.preview] : [])).map(adapt) };
    const current: FotoshiViewerPhoto = { ...adapt(image.props.source), id: image.id, place };
    this._state.selectedImage = current;
    this._ui.uiFotoshiViewer(context, this._adapter, this._state, {
      resetZoom: () => this._state.photoFrame?.call(this._state.photoZoom!.transform, zoomIdentity),
      spinnerSVG: () => '<svg viewBox="0 0 36 36" width="36" height="36"><circle cx="18" cy="18" r="13" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="55 30"/></svg>',
      isFotoshiPreview: true
    });
    const $wrap: D3Selection = context.container().select('.fotoshi-wrapper');
    this._refreshOcrLabels();
    $wrap.on('pointerdown.fotoshi pointerup.fotoshi click.fotoshi dblclick.fotoshi', (event: Event) => event.stopPropagation());
    const entityID = source.osm_type && source.osm_id ? source.osm_type.slice(0, 1) + source.osm_id : null;
    const graph = editor?.staging.graph;
    const entity = entityID ? graph?.hasEntity(entityID) : undefined;
    const tags = entity?.tags ?? (entityID ? {} : { ...source.tags?.secondary, ...source.tags?.primary });
    const preset = entity && graph ? schema?.match(entity, graph) : fotoshiPreset(schema, tags, source.loc);
    const tagString = Object.keys(preset?.props.tags ?? source.tags?.primary ?? {})
      .filter(key => tags[key] && key !== 'name' && key !== 'brand' && !key.startsWith('brand:'))
      .map(key => key + '=' + tags[key]).join(' · ');
    this._ui.uiFotoshiMappingHeading($wrap, place, {
      kind: entity ? 'osm' : entityID ? 'osm-unloaded' : source.overture_id ? 'overture' : 'fotoshi',
      ref: entityID ? (entityID[0] === 'n' ? 'node' : entityID[0] === 'w' ? 'way' : 'relation') + '/' + entityID.slice(1) : '',
      name: entity ? l10n.displayName(entity.tags) : undefined, tagString, icon: preset?.props.icon ?? 'maki-marker'
    });
    this._ui.uiFotoshiIdActions($wrap.select('.fotoshi-reference-ids'), current);
    $wrap.select('.fotoshi-report').classed('hide', false).attr('href', 'https://fotoshi.com/photo/' + current.id + '?report=photo');
    this._ui.uiFotoshiAttribution($wrap.select('.fotoshi-attribution'), current);
    const gallery = this._gallery(place);
    uiFotoshiPhotoTypes($wrap, place, this._evidence ? [] : fotoshiPhotoTypeOptions(place), this._photoTypes,
      (types: Set<string> | null) => {
        this._photoTypes = types;
        const filtered = this._gallery(place);
        if (filtered.length && !filtered.some(photo => photo.id === image.id)) photos.selectPhoto('fotoshi', filtered[0].id);
        else this.render();
      }, !gallery.length, (key: string, replacements?: Record<string, string>) => l10n.t(key, replacements));
    $wrap.classed('fotoshi-no-matching-photos', !gallery.length);
    this._ui.uiFotoshiFilmstrip($wrap, current, (id: string) => photos.selectPhoto('fotoshi', id), gallery);
    $wrap.selectAll('.fotoshi-nav').classed('hide', gallery.length < 2);
    if (changedImage) {
      this._state.photoOcr?.cancel();
      this._state.photoFrame?.call(this._state.photoZoom!.transform, zoomIdentity);
      const size = 380 * (globalThis.devicePixelRatio || 1) > 640 ? 1280 : 640;
      const url = current.displayURL?.replace(/-\d+(\.jpe?g)([?#].*)?$/i, '-' + size + '$1$2');
      $wrap.select('.fotoshi-image').classed('fotoshi-revealed', false).attr('src', url ?? null);
      $wrap.select('.fotoshi-image-unavailable').classed('hide', !!url);
    }
    const clearEvidence = () => {
      if (!this._evidence) return;
      this._evidence = null;
      const gallery = this._gallery(place);
      if (gallery.length && !gallery.some(photo => photo.id === image.id)) photos.selectPhoto('fotoshi', gallery[0].id);
      else this.render();
    };
    this._ui.uiFotoshiSuggestions($wrap.select('.fotoshi-body'), place, entity,
      (ids: string[]) => { this._evidence = ids; if (!ids.includes(image.id) && ids[0]) photos.selectPhoto('fotoshi', ids[0]); else this.render(); }, clearEvidence);
    if (entityID && !entity && this._loadingEntity !== entityID) {
      this._loadingEntity = entityID;
      context.loadEntityAsync(entityID).then(() => {
        if (photos.currPhotoLayerID !== 'fotoshi' || this._image?.props.placeID !== source.fid) return;
        this.render();
      }).catch(() => {}).finally(() => { this._loadingEntity = null; });
    }
  }

  protected _gallery(place: FotoshiViewerPlace): FotoshiGalleryPhoto[] {
    const evidence = this._evidence;
    return evidence ? place.images.filter(value => evidence.includes(value.id)) : fotoshiPhotosByType(place, this._photoTypes);
  }

  /**
   * Wrap inside the gallery or selected evidence subset.
   * @param delta - Navigation direction
   */
  protected _stepPhoto(delta: number): void {
    const photos = this._context.systems.photos!;
    const place = this._state.selectedImage?.place;
    const images = place ? this._gallery(place) : [];
    const index = images.findIndex(value => value.id === this._image?.id);
    if (index < 0 || images.length < 2) return;
    const next = images[(index + delta + images.length) % images.length];
    if (next) photos.selectPhoto('fotoshi', next.id);
  }

  /** Upgrade the derivative when the photo is enlarged or magnified. */
  protected _upgradeImage(): void {
    const url = this._image?.props.source.display_url;
    const id = this._image?.id;
    const $image: D3Selection = this._context.container().select('.fotoshi-image');
    if (!url || $image.attr('src') === url || this._upgrading === url) return;
    this._upgrading = url;
    const upgrade = new Image();
    upgrade.onload = () => {
      if (this._image?.id === id) $image.attr('src', url);
      if (this._upgrading === url) this._upgrading = null;
    };
    upgrade.onerror = () => { if (this._upgrading === url) this._upgrading = null; };
    upgrade.src = url;
  }

  /**
   * Resolve hosted glyph names to identical native sprite symbols.
   * @param href - Hosted identifier
   * @param klass - Optional SVG class
   */
  protected _icon(href: string, klass = ''): ($selection: D3Selection) => void {
    return ($selection: D3Selection) => {
      const $svg: D3Selection = $selection.selectAll('svg.icon').data([0]).join('svg').attr('class', 'icon ' + klass);
      $svg.selectAll('use').data([0]).join('use').attr('href', href).attr('xlink:href', href);
    };
  }

  /** Refresh OCR controls without replacing the user's text or history. */
  protected _refreshOcrLabels(): void {
    const l10n = this._context.systems.l10n!;
    this._state.photoOcr?.updateLabels(Object.fromEntries(Object.keys(ocrLabels).map(key => [key,
      l10n.t(key === 'undo' ? 'undo.title' : 'fotoshi.ocr.' + key)
    ])) as typeof ocrLabels);
  }

  /**
   * Apply provider chrome only while this photo owns the viewer.
   * @param imageID - Requested photo identity
   */
  public show(imageID: PhotoID | null = this._image?.id ?? null): void {
    const $viewer: D3Selection = this._context.container().select('.photoviewer').classed('hide', false);
    $viewer.selectAll('.photo-wrapper').classed('hide', true);
    if (!imageID || imageID !== this._image?.id) return;
    $viewer.classed('fotoshi-card', true).select('.fotoshi-wrapper').classed('hide', false);
    this._state.isViewerOpen = true;
  }

  /** Release provider styling and controls when another imagery service takes over. */
  public hide(): void {
    this._state.isViewerOpen = false;
    this._evidence = null;
    this._photoTypes = null;
    this._state.photoOcr?.cancel();
    this._context.container().select('.fotoshi-legend-info[aria-expanded=true]').dispatch('click');
    this._context.container().select('.photoviewer').classed('fotoshi-card', false).classed('fotoshi-expanded', false)
      .select('.fotoshi-wrapper').classed('hide', true);
  }

  /** Show a recoverable loading failure. */
  public error(): void {
    this._context.container().select('.fotoshi-image-unavailable').classed('hide', false);
  }
}
