import { actionAddEntity } from '../actions/add_entity.ts';
import { actionChangeTags } from '../actions/change_tags.ts';
import { createHostedFotoshiUI } from './HostedFotoshiUI.js';
import { fotoshiPhotoIDs, hasFotoshiPhotoTag, withFotoshiPhotoIDs } from '../fotoshi/photo_tags.js';
import { fotoshiCandidateTags, fotoshiCreationGeometry, fotoshiPreset } from '../fotoshi/presets.ts';
import { fotoshiNearbyMatch } from '../fotoshi/duplicates.ts';
import { fotoshiSuggestedTags } from '../fotoshi/suggestions.js';
import { fotoshiOvertureTags } from '../fotoshi/overture.js';
import { ocrLabels } from '../fotoshi/ocr.js';
import { fotoshiPhotoTypeOptions, fotoshiPhotosByType } from '../fotoshi/photo_types.js';
import { uiFotoshiPhotoTypes } from './fotoshi/photo_types.js';
import { OsmNode } from '../data/OsmNode.ts';
import { selection } from 'd3-selection';
import { zoomIdentity } from 'd3-zoom';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { FotoshiImage, FotoshiService, FotoshiSourceImage } from '../services/FotoshiService.ts';
import type { FotoshiGalleryPhoto, FotoshiViewerBridge, FotoshiViewerPhoto, FotoshiViewerPlace, FotoshiViewerState } from './fotoshi/types.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { OsmTags } from '../data/types.ts';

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
  protected _picking: boolean;
  protected _loadingEntity: string | null;
  protected _drawing: { mode: { id: string; defaultTags: OsmTags }; previous: OsmTags } | null;
  protected _duplicate: { entity: OsmEntity; dist: number; fid: string } | null;
  protected _photoConflict: OsmEntity | null;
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
    this._picking = false;
    this._loadingEntity = null;
    this._drawing = null;
    this._duplicate = null;
    this._photoConflict = null;
    this._upgrading = null;
    const t = (key: string, replacements = {}) => l10n.t(key, replacements);
    this._ui = createHostedFotoshiUI({ t, svgIcon: this._icon, closeViewer: () => photos.hideViewer(),
      onEdit: (callback: () => void) => editor?.on?.('stablechange', callback),
      ocrEndpoint: service.apiURL.replace(/\/overlay$/, '/ocr') });
    this._adapter = {
      stepPhoto: (_ctx: Context, delta: number) => this._stepPhoto(delta),
      stepPlace: (_ctx: Context, delta: number) => this._stepPlace(delta),
      upgradeStageImage: () => this._upgradeImage(), refreshPlaceReferences: () => this.render(),
      mountViewerTools: (ctx: Context, $wrap: D3Selection, $stage: D3Selection, state: FotoshiViewerState, options: { isFotoshiPreview: boolean }) =>
        this._ui.uiFotoshiMappingViewer(ctx, $wrap, $stage, state, this._adapter, options)
    };
    context.on?.('modechange', () => {
      const id = context.selectedIDs().find(id => /^[nwr]-?\d+$/.test(id));
      const entity = id ? editor?.staging.graph.hasEntity(id) : undefined;
      if (this._drawing && context.mode?.id !== this._drawing.mode.id) {
        this._restoreDrawingDefaults();
        const fid = this._state.selectedImage?.place.fid;
        if (fid && entity && (entity.tags['ref:fotoshi']?.split(';').includes(fid)
          || fotoshiPhotoIDs(entity.tags).some(id => this._state.selectedImage?.place.images.some(image => image.id === id)))) {
          this._service.rememberLocalLink(fid, entity.id);
          this.render();
        }
      }
      if (!this._picking) return;
      if (entity) { this._picking = false; this._link(entity); }
    });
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
      this._evidence = null; this._photoTypes = null; this._clearDuplicate(); this._picking = false; this._photoConflict = null;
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
    this._renderActions($wrap, entity, entityID);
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
      const size = [640, 1280, 2560].find(value => value >= 380 * (globalThis.devicePixelRatio || 1)) ?? 2560;
      const url = current.displayURL?.replace(/-\d+(\.jpe?g)([?#].*)?$/i, '-' + size + '$1$2');
      $wrap.select('.fotoshi-image').classed('fotoshi-revealed', false).attr('src', url ?? null);
      $wrap.select('.fotoshi-image-unavailable').classed('hide', !!url);
    }
    const accept = (key: string, value: string, overture = false) => {
      if (!entity || !editor) return;
      const latest = editor.staging.graph.hasEntity(entity.id);
      if (!latest) return;
      const valid = overture ? fotoshiOvertureTags(place)[key] === value
        : fotoshiSuggestedTags(place, latest).some((item: { key: string; value: string }) => item.key === key && item.value === value);
      if (!valid || latest.tags[key] === value) return;
      editor.perform(actionChangeTags(latest.id, { ...latest.tags, [key]: value }));
      editor.commit({ stringID: 'fotoshi.attach_annotation', ...(overture ? { sources: { data: ['Overture'] } } : {}) });
    };
    const clearEvidence = () => {
      if (!this._evidence) return;
      this._evidence = null;
      const gallery = this._gallery(place);
      if (gallery.length && !gallery.some(photo => photo.id === image.id)) photos.selectPhoto('fotoshi', gallery[0].id);
      else this.render();
    };
    this._ui.uiFotoshiSuggestions($wrap.select('.fotoshi-body'), place, entity, accept,
      (ids: string[]) => { this._evidence = ids; if (!ids.includes(image.id) && ids[0]) photos.selectPhoto('fotoshi', ids[0]); else this.render(); }, clearEvidence);
    this._ui.uiFotoshiOverture($wrap.select('.fotoshi-body'), place, entity, (key: string, value: string) => accept(key, value, true), clearEvidence);
    if (entityID && !entity && this._loadingEntity !== entityID) {
      this._loadingEntity = entityID;
      const selectionAtRequest = context.selectedIDs().join(',');
      context.loadEntityAsync(entityID).then(() => {
        if (photos.currPhotoLayerID !== 'fotoshi' || this._image?.props.placeID !== source.fid) return;
        if (context.selectedIDs().join(',') === selectionAtRequest && editor?.staging.graph.hasEntity(entityID)
          && !/^(draw-|add-)/.test(context.mode?.id ?? '')) context.enter('select', { selection: [entityID] });
        this.render();
      }).catch(() => {}).finally(() => { this._loadingEntity = null; });
    }
  }

  /**
   * Keep hosted reference safeguards and explicit mapping actions.
   * @param $wrap - Provider wrapper
   * @param entity - Native OSM entity
   * @param entityID - Linked identity, even if not loaded yet
   */
  protected _renderActions($wrap: D3Selection, entity?: OsmEntity, entityID?: string | null): void {
    const editor = this._context.systems.editor;
    const l10n = this._context.systems.l10n!;
    const schema = this._context.systems.schema;
    const current = this._state.selectedImage;
    if (!current) return;
    let creationHint = '';
    $wrap.select('.fotoshi-note').classed('fotoshi-create-hint', false);
    const $actions: D3Selection = $wrap.select('.fotoshi-card-actions').classed('fotoshi-actions-row', true);
    const $references: D3Selection = $wrap.select('.fotoshi-reference-ids');
    if (entity) {
      $actions.selectAll('*').remove();
      const attach = (key: string, value: string) => {
        const latest = editor?.staging.graph.hasEntity(entity.id);
        if (!latest || !editor || key === 'fotoshi' && hasFotoshiPhotoTag(latest.tags)) return;
        const values = [...new Set([...(latest.tags[key] ?? '').split(';').filter(Boolean), value])];
        editor.perform(actionChangeTags(latest.id, { ...latest.tags, [key]: values.join(';') }));
        editor.commit({ stringID: 'fotoshi.attach_annotation' });
      };
      this._ui.uiFotoshiIdActions($references, entity, current, () => attach('fotoshi', current.id), () => attach('ref:fotoshi', current.place.fid));
    } else {
      this._ui.uiFotoshiIdActions($references, null, current);
      $actions.selectAll('*').remove();
      if (entityID) {
        $actions.append('button').attr('class', 'fotoshi-button fotoshi-button-solid').text(l10n.t('fotoshi.actions.load_linked'))
          .on('click', () => this._context.loadEntityAsync(entityID).then(() => this.render()));
      } else {
        const duplicate = this._duplicate;
        if (duplicate && duplicate.fid === current.place.fid && editor?.staging.graph.hasEntity(duplicate.entity.id)) {
          $actions.append('button').attr('class', 'fotoshi-button fotoshi-button-solid').text(l10n.t('fotoshi.actions.link_feature'))
            .on('click', () => { this._clearDuplicate(); this._link(duplicate.entity); });
          $actions.append('button').attr('class', 'fotoshi-button fotoshi-button-outline').text(l10n.t('fotoshi.actions.add_anyway'))
            .on('click', () => { this._clearDuplicate(); this._addPlace(true); });
          $wrap.select('.fotoshi-note').text(l10n.t('fotoshi.notes.duplicate', { label: l10n.displayName(duplicate.entity.tags), distance: Math.round(duplicate.dist) }));
          return;
        }
        const geometry = fotoshiCreationGeometry(fotoshiPreset(schema, { ...current.place.tags?.secondary, ...current.place.tags?.primary }, current.place.loc));
        if (geometry === 'point') creationHint = l10n.t('fotoshi.notes.create_point');
        $actions.append('button').attr('class', 'fotoshi-button fotoshi-button-solid').call(this._icon('#rapid-icon-' + geometry, 'fotoshi-add-icon')).on('click', () => this._addPlace())
          .append('span').text(l10n.t('fotoshi.actions.' + (geometry === 'point' ? 'add_to_osm' : geometry === 'line' ? 'draw_line' : 'draw_area')));
        $actions.append('button').attr('class', 'fotoshi-button fotoshi-button-outline').text(l10n.t(this._picking ? 'fotoshi.actions.cancel' : 'fotoshi.actions.link_existing'))
          .on('click', () => { this._picking = !this._picking; this.render(); });
      }
    }
    $wrap.select('.fotoshi-note').classed('fotoshi-create-hint', !this._picking && !!creationHint)
      .text(this._picking ? l10n.t('fotoshi.notes.picking') : creationHint);
    const conflict = this._photoConflict && editor?.staging.graph.hasEntity(this._photoConflict.id);
    if (!entity && conflict && hasFotoshiPhotoTag(conflict.tags)) {
      this._ui.uiFotoshiPhotoReferenceWarning($actions, conflict.tags, current);
    }
    $wrap.select('.fotoshi-report').classed('hide', false).attr('href', 'https://fotoshi.com/photo/' + current.id + '?report=photo');
  }

  /**
   * Create or draw locally with provider tags; native Save still owns upload.
   * @param force - The mapper explicitly chose to bypass a duplicate hint
   */
  protected _addPlace(force = false): void {
    const context = this._context;
    const editor = context.systems.editor;
    const schema = context.systems.schema;
    const current = this._state.selectedImage;
    if (!editor || !current || current.place.osm_id) return;
    const place = current.place;
    const tags = fotoshiCandidateTags(place);
    const geometry = fotoshiCreationGeometry(fotoshiPreset(schema, tags, place.loc));
    if (!force && geometry !== 'line') {
      const duplicate = fotoshiNearbyMatch(editor, place);
      if (duplicate) {
        this._duplicate = { ...duplicate, fid: place.fid };
        context.systems.gfx?.scene?.setClass('highlight', duplicate.entity.id);
        this.render();
        return;
      }
    }
    if (geometry !== 'point') {
      const mode = context.enter('draw-' + geometry) as unknown as { id: string; defaultTags: OsmTags };
      this._drawing = { mode, previous: mode.defaultTags };
      mode.defaultTags = { ...mode.defaultTags, ...tags };
      return;
    }
    const node = new OsmNode(context, { loc: place.loc, tags });
    editor.perform(actionAddEntity(node));
    editor.commit({ stringID: 'fotoshi.attach_annotation', sources: { data: place.overture_id ? ['Overture'] : [] } });
    this._service.rememberLocalLink(place.fid, node.id);
    context.enter('select', { selection: [node.id] });
    this.render();
  }

  /** Release only the duplicate hint owned by this viewer. */
  protected _clearDuplicate(): void {
    if (this._duplicate) this._context.systems.gfx?.scene?.unsetClass('highlight', this._duplicate.entity.id);
    this._duplicate = null;
  }

  /**
   * Link the mapper's native selection without replacing saved photo evidence.
   * @param entity - Native editable selection
   */
  protected _link(entity: OsmEntity): void {
    const editor = this._context.systems.editor;
    const current = this._state.selectedImage;
    if (!editor || !current) return;
    if (hasFotoshiPhotoTag(entity.tags)) {
      if (fotoshiPhotoIDs(entity.tags).some(id => current.place.images.some(image => image.id === id))) {
        this._service.rememberLocalLink(current.place.fid, entity.id);
        this.render();
        return;
      }
      this._photoConflict = entity;
      this.render();
      return;
    }
    const tags: OsmTags = withFotoshiPhotoIDs(entity.tags, current.place.images.map(image => image.id));
    editor.perform(actionChangeTags(entity.id, tags));
    editor.commit({ stringID: 'fotoshi.attach_annotation' });
    this._service.rememberLocalLink(current.place.fid, entity.id);
    this.render();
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

  /**
   * Navigate distinct visible places through the shared spatial index.
   * @param delta - Navigation direction
   */
  protected _stepPlace(delta: number): void {
    const l10n = this._context.systems.l10n!;
    this._evidence = null;
    const opened = this._service.stepPlace(delta);
    this._context.container().select('.fotoshi-place-nav-status').text(opened ? '' : l10n.t(delta > 0 ? 'fotoshi.hud.all_caught_up' : 'fotoshi.hud.nothing_earlier'));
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
    ])));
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
    this._picking = false;
    this._evidence = null;
    this._photoTypes = null;
    this._clearDuplicate();
    this._restoreDrawingDefaults();
    this._state.photoOcr?.cancel();
    this._context.container().select('.photoviewer').classed('fotoshi-card', false).classed('fotoshi-expanded', false)
      .select('.fotoshi-wrapper').classed('hide', true);
  }

  /** Restore only the temporary drawing defaults installed by this viewer. */
  protected _restoreDrawingDefaults(): void {
    if (!this._drawing) return;
    this._drawing.mode.defaultTags = this._drawing.previous;
    this._drawing = null;
  }

  /** Show a recoverable loading failure. */
  public error(): void {
    this._context.container().select('.fotoshi-image-unavailable').classed('hide', false);
  }

  /** Native selection must not replace an explicit link-picking interaction. */
  public get isPicking(): boolean { return this._picking; }

  /**
   * Moving to another subject cancels the previous subject's pending link action.
   * @param placeID - Incoming subject identity
   */
  public prepareSelection(placeID: string): void {
    if (this._image?.props.placeID === placeID) return;
    this._picking = false;
    this._photoConflict = null;
    this._clearDuplicate();
  }
}
