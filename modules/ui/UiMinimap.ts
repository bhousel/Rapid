import * as PIXI from 'pixi.js';
import { selection } from 'd3-selection';
import { zoom, zoomIdentity } from 'd3-zoom';
import { geoScaleToZoom, geoZoomToScale } from '../geo/geo.ts';
import { HALF_PI, WORLD_HALF, WORLD_ZOOM } from '../geo/constants.ts';
import { numClamp } from '../geo/number.ts';
import { vecAdd, vecInterp, vecSubtract } from '../geo/vector.ts';
import { Viewport } from '../geo/Viewport.ts';
import { PixiLayerBackgroundTiles } from '../pixi/PixiLayerBackgroundTiles.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { Vec2 } from '../geo/types.ts';

const MIN_Z = 0.5;
const MAX_Z = 24;
const MIN_K = geoZoomToScale(MIN_Z);
const MAX_K = geoZoomToScale(MAX_Z);


/**
 * `UiMinimap` renders a small overview map ("map-in-map") that floats over the
 * main map, showing the current viewport as a bounding box. It has its own Pixi scene
 * and d3-zoom behavior, and can be toggled on/off.
 * Its scene is a mock for now; the plan to make it a real `PixiScene` is in `design/scene.md`,
 * section 4.
 */
export class UiMinimap {
  public context: Context;

  public viewMini: Viewport;
  public stage: any;          // PIXI.Container() that lives at the root of this scene
  /** The container that maps world coordinates to the minimap's canvas, as the main map's `origin` does (see `_updateOrigin`) */
  public origin: PIXI.Container | null;
  public layer: any;          // Background Tile layer for the minimap

  protected _isHidden: boolean;
  protected _skipEvents: boolean;
  protected _gesture: string | null;
  protected _zDiff: number;
  protected _tStart: any;
  protected _keys: any;
  protected _initPromise: Promise<void> | null;
  protected _zoom: any;

  // D3 selections
  public $parent: D3Selection | null;
  public $supersurface: D3Selection | null;
  public $surface: D3Selection | null;
  public $wrap: D3Selection | null;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    this.context = context;

    this.viewMini = new Viewport();
    this.stage = null;          // PIXI.Container() that lives at the root of this scene
    this.origin = null;
    this.layer = null;          // Background Tile layer for the minimap

    this._isHidden = true;      // start out hidden
    this._skipEvents = false;
    this._gesture = null;
    this._zDiff = 5;            // by default, minimap renders at (main zoom - 5)
    this._tStart = null;        // if mid-gesture, transform at start of gesture
    this._keys = null;
    this._initPromise = null;

    // D3 selections
    this.$parent = null;
    this.$supersurface = null;
    this.$surface = null;
    this.$wrap = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.render = this.render.bind(this);
    this.toggle = this.toggle.bind(this);
    this._setupKeybinding = this._setupKeybinding.bind(this);
    this._draw = this._draw.bind(this);
    this._onGfxStatusChange = this._onGfxStatusChange.bind(this);
    this._update = this._update.bind(this);
    this._zoomStarted = this._zoomStarted.bind(this);
    this._zoomed = this._zoomed.bind(this);
    this._zoomEnded = this._zoomEnded.bind(this);

    // d3-zoom behavior
    this._zoom = zoom()
      .scaleExtent([MIN_K, MAX_K])
      .on('start', this._zoomStarted)
      .on('zoom', this._zoomed)
      .on('end', this._zoomEnded);

