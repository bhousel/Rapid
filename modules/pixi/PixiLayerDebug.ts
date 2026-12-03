import * as PIXI from 'pixi.js';
import { AbstractPixiLayer } from './AbstractPixiLayer.ts';
import { GeometryPart } from '../lib/GeometryPart.ts';
import { geomStrokeMesh } from '../geo/stroke.ts';
import { LineMesh } from './lib/LineMesh.ts';
import { PixiFeaturePoint } from './PixiFeaturePoint.ts';
import { projWorldToWgs84, vecAngle, vecInterp, vecLength, WORLD_ZOOM } from '@rapid-sdk/math';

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

/** How opaque the ring around a point is, as far as it looks (like the line across a sample) */
export const RING_ALPHA = 0.6;

/** How wide the ring is, in pixels (at every zoom: a ring is a line, not a scaled picture) */
const RING_WIDTH = 3;

/** A ring is drawn from this circle of radius 1, scaled to size, so every ring shares its stroke mesh */
const UNIT_RING = geomStrokeMesh(
  Array.from({ length: 64 }, (_, i) => [Math.cos(i * Math.PI / 32), Math.sin(i * Math.PI / 32)]).flat(),
  { closed: true, cap: 'butt', join: 'miter' }
);

/** How opaque the line from a point or an area to what it matched is (an area's is fainter the less it overlaps) */
export const LINK_ALPHA = 0.8;

/** How wide that line is, in pixels */
const LINK_WIDTH = 2;

/** An area draws at most this many lines to what it matched, the ones that cover most of it */
const MAX_LINKS = 4;

/** The bar that shows how much of an area OSM covers: its size and how far below the area's middle, in pixels */
const BAR_WIDTH = 24;
const BAR_HEIGHT = 5;
const BAR_OFFSET = 12;

/** The color of the bar's empty part */
export const BAR_BACKGROUND = 0x333333;

/** The textures that shapes are drawn with: a 100 px filled circle and square, scaled to size (see `PixiTextures`) */
const CIRCLE_TEXTURE = 'filled-circle';
const SQUARE_TEXTURE = 'filled-square';
/** A ring isn't a texture: it's a line (`UNIT_RING`), so its width stays the same in pixels */
const RING = 'ring';

/** A shape that this layer draws with a sprite of its own (or a line, for a ring) */
interface DebugShape {
  texture: string;    // the texture's id, or `RING`
  coord: Vec2;        // its center, in world coordinates
  width: number;      // in world units
  height: number;     // in world units
  rotation: number;   // in radians
  color: number;
  alpha: number;
  lineWidth?: number; // a ring's, in world units
}

/** The kinds of marker this layer draws */
type MarkerKind = ConflationStatus | 'join' | 'cut' | 'absorbed' | 'target';


