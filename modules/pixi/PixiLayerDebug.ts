import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { GeometryPart } from '../lib/GeometryPart.ts';
import { getDebugBBox } from './helpers.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { projWorldToWgs84, vecEqual } from '@rapid-sdk/math';

import type { AbstractData } from '../data/AbstractData.ts';
import type { AbstractPixiFeature } from './AbstractPixiFeature.ts';
import type { ConflationResult, ConflationStatus } from '../core/ConflationSystem.ts';
import type { PixiScene } from './PixiScene.ts';
import type { RenderFrame } from './RenderFrame.ts';
import type { StyleProps } from '../lib/Style.ts';
import type { Vec2, Viewport } from '@rapid-sdk/math';


/** Marker colors for each conflation status */
const STATUS_COLORS: Record<ConflationStatus, number> = {
  matched:   0x00cc44,   // green
  unmatched: 0xff3333,   // red
  unknown:   0x999999    // gray
};

/** Marker color for join points */
const JOIN_COLOR = 0x3399ff;   // blue

/** Marker color for cuts, where a run ends somewhere other than its line's ends */
const CUT_COLOR = 0xff33ff;    // magenta

/** How opaque a query box is. Boxes overlap (they're a sample spacing apart), so this is low. */
const BOX_ALPHA = 0.12;

/** The kinds of marker this layer draws */
type MarkerKind = ConflationStatus | 'join' | 'cut';


/**
 * This class renders debug map data.
 * The debug layer is disabled by default.
 *
 * It currently shows how conflation sees each Rapid dataset that has conflation turned on:
 * - a dot at each coverage box, colored by its status (green matched, red unmatched, gray unknown),
 *   and the box around it that the box searches for OSM features (a translucent square, same color)
 * - a magenta square at each cut, where a run ends somewhere other than its line's ends
 * - a larger blue dot where each run would join an existing OSM way
 *
 * This is useful when tuning a dataset's matching rules.
 */
export class PixiLayerDebug extends AbstractPixiLayer {

  /** What each marker was last drawn as (its kind and location). When this changes, the marker is rebuilt. */
  protected _drawnAs: WeakMap<AbstractPixiFeature, string>;

  /** The query boxes' sprites, by id, with what each was drawn as */
  protected _boxSprites: Map<string, { sprite: PIXI.Sprite, drawnAs: string }>;

