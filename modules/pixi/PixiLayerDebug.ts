import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { GeometryPart } from '../lib/GeometryPart.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { projWorldToWgs84, WORLD_ZOOM } from '@rapid-sdk/math';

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

/** Marker color for cuts, where a line is cut in two */
export const CUT_COLOR = 0xff33ff;    // magenta

/** How opaque a sample's dot is, so the line under it shows through */
const SAMPLE_ALPHA = 0.5;

/** How opaque the line across a sample is */
export const ACROSS_ALPHA = 0.6;

/** How wide the line across a sample is, in pixels */
const ACROSS_WIDTH = 3;

/** How opaque a circle is. Circles overlap where lines meet: each of their ends looks for a join there. */
export const CIRCLE_ALPHA = 0.25;

/** The textures that shapes are drawn with: a 100 px filled circle and square, scaled to size (see `PixiTextures`) */
const CIRCLE_TEXTURE = 'filled-circle';
const SQUARE_TEXTURE = 'filled-square';

/** A shape that this layer draws with a sprite of its own */
interface DebugShape {
  texture: string;    // the texture's id
  coord: Vec2;        // its center, in world coordinates
  width: number;      // in world units
  height: number;     // in world units
  rotation: number;   // in radians
  color: number;
  alpha: number;
}

/** The kinds of marker this layer draws */
type MarkerKind = ConflationStatus | 'join' | 'cut' | 'absorbed';


/**
 * This class renders debug map data.
 * It's on while the `conflation` debug flag is (`context.setDebug('conflation')`, or the Debugging card).
 *
 * It currently shows how conflation sees each Rapid dataset that has conflation turned on:
 * - a dot at each sample along a line, colored by its status (green matched, red unmatched,
 *   gray unknown), and across it a line as far as it looks for OSM features to each side (same
 *   color). A line too short to have a heading looks all around: a circle.
 * - yellow instead, for a sample that didn't match but isn't added either (`BoxMatch.absorbed`):
 *   it's in a stretch too short to be new, beside an already-mapped one, or on the end of a run
 *   that goes on a little past the way it joins at a cut, which the join trims off
 * - a blue circle at a cut that joins a junction it found nearby, not the point straight across,
 *   as far as it looked (and at the two ends of a short line that's already mapped because of
 *   what's in reach of them). What the end of a new line joins isn't shown: it's found when the
 *   line is accepted.
 * - a magenta square at each cut, where the line is cut in two: the match changes there, or a
 *   stretch that the user accepted or ignored was cut out
 * - a larger blue dot where each run would join an existing OSM way
 *
 * It shows what's left to decide: nothing for a feature that the user accepted or ignored, nor for
 * the stretch of a line that they did (`BoxMatch.acted`).
 *
 * This is useful when tuning a dataset's matching rules.
 */
export class PixiLayerDebug extends AbstractPixiLayer {

  /** What each marker was last drawn as (its kind and location). When this changes, the marker is rebuilt. */
  protected _drawnAs: WeakMap<AbstractPixiFeature, string>;

  /** The lines and circles that show where conflation looks, by id, with what each was drawn as */
  protected _shapes: Map<string, { sprite: PIXI.Sprite, drawnAs: string }>;

  /** The container for the shapes, under the markers in the `debug-over` group */
  protected _shapeContainer: PIXI.Container | null;


  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'debug';
    this._drawnAs = new WeakMap<AbstractPixiFeature, string>();
    this._shapes = new Map<string, { sprite: PIXI.Sprite, drawnAs: string }>();
    this._shapeContainer = null;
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
    this._destroyShapes();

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
    // (The shapes are sprites of this layer's own, not features, so they go away here when it's off.)
    if (!this.enabled) {
      if (this._shapes.size) this._destroyShapes();
      return;
    }

    const context = this.context;
    const conflation = context.systems.conflation;   // optional
    const rapid = context.systems.rapid;             // optional
    const spatial = context.systems.spatial!;

    if (!conflation || !rapid) return;

    const seenShapes = new Set<string>();
    const pixel = 2 ** (WORLD_ZOOM - viewport.transform.zoom);   // a pixel, in world units