/**
 * This class renders debug map data.
 * It's on while the `conflation` debug flag is (`context.setDebug('conflation')`, or the Debugging card).
 *
 * It currently shows how conflation sees each Rapid dataset that has conflation turned on:
 * - across each sample along a line, a line as far as it looks for OSM features to each side,
 *   colored by its status (green matched, red unmatched, gray unknown). The sample is where it
 *   crosses the line: there's no dot there. A line too short to have a heading looks all around: a circle.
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
 * A point or an area is matched as a whole, so it gets:
 * - around a point, a ring as far as it looks for a match (the largest `sameDist`), colored by its
 *   status. Nothing is drawn on the point itself, so its own marker shows.
 * - inside an area, a larger dot, colored by its status
 * - a line to each OSM feature that it matched, or nearly matched (an area): for a point, to the
 *   place on the feature that its distance is measured to (none when that's the point itself: on
 *   it, or inside an area); for an area, to a small blue dot inside the OSM area. An area's line is
 *   fainter the less that OSM area covers of it.
 * - under an area's dot, a bar: how much of it OSM's areas cover, together (the result's `score`)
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
  protected _shapes: Map<string, { sprite: PIXI.Sprite | LineMesh, drawnAs: string }>;

  /** The container for the shapes, under the markers in the `debug-over` group */
  protected _shapeContainer: PIXI.Container | null;


  /**
   * @param scene - The Scene that owns this Layer
   */
  public constructor(scene: PixiScene) {
    super(scene);
    this.id = 'debug';
    this._drawnAs = new WeakMap<AbstractPixiFeature, string>();
    this._shapes = new Map<string, { sprite: PIXI.Sprite | LineMesh, drawnAs: string }>();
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
    const seenRings = new Set<string>();   // (points in one place, like an address's units, get one ring)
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
          // (No dot at the sample itself: its lines cross there, and a dot covered the line. Trying it without.)
          // this._renderMarker(`${prefix}-box${i}`, projWorldToWgs84(box.coord), kind, frame, viewport);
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

        if (!result.boxes) {
          this._renderWhole(prefix, d, result, pixel, seenShapes, seenRings, frame, viewport);
        }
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
   * Draws the result of a point or an area, which is matched as a whole: the ring that a point looks
   * in, or a dot inside an area, colored by its status; a line to each OSM feature that it matched or
   * nearly matched; and the bar that says how much of an area is covered.
   * @param prefix - The start of the ids of what's drawn for the feature
   * @param d - The feature
   * @param result - Its conflation result
   * @param pixel - A pixel, in world units
   * @param seenShapes - The shapes drawn in this render, which these are added to
   * @param seenRings - The rings drawn in this render, by where they are and what they look like
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   */
  protected _renderWhole(
    prefix: string,
    d: AbstractData,
    result: ConflationResult,
    pixel: number,
    seenShapes: Set<string>,
    seenRings: Set<string>,
    frame: RenderFrame,
    viewport: Viewport
  ): void {
    const part = d.geoms.parts[0];
    const world = part?.world;
    if (!world) return;

    const isArea = part.type === 'Polygon';
    const center = (isArea ? world.poi : undefined) ?? world.extent.center();   // (inside the area)
    const color = STATUS_COLORS[result.status];

    // How far a point looks, all around.
    const r = result.queryRadius;
    const ringKey = `${center[0]},${center[1]}/${r}/${color}`;
    if (!isArea && r && !seenRings.has(ringKey)) {
      seenRings.add(ringKey);
      this._renderShape(`${prefix}-reach`, {
        texture: RING, coord: center, width: 2 * r, height: 2 * r,
        rotation: 0, color: color, alpha: RING_ALPHA, lineWidth: RING_WIDTH * pixel
      }, seenShapes);
    }

    // What it matched, or nearly matched.
    result.candidates.slice(0, MAX_LINKS).forEach((candidate, i) => {
      const coord = candidate.coord;
      if (!coord) return;
      const length = vecLength(center, coord);
      if (length > pixel) {
        const alpha = isArea ? LINK_ALPHA * (0.3 + 0.7 * candidate.measures.overlap) : LINK_ALPHA;
        this._renderShape(`${prefix}-link${i}`, {
          texture: SQUARE_TEXTURE, coord: vecInterp(center, coord, 0.5), width: length, height: LINK_WIDTH * pixel,
          rotation: vecAngle(center, coord), color: color, alpha: alpha
        }, seenShapes);
      }
      if (isArea) {   // (a point's line ends at what it matched: a dot there would cover it)
        this._renderMarker(`${prefix}-target${i}`, projWorldToWgs84(coord), 'target', frame, viewport);
      }
    });

    // How much of an area OSM's areas cover.
    if (isArea && result.status !== 'unknown') {
      const width = BAR_WIDTH * pixel;
      const height = BAR_HEIGHT * pixel;
      const y = center[1] + BAR_OFFSET * pixel;   // (below: world coordinates go down the map)
      this._renderShape(`${prefix}-bar`, {
        texture: SQUARE_TEXTURE, coord: [center[0], y], width: width, height: height,
        rotation: 0, color: BAR_BACKGROUND, alpha: LINK_ALPHA
      }, seenShapes);
      const covered = width * Math.min(1, Math.max(0, result.score));
      if (covered > 0) {
        this._renderShape(`${prefix}-covered`, {
          texture: SQUARE_TEXTURE, coord: [center[0] - (width - covered) / 2, y], width: covered, height: height,
          rotation: 0, color: color, alpha: 1
        }, seenShapes);
      }
    }

    // (A point's ring says its status: a dot would cover the point's own marker.)
    if (isArea) {
      this._renderMarker(`${prefix}-whole`, projWorldToWgs84(center), result.status, frame, viewport, true);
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

    const { texture, coord, width, height, rotation, color, alpha, lineWidth } = shape;
    const drawnAs = `${texture}@${coord[0]},${coord[1]}/${width}x${height}/${rotation}/${color}/${alpha}/${lineWidth}`;
    let existing = this._shapes.get(shapeID);
    if (existing?.drawnAs === drawnAs) return;

    if (existing && existing.sprite.label !== texture) {   // a different shape now
      existing.sprite.destroy();
      existing = undefined;
    }

    // A ring: the unit circle, scaled to the ring's radius, with a line as wide as asked for.
    if (texture === RING) {
      let mesh = existing?.sprite as LineMesh | undefined;
      if (!mesh) {
        mesh = new LineMesh();
        mesh.label = texture;
        mesh.eventMode = 'none';
        this._getShapeContainer().addChild(mesh);
      }
      const radius = width / 2;
      mesh.position.set(coord[0], coord[1]);
      mesh.scale.set(radius, radius);
      mesh.setStroke(UNIT_RING, (lineWidth ?? 0) / 2 / radius);
      mesh.tint = color;
      mesh.alpha = alpha;
      this._shapes.set(shapeID, { sprite: mesh, drawnAs: drawnAs });
      return;
    }

    let sprite = existing?.sprite as PIXI.Sprite | undefined;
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
   * @param kind - A conflation status, `'absorbed'` (a sample, see `BoxMatch.absorbed`), `'join'`,
   *   `'cut'` or `'target'` (where a point or an area's match is)
   * @param frame - The frame being rendered
   * @param viewport - Pixi viewport to use for rendering
   * @param isWhole - Whether it's the marker of a point or an area, matched as a whole (larger than a sample's)
   */
  protected _renderMarker(featureID: string, loc: Vec2, kind: MarkerKind, frame: RenderFrame, viewport: Viewport, isWhole: boolean = false): void {
    let feature = this.features.get(featureID) as PixiFeaturePoint | undefined;
    if (!feature) {
      feature = new PixiFeaturePoint(this, featureID);
      feature.allowInteraction = false;
      feature.parentContainer = this.scene.groups.get('debug-over')!;   // above the Rapid lines
    }

    // Box locations change when the buffer changes, and statuses change after edits.
    const drawnAs = `${kind}${isWhole ? '+' : ''}@${loc[0]},${loc[1]}`;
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
      } else if (kind === 'target') {
        marker = { color: JOIN_COLOR, image: 'smallCircle', opacity: 1 };
      } else if (kind === 'absorbed') {
        marker = { color: ABSORBED_COLOR, image: 'smallCircle', opacity: SAMPLE_ALPHA };
      } else if (isWhole) {
        marker = { color: STATUS_COLORS[kind], image: 'mediumCircle', opacity: 0.9 };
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
