import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { GeometryPart } from '../lib/GeometryPart.ts';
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
export const STATUS_COLORS: Record<ConflationStatus, number> = {
  matched:   0x00cc44,   // green
  unmatched: 0xff3333,   // red
  unknown:   0x999999    // gray
};

/** Color for a sample that didn't match, but counts as already mapped (`BoxMatch.absorbed`) */
export const ABSORBED_COLOR = 0xffcc00;   // yellow

/** Marker color for join points */
export const JOIN_COLOR = 0x3399ff;   // blue

/** Marker color for cuts, where a run ends somewhere other than its line's ends */
export const CUT_COLOR = 0xff33ff;    // magenta

/** How opaque a sample's dot is, so the line under it shows through */
const SAMPLE_ALPHA = 0.5;

/** How opaque a sample's circle is. Circles overlap (they're a sample spacing apart), like a heatmap. */
export const CIRCLE_ALPHA = 0.3;

/** The texture that circles are drawn with: a 100 px filled circle, scaled to size (see `PixiTextures`) */
const CIRCLE_TEXTURE = 'filled-circle';

/** The kinds of marker this layer draws */
type MarkerKind = ConflationStatus | 'join' | 'cut' | 'absorbed';


/**
 * This class renders debug map data.
 * It's on while the `conflation` debug flag is (`context.setDebug('conflation')`, or the Debugging card).
 *
 * It currently shows how conflation sees each Rapid dataset that has conflation turned on:
 * - a dot at each sample along a line, colored by its status (green matched, red unmatched,
 *   gray unknown), and around it the circle within which it tests OSM features (same color, translucent)
 * - yellow instead, for a sample that didn't match but counts as already mapped: it's in a stretch
 *   too short to be new, beside an already-mapped one (`BoxMatch.absorbed`)
 * - a magenta square at each cut, where a run ends somewhere other than its line's ends
 * - a larger blue dot where each run would join an existing OSM way
 *
 * This is useful when tuning a dataset's matching rules.
 */
export class PixiLayerDebug extends AbstractPixiLayer {

  /** What each marker was last drawn as (its kind and location). When this changes, the marker is rebuilt. */
  protected _drawnAs: WeakMap<AbstractPixiFeature, string>;

  /** The samples' circles, by id, with what each was drawn as */
  protected _circles: Map<string, { sprite: PIXI.Sprite, drawnAs: string }>;