    for (const ds of rapid.datasets.values()) {
      if (!rapid.enabledDatasetIDs.has(ds.id) || !conflation.isEnabled(ds)) continue;

      for (const item of spatial.getVisibleItems(ds.spatialID)) {
        const d = item.contents as AbstractData;
        if (rapid.isAcceptedOrIgnored(d.dataID)) continue;   // nothing left to decide

        const result = conflation.getResult(ds, d);
        if (!result) continue;

        const prefix = `${this.layerID}-${ds.id}-${d.id}`;
        const r = result.queryRadius;
        result.boxes?.forEach((box, i) => {
          if (box.acted) return;   // in a stretch that the user accepted or ignored: no run covers it

          const kind: MarkerKind = box.absorbed ? 'absorbed' : box.status;
          const color = (kind === 'absorbed') ? ABSORBED_COLOR : STATUS_COLORS[box.status];
          if (r) {
            // Where the sample looks for OSM features: to each side, across the line..
            box.headings.forEach((heading, j) => {
              this._renderShape(`${prefix}-across${i}-${j}`, {
                texture: SQUARE_TEXTURE, coord: box.coord, width: 2 * r, height: ACROSS_WIDTH * pixel,
                rotation: heading + Math.PI / 2, color: color, alpha: ACROSS_ALPHA
              }, seenShapes);
            });
            // ..or all around, for a line too short to have a heading.
            if (!box.headings.length) {
              this._renderShape(`${prefix}-around${i}`, {
                texture: CIRCLE_TEXTURE, coord: box.coord, width: 2 * r, height: 2 * r,
                rotation: 0, color: color, alpha: CIRCLE_ALPHA
              }, seenShapes);
            }
          }
          this._renderMarker(`${prefix}-box${i}`, projWorldToWgs84(box.coord), kind, frame, viewport);
        });

        // Where something to join was looked for, all around (see `ConflationResult.joinSearches`).
        const joinR = result.joinRadius;
        if (joinR) {
          result.joinSearches?.forEach((coord, i) => {
            this._renderShape(`${prefix}-search${i}`, {
              texture: CIRCLE_TEXTURE, coord: coord, width: 2 * joinR, height: 2 * joinR,
              rotation: 0, color: JOIN_COLOR, alpha: CIRCLE_ALPHA
            }, seenShapes);
          });
        }

        this._cutsOf(result).forEach((loc, i) => {
          this._renderMarker(`${prefix}-cut${i}`, loc, 'cut', frame, viewport);
        });

        result.runs?.forEach((run, i) => {
          if (run.startJoin) this._renderMarker(`${prefix}-run${i}-start`, projWorldToWgs84(run.startJoin.coord), 'join', frame, viewport);
          if (run.endJoin)   this._renderMarker(`${prefix}-run${i}-end`, projWorldToWgs84(run.endJoin.coord), 'join', frame, viewport);
        });
      }
    }

    // Shapes for features no longer in view (or whose results changed) go away.
    for (const [shapeID, { sprite }] of this._shapes) {
      if (!seenShapes.has(shapeID)) {
        sprite.destroy();
        this._shapes.delete(shapeID);    // (deleting from a Map while iterating over it is safe)
      }
    }
  }


  /**
   * Returns where a line is cut into runs: each end of a run whose range starts or ends inside the
   * line, where the status changes or a stretch the user accepted or ignored was cut out. Never at
   * an end of the line itself.
   * (Not where a join trims the end of a run, the few decimeters of a line that go on past the way
   * it joins: the line isn't cut in two there. The join's own marker is at that spot, and the
   * sample on what's trimmed off is yellow.)
   * @param result - The line's conflation result
   * @return The cuts, in WGS84
   */
  protected _cutsOf(result: ConflationResult): Vec2[] {
    const cuts: Vec2[] = [];
    for (const run of result.runs ?? []) {
      const start = run.coords[0];
      const end = run.coords.at(-1);
      if (start && run.range[0] > 0) cuts.push(start);
      if (end && run.range[1] < 1) cuts.push(end);
    }
    return cuts;
  }


  /**
   * Draws one of the shapes that show where conflation looks: the line across a sample (a target
   * counts if it crosses that line within `sameDist` of the sample, and the line reaches the largest
   * `sameDist` of the rules, the result's `queryRadius`, to each side), the circle around a stub's
   * sample, or the circle around a line's end that looks for something to join (as far as an
   * end reaches, the result's `joinRadius`).
   * A shape keeps its sprite while it's in view. What changes about it (a line's width in world
   * units, at each zoom) is set on that sprite.
   * @param shapeID - Unique id for the shape
   * @param shape - What to draw, and where
   * @param seen - The shapes drawn in this render, which this one is added to
   */
  protected _renderShape(shapeID: string, shape: DebugShape, seen: Set<string>): void {
    seen.add(shapeID);

    const { texture, coord, width, height, rotation, color, alpha } = shape;
    const drawnAs = `${texture}@${coord[0]},${coord[1]}/${width}x${height}/${rotation}/${color}/${alpha}`;
    let existing = this._shapes.get(shapeID);
    if (existing?.drawnAs === drawnAs) return;

    if (existing && existing.sprite.label !== texture) {   // a different shape now
      existing.sprite.destroy();
      existing = undefined;
    }

    let sprite = existing?.sprite;
    if (!sprite) {
      sprite = new PIXI.Sprite({ texture: this.gfx.textureManager?.getTexture('symbol', texture) ?? PIXI.Texture.WHITE });
      sprite.label = texture;
      sprite.eventMode = 'none';
      sprite.anchor.set(0.5, 0.5);
      this._getShapeContainer().addChild(sprite);
    }
    sprite.position.set(coord[0], coord[1]);
    sprite.width = width;      // (the textures are 100 px across, see `PixiTextures`)
    sprite.height = height;
    sprite.rotation = rotation;
    sprite.tint = color;
    sprite.alpha = alpha;

    this._shapes.set(shapeID, { sprite: sprite, drawnAs: drawnAs });
  }


  /**
   * Returns the container for the shapes, making it if needed (a reset of the scene
   * may have destroyed it). It's in the `debug-over` group, under the markers.
   * @return The container
   */
  protected _getShapeContainer(): PIXI.Container {
    if (this._shapeContainer && !this._shapeContainer.destroyed) return this._shapeContainer;

    const container = new PIXI.Container();
    container.label = 'debug-shapes';
    container.eventMode = 'none';
    container.zIndex = -1;    // under the markers
    this.scene.groups.get('debug-over')!.addChild(container);
    this._shapeContainer = container;
    return container;
  }


  /**
   * Destroys the shapes and their container.
   */
  protected _destroyShapes(): void {
    for (const { sprite } of this._shapes.values()) {
      sprite.destroy();
    }
    this._shapes.clear();
    if (this._shapeContainer && !this._shapeContainer.destroyed) {
      this._shapeContainer.destroy();
    }
    this._shapeContainer = null;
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