  /** The container for the query boxes' sprites, under the markers in the `debug-over` group */
  protected _boxContainer: PIXI.Container | null;


  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'debug';
    this._drawnAs = new WeakMap<AbstractPixiFeature, string>();
    this._boxSprites = new Map<string, { sprite: PIXI.Sprite, drawnAs: string }>();
    this._boxContainer = null;
    this.enabled = false;
  }


  /**
   * Whether the user has chosen to see this layer.
   * @return `true` if the layer is enabled
   */
  public override get enabled(): boolean {
    return super.enabled;
  }

  /**
   * Enables or disables this layer. The query boxes are sprites of this layer's own, not features,
   * so they're removed here when the layer is turned off.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public override set enabled(val: boolean) {
    const wasEnabled = super.enabled;
    super.enabled = val;
    if (wasEnabled && !val) this._destroyBoxes();
  }


  /**
   * Every Layer should have a reset function to replace any Pixi objects and internal state.
   */
  public reset(): void {
    super.reset();
    this._destroyBoxes();

    // Items in this layer don't actually need to be interactive
    for (const groupID of ['debug-under', 'debug-over']) {
      const groupContainer = this.scene.groups.get(groupID)!;
      groupContainer.eventMode = 'none';
    }
  }


  /**
   * Render any data we have for this layer
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  public render(frame: RenderFrame, viewport: Viewport): void {
    if (!this.enabled) return;

    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const rapid = context.systems.rapid;             // optional
    const spatial = context.systems.spatial!;

    if (!conflation || !rapid) return;

    const seenBoxes = new Set<string>();

    for (const ds of rapid.datasets.values()) {
      if (!rapid.enabledDatasetIDs.has(ds.id) || !conflation.isEnabled(ds)) continue;

      for (const item of spatial.getVisibleItems(ds.spatialID)) {
        const d = item.contents as AbstractData;
        const result = conflation.getResult(ds, d);
        if (!result) continue;

        const prefix = `${this.layerID}-${ds.id}-${d.id}`;
        const r = result.queryRadius;
        result.boxes?.forEach((box, i) => {
          if (r) this._renderBox(`${prefix}-query${i}`, box.coord, r, box.status, seenBoxes);
          this._renderMarker(`${prefix}-box${i}`, projWorldToWgs84(box.coord), box.status, frame, viewport);
        });

        this._cutsOf(d, result).forEach((loc, i) => {
          this._renderMarker(`${prefix}-cut${i}`, loc, 'cut', frame, viewport);
        });

        result.runs?.forEach((run, i) => {
          if (run.startJoin) this._renderMarker(`${prefix}-run${i}-start`, projWorldToWgs84(run.startJoin.coord), 'join', frame, viewport);
          if (run.endJoin)   this._renderMarker(`${prefix}-run${i}-end`, projWorldToWgs84(run.endJoin.coord), 'join', frame, viewport);
        });
      }
    }

    // Boxes for features no longer in view (or whose results changed) go away.
    for (const [boxID, { sprite }] of this._boxSprites) {
      if (!seenBoxes.has(boxID)) {
        sprite.destroy();
        this._boxSprites.delete(boxID);    // (deleting from a Map while iterating over it is safe)
      }
    }
  }


  /**
   * Returns where a line is cut into runs: each end of a run that isn't an end of the line itself.
   * That's where the status changes, where a run is trimmed to its join, and where a stretch the
   * user accepted or ignored was cut out.
   * @param d - The source line
   * @param result - Its conflation result
   * @return The cuts, in WGS84
   */
  protected _cutsOf(d: AbstractData, result: ConflationResult): Vec2[] {
    const runs = result.runs ?? [];
    if (!runs.length) return [];

    const coords = d.geoms.parts[0]?.orig?.coords as Vec2[] | undefined;
    const first = coords?.[0];
    const last = coords?.at(-1);
    const isLineEnd = (loc: Vec2) => (!!first && vecEqual(loc, first, 1e-9)) || (!!last && vecEqual(loc, last, 1e-9));

    const cuts: Vec2[] = [];
    for (const run of runs) {
      const start = run.coords[0];
      const end = run.coords.at(-1);
      if (start && !isLineEnd(start)) cuts.push(start);
      if (end && !isLineEnd(end)) cuts.push(end);
    }
    return cuts;
  }


  /**
   * Draws the box that one coverage box searches for OSM features, as a translucent square.
   * @param boxID - Unique id for the box
   * @param coord - The box's center, in world coordinates
   * @param radius - How far it reaches from its center, in world units
   * @param status - The box's status, for its color
   * @param seen - The boxes drawn in this render, which this one is added to
   */
  protected _renderBox(boxID: string, coord: Vec2, radius: number, status: ConflationStatus, seen: Set<string>): void {
    seen.add(boxID);

    const drawnAs = `${status}@${coord[0]},${coord[1]}/${radius}`;
    const existing = this._boxSprites.get(boxID);
    if (existing?.drawnAs === drawnAs) return;
    existing?.sprite.destroy();

    const x = coord[0] - radius;
    const y = coord[1] - radius;
    const sprite = getDebugBBox(x, y, 2 * radius, 2 * radius, STATUS_COLORS[status], BOX_ALPHA, boxID);
    this._getBoxContainer().addChild(sprite);
    this._boxSprites.set(boxID, { sprite: sprite, drawnAs: drawnAs });
  }


  /**
   * Returns the container for the query boxes' sprites, making it if needed (a reset of the scene
   * may have destroyed it). It's in the `debug-over` group, under the markers.
   * @return The container
   */
  protected _getBoxContainer(): PIXI.Container {
    if (this._boxContainer && !this._boxContainer.destroyed) return this._boxContainer;

    const container = new PIXI.Container();
    container.label = 'debug-query-boxes';
    container.eventMode = 'none';
    container.zIndex = -1;    // under the markers
    this.scene.groups.get('debug-over')!.addChild(container);
    this._boxContainer = container;
    return container;
  }


  /**
   * Destroys the query boxes' sprites and their container.
   */
  protected _destroyBoxes(): void {
    for (const { sprite } of this._boxSprites.values()) {
      sprite.destroy();
    }
    this._boxSprites.clear();
    if (this._boxContainer && !this._boxContainer.destroyed) {
      this._boxContainer.destroy();
    }
    this._boxContainer = null;
  }


  /**
   * Draws one debug marker.
   * @param featureID - Unique id for the marker
   * @param loc - Where to draw it (WGS84)
   * @param kind - A conflation status, `'join'` or `'cut'`
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  protected _renderMarker(featureID: string, loc: Vec2, kind: MarkerKind, frame: RenderFrame, viewport: Viewport): void {
    let feature = this.features.get(featureID) as PixiFeaturePoint | undefined;
    if (!feature) {
      feature = new PixiFeaturePoint(this, featureID);
      feature.allowInteraction = false;
      feature.parentContainer = this.scene.groups.get('debug-over')!;   // above the Rapid lines
    }

    // Box locations change when the buffer changes, and statuses change after edits.
    const drawnAs = `${kind}@${loc[0]},${loc[1]}`;
    if (this._drawnAs.get(feature) !== drawnAs) {
      this._drawnAs.set(feature, drawnAs);

      const part = new GeometryPart(this.context);
      part.setData({ type: 'Point', coordinates: loc });
      feature.geometry = part;

      let marker: { color: number, image: string };
      if (kind === 'join') {
        marker = { color: JOIN_COLOR, image: 'mediumCircle' };
      } else if (kind === 'cut') {
        marker = { color: CUT_COLOR, image: 'largeSquare' };
      } else {
        marker = { color: STATUS_COLORS[kind], image: 'smallCircle' };
      }
      feature.style = { marker: marker } as Partial<StyleProps>;
    }

    if (feature.dirty) {
      feature.update(viewport);
    }
    this.retainFeature(feature, frame);
  }

}
