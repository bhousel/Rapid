import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { PixiFeatureLine } from './PixiFeatureLine.ts';
import { PixiFeaturePolygon } from './PixiFeaturePolygon.ts';
import { fotoshiPreset } from '../fotoshi/presets.ts';
import { fotoshiSubjectIsSelected, fotoshiSubjectStyle } from './fotoshi_style.ts';
import { MarkerData } from '../data/MarkerData.ts';

import type { Extent, Viewport } from '@rapid-sdk/math';
import type { MatchedStyle } from '../core/StyleSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { PixiLayerFotoshiScope } from './PixiLayerFotoshiScope.ts';
import type { Container } from 'pixi.js';
import type { FotoshiPlaceProps } from '../services/FotoshiService.ts';
import type { GeometryPart } from '../lib/GeometryPart.ts';

/** Photo markers use the same batched rendering and hit testing as other providers. */
export class PixiLayerFotoshiPhotos extends AbstractPixiLayer {
  /** @param scene - Owning Pixi scene */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'fotoshi';
    this.useBatches = true;
  }

  /** Whether the service is installed. */
  public get supported(): boolean { return !!this.context.services.fotoshi; }
  /** Whether this photo layer is enabled. */
  public get enabled(): boolean { return this._enabled; }
  /** @param val - Whether to display Fotoshi photos */
  public set enabled(val: boolean) {
    val = val && this.supported;
    if (val === this._enabled) return;
    this._enabled = val;
    const scopes = ['fotoshi-existing', 'fotoshi-new'].map(id => this.scene.layers.get(id) as PixiLayerFotoshiScope | undefined);
    if (val && scopes.every(scope => scope && !scope.included)) this.scene.enableLayers(['fotoshi-existing', 'fotoshi-new']);
    this.context.services.fotoshi?.setVisible(val);
    if (val) this.context.services.fotoshi?.startAsync().then(() => this.gfx.immediateRedraw(this.id));
  }

  /** @param spatialID - Spatial cache being changed */
  public override gathersFrom(spatialID: SpatialID): boolean { return ['fotoshi-images', 'fotoshi-places', 'osm'].includes(spatialID); }

  /**
   * Gather photos only when the cull box or data changes.
   * @param frame - Current render pass
   * @param viewport - Geographic viewport
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    const service = this.context.services.fotoshi;
    if (!this.enabled || !service?.started || viewport.transform.zoom < 14) return;
    if (this.scene.layers.get('fotoshi-existing')?.enabled || this.scene.layers.get('fotoshi-new')?.enabled) service.loadTiles();
    const extents = this._gatherExtents(frame, viewport);
    if (extents.length) {
      const showing = this.renderSubjects(frame, viewport, extents);
      this.renderMarkers(frame, viewport, extents, showing);
    }
  }

  /**
   * Render photographed subjects without altering the native OSM layer.
   * @param frame - Current render pass
   * @param viewport - Native map viewport
   * @param extents - Geographic extents requiring work
   * @return The subject whose camera positions should be shown
   */
  public renderSubjects(frame: RenderFrame, viewport: Viewport, extents: Extent[]): Set<string> {
    const photos = this.context.systems.photos!;
    const editor = this.context.systems.editor;
    const schema = this.context.systems.schema;
    const service = this.context.services.fotoshi!;
    const parent = this._spatialContainer('streetview', this.id);
    const ordinary = this._childContainer(parent, 'photos', 0);
    const coverage = this._spatialContainer('basemap', this.id);
    const places = this._gatherIn(extents, extent => service.getPlaces(extent));
    const selectedPlace = photos.currPhotoLayerID === this.id && photos.currPhotoID ? service.getImage(photos.currPhotoID)?.props.placeID : null;
    const activePlace = selectedPlace ?? service.hoveredPlaceID;
    const showing = new Set<string>(activePlace ? [activePlace] : []);
    const seen = new Set<string>();
    for (const place of places) {
      if (seen.has(place.fid)) continue;
      seen.add(place.fid);
      const id = place.osm_type && place.osm_id ? place.osm_type[0] + place.osm_id : null;
      if (selectedPlace !== place.fid && !this.scene.layers.get(id ? 'fotoshi-existing' : 'fotoshi-new')?.enabled) continue;
      const graph = editor?.staging.graph;
      const entity = id ? graph?.hasEntity(id) : undefined;
      if (place.geometryOnly && !entity) continue;
      const marker = service.getPlaceMarker(place.fid) ?? new MarkerData<FotoshiPlaceProps>(this.context, {
        id: place.fid, loc: place.loc, source: place, serviceID: 'fotoshi', spatialID: 'fotoshi-places', type: 'photo'
      });
      if (!place.geometryOnly && place.captureDates?.length && (photos.fromDate || photos.toDate) &&
        !place.captureDates.some(ms => (!photos.fromDate || ms >= Date.parse(photos.fromDate)) &&
          (!photos.toDate || ms < Date.parse(photos.toDate) + 86400000))) continue;
      const parts = entity && graph ? graph.geometry(entity).parts : marker.geoms.parts;
      const preset = id ? (entity && graph ? schema?.match(entity, graph) : null)
        : fotoshiPreset(schema, { ...place.tags?.secondary, ...place.tags?.primary }, place.loc);
      const current = selectedPlace === place.fid;
      const color = current ? 0x57f21e : 0xffd400;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (!part.type) continue;
        const container = part.type === 'Point' ? ordinary : coverage;
        const featureID = this.id + '-place-' + place.fid + '-' + i;
        let feature = this.features.get(featureID);
        if (feature && feature.type !== part.type) { feature.destroy(); feature = undefined; }
        if (!feature) {
          feature = part.type === 'Polygon' ? new PixiFeaturePolygon(this, featureID)
            : part.type === 'LineString' ? new PixiFeatureLine(this, featureID) : new PixiFeaturePoint(this, featureID);
        }
        feature.data = marker;
        feature.geometry = part;
        const hovered = this.scene.getClasses(marker.dataID).has('hover');
        if (part.type === 'Point') {
          if (hovered) feature.setClass('hover');
          else feature.unsetClass('hover');
          if (current || (!selectedPlace && hovered)) feature.setClass('select');
          else feature.unsetClass('select');
        } else {
          this.syncFeatureClasses(feature);
        }
        if (hovered) showing.add(place.fid);
        const nativeStyle = part.type === 'Point' && entity?.type === 'node'
          ? this.scene.layers.get('osm')?.features.get('osm-' + entity.id)?.style : null;
        const staleSelection = fotoshiSubjectIsSelected(feature.style, part.type) !== current;
        if (nativeStyle?.marker) {
          if (feature.needsStyle || feature.style?.marker?.color !== color ||
            feature.style.marker.image !== nativeStyle.marker.image ||
            feature.style.icon?.image !== nativeStyle.icon?.image ||
            String(feature.style.viewfield?.angles) !== String(nativeStyle.viewfield?.angles)) {
            feature.style = { ...nativeStyle, marker: { ...nativeStyle.marker, color } };
          }
        } else if (feature.needsStyle || staleSelection || feature.style?.viewfield?.angles?.length) {
          feature.style = fotoshiSubjectStyle(part.type, { osm: !!id, circular: !!(entity?.type === 'node' && graph?.parentWays(entity).length) || viewport.transform.zoom < 17,
            overture: !!place.overture_id, selected: current, icon: preset?.props.icon ?? place.coverageIcon ?? 'maki-marker' });
        }
        this.updateFeature(feature, frame, viewport, container);
        this.retainFeature(feature, frame);
        this._renderOutline(frame, viewport, featureID, marker, part, container, color);
      }
    }
    return showing;
  }

  /**
   * Separate native outline colour from the orange partial-fill band.
   * @param frame - Current pass
   * @param viewport - Native viewport
   * @param featureID - Subject feature identity
   * @param image - Photo used by native hit testing
   * @param part - Immutable geometry
   * @param parent - Provider batch container
   * @param color - Yellow or selected green
   */
  protected _renderOutline(frame: RenderFrame, viewport: Viewport, featureID: string, image: MarkerData<FotoshiPlaceProps>, part: GeometryPart, parent: Container, color: number): void {
    if (part.type !== 'Polygon') return;
    const id = featureID + '-outline';
    let outline = this.features.get(id);
    if (!outline) outline = new PixiFeaturePolygon(this, id);
    outline.data = image;
    outline.geometry = part;
    if (outline.needsStyle || outline.style?.fill?.color !== color) outline.style = { fill: { color, opacity: 0, width: 3, type: 'partial' } };
    this.updateFeature(outline, frame, viewport, parent);
    this.retainFeature(outline, frame);
  }

  /**
   * Keep selected capture markers above their peers at shared coordinates.
   * @param frame - Current render pass
   * @param viewport - Native map viewport
   * @param extents - Geographic extents requiring work
   * @param showing - Subjects currently open or hovered
   */
  public renderMarkers(frame: RenderFrame, viewport: Viewport, extents: Extent[], showing: Set<string>): void {
    const photos = this.context.systems.photos!;
    const service = this.context.services.fotoshi!;
    const parent = this._spatialContainer('streetview', this.id);
    const ordinary = this._childContainer(parent, 'photos', 0);
    const selected = this._childContainer(parent, 'selected', 1);
    const images = this._gatherIn(extents, extent => service.getImages(extent));
    for (const image of images) {
      if (!showing.has(image.props.placeID)) continue;
      const current = photos.currPhotoLayerID === this.id && photos.currPhotoID === image.id;
      const props = image.props;
      if (!current) {
        if (!photos.showsPhotoType('flat')) continue;
        if (photos.usernames && !photos.usernames.includes(props.captured_by ?? '')) continue;
        const date = props.captured_at?.slice(0, 10);
        if (date && photos.fromDate && date < photos.fromDate) continue;
        if (date && photos.toDate && date > photos.toDate) continue;
      }
      const featureID = `${this.id}-photo-${image.id}`;
      let feature = this.features.get(featureID);
      if (!feature) feature = new PixiFeaturePoint(this, featureID);
      const part = image.geoms.parts[0];
      if (!part) continue;
      if (feature.data !== image || feature.geometry !== part) {
        feature.data = image;
        feature.geometry = part;
      }
      this.syncFeatureClasses(feature);
      const fuzzy = !props.source.loc || props.source.location_source === 'place';
      if (fuzzy) {
        const glowID = featureID + '-fuzzy';
        let glow = this.features.get(glowID);
        if (!glow) glow = new PixiFeaturePoint(this, glowID);
        glow.data = image;
        glow.geometry = part;
        const color = current ? 0x4f8b4e : 0xffffff;
        if (glow.needsStyle || glow.style?.marker?.color !== color) glow.style = { marker: { image: 'glow', size: 30, color, opacity: 0.6 } };
        this.updateFeature(glow, frame, viewport, current ? selected : ordinary);
        this.retainFeature(glow, frame);
      }
      const cameraMarker = current ? 'rapid-fotoshi-camera-selected' : 'rapid-fotoshi-camera';
      if (feature.needsStyle || feature.style?.marker?.image !== cameraMarker) {
        const color = current ? 0x57f21e : 0xffd400;
        const style: Partial<MatchedStyle> = {
          marker: { image: cameraMarker, size: 20, color: 0xffffff, opacity: 1 },
          viewfield: { image: 'viewfield', color, opacity: current ? 0.35 : 0.65, scale: 1,
            angles: props.source.location_source === 'place' || props.ca === null ? [] : [props.ca] }
        };
        feature.style = style;
      }
      this.updateFeature(feature, frame, viewport, current ? selected : ordinary);
      this.retainFeature(feature, frame);
    }
  }
}