  /** The container for the samples' circles, under the markers in the `debug-over` group */
  protected _circleContainer: PIXI.Container | null;


  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'debug';
    this._drawnAs = new WeakMap<AbstractPixiFeature, string>();
    this._circles = new Map<string, { sprite: PIXI.Sprite, drawnAs: string }>();
    this._circleContainer = null;
  }


  /**
   * Whether this layer is on: the `conflation` debug flag is the one place that says so, so the
   * Debugging card, the console and `scene.enableLayers('debug')` all agree.
   * @return `true` if the layer is enabled
   */
  public override get enabled(): boolean {
    return this.context.getDebug('conflation');
  }

  /**
   * Turns this layer on or off, by setting the `conflation` debug flag.
   * @param val - `true` to enable the layer, `false` to disable it
   */
  public override set enabled(val: boolean) {
    if (val === this.enabled) return;  // no change
    this.context.setDebug('conflation', val);
    this.dirtyLayer();
  }


  /**
   * Every Layer should have a reset function to replace any Pixi objects and internal state.
   */
  public reset(): void {
    super.reset();
    this._destroyCircles();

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
    // (The circles are sprites of this layer's own, not features, so they go away here when it's off.)
    if (!this.enabled) {
      if (this._circles.size) this._destroyCircles();
      return;
    }

    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const rapid = context.systems.rapid;             // optional
    const spatial = context.systems.spatial!;

    if (!conflation || !rapid) return;

    const seenCircles = new Set<string>();

    for (const ds of rapid.datasets.values()) {
      if (!rapid.enabledDatasetIDs.has(ds.id) || !conflation.isEnabled(ds)) continue;

      for (const item of spatial.getVisibleItems(ds.spatialID)) {
        const d = item.contents as AbstractData;
        const result = conflation.getResult(ds, d);
        if (!result) continue;

        const prefix = `${this.layerID}-${ds.id}-${d.id}`;
        const r = result.queryRadius;
        result.boxes?.forEach((box, i) => {
          const kind: MarkerKind = box.absorbed ? 'absorbed' : box.status;
          if (r) this._renderCircle(`${prefix}-circle${i}`, box.coord, r, kind, seenCircles);
          this._renderMarker(`${prefix}-box${i}`, projWorldToWgs84(box.coord), kind, frame, viewport);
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

    // Circles for features no longer in view (or whose results changed) go away.
    for (const [circleID, { sprite }] of this._circles) {
      if (!seenCircles.has(circleID)) {
        sprite.destroy();
        this._circles.delete(circleID);    // (deleting from a Map while iterating over it is safe)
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
   * Draws the circle within which one sample tests OSM features: a target counts if it's within
   * `sameDist` of the sample, and this is the largest `sameDist` of the rules (the result's `queryRadius`).
   * @param circleID - Unique id for the circle
   * @param coord - The sample, in world coordinates
   * @param radius - The circle's radius, in world units
   * @param status - The sample's status, for its color
   * @param seen - The circles drawn in this render, which this one is added to
   */
  protected _renderCircle(circleID: string, coord: Vec2, radius: number, status: ConflationStatus | 'absorbed', seen: Set<string>): void {
    seen.add(circleID);

    const drawnAs = `${status}@${coord[0]},${coord[1]}/${radius}`;
    const existing = this._circles.get(circleID);
    if (existing?.drawnAs === drawnAs) return;
    existing?.sprite.destroy();

    const texture = this.gfx.textureManager?.getTexture('symbol', CIRCLE_TEXTURE) ?? PIXI.Texture.WHITE;
    const sprite = new PIXI.Sprite({ texture: texture });
    sprite.label = circleID;
    sprite.eventMode = 'none';
    sprite.anchor.set(0.5, 0.5);
    sprite.position.set(coord[0], coord[1]);
    sprite.width = 2 * radius;    // (the texture is 100 px across, see `PixiTextures`)
    sprite.height = 2 * radius;
    sprite.tint = (status === 'absorbed') ? ABSORBED_COLOR : STATUS_COLORS[status];
    sprite.alpha = CIRCLE_ALPHA;

    this._getCircleContainer().addChild(sprite);
    this._circles.set(circleID, { sprite: sprite, drawnAs: drawnAs });
  }


  /**
   * Returns the container for the samples' circles, making it if needed (a reset of the scene
   * may have destroyed it). It's in the `debug-over` group, under the markers.
   * @return The container
   */
  protected _getCircleContainer(): PIXI.Container {
    if (this._circleContainer && !this._circleContainer.destroyed) return this._circleContainer;

    const container = new PIXI.Container();
    container.label = 'debug-circles';
    container.eventMode = 'none';
    container.zIndex = -1;    // under the markers
    this.scene.groups.get('debug-over')!.addChild(container);
    this._circleContainer = container;
    return container;
  }


  /**
   * Destroys the samples' circles and their container.
   */
  protected _destroyCircles(): void {
    for (const { sprite } of this._circles.values()) {
      sprite.destroy();
    }
    this._circles.clear();
    if (this._circleContainer && !this._circleContainer.destroyed) {
      this._circleContainer.destroy();
    }
    this._circleContainer = null;
  }


  /**
   * Draws one debug marker.
   * @param featureID - Unique id for the marker
   * @param loc - Where to draw it (WGS84)
   * @param kind - A conflation status, `'absorbed'` (a sample, see `BoxMatch.absorbed`), `'join'` or `'cut'`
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

      let marker: { color: number, image: string, opacity: number };
      if (kind === 'join') {
        marker = { color: JOIN_COLOR, image: 'mediumCircle', opacity: 1 };
      } else if (kind === 'cut') {
        marker = { color: CUT_COLOR, image: 'largeSquare', opacity: 1 };
      } else if (kind === 'absorbed') {
        marker = { color: ABSORBED_COLOR, image: 'smallCircle', opacity: SAMPLE_ALPHA };
      } else {
        marker = { color: STATUS_COLORS[kind], image: 'smallCircle', opacity: SAMPLE_ALPHA };
      }
      feature.style = { marker: marker } as Partial<StyleProps>;
    }

    if (feature.dirty) {
      feature.update(viewport);
    }
    this.retainFeature(feature, frame);
  }

}