    // Setup event handlers..
    const l10n = context.systems.l10n!;
    l10n.on('localechange', this._setupKeybinding);
    this._setupKeybinding();
  }


  /**
   * Accepts a parent selection, and renders the content under it.
   * (The parent selection is required the first time, but can be inferred on subsequent renders)
   * @param $parent - A d3-selection to a HTMLElement that this component should render itself into
   */
  public render($parent: D3Selection | null = this.$parent): void {
    if ($parent instanceof selection) {
      this.$parent = $parent;
    } else {
      return;   // no parent - called too early?
    }

    // add .map-in-map
    let $wrap: D3Selection = $parent.selectAll('.map-in-map')
      .data([0]);

    const $$wrap = $wrap.enter()
      .append('div')
      .attr('class', 'map-in-map');

    this.$wrap = $wrap = $wrap.merge($$wrap)
      .style('display', this._isHidden ? 'none' : 'block');


    // add .supersurface
    let $supersurface: D3Selection = $wrap.selectAll('.supersurface')
      .data([0]);

    const $$supersurface = $supersurface.enter()
      .append('div')
      .attr('class', 'supersurface')
      .call(this._zoom)
      .on('dblclick.zoom', null);

    this.$supersurface = $supersurface = $supersurface.merge($$supersurface);


    // add .surface
    let $surface: D3Selection = $supersurface.selectAll('.surface')
      .data([0]);

    const $$surface = $surface.enter()
      .append('canvas')
      .attr('class', 'surface');

    this.$surface = $surface = $surface.merge($$surface);

    // hardcoded dimensions for now
    const [w, h] = [200, 150];
    this.viewMini.dimensions = [w * 2, h * 2];
    $surface
      .style('width', `${w}px`)
      .style('height', `${h}px`)
      .attr('width', w * 2)
      .attr('height', h * 2);

    this.initAsync()
      .then(() => this._update());
  }


  /**
   * Call this whenever something about the minimap needs to change
   */
  protected _update(): void {
    if (this._isHidden) return;

    const gfx = this.context.systems.gfx!;
    if (!gfx.pixi || !gfx.textureManager?.loaded) return;  // called too early?

    this._updateTransform();
    this._updateOrigin();
    this._updateBoundingBox();
    this._draw();
  }


  /**
   * d3-zoom callback for when a zoom/pan starts
   */
  protected _zoomStarted(): void {
    if (this._skipEvents) return;

    const t = this.viewMini.transform.props;
    const k = geoZoomToScale(t.z);
    this._tStart = zoomIdentity.translate(t.x, t.y).scale(k);
    this._gesture = null;
  }


  /**
   * d3-zoom callback that receives zoom/pan events
   * @param  e - A d3-zoom event, transform contains details about what changed
   */
  protected _zoomed(e: any): void {
    if (this._skipEvents) return;

    const {x, y, k} = e.transform;
    const z = geoScaleToZoom(k);

    if (!this._gesture) {
      this._gesture = (k !== this._tStart.k) ? 'zoom' : 'pan';
    }

    const viewMain = this.context.viewport;
    const viewMini = this.viewMini;

    // Remove translations from zooms - all zooms should occur at the minimap center.
    if (this._gesture === 'zoom') {
      const loc = viewMain.centerLoc();
      const tMain = viewMain.transform.props;
      const cMini = viewMini.center();

      viewMini.transform = { x: tMain.x, y: tMain.y, z: z };
      let xy = viewMini.transform.translation;
      const point = viewMini.project(loc);
      const delta = vecSubtract(cMini, point);
      xy = vecAdd(xy, delta);
      viewMini.transform = { x: xy[0], y: xy[1], z: z };
    } else {
      viewMini.transform = { x: x, y: y, z: z };
    }

    // update `_zDiff` (difference in zoom between main and mini)
    this._zDiff = viewMain.transform.zoom - viewMini.transform.zoom;

    this._update();
  }


  /**
   * d3-zoom callback for when the zoom/pan ends
   */
  protected _zoomEnded(): void {
    if (this._skipEvents) return;

    if (this._gesture === 'pan') {
      const map = this.context.systems.map!;
      map.center(this.viewMini.centerLoc());  // recenter main map..
    }

    this._tStart = null;
    this._gesture = null;

    this._update();
  }


  /**
   * Update the minimap viewport and d3-zoom transform
   */
  protected _updateTransform(): void {
    // If mini map is changing, skip..
    // The transform was already set in `_zoomed`
    if (this._tStart) return;

    const viewMain = this.context.viewport;
    const viewMini = this.viewMini;

    const loc = viewMain.centerLoc();
    const tMain = viewMain.transform.props;
    const zMain = viewMain.transform.zoom;
    const zMini = numClamp(zMain - this._zDiff, MIN_Z, MAX_Z);
    const kMini = geoZoomToScale(zMini);
    const cMini = viewMini.center();

    // center of stage at map center?
    this.stage.position.set(0, 0);

    // Update minimap transform
    viewMini.transform = { x: tMain.x, y: tMain.y, z: zMini };
    let xy = viewMini.transform.translation;
    const point = viewMini.project(loc);
    const delta = vecSubtract(cMini, point);
    xy = vecAdd(xy, delta);
    viewMini.transform = { x: xy[0], y: xy[1], z: zMini };

    // update d3-zoom transform
    const zoom = this._zoom;
    this._skipEvents = true;
    zoom.scaleExtent([MIN_K, geoZoomToScale(zMain - 3)]);
    this.$supersurface!.call(zoom.transform, zoomIdentity.translate(xy[0], xy[1]).scale(kMini));
    this._skipEvents = false;
  }


  /**
   * Places the `origin` container for the minimap's viewport: the imagery is drawn in world
   * coordinates under it (Mercator pre-scaled to `WORLD_ZOOM`), as on the main map, and this maps
   * them to the minimap's canvas, the same way `GraphicsSystem` places the main map's `origin`:
   * `screen = (world - WORLD_HALF) * scale + translation`. (The minimap doesn't turn with the map,
   * and its stage is at `[0, 0]`.)
   */
  protected _updateOrigin(): void {
    const origin = this.origin;
    if (!origin) return;

    const t = this.viewMini.transform;
    const [x, y] = t.translation;
    const worldScale = 2 ** (t.zoom - WORLD_ZOOM);
    origin.position.set(x - WORLD_HALF * worldScale, y - WORLD_HALF * worldScale);
    origin.scale.set(worldScale, worldScale);
  }


  /**
   * Recalculates the position and size of the bounding box rectangle on the minimap
   */
  protected _updateBoundingBox(): void {
    if (this._isHidden) return;

    const context = this.context;
    const gfx = context.systems.gfx!;
    if (!gfx.pixi || !gfx.textureManager?.loaded) return;  // called too early?

    const stage = this.stage;
    const viewMain = context.viewport;
    const viewMini = this.viewMini;

    const [w, h] = viewMain.dimensions;
    const mainPoints: Vec2[] = [[0, 0], [0, h], [w, h], [w, 0], [0, 0]];
    const miniPoints = new Array(mainPoints.length);
    const flatPoints = new Array(mainPoints.length * 2);  // as a flattened array

    // If user is currently panning, keep the bbox in the center
    // so they can see where the map will translate to.
    let offset: Vec2 = [0, 0];
    if (this._tStart) {  // if user is interacting with the minimap...
      const tStart = this._tStart;
      const tCurr = viewMini.transform.props;
      const zStart = geoScaleToZoom(tStart.k);
      if (zStart === tCurr.z) {   // `z` unchanged, so user is not zooming
        offset = [tCurr.x - tStart.x, tCurr.y - tStart.y];
      }
    }

    // Compute the viewport bounding box coordinates..
    for (let i = 0; i < mainPoints.length; i++) {
      // Unproject from the original screen coords to lon/lat (true = consider rotation)
      // Then project to the coordinates used by the minimap.
      const [x, y] = viewMini.worldToScreen(viewMain.screenToWorld(mainPoints[i], true));
      miniPoints[i] = vecSubtract([x, y], offset);
      flatPoints[(i * 2)] = x - offset[0];
      flatPoints[(i * 2) + 1] = y - offset[1];
    }

    let bbox = stage.getChildByLabel('bbox');
    if (!bbox) {
      bbox = new PIXI.Graphics();
      bbox.label = 'bbox';
      bbox.eventMode = 'none';
      stage.addChild(bbox);
    }

    let arrow = stage.getChildByLabel('arrow');
    if (!arrow) {
      arrow = new PIXI.Container();
      arrow.label = 'arrow';
      arrow.eventMode = 'none';
      stage.addChild(arrow);

      // We're repurposing the 'sided' arrow, so we need to turn it -90°
      const sprite = new PIXI.Sprite();
      sprite.texture = gfx.textureManager!.getTexture('symbol', 'sided')!;
      sprite.tint = 0xffff00;
      sprite.anchor.set(0, 0.5); // left, middle
      sprite.scale.set(2, 2);
      sprite.rotation = -HALF_PI;
      arrow.addChild(sprite);
    }

    bbox
      .clear()
      .poly(flatPoints)
      .stroke({ color: 0xffff00, width: 3 });

    // Place an "up" arrow at the "top" of the box.
    const [arrowX, arrowY] = vecInterp(miniPoints[3], miniPoints[4], 0.5);
    arrow.position.set(arrowX, arrowY);
    arrow.rotation = -viewMain.transform.rotation;
  }


  /**
   * Toggles the minimap on/off.
   * @param [e] - the triggering event, if any
   */
  public toggle(e?: Event): void {
    e?.preventDefault();

    const context = this.context;
    const gfx = context.systems.gfx!;
    const $wrap = this.$wrap;
    if (!$wrap) return;   // called too early?

    this._isHidden = !this._isHidden;

    context
      .container()
      .select('.minimap-toggle-item')
      .classed('active', !this._isHidden)
      .select('input')
      .property('checked', !this._isHidden);

    // The renderer draws into the minimap's canvas only while it's shown (`gfx.setMultiView()`):
    // otherwise every frame of the map would be copied for it.
    if (this._isHidden) {
      $wrap
        .transition()
        .duration(200)
        .style('opacity', '0')
        .on('end', () => {
          $wrap.style('display', 'none');
          this._clear();
          gfx.setMultiView(false);
        });

    } else {
      gfx.setMultiView(true)
        .then(() => this._update());
      $wrap
        .style('display', 'block')
        .style('opacity', '0')
        .transition()
        .duration(200)
        .style('opacity', '1');
    }
  }


  /**
   * Removes resources used by the minimap when it goes invisible
   */
  protected _clear(): void {
    if (this.layer) {
      this.layer.destroyAll();
    }
  }


  /**
   * Draw the minimap
   */
  protected _draw(): void {
    if (this._isHidden) return;

    const gfx = this.context.systems.gfx!;
    if (!gfx.pixi || !gfx.textureManager?.loaded) return;  // called too early?

    window.performance.mark('minimap-start');

    const frame = 0;    // not used
    this.layer.render(frame, this.viewMini);   // APP

    const renderer = gfx.pixi.renderer;
    const targetCanvas = this.$surface!.node();
    renderer.render({    // DRAW
      container: this.stage,
      target: targetCanvas
    });

    window.performance.mark('minimap-end');
    window.performance.measure('minimap', 'minimap-start', 'minimap-end');
  }


  /**
   * Setup the Pixi environment for the minimap
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;
    if (!this.$supersurface || !this.$surface)  return Promise.reject();  // called too early?

    const context = this.context;
    const gfx = context.systems.gfx!;

    // Use the same Pixi Application managed by the Graphics System.
    // As of Pixi v8, we can not create multiple Pixi Applications.
    // Instead, a single application can render to multiple canvases.
    if (!gfx.pixi || !gfx.textureManager)  return Promise.reject();  // called too early?

    // event handlers
    gfx.on('draw', this._update);
    gfx.on('statuschange', this._onGfxStatusChange);

    // Mock Stage, in the minimap canvas's pixels (the viewport box goes straight on it)
    const stage = new PIXI.Container();
    stage.label = 'mini-stage';
    stage.sortableChildren = false;
    stage.eventMode = 'none';
    this.stage = stage;

    // ..and under it the origin, where the imagery is drawn in world coordinates (see `_updateOrigin`)
    const origin = new PIXI.Container();
    origin.label = 'mini-origin';
    origin.eventMode = 'none';
    stage.addChild(origin);
    this.origin = origin;

    // Mock Graphics System
    const miniGfx: any = {
      id: 'gfx',
      context: context,
      supersurface: this.$supersurface!.node(),
      surface: this.$surface!.node(),
      stage: stage,
      origin: origin,
      pixi: gfx.pixi,
      textureManager: gfx.textureManager,
      deferredRedraw: gfx.deferredRedraw,
      immediateRedraw: gfx.immediateRedraw
    };

    // Mock Scene
    const miniScene: any = {
      context: context,
      gfx: miniGfx,
      groups: new Map(),
      layers: new Map(),
      features: new Map()
    };
    miniGfx.scene = miniScene;

    // Mock Group Container
    const groupContainer = new PIXI.Container();
    groupContainer.label = 'background';
    origin.addChild(groupContainer);
    miniScene.groups.set('background', groupContainer);

    // Layer
    this.layer = new (PixiLayerBackgroundTiles as any)(miniScene, 'minimap-background');
    this.layer.isMinimap = true;
    miniScene.layers.set(this.layer.id, this.layer);

    return this._initPromise = Promise.resolve();
  }


  /**
   * Callback function called when the GraphicsSystem loses/restores context, or replaces Pixi
   * @param  status - one of 'contextlost', 'contextrestored' or 'replaced'
   */
  protected _onGfxStatusChange(status: string): void {
    if (status === 'contextrestored' || status === 'replaced') {
      // After the event has reached the other listeners: the reset takes this listener off and
      // puts it back, and doing that while the event is sent made the listeners after it miss it.
      Promise.resolve().then(() => this._resetAsync());
    }
  }


  /**
   * Replace the Minimap after a context loss
   * @return Promise resolved when this component has completed reset and init
   */
  protected _resetAsync(): Promise<void> {
    const context = this.context;
    const gfx = context.systems.gfx!;

    // event handlers
    gfx.off('draw', this._update);
    gfx.off('statuschange', this._onGfxStatusChange);

    if (this.layer) {
      this.layer.destroyAll();
      this.layer = null;
    }

    if (this.stage) {
      this.stage.destroy({ children: true });
      this.stage = null;
      this.origin = null;
    }

    this._initPromise = null;

    // redo init and draw
    return this.initAsync()
      .then(() => this._update());
  }


  /**
   * This sets up the keybinding, replacing existing if needed
   */
  protected _setupKeybinding(): void {
    const context = this.context;
    const keyboard = context.systems.keyboard!;
    const l10n = context.systems.l10n!;

    if (Array.isArray(this._keys)) {
      keyboard.global.off(this._keys);
    }

    this._keys = [l10n.t('shortcuts.command.toggle_minimap.key')];
    keyboard.global.on(this._keys, this.toggle);
  }
}
