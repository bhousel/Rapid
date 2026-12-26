import * as PIXI from 'pixi.js';
import 'pixi.js/unsafe-eval';
import { AbstractSystem } from './AbstractSystem.ts';
import { findChangedRenderGroups, GLCallCounter, GLTimer, readInstructionStats } from '../pixi/lib/RenderStats.ts';
import { AnimationPacer } from '../pixi/lib/AnimationPacer.ts';
import { FramePacer } from '../pixi/lib/FramePacer.ts';
import { PixiEvents } from '../pixi/PixiEvents.ts';
import { PixiScene } from '../pixi/PixiScene.ts';
import { PixiTextures } from '../pixi/PixiTextures.ts';
import { RenderFrame } from '../pixi/RenderFrame.ts';
import { numWrap } from '../geo/number.ts';
import { TAU, WORLD_HALF, WORLD_ZOOM } from '../geo/constants.ts';
import { vecEqual, vecLength, vecRotate, vecScale, vecSubtract } from '../geo/vector.ts';
import { Viewport } from '../geo/Viewport.ts';
import { utilExtractValues } from '../util/string.ts';
import { utilSetTransform } from '../util/util.ts';

import type { Context } from '../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { TransformProps, Vec2 } from '../geo/types.ts';


/**
 * The DRAW phase runs in the same tick as the APP phase when the tick has used less than this many
 * milliseconds (about half of a tick at 60 a second). Otherwise it waits for the next tick.
 */
const DRAW_SAME_TICK_MS = 8;

/**
 * How long an APP phase takes on work that can wait, in milliseconds: features to draw again that
 * aren't needed at once, and label placement (see `RenderFrame.deadline`). What it can't put off
 * (gathering the data, anything the user just changed) takes as long as it takes. It's under
 * `DRAW_SAME_TICK_MS`, so a frame that only catches up on work that waited draws in the same tick.
 *
 * Where a frame is expensive whatever changed in it (a dense place, where Pixi rebuilds big
 * instruction lists), small steps cost more than they save: each step pays for a whole frame.
 * So the budget is at least half of what recent frames cost, up to `MAX_APP_BUDGET_MS`. It
 * settles where a frame spends as long catching up as it costs anyway: frames get longer there,
 * and the work is done in far fewer of them.
 */
const APP_BUDGET_MS = 6;
const MAX_APP_BUDGET_MS = 50;

/**
 * The budget when the view has been still for `STILL_AFTER_MS`. Then catching up sooner matters
 * more than 60 frames a second, and the frames come at about 30 until it's done.
 * (It used to need an idle scheduler too. But the UI's listeners to `draw` queue tasks on every
 * frame, and where frames are long those never ran, so the scheduler was never idle while the
 * map caught up: in Užice the budget stayed at 6 to 13 ms. The scheduler now gives normal
 * tasks a share of every tick, so the frame doesn't have to make room for them.)
 */
const STILL_BUDGET_MS = 24;
const STILL_AFTER_MS = 150;

/** How many recent frames to keep stats for (see `renderFrames`) */
const RENDER_FRAME_HISTORY = 120;

/** How often Pixi's own scheduler gets a turn (ms). It looks every 30 s or so for GPU resources to free. */
const PIXI_TICK_MS = 1000;

/**
 * The layers the user turns on and off.  Which of these are shown is saved in settings (in this
 * browser), and a link's `layers=` overrides that until the layers change.
 * (Custom data isn't here: its layer turns on when its data loads.)
 */
const REMEMBERED_LAYER_IDS: LayerID[] = [
  'osm', 'osm-notes', 'rapid', 'maproulette', 'keepright', 'osmose', 'geoscribble',
  'mapillary', 'mapillary-detections', 'mapillary-signs', 'kartaview', 'streetside', 'panoramax'
];


/** Data for animating a transform transition */
interface TransformEase {
  time0: number;
  time1: number;
  xform0: TransformProps;
  xform1: TransformProps;
  promise: Promise<TransformProps>;
  resolve: (value: TransformProps) => void;
}


/**
 * `GraphicsSystem` owns the Pixi environment.
 * This system hooks into the `SchedulerSystem`, which implements the game loop.
 * (formerly named PixiRenderer)
 * See `design/graphics-system.md` for how a frame is made, what it costs, and where this is heading.
 *
 * Properties available:
 * - `supersurface`   - The parent `div` for temporary transforms between redraws
 * - `surface`        - The sibling `canvas` map drawing surface
 * - `overlay`        - The sibling `div` overlay, offsets the supersurface transform
 * - `pixi`           - `PIXI.Application()` created to render to the canvas
 * - `stage`          - `PIXI.Container()` that lives at the root of this scene
 * - `origin`         - `PIXI.Container()` that lives beneath the stage; maps world coordinates to screen
 * - `scene`          - `PixiScene` manages the layers and features in the scene
 * - `eventManager`   - `PixiEvents` manages the events that other code might want to listen for
 * - `textureManager` - `PixiTextures` manages the textures
 *
 * Events available:
 * - `draw`            Fires after a frame's DRAW phase (not after an animation draw)
 * - `move`            Fires after the map's transform has changed (can fire frequently)
 *                     ('move' is mostly for when you want to update some content that floats over the map)
 * - `statuschange`    Fires on status changes, receives 'contextlost' or 'contextrestored', or 'replaced'
 *                     (Pixi was replaced: for a new pixel ratio, when the window moved to another display
 *                     or the browser zoomed, or to draw into the minimap's canvas or stop, `setMultiView()`)
 */
export class GraphicsSystem extends AbstractSystem {
  /** Whether to render at full quality (may drop to false when performance degrades) */
  public highQuality: boolean;

  // DOM elements
  /** Parent `<div>` that receives temporary CSS transforms between full redraws */
  public supersurface: HTMLDivElement;
  /** `<canvas>` element that Pixi renders into */
  public surface: HTMLCanvasElement;
  /** `<div>` overlay that counteracts the supersurface transform so DOM overlays stay in place */
  public overlay: HTMLDivElement;

  // Pixi objects
  /** The Pixi application instance (WebGL or fallback renderer) */
  public pixi: PIXI.Application | null;
  /** Root Pixi container that holds everything in the scene */
  public stage: PIXI.Container | null;
  /** Pixi container that translates world coordinates into screen coordinates */
  public origin: PIXI.Container | null;
  /** Manages the layers and features rendered in the Pixi scene */
  public scene: PixiScene | null;
  /** Manages pointer/interaction events on the Pixi canvas */
  public eventManager: PixiEvents | null;
  /** Manages sprite textures and the GPU atlas */
  public textureManager: PixiTextures | null;

  // Private properties
  /** A copy of the context viewport as seen by Pixi, used to detect transform changes */
  protected _pixiViewport: Viewport | null;
  /** The map transform that the last frame was drawn at (used to compute CSS pan offsets) */
  protected _prevTransform: TransformProps;
  /** The map transform that the APP phase ran at, for the frame whose DRAW phase is pending */
  protected _appTransform: TransformProps | null;
  /** Whether a temporary CSS transform is currently applied to `supersurface` */
  protected _isTempTransformed: boolean;
  /** Active animated transform transition, or null if none is in progress */
  protected _transformEase: TransformEase | null;
  /** Monotonically incrementing frame counter */
  protected _frame: number;
  /** Decides when a frame may do a pass (see "Frame pacing" in `design/graphics-system.md`) */
  protected _pacer: FramePacer;
  /** Whether the frame whose DRAW phase is pending did a pass (it wasn't only a move of the view) */
  protected _appWasPass: boolean;
  /** Whether a frame is wanted: the view moved, or a redraw was requested and hasn't been drawn */
  protected _appPending: boolean;
  /** Whether the last frame's layers put work off to a later frame (see `RenderFrame.unfinished`) */
  protected _unfinished: boolean;
  /** When a frame was last made at a transform other than the one drawn before it (the view was moving) */
  protected _viewMovedTime: number;
  /** Whether a full scene-graph redraw has been requested but not yet executed */
  protected _drawPending: boolean;
  /**
   * Whether `deferredRedraw()` or `immediateRedraw()` was called for the whole scene since the last
   * APP phase. An APP phase that's pending without it, and without `_redrawLayerIDs`, happens only
   * because the view moved (see `RenderFrame.contentChanged`).
   */
  protected _redrawRequested: boolean;
  /** The layers that `deferredRedraw()` or `immediateRedraw()` was called for since the last APP phase */
  protected _redrawLayerIDs: Set<LayerID>;
  /** The layers among `_redrawLayerIDs` that `immediateRedraw()` was called for: they don't wait for a pass */
  protected _urgentLayerIDs: Set<LayerID>;
  /** Whether the WebGL context is currently lost */
  protected _isContextLost: boolean;
  /** Callback that resumes the GraphicsSystem after a WebGL context restore */
  protected _unpauseFn: (() => void) | null;
  /** Whether Pixi is being replaced (after a lost context, or for a new pixel ratio) */
  protected _isReplacing: boolean;
  /** Whether the current Pixi renderer was made with antialiasing */
  protected _antialias: boolean;
  /** The screen's pixel ratio when the current Pixi renderer was made */
  protected _pixelRatio: number;
  /** Whether Pixi should be made to draw into other canvases too (the minimap's), see `setMultiView()` */
  protected _multiView: boolean;
  /** Whether the current Pixi renderer was made with `multiView` */
  protected _pixiMultiView: boolean;
  /** Settles when the Pixi being made by `_replacePixiAsync()` is drawing (`true`), or failed (`false`) */
  protected _replacePromise: Promise<boolean> | null;
  /** The remembered layers that were shown at the last 'layerchange', in `REMEMBERED_LAYER_IDS` order */
  protected _shownLayerIDs: Set<LayerID>;
  /** The remembered layers to show when settings have none saved (the layers' own defaults) */
  protected _defaultLayerIDs: Set<LayerID>;
  /** Whether `_hashChanged` is applying the url's layers, so the change isn't the user's: it isn't saved, and the url keeps its param */
  protected _isApplyingUrl: boolean;
  /** Recent frames with their stats, oldest first (at most `RENDER_FRAME_HISTORY`) */
  protected _renderFrames: RenderFrame[];
  /** The frame whose APP phase has run and whose DRAW phase is pending */
  protected _appFrame: RenderFrame | null;
  /** Counts WebGL calls while detailed stats are on */
  protected _glCounter: GLCallCounter | null;
  /** Measures GPU time while detailed stats are on (WebGL 2 with the timer query extension) */
  protected _glTimer: GLTimer<RenderFrame> | null;
  /** When Pixi's system ticker last got a turn (`performance.now()`) */
  protected _pixiTickTime: number;
  /** Decides when the scene is drawn again only because something in it moves by itself */
  protected _animationPacer: AnimationPacer;
  /** How many times the scene was drawn again only because something in it moves by itself (see `animationDraws`) */
  protected _animationDraws: number;


  /**
   * @param  context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);

    this.id = 'gfx';
    this.requiredDependencies = new Set<SystemID>(['map', 'scheduler']);
    this.optionalDependencies = new Set<SystemID>(['assets', 'settings', 'ui', 'urlhash']);
    this.highQuality = true;  // this can go false if we detect poor performance

    // Create these early
    this.supersurface = document.createElement('div');  // parent `div` temporary transforms between redraws
    this.surface = document.createElement('canvas');    // sibling `canvas` map drawing surface
    this.overlay = document.createElement('div');       // sibling `div` overlay offsets the supersurface transform

    // Pixi objects, will be created in initAsync.
    this.pixi = null;
    this.stage = null;
    this.origin = null;
    this.scene = null;
    this.eventManager = null;
    this.textureManager = null;

    // Properties used to manage the scene transform
    this._pixiViewport = null;
//    this._prevTransform = { x: 0, y: 0, k: 256 / Math.PI, r: 0 };    // transform at time of last draw
    this._prevTransform = { x: 0, y: 0, z: 1, r: 0 };    // transform at time of last draw
    this._appTransform = null;
    this._isTempTransformed = false;     // is the supersurface transformed?
    this._transformEase = null;

    this._frame = 0;              // counter that increments
    this._pacer = new FramePacer();
    this._appWasPass = false;
    this._appPending = false;
    this._unfinished = false;
    this._viewMovedTime = 0;
    this._drawPending = false;
    this._redrawRequested = true;   // the first frame has everything to do
    this._redrawLayerIDs = new Set<LayerID>();
    this._urgentLayerIDs = new Set<LayerID>();

    // Ensure methods used as callbacks always have `this` bound correctly.
    // (This is also necessary when using `d3-selection.call`)
    this.deferredRedraw = this.deferredRedraw.bind(this);
    this.immediateRedraw = this.immediateRedraw.bind(this);
    this._tick = this._tick.bind(this);
    this._hashChanged = this._hashChanged.bind(this);
    this._layersChanged = this._layersChanged.bind(this);

    // Which layers are shown (see `REMEMBERED_LAYER_IDS`)
    this._shownLayerIDs = new Set<LayerID>();
    this._defaultLayerIDs = new Set<LayerID>();
    this._isApplyingUrl = false;

    // Frame stats (see `renderFrames` and `enableDetailedStats`)
    this._renderFrames = [];
    this._appFrame = null;
    this._glCounter = null;
    this._glTimer = null;
    this._pixiTickTime = 0;
    this._animationPacer = new AnimationPacer();
    this._animationDraws = 0;

    // If we are using WebGL, watch for context loss - Rapid#1658
    this._handleGLContextLost = this._handleGLContextLost.bind(this);
    this._handleGLContextRestored = this._handleGLContextRestored.bind(this);
    this._isContextLost = false;
    this._unpauseFn = null;
    this._isReplacing = false;
    this._antialias = false;
    this._pixelRatio = 1;
    this._multiView = false;
    this._pixiMultiView = false;
    this._replacePromise = null;

    // Schedule an immediate redraw whenever this system is resumed.
    this.on('resumed', () => { this.immediateRedraw(); });

    // Ensure Pixi's tickers don't run rAF loops of their own.
    // (Rapid's `SchedulerSystem` owns the game loop instead.)
    // The shared ticker is for things we don't use (animated sprites). The system ticker runs
    // Pixi's own scheduler, which frees GPU resources that went unused: `_tick()` gives it a
    // turn once a second. (It also ran Pixi's events ticker, see `_afterPixiInit()`.)
    PIXI.Ticker.shared.autoStart = false;
    PIXI.Ticker.shared.stop();
    PIXI.Ticker.system.autoStart = false;
    PIXI.Ticker.system.stop();

    Object.assign(PIXI.BitmapFontManager.defaultOptions, {
      chars: PIXI.BitmapFontManager.ASCII,
      resolution: 2,
      padding: 6,
      skipKerning: false
    });

    Object.assign(PIXI.HelloSystem.defaultOptions, {
      hello: true  // Log renderer and Pixi version to the console
    });

    Object.assign(PIXI.RenderableGCSystem.defaultOptions, {
      renderableGCActive: false
    });

    Object.assign(PIXI.TextureSource.defaultOptions, {
      autoGarbageCollect: false,
      autoGenerateMipmaps: false,
      resolution: 1
    });

    PIXI.GraphicsContext.defaultFillStyle.textureSpace = 'global';
    PIXI.GraphicsContext.defaultStrokeStyle.textureSpace = 'global';

    // Prepare a basic bitmap font that we can use for things like debug messages
    PIXI.BitmapFont.install({
      name: 'rapid-debug',
      style: {
        fill: { color: 0xffffff },
        fontSize: 14,
        stroke: { color: 0x333333 }
      }
    });

  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    settings?.registerLocal('layers.enabled');

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [ settings?.initAsync(), urlhash?.initAsync() ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => this._initPixiAsync())
      .then(() => this._afterPixiInit())
      .then(() => {
        // Setup event handlers..
        urlhash?.on('hashchange', this._hashChanged);
        this.scene?.on('layerchange', this._layersChanged);
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    const context = this.context;
    const scheduler = context.systems.scheduler!;
    const urlhash = context.systems.urlhash;

    return this._startPromise = Promise.resolve()
      .then(() => {
        const prerequisites = [ urlhash?.startAsync() ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        this._startLayers();
        this._started = true;
        // Register our tick function with the scheduler's game loop.
        scheduler.addTickCallback('gfx', this._tick);
      });
  }


  /**
   * Called after completing an edit session to reset any internal state
   * Note that calling `resetAsync` schedules an "immediate" redraw (on the next available tick).
   * @return  Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    this.immediateRedraw();
    return Promise.resolve();
  }


  /**
   * Shows the remembered layers that the url names (`layers=`), or else the ones saved in settings.
   * A link's layers are for this session only, so they aren't saved to settings.
   */
  protected _startLayers(): void {
    const context = this.context;
    const scene = this.scene;
    const urlhash = context.systems.urlhash;
    if (!scene) return;

    this._defaultLayerIDs = new Set<LayerID>(REMEMBERED_LAYER_IDS.filter(layerID => scene.layers.get(layerID)?.enabled));

    const urlLayers = urlhash?.initialHashParams.get('layers');
    if (urlLayers !== undefined) {
      this._applyLayers(new Set<LayerID>(utilExtractValues(urlLayers).filter(Boolean)));
    } else {
      this._applyLayers(this._readSavedLayers());
    }
  }


  /**
   * Shows the given remembered layers and hides the others.
   * (Not saved to settings: at startup the system hasn't started yet, and `_hashChanged` sets `_isApplyingUrl`.)
   * @param toShow - The layers to show
   */
  protected _applyLayers(toShow: Set<LayerID>): void {
    const scene = this.scene;
    if (!scene) return;

    scene.disableLayers(REMEMBERED_LAYER_IDS.filter(layerID => !toShow.has(layerID)));
    scene.enableLayers(REMEMBERED_LAYER_IDS.filter(layerID => toShow.has(layerID)));
  }


  /**
   * Reads the remembered layers to show from settings, or the layers' own defaults if none are saved.
   * @return The layers to show
   */
  protected _readSavedLayers(): Set<LayerID> {
    const settings = this.context.systems.settings;
    const saved = settings?.get<LayerID[]>('layers.enabled');
    return new Set<LayerID>(Array.isArray(saved) ? saved : this._defaultLayerIDs);
  }


  /**
   * Respond to any changes appearing in the url hash.
   * Layers the user puts in the url override the settings, without being saved.
   * (When `layers` goes away, the layers stay as they are.)
   * @param currParams - The current hash parameters
   * @param prevParams - The previous hash parameters
   */
  protected _hashChanged(currParams: Map<string, string>, prevParams: Map<string, string>): void {
    const context = this.context;
    const urlhash = context.systems.urlhash;
    if (context.inIntro) return;

    // layers
    // (Not if it was dropped since: e.g. the selection from the same link turned on another layer)
    const newLayers = currParams.get('layers');
    if (newLayers !== undefined && newLayers !== prevParams.get('layers') && urlhash?.getParam('layers') === newLayers) {
      this._isApplyingUrl = true;
      try {
        this._applyLayers(new Set<LayerID>(utilExtractValues(newLayers).filter(Boolean)));
      } finally {
        this._isApplyingUrl = false;
      }
    }
  }


  /**
   * Called when layers are turned on or off.  Saves the remembered layers that changed to settings,
   * unless the url or settings set them.  Only the changed layers are saved, so the layers a link
   * shows for this session don't replace the user's others.  (The walkthrough's layers aren't remembered.)
   * The layers aren't written to the url: a link's `layers` stays there only until the layers no longer
   * match it, and then it's dropped (see `API.md`).
   */
  protected _layersChanged(): void {
    const context = this.context;
    const scene = this.scene;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;
    if (!scene || context.inIntro) return;

    const shown = new Set<LayerID>(REMEMBERED_LAYER_IDS.filter(layerID => scene.layers.get(layerID)?.enabled));
    const changedIDs = REMEMBERED_LAYER_IDS.filter(layerID => shown.has(layerID) !== this._shownLayerIDs.has(layerID));
    this._shownLayerIDs = shown;
    if (!changedIDs.length || !this._started || this._isApplyingUrl) return;

    const saved = this._readSavedLayers();
    for (const layerID of changedIDs) {
      if (shown.has(layerID)) {
        saved.add(layerID);
      } else {
        saved.delete(layerID);
      }
    }
    settings?.set('layers.enabled', REMEMBERED_LAYER_IDS.filter(layerID => saved.has(layerID)));

    // drop the url's layers once they no longer match (layers it names that can't be shown are ignored)
    const urlLayers = urlhash?.getParam('layers');
    if (urlLayers !== undefined) {
      const urlIDs = new Set<LayerID>(utilExtractValues(urlLayers)
        .filter(layerID => REMEMBERED_LAYER_IDS.includes(layerID) && scene.layers.get(layerID)?.supported));
      if (urlIDs.size !== shown.size || [...urlIDs].some(layerID => !shown.has(layerID))) {
        urlhash?.setParam('layers', null);
      }
    }
  }


  /**
   * Called once per tick (a `requestAnimationFrame` callback) by the SchedulerSystem's game loop.
   * A tick does the APP phase, the DRAW phase, both, an animation draw, or nothing: see "How a
   * frame is made" in `design/graphics-system.md`.
   *
   * @param deltaMS - Milliseconds elapsed since the previous tick
   */
  protected _tick(deltaMS: number): void {
    if (!this._started || this._paused) return;

    // console.log('FPS=' + (1000 / deltaMS).toFixed(1));

    if (globalThis.devicePixelRatio !== this._pixelRatio) {
      this._pixelRatioChanged();
      if (this._paused) return;   // Pixi is being replaced
    }

    // Give Pixi's own scheduler its turn (see the constructor): it's what frees the GPU
    // resources that nothing has drawn for a while, and it checks the clock itself.
    const now = window.performance.now();
    if (now - this._pixiTickTime >= PIXI_TICK_MS) {
      this._pixiTickTime = now;
      PIXI.Ticker.system.update(now);
    }

    // The tick after an animation draw says how the machine keeps up with them.
    this._animationPacer.tick(deltaMS);

    // Collect any GPU times that have arrived for earlier frames.
    if (this._glTimer) {
      for (const { tag: frame, ms } of this._glTimer.poll()) {
        if (frame.draw) frame.draw.gpuMs = ms;
      }
    }

    // A tick performs APP (Rapid prepares scene graph), or DRAW (Pixi render), or both when APP was
    // quick, as it is for a frame that only moves the view.
    // GPU work will happen in its own thread, and we don't have direct insight into its timing.
    // For reference:
    //   16.7ms = 60fps
    //   33.3ms = 30fps
    const tickStart = window.performance.now();

    // Process a pending DRAW before a pending APP.
    // This is so pending APP does not sneak in front of DRAW causing a race condition.
    if (this._drawPending) {
      this._draw();  // note that DRAW increments the frame counter
      this._measure(`draw-${this._frame - 1}`, tickStart);
      return;
    }

    // Perform any updates to the map's transform..
    const follow = this._updateTransform();

// shader experiment - always render
// this._appPending = true;

    // Do APP to prepare the next frame, if one is wanted.
    // A frame that needs a pass waits for its turn (see `FramePacer`).
    // Until then a frame can still move the view, and doesn't wait.
    if (this._appPending) {
      this._app(this._passAllowed(tickStart));

      if (this._drawPending) {   // APP made a frame
        const appEnd = window.performance.now();
        this._measure(`app-${this._frame}`, tickStart);

        // ..and DRAW it now, if this tick has the time.
        if (appEnd - tickStart < DRAW_SAME_TICK_MS) {
          this._draw();
          this._measure(`draw-${this._frame - 1}`, appEnd);
          return;
        }
      }
    }

    // Until a frame is drawn at the map's transform, a CSS transform follows it.
    if (follow) {
      this._followTransform();
    }

    // Nothing to prepare and nothing to draw, but something that's shown moves by itself: draw
    // the scene again as it is, now and then, with the clock further on. (Not while the view
    // has moved on from what's drawn: the next frame is for that.)
    if (!this._appPending && !this._isTempTransformed && this._animationPacer.isDue(tickStart) && this.scene?.animated) {
      this._drawAnimation(tickStart);
    }
  }


  /**
   * Makes an animation draw: the scene drawn again as the last frame left it, at a later
   * moment, when what moves by itself has moved (see `PixiScene.animate`). There's no APP
   * phase, no frame for the stats and no `draw` event: nothing changed that anyone has to hear
   * about. `AnimationPacer` says when:
   * no more often than the machine keeps up with, and not for long after the last change (the
   * last one before a rest draws what moves where it stays).
   * @param now - The moment (`performance.now()`)
   */
  protected _drawAnimation(now: number): void {
    if (!this.textureManager?.loaded || !this.pixi || !this.scene) return;

    const pacer = this._animationPacer;
    this.scene.animate(now, pacer.isResting(now));
    this.pixi.render();
    pacer.animated(now);
    this._animationDraws++;
  }


  /**
   * Leaves a measure for a DevTools performance recording (`app-N`, `draw-N`).
   * It's removed from the page's own performance timeline, which would otherwise grow with every frame.
   * @param name - The measure's name
   * @param start - When the measured work started (`performance.now()`)
   */
  protected _measure(name: string, start: number): void {
    const performance = window.performance;
    performance.measure(name, { start: start, end: performance.now() });
    performance.clearMeasures(name);
  }


  /**
   * Whether the frame about to be made may do a pass: consume the redraw requests, and get a new
   * cull box if the view needs one. A frame that wants no pass is always allowed. One that wants a
   * pass waits for the gap after the last pass (see `FramePacer`).
   * @param now - The current time (`performance.now()`)
   * @return `true` if the frame may do a pass
   */
  protected _passAllowed(now: number): boolean {
    const mapViewport = this.context.viewport;
    const pixiViewport = this._pixiViewport;
    const scene = this.scene;
    if (!pixiViewport || !scene) return true;

    // Does the view show something no layer has features for, or show it turned around?
    const forView = !scene.cullBoxCovers(mapViewport) || pixiViewport.transform.r !== mapViewport.transform.r;
    const wanted = forView || this._redrawRequested || this._redrawLayerIDs.size > 0;
    return !wanted || this._pacer.wait(now, forView) === 0;
  }


  /**
   * Recent frames with their stats, oldest first: what each layer cost in the APP phase, and what Pixi
   * drew in the DRAW phase. Only frames whose DRAW phase has run are included.
   * See "Frame stats" in `design/graphics-system.md`.
   * @return A copy of the list of recent frames
   */
  public get renderFrames(): RenderFrame[] {
    return this._renderFrames.slice();
  }


  /**
   * How many times the scene was drawn again only because something in it moves by itself
   * (the glow of a hover, the dashes around a selection). Those aren't in `renderFrames`.
   * @return The count since the system started
   */
  public get animationDraws(): number {
    return this._animationDraws;
  }


  /**
   * The most recent frame whose DRAW phase has run, with its stats.
   * @return The frame, or `undefined` if nothing has been drawn yet
   */
  public get lastRenderFrame(): RenderFrame | undefined {
    return this._renderFrames.at(-1);
  }


  /**
   * What decides when a frame may do a pass: after each pass, the next one waits for a gap that
   * grows with what the pass cost. See "Frame pacing" in `design/graphics-system.md`.
   * @return The frame pacer
   */
  public get pacer(): FramePacer {
    return this._pacer;
  }


  /**
   * Whether a frame is still to come: one is wanted and hasn't been made, its DRAW phase hasn't
   * run, or the last one left work for the next (features to draw again, labels to place).
   * Scripts and tests wait for this to be `false` before they look at the map.
   * @return `true` if the map isn't settled yet
   */
  public get pending(): boolean {
    return this._appPending || this._drawPending;
  }


  /**
   * Whether detailed frame stats are on (see `enableDetailedStats`).
   * @return `true` if WebGL calls are being counted
   */
  public get detailedStats(): boolean {
    return !!this._glCounter;
  }


  /**
   * Turns detailed frame stats on or off. While on, each frame's DRAW stats also count WebGL calls
   * (`draw.gl`) and measure GPU time (`draw.gpuMs`, if the browser has the timer query extension).
   * They cost a little on every WebGL call, so they're off unless someone is looking at the numbers.
   * WebGL only for now: with another renderer this does nothing.
   * @param enable - `true` to turn them on, `false` to turn them off
   */
  public enableDetailedStats(enable: boolean): void {
    if (!enable) {
      this._glCounter?.uninstall();
      this._glCounter = null;
      this._glTimer?.destroy();
      this._glTimer = null;
      return;
    }

    if (this._glCounter) return;   // on already
    const renderer = this.pixi?.renderer;
    if (renderer?.type !== PIXI.RendererType.WEBGL) return;

    const gl = (renderer as PIXI.WebGLRenderer).gl;
    this._glCounter = new GLCallCounter(gl);
    this._glCounter.install();
    this._glTimer = GLTimer.create<RenderFrame>(gl);
  }


  /**
   * Asks for a redraw, when its turn comes (see `FramePacer`).
   * This is intended for most situations where new data is streaming in, but we can
   * allow the changes to collect over several ticks before they are drawn.
   *
   * A request says that something the map draws has changed. Without a layer, that can be anything,
   * so every layer does its work for the frame. With one, the other layers may keep their features
   * as they are (see `RenderFrame.changedFor` and "The cull box" in `design/graphics-system.md`).
   * @param layerID - The one layer whose content changed, if the caller knows nothing else did
   */
  public deferredRedraw(layerID?: LayerID): void {
    this._appPending = true;
    this._requestRedraw(layerID);
  }


  /**
   * Asks for a redraw on the next available tick, without waiting for a turn.
   * This is intended for interactive situations where the user did a thing and we want
   * the map to update on the next available tick to show their change.
   * @param layerID - The one layer whose content changed, if the caller knows nothing else did
   *   (see `deferredRedraw`). Then only that layer is drawn at once: whatever else is waiting for
   *   its turn keeps waiting.
   */
  public immediateRedraw(layerID?: LayerID): void {
    // asap: for one layer, only that layer's change. Whatever else waits for a pass keeps waiting.
    if (layerID) {
      this._urgentLayerIDs.add(layerID);
    } else {
      this._pacer.hurry();
    }
    this._appPending = true;
    this._requestRedraw(layerID);
  }


  /**
   * Asks for a frame on the next tick, without saying that anything changed: no layer has to do
   * its pass for it, and it doesn't wait for a turn. A layer that keeps its features goes on with
   * the work it knows about (see `AbstractPixiLayer.continueWaiting`): what it put off, and the
   * data whose classes changed since (`PixiScene.setClass`). The other layers draw as on any frame.
   *
   * Use this after a change that the layers were told about some other way: a class was set or
   * unset (a hover), or a texture arrived (`PixiScene.texturesLoaded`). For anything else, use
   * `immediateRedraw()` or `deferredRedraw()`.
   */
  public requestFrame(): void {
    this._unfinished = true;
    this._appPending = true;
  }


  /**
   * Remembers what a redraw was requested for, for the next frame.
   * @param layerID - The one layer whose content changed, or nothing for the whole scene
   */
  protected _requestRedraw(layerID?: LayerID): void {
    if (layerID) {
      this._redrawLayerIDs.add(layerID);
    } else {
      this._redrawRequested = true;
    }
  }


  /**
   * Updates the viewport transform
   * @param   t           A Transform Object with `x, y, z, r` properties
   * @param   duration    Duration of the transition in milliseconds, defaults to 0ms (asap)
   * @return  Promise that resolves when the transform has finished changing
   */
  public setTransformAsync(t: TransformProps, duration: number = 0): Promise<TransformProps> {
    const now = window.performance.now();
    const context = this.context;
    const viewport = context.viewport;
    const tCurr = viewport.transform.props;
    let promise: Promise<TransformProps>;

    // If already easing, resolve before starting a new one
    if (this._transformEase) {
      viewport.transform = tCurr;
      this._transformEase.resolve(tCurr);
      this._transformEase = null;
    }

    if (duration > 0) {   // change later
      let _resolver!: (value: TransformProps) => void;  // store resolver function for use outside the promise
      promise = new Promise(resolve => { _resolver = resolve; });

      this._transformEase = {
        time0: now,
        time1: now + duration,
        xform0: tCurr,
        xform1: t,
        promise: promise,
        resolve: _resolver
      };

    } else {   // change immediately
      viewport.transform.props = t;
      promise = Promise.resolve(t);
    }

    this._appPending = true;
    return promise;
  }


  /**
   * On each tick, manage the map's transform
   * The few things we do here involve:
   *  - if there is a transform ease in progress, compute the eased transform
   *  - if the dimensions have changed, update the supersurface and overlay.
   * @return `false` if the dimensions just changed, and the CSS transform should be left as it is
   *   until the next frame is drawn (see `_followTransform`)
   */
  protected _updateTransform(): boolean {
    // Between APP and DRAW we dont want to change the transform at all.
    // This shouldn't happen, but we check for it just in case.
    if (this._drawPending) return false;
    if (!this._pixiViewport) return false;  // not initialized yet

    const context = this.context;
    const mapViewport = context.viewport;
    const pixiViewport = this._pixiViewport;

    // Calculate the transform easing, if any
    if (this._transformEase) {
      const now = window.performance.now();

      const { time0, time1, xform0, xform1, resolve } = this._transformEase;
      const [x0, y0, z0] = [xform0.x, xform0.y, xform0.z];
      const [x1, y1, z1] = [xform1.x, xform1.y, xform1.z];

      // `x`,`y` translation is in linear screen pixels, but `z` zoom is logarithmic
      // (the scale factor is 2^z). To keep the two consistent during the tween, we
      // interpolate the linear scale factor `k = 2^z` and derive `z` back from it.
      // Interpolating `z` directly would move the translation linearly while the scale
      // moved exponentially, drifting the focus point far off screen mid-transition.
      const k0 = Math.pow(2, z0);
      const k1 = Math.pow(2, z1);

      // For rotation, pick whichever direction is shorter
      const r0 = numWrap(xform0.r, 0, TAU);
      let r1 = numWrap(xform1.r, 0, TAU);
      if (Math.abs(r1 - r0) > Math.PI) {  // > 180°
        r1 += (r1 < r0) ? TAU : -TAU;
      }

      // Keep it simple - linear interpolate
      const tween = Math.max(0, Math.min(1, (now - time0) / (time1 - time0)));
      const xNow = x0 + ((x1 - x0) * tween);
      const yNow = y0 + ((y1 - y0) * tween);
      const kNow = k0 + ((k1 - k0) * tween);
      const zNow = Math.log2(kNow);
      const rNow = r0 + ((r1 - r0) * tween);
      const tNow = { x: xNow, y: yNow, z: zNow, r: rNow };
      mapViewport.transform = tNow;  // set

      if (tween === 1) {  // we're done
        resolve(tNow);
        this._transformEase = null;
      }
      this._appPending = true;  // needs occasional renders during/after easing
    }

    // Determine if the dimensions have changed.
    const mapDims = mapViewport.dimensions;
    const pixiDims = pixiViewport.dimensions;
    const firstTime = vecEqual(pixiDims, [0, 0]);  // haven't set dimensions yet?

    if (!vecEqual(mapDims, pixiDims)) {
      // If the user is currently resizing the map, don't try changing the dimensions just yet.
      const isResizing = context.container().classed('resizing');
      if (!isResizing) {
        // Allow the Pixi dimensions to change, but only after the user is finished resizing..
        pixiViewport.dimensions = mapDims;

        // Un-pan map to keep it centered in the same spot.
        // (x0.5 because the map grows/shrinks from the middle, so we only need to pan half this distance)
        if (!firstTime) {
          const [dw, dh] = vecScale(vecSubtract(mapDims, pixiDims), 0.5);
          const t = mapViewport.transform;
          mapViewport.transform = { x: t.x + dw, y: t.y + dh, z: t.z, r: t.r };
        }

        this._appPending = true;
        this._pacer.hurry();    // asap

        // Return here and don't touch the temp transform anymore.
        // We are about to do APP then DRAW and will throw it out.
        // (If we modify it now, will cause the map to jump until DRAW happens)
        return false;
      }
    }

    return true;
  }


  /**
   * Follows the map's transform with a CSS transform, on ticks where no frame is drawn at it.
   * If the transform has changed from the last drawn transform, apply the difference to the
   * supersurface and overlay.
   */
  protected _followTransform(): void {
    if (!this._pixiViewport) return;  // not initialized yet

    const mapViewport = this.context.viewport;

    // Here we calculate a temporary CSS transform that includes
    // whatever map movements have occurred between full redraws.
    // We apply this temporary transform to the supersurface and overlay.
    const tCurr = mapViewport.transform.props;
    const tPrev = this._prevTransform;

    const hasChanges = this._isTempTransformed || (
      tPrev.x !== tCurr.x || tPrev.y !== tCurr.y || tPrev.z !== tCurr.z || tPrev.r !== tCurr.r
    );

    if (hasChanges) {
      // Before, supersurface's transform-origin was "top left", now it is "center".
      // So we need to shift the coordinates back to top-left to make the math correct.
      const center = mapViewport.center();
      const currxy = vecSubtract([tCurr.x, tCurr.y], center);
      const prevxy = vecSubtract([tPrev.x, tPrev.y], center);

      // The scale factor is 2^z, so the relative scale between the two transforms is 2^(Δz).
      const scale = Math.pow(2, tCurr.z - tPrev.z);
      let dx = (currxy[0] / scale - prevxy[0]) * scale;
      let dy = (currxy[1] / scale - prevxy[1]) * scale;
      const dr = tCurr.r - tPrev.r;

      [dx, dy] = vecRotate([dx, dy], tCurr.r, [0, 0]);

      utilSetTransform(this.supersurface, dx, dy, scale, dr);
      utilSetTransform(this.overlay, -dx, -dy, 1, -dr);
      this._isTempTransformed = true;
      this.emit('move');
    }
  }


  /**
   * The "Rapid" part of the drawing.
   * Where we set up the scene graph and tell Pixi what needs to be drawn.
   *
   * A frame that may do a pass consumes the redraw requests, and gets a new cull box if the view
   * needs one. A frame that may not is held: it moves the view and tells the layers that nothing
   * changed, so the requests and the cull box wait for a later frame. If moving the view isn't
   * enough to draw it (the zoom or rotation changed, or the view didn't move), no frame is made.
   * @param mayPass - Whether this frame may do a pass (see `_passAllowed`)
   */
  protected _app(mayPass: boolean): void {
    // Wait for textures to be loaded before attempting rendering.
    if (!this.textureManager?.loaded) return;
    if (!this._started || this._paused) return;

    const context = this.context;

    // If the user is currently resizing, skip rendering until the size has settled
    if (context.container().classed('resizing')) return;

    const mapViewport = context.viewport;
    const pixiViewport = this._pixiViewport!;
    const scene = this.scene!;

    // At this point, the map transform is settled
    // (`_updateTransform` is called immediately before `_app`)
    const mapTransform = mapViewport.transform;
    const pixiTransform = pixiViewport.transform;

    // Determine "offset"
    // We try to avoid reprojecting the pixi geometries unless zoom has changed, or map has translated very far.
    // If the user is just panning, we can leave the geometries alone and add an offset translation to the origin.
    const pixiXY = pixiTransform.translation;
    const mapXY = mapTransform.translation;
    const dist = vecLength(pixiXY, mapXY);
    let offset;

    // A held frame needs a reason (the view moved, a layer asked to be drawn now, or the last frame
    // left work unfinished) and features that can stay as they are: the same zoom and rotation, in
    // the cull box they were made for.
    // Otherwise wait for the pass. (Meanwhile the CSS transform follows the view.)
    if (!mayPass) {
      const tPrev = this._prevTransform;
      const moved = tPrev.x !== mapTransform.x || tPrev.y !== mapTransform.y;
      const urgent = this._urgentLayerIDs.size > 0;
      const sameShape = pixiTransform.z === mapTransform.z && pixiTransform.r === mapTransform.r && dist <= 100000;
      if (!(moved || urgent || this._unfinished) || !sameShape || !scene.cullBox) return;
    }

    const frame = new RenderFrame(this._frame, mapTransform.zoom);
    frame.viewBox = mapViewport.visibleWorldExtent();

    // How long may this frame spend on work that can wait?
    // Little while the view is moving, more once it's still.
    // (Not by what the scheduler has waiting: the frames' own `draw` listeners keep its queues
    // full, and it gives its tasks a share of every tick itself.)
    const tDrawn = this._prevTransform;
    if (tDrawn.x !== mapTransform.x || tDrawn.y !== mapTransform.y || tDrawn.z !== mapTransform.z || tDrawn.r !== mapTransform.r) {
      this._viewMovedTime = frame.time;
    }
    const isStill = (frame.time - this._viewMovedTime > STILL_AFTER_MS);
    // ..and at least half of what a frame costs here anyway. (The cheaper of the last two frames:
    // one slow frame on its own, like a pass or the first DRAW of a session, doesn't count.)
    const recentMs = Math.min(this._renderFrames.at(-1)?.cpuMs ?? 0, this._renderFrames.at(-2)?.cpuMs ?? 0);
    const budget = Math.max(isStill ? STILL_BUDGET_MS : APP_BUDGET_MS, recentMs / 2);
    frame.deadline = frame.time + Math.min(MAX_APP_BUDGET_MS, budget);

// worldcoordinates
//    if (pixiTransform.k !== mapTransform.k || dist > 100000) {
    if (pixiTransform.z !== mapTransform.z || dist > 100000) {
      offset = [0,0];
      pixiViewport.transform = mapTransform;   // reset (sync pixi = map)
      scene.dirtyTransform();                  // every feature must be drawn again for the new zoom
      frame.dirtyScene = true;
    } else {
      offset = vecSubtract(pixiXY, mapXY);
    }

    if (pixiTransform.r !== mapTransform.r) {
      pixiTransform.rotation = mapTransform.r;
      scene.dirtyTransform();                 // only really needs restyle
      frame.dirtyScene = true;
    }

    // The `stage` should be positioned so that `[0,0]` is at the center of the viewport,
    // and this is the pivot point for map rotation.
    const mapCenter = pixiViewport.center();
    this.stage!.pivot.set(0, 0);
    this.stage!.position.set(mapCenter[0], mapCenter[1]);
    this.stage!.rotation = mapTransform.r;

    // The `origin` container renders its children directly in world coordinates
    // (Mercator pre-scaled to z=WORLD_ZOOM, range 0..WORLD_SIZE).
    // Match the same math used by `projWorldToScreen` in `geo/proj.ts`:
    //   screen = (worldXY - WORLD_HALF) * scale + transform.translation
    // We use the pixi viewport transform (not the map transform) here because the
    // `offset` already accounts for the pan delta between them. That way,
    // small pans don't change `origin.scale` at all — they're absorbed by `origin.position`.
    const worldScale = 2 ** (pixiTransform.z - WORLD_ZOOM);
    this.origin!.position.set(
      -offset[0] - mapCenter[0] + pixiTransform.x - WORLD_HALF * worldScale,
      -offset[1] - mapCenter[1] + pixiTransform.y - WORLD_HALF * worldScale
    );
    this.origin!.scale.set(worldScale, worldScale);

    // Keep the scene's anchor near the view: within 100,000 pixels its render groups stay exact
    // to a hundredth of a pixel (see `PixiScene.worldContainer`).
    const centerWorld = mapViewport.screenToWorld(mapViewport.center());
    if (frame.dirtyScene || vecLength(centerWorld, scene.anchor) * worldScale > 100000) {
      scene.setAnchor(centerWorld);
    }

    if (mayPass) {
      // Tell the layers whether something changed, or only the view moved.
      // (Cleared before they render, so a request made while rendering counts for the next frame.)
      frame.contentChanged = this._redrawRequested || frame.dirtyScene;
      frame.requested = this._redrawRequested;
      frame.changedLayerIDs = this._redrawLayerIDs;
      this._redrawRequested = false;
      this._redrawLayerIDs = new Set<LayerID>();
      this._urgentLayerIDs = new Set<LayerID>();

      // ..and which part of the world to have features ready for: the view and some padding. It stays
      // the same while the view moves around inside it (see "The cull box" in `design/graphics-system.md`).
      const prevCullBox = scene.cullBox;
      frame.cullBox = scene.updateCullBox(mapViewport);

      // Was there anything for a layer to do, or did only the view move?
      this._appWasPass = frame.contentChanged || frame.changedLayerIDs.size > 0 || frame.cullBox !== prevCullBox;

      // Did the user ask for this frame? Then what they changed is drawn in it, whatever the time.
      frame.urgent = this._pacer.hurried;
      this._pacer.begin();

    } else {
      // No pass: the redraw requests and the view's new cull box wait for a frame that may do one.
      // Only the layers that asked to be drawn now are told that something changed.
      frame.contentChanged = false;
      frame.requested = false;
      frame.changedLayerIDs = this._urgentLayerIDs;
      for (const layerID of this._urgentLayerIDs) {
        this._redrawLayerIDs.delete(layerID);
      }
      this._urgentLayerIDs = new Set<LayerID>();
      frame.cullBox = scene.cullBox!;
      frame.held = this._redrawRequested || this._redrawLayerIDs.size > 0 || !scene.cullBoxCovers(mapViewport);
      this._appWasPass = false;
    }

    // Let's go!
    scene.render(frame, pixiViewport);
    // this._renderDebug();

    frame.appMs = performance.now() - frame.time;
    this._appFrame = frame;
    this._appTransform = mapTransform.props;

    // Another frame follows if a held frame still has its pass to come,
    // or if a layer put work off (features to draw again, labels to place).
    this._unfinished = frame.unfinished;
    this._appPending = frame.held || frame.unfinished;
    this._drawPending = true;
  }


  /**
   * The "Pixi" part of the drawing.
   * Where it converts Pixi geometries into WebGL instructions.
   */
  protected _draw(): void {
    // Resize Pixi canvas if needed..
    // It will clear the canvas, so do this immediately before we render.
    const pixiDims = this._pixiViewport!.dimensions;
    const canvasDims: Vec2 = [this.pixi!.screen.width, this.pixi!.screen.height];

    if (!vecEqual(pixiDims, canvasDims)) {
      const [w, h] = pixiDims;
      // Resize supersurface and overlay to cover the screen dimensions.
      const ssnode = this.supersurface;
      ssnode.style.width = `${w}px`;
      ssnode.style.height = `${h}px`;
      const onode = this.overlay;
      onode.style.width = `${w}px`;
      onode.style.height = `${h}px`;

      // Resize pixi canvas
      const renderer = this.pixi!.renderer;
      renderer.resize(w, h);
    }

    // Let's go!
    // (Only this render is measured: the minimap and label textures render separately.)
    const frame = this._appFrame;
    const glCounter = this._glCounter;
    const glTimer = this._glTimer;
    const glBefore = glCounter?.snapshot();
    const rebuilt = findChangedRenderGroups(this.stage!);
    if (frame) glTimer?.begin(frame);
    const t0 = performance.now();

    this.scene?.animate(t0);    // what moves by itself is where it is at this moment
    this._animationPacer.changed(t0);
    this.pixi!.render();

    const drawMs = performance.now() - t0;
    glTimer?.end();
    if (frame) {
      frame.draw = { ms: drawMs, ...readInstructionStats(this.pixi!.renderer, this.stage!, rebuilt) };
      if (glCounter && glBefore) {
        frame.draw.gl = GLCallCounter.diff(glBefore, glCounter.snapshot());
      }
      this._renderFrames.push(frame);
      if (this._renderFrames.length > RENDER_FRAME_HISTORY) {
        this._renderFrames.shift();
      }
      this._appFrame = null;
    }

// multiview?  it renders but is not interactive
//    this.pixi.renderer.render({
//      container: this.stage,
//      target: this.surface
//    });

    // Remove any temporary parent transform..
    const wasTempTransformed = this._isTempTransformed;
    if (wasTempTransformed) {
      utilSetTransform(this.supersurface, 0, 0, 1, 0);
      utilSetTransform(this.overlay, 0, 0, 1, 0);
      this._isTempTransformed = false;
    }

    // The frame was drawn at the transform its APP phase saw. If the map has moved since
    // (APP and DRAW in different ticks), the CSS transform takes up the difference.
    const tPrev = this._prevTransform;
    const tDrawn = this._appTransform ?? this.context.viewport.transform.props;
    const moved = tPrev.x !== tDrawn.x || tPrev.y !== tDrawn.y || tPrev.z !== tDrawn.z || tPrev.r !== tDrawn.r;
    this._prevTransform = tDrawn;
    this._appTransform = null;

    // The map is somewhere else on screen than before this frame: the CSS transform went away,
    // or the frame was drawn at a new transform without one (as on every tick of a pan).
    if (wasTempTransformed || moved) {
      this.emit('move');
    }

    // After a pass, the next one waits its turn.
    if (this._appWasPass) {
      this._pacer.passed(window.performance.now(), (frame?.appMs ?? 0) + drawMs);
      this._appWasPass = false;
    }

    this._drawPending = false;
    this.emit('draw');
    this._frame++;
  }


  /**
   * Render some debug shapes (usually commented out)
   */
  protected _renderDebug(): void {
//      const context = this.context;
//      const mapViewport = context.viewport;
//      const origin = this.origin;
      const stage = this.stage!;

//    let debug1 = origin.getChildByLabel('center_stage');   // center stage
//    if (!debug1) {
//      debug1 = new PIXI.Graphics()
//        .circle(0, 0, 20)
//        .fill({ color: 0xffffff, alpha: 1 });
//      debug1.label = 'center_stage';
//      debug1.eventMode = 'none';
//      debug1.sortableChildren = false;
//      debug1.zIndex = 101;
//      origin.addChild(debug1);
//    }
//    debug1.position.set(stage.position.x, stage.position.y);
//
//    let debug2 = origin.getChildByLabel('center_screen');  // projected center of viewport
//    if (!debug2) {
//      debug2 = new PIXI.Graphics()
//        .circle(0, 0, 15)
//        .fill({ color: 0xff6666, alpha: 1 });
//      debug2.label = 'center_screen';
//      debug2.eventMode = 'none';
//      debug2.sortableChildren = false;
//      debug2.zIndex = 102;
//      origin.addChild(debug2);
//    }
//    const centerLoc = this._pixiViewport.project(mapViewport.centerLoc());
//    debug2.position.set(centerLoc[0], centerLoc[1]);

    // debugging the contents of the texture atlas
    let screen = stage.getChildByLabel('screen');
    if (!screen) {
      screen = new PIXI.Graphics()
        .rect(-5, -5, 522, 522)
        .fill({ color: 0x000000, alpha: 1 });
      screen.label = 'screen';
      screen.eventMode = 'none';
      screen.sortableChildren = false;
      screen.zIndex = 100;
      stage.addChild(screen);
    }

    let debug = stage.getChildByLabel('debug') as PIXI.Sprite | undefined;
    if (!debug) {
      debug = new PIXI.Sprite();
      debug.label = 'debug';
      debug.eventMode = 'none';
      debug.sortableChildren = false;
      debug.zIndex = 101;
      debug.height = 512;
      debug.width = 512;
      stage.addChild(debug);
    }

    // replace the texture each frame
    if (debug.texture) {
      debug.texture.destroy();
    }
    debug.texture = this.textureManager!.getDebugTexture('symbol')!;
    debug.position.set(50, -200);
    screen.position.set(50, -200);
  }


  /**
   * The resolution and antialiasing to make Pixi's renderer with, for the screen's pixel ratio now.
   * Antialiasing is off where there are 2 or more pixels to a CSS pixel: the steps it smooths are
   * too small to see there, and on an Intel HD 515 it was half of what the GPU spent on a frame
   * (Surface Pro 4, Nov 2026, `design/graphics-system-log.md`).
   * @return The renderer's `resolution` and `antialias`
   */
  protected _quality(): { resolution: number, antialias: boolean } {
    const pixelRatio = globalThis.devicePixelRatio ?? 1;
    return {
      resolution: this.highQuality ? pixelRatio : 1,
      antialias: this.highQuality && pixelRatio < 2
    };
  }


  /**
   * Called when the screen's pixel ratio isn't the one Pixi was made for: the window moved to a
   * display with another density, or the browser zoomed. Replaces Pixi if its renderer should have
   * another resolution or antialiasing now. (Antialiasing is chosen when the WebGL context is made.)
   * `_tick()` compares the ratios. (A `matchMedia()` listener would do it without looking on every
   * tick, but Chromium didn't send it its change in a headless test.)
   */
  protected _pixelRatioChanged(): void {
    this._pixelRatio = globalThis.devicePixelRatio ?? 1;   // not again for this ratio
    if (!this.pixi || this._isContextLost || this._isReplacing) return;

    const quality = this._quality();
    if (quality.resolution === this.pixi.renderer.resolution && quality.antialias === this._antialias) return;

    this._replacePixiAsync({ keepClasses: true })
      .then(drawing => { if (drawing) this.emit('statuschange', 'replaced'); });
  }


  /**
   * Says whether Pixi should draw into other canvases too: the minimap's, while it's shown.
   * Pixi's `multiView` makes that possible by drawing every frame into a hidden canvas and copying it
   * onto the map's. On a Surface Pro 4 that copy was what most long ticks of a glide waited for
   * (Seattle 21 of 240 with it, 6 without), so it's on only while something needs it. Changing it
   * makes Pixi again (`_replacePixiAsync()`), and emits `statuschange` with 'replaced'.
   * @param multiView - `true` while something draws into a canvas of its own with this renderer
   * @return Promise settled when Pixi draws with it
   */
  public setMultiView(multiView: boolean): Promise<void> {
    this._multiView = multiView;

    return (this._replacePromise ?? Promise.resolve())   // after a replacement that's under way
      .then(() => {
        if (!this.pixi || this._isContextLost || this._pixiMultiView === this._multiView) return;
        return this._replacePixiAsync({ keepClasses: true })
          .then(drawing => { if (drawing) this.emit('statuschange', 'replaced'); });
      });
  }


  /**
   * Initializes the Pixi Application
   * @return  Promise resolved when this Pixi has completed initialization
   */
  protected _initPixiAsync(): Promise<void> {
    if (this.pixi) return Promise.resolve();   // was done already?

    const context = this.context;
    const urlhash = context.systems.urlhash;

    // For testing, allow user to override the renderer preference:
    // `renderer=val` should be one of: 'canvas', 'webgpu', 'webgl1', 'webgl2', 'webgl'
    // (With 'canvas', nothing is drawn: lines and the outlines of areas are meshes (`LineMesh`),
    // Pixi's canvas renderer has no mesh pipe, and it throws on the first frame that updates one.)
    const renderParam = urlhash?.initialHashParams.get('renderer') ?? '';
    let renderPreference: 'canvas' | 'webgl' | 'webgpu';
    let renderGLVersion: 1 | 2 = 2;
    switch (renderParam) {
      case 'canvas':
        renderPreference = 'canvas';
        break;
      case 'webgpu':
        renderPreference = 'webgpu';
        break;
      case 'webgl1':
        renderPreference = 'webgl';
        renderGLVersion = 1;
        break;
      default:
        renderPreference = 'webgl';
        renderGLVersion = 2;
        break;
    }

    // For testing on weak hardware, `quality=low` starts at the quality Rapid falls back to after
    // losing its WebGL context: no antialiasing, and one canvas pixel per CSS pixel.
    if (urlhash?.initialHashParams.get('quality') === 'low') {
      this.highQuality = false;
    }

    const quality = this._quality();
    this._antialias = quality.antialias;
    this._pixelRatio = globalThis.devicePixelRatio ?? 1;
    this._pixiMultiView = this._multiView;

    const options = {
      // Pixi 8.22+ turns on its accessibility layer when Tab is pressed, and then walks the scene every
      // tick. Rapid's scene has no accessible objects, and Tab is for moving between the UI's fields.
      accessibilityOptions: { activateOnTab: false },
      antialias: quality.antialias,
      autoDensity: this.highQuality,
      autoStart: false,     // Avoid the ticker
      canvas: this.surface,
      // Which pointer events Pixi handles (`PixiEvents` listens to the stage's `pointermove`,
      // `pointerdown`, `pointerup` and `click`, and takes the wheel from the DOM).
      // `globalMove` must stay off: with it, every pointer move walks every interactive object in
      // the scene to tell each one that the pointer moved somewhere (50 ms a move in Užice).
      // (Until Nov 2026 these were passed as `events`, which Pixi 8 ignores, so all four were on.)
      eventFeatures: {
        move: true,
        globalMove: false,
        click: true,
        wheel: false
      },
      gcActive: true,
      multiView: this._multiView,   // only while the minimap is shown, see `setMultiView()`
      powerPreference: 'high-performance' as const,
      preference: renderPreference,
      preferWebGLVersion: renderGLVersion,
      preserveDrawingBuffer: true,
      resolution: quality.resolution,
      sharedLoader: true,
      sharedTicker: false,  // Avoid the ticker
      useBackBuffer: false
    };

    this.pixi = new PIXI.Application();
    return this.pixi.init(options);  // return Pixi's init Promise
  }


  /**
   * Steps to run after Pixi has completed initialization.
   * Set up scene, events, textures, stage, etc.
   * @param keepClasses - When replacing Pixi, keep the scene's classes (what's selected, hovered…)
   */
  protected _afterPixiInit(keepClasses = false): void {
    if (this.stage) return;   // done already?

    // Watch for WebGL context loss on context canvas - Rapid#1658
    const renderer = this.pixi!.renderer as PIXI.WebGLRenderer;
    if (renderer.type === PIXI.RendererType.WEBGL) {
      // Note that with multiview rendering the context canvas is not the view canvas (aka surface)
      const canvas = renderer.context.canvas as HTMLCanvasElement;
      canvas.addEventListener('webglcontextlost', this._handleGLContextLost);
      canvas.addEventListener('webglcontextrestored', this._handleGLContextRestored);
    }

    // Enable debugging tools
    if ((globalThis as any).Rapid?.isDebug) {
      // Register Pixi with the pixi-inspector extension if it is installed
      // https://github.com/bfanger/pixi-inspector
      (globalThis as any).__PIXI_APP__ = this.pixi;

      (globalThis as any).__PIXI_DEVTOOLS__ = {
        pixi: PIXI,
        app: this.pixi
      };
    }

    // Create or replace the Pixi viewport
    // This viewport will closely follow the map viewport but can be offset from it.
    this._pixiViewport = new Viewport();

    // Setup the stage
    // The `stage` should be positioned so that `[0,0]` is at the center of the viewport,
    // and this is the pivot point for map rotation.
    const stage = this.pixi!.stage;
    stage.label = 'stage';
    stage.sortableChildren = true;
    stage.eventMode = 'static';
    // Add a big hit area to `stage` so that clicks on nothing will generate events
    stage.hitArea = new PIXI.Rectangle(-10000000, -10000000, 20000000, 20000000);
    this.stage = stage;

    // The `origin` container renders its children directly in world coordinates
    // (Mercator pre-scaled to z=WORLD_ZOOM, range 0..WORLD_SIZE).
    // Its position and scale are set each frame in `_app()` to map world coords → screen coords.
    // (It can't be a render group itself: world coordinates are too big for the 32-bit floats a render
    // group keeps its vertices in. The scene's world containers are, see `PixiScene.worldContainer`.)
    const origin = new PIXI.Container();
    origin.label = 'origin';
    origin.sortableChildren = true;
    origin.eventMode = 'passive';
    stage.addChild(origin);
    this.origin = origin;


    // Pixi's events ticker sends a pointer move again, a few times a second, for objects that
    // move under a pointer that's still. Only `eventMode: 'dynamic'` asks for that, and nothing
    // of ours has it, so it was a call on every tick that did nothing.
    // (Whatever is under the pointer is found on each pointer event: `PixiScene.hitTest()`.)
    PIXI.EventsTicker.removeTickerListener();

    // The Pixi Application comes with its own ticker that just calls `render()`,
    // and we don't want to ever use it.  Disable it.
    const appTicker = this.pixi!.ticker;
    let next = (appTicker as any)._head.next;
    while (next) {
      next = next.destroy(true);  // remove any listeners
    }
    this.pixi!.start = () => {};
    this.pixi!.stop = () => {};

    // Create these classes if we haven't already
    if (!this.scene) {
      this.scene = new PixiScene(this);
    } else {
      this.scene.reset(keepClasses);
    }

    if (!this.textureManager) {
      this.textureManager = new PixiTextures(this);
    } else {
      this.textureManager.reset();
    }

    if (!this.eventManager) {
      this.eventManager = new PixiEvents(this);
    }
  }


  /**
   * Returns `true` if the WebGLContext is currently lost.
   * @return `true` if the WebGLContext is current lost
   */
  public isContextLost(): boolean {
    return this._isContextLost;
  }

  /**
   * Handler for webglcontextlost events on the canvas.
   * @param  e  - The WebGLContextEvent
   */
  protected _handleGLContextLost(e: Event): void {
    e.preventDefault();

    const context = this.context;
    const scheduler = context.systems.scheduler!;

    this._isContextLost = true;
    this._drawPending = false;

    this._unpauseFn = this.pause();   // stop rendering — _tick will return early while paused
    this.eventManager?.disable();     // stop listening for events
    this.highQuality = false;         // back off when we get the context restored..

    // We'll try to keep the Pixi environment around, so that code elsewhere
    // that references things like `scene`, `events`, etc has a chance of working.

    // Nothing will be rendered anyway, but at least browse mode doesn't
    // need Pixi for anything like the drawing/editing modes do.
    // If the user happened to be editing something when the context was lost, that's too bad.
    // We may be able to handle this better eventually, but for now we will just
    // assume the whole graphics system is getting thrown out.
    context.enter('browse');
    this.emit('statuschange', 'contextlost');

    // Normally Pixi's `GLContextSystem` would try to restore context if we call `render()`
    //  see https://pixijs.download/release/docs/rendering.GlContextSystem.html
    // But this process is buggy (see Pixi#10403) and we're paused and not calling render.
    // So instead, we'll try to restore the context ourselves here and replace Pixi completely.
    const renderer = this.pixi!.renderer as PIXI.WebGLRenderer;
    const ext = renderer.context.extensions.loseContext; // WEBGL_lose_context extension
    if (!ext) return;  // I think all browsers we target should have this

    // Attempt to restore context after a brief delay..
    scheduler.setTimeout('gfx-restore-context', () => ext.restoreContext(), { ms: 10 });
  }


  /**
   * Handler for webglcontextrestored events on the canvas.
   * @param  e  - The WebGLContextEvent (unused)
   */
  protected _handleGLContextRestored(e: Event): void {
    const context = this.context;
    const scheduler = context.systems.scheduler!;

    scheduler.cancel('gfx-restore-context');  // cancel any pending timeout

    this._replacePixiAsync({ keepClasses: false })
      .then(drawing => { if (drawing) this.emit('statuschange', 'contextrestored'); });
  }


  /**
   * Replaces the Pixi Application and everything made with it: after a lost WebGL context, or for
   * a new pixel ratio. The scene, the layers and the texture manager stay; their Pixi objects are
   * made again. Rendering and events are paused meanwhile. One that's asked for while another is
   * under way waits for it, and then makes Pixi again.
   * @param options - `keepClasses`: keep what's selected, hovered and so on (a lost context entered
   *   browse mode, so nothing is)
   * @return Promise resolved with `true` when the new Pixi is drawing, or `false` if making it failed
   *   (then rendering stays paused: there's nothing to draw with)
   */
  protected _replacePixiAsync(options: { keepClasses: boolean }): Promise<boolean> {
    const context = this.context;
    const before = this._replacePromise ?? Promise.resolve(true);

    this._isReplacing = true;
    this._unpauseFn ??= this.pause();   // stop rendering — _tick will return early while paused
    this.eventManager?.disable();       // stop listening for events

    const promise: Promise<boolean> = before
      .then(() => this._destroyPixi())
      .then(() => this._replaceSurface())
      .then(() => this._initPixiAsync())
      .then(() => this._afterPixiInit(options.keepClasses))
      .then(() => {
        // We just replaced the texture manager, so we have to tell it about the available SVG icons.
        const $container: D3Selection = context.container();
        $container.selectAll('#rapid-defs symbol')
          .each((_d, i, nodes) => {
            const symbol = nodes[i] as SVGSymbolElement;
            const iconID = symbol.getAttribute('id');
            if (iconID) {
              this.textureManager!.registerSvgIcon(iconID, symbol);
            }
          });

        this._isContextLost = false;
        return true;
      })
      .catch((err: Error) => {
        console.error(err);  // eslint-disable-line no-console
        return false;
      })
      .then(drawing => {
        if (this._replacePromise !== promise) return drawing;   // another replacement follows this one
        this._isReplacing = false;
        this._replacePromise = null;
        if (drawing) {
          this.eventManager?.enable();   // resume listening
          this._unpauseFn?.();           // resume rendering — _tick will run again on the next tick
          this._unpauseFn = null;
        }
        return drawing;
      });

    return this._replacePromise = promise;
  }


  /**
   * Puts a new `<canvas>` where the map's is, for a new Pixi to draw into. A canvas keeps the kind of
   * context it was first asked for: with `multiView` Pixi draws in a hidden WebGL canvas and copies
   * onto the map's with a 2D context, without it the map's canvas is the WebGL one.
   * (The event manager is disabled meanwhile, and adds its listeners to the new one.)
   */
  protected _replaceSurface(): void {
    const prev = this.surface;
    const surface = document.createElement('canvas');
    for (const attr of prev.attributes) {
      surface.setAttribute(attr.name, attr.value);   // class, style, tabindex
    }
    prev.replaceWith(surface);
    this.surface = surface;
  }


  /**
   * After a WebGL context loss, replace the parts of Pixi that need replacing.
   * Basically we need to destroy the `PIXI.Application`
   *  then force`_initPixiAsync` and `_afterPixiInit` to run again.
   *
   * Note: It might be possible avoid some of this, but I did hit this issue in testing:
   *  https://github.com/pixijs/pixijs/issues/10403
   * So for now, we will just replace the whole thing.
   *
   * To test, try:  `rapidContext.systems.gfx.testContextLoss()`
   *  and see whether Pixi can deal with it.
   */
  protected _destroyPixi(): void {
    if (!this.pixi) return;   // already destroyed

    this.enableDetailedStats(false);   // they hold the old WebGL context
    this._appFrame = null;

    const renderer = this.pixi!.renderer as PIXI.WebGLRenderer;
    if (renderer.type === PIXI.RendererType.WEBGL) {
      // note that with multiview rendering the context canvas is not the view canvas (aka surface)
      const canvas = renderer.context.canvas as HTMLCanvasElement;
      canvas.removeEventListener('webglcontextlost', this._handleGLContextLost);
      canvas.removeEventListener('webglcontextrestored', this._handleGLContextRestored);
    }

    const rendererDestroyOptions = {
      removeView: false   // leave the surface attached to the DOM
    };
    const applicationDestroyOptions = {
      children: true,
      texture: true,
      textureSource: true,
      context: true
    };

    this.pixi.destroy(rendererDestroyOptions, applicationDestroyOptions);
    this.pixi = null;

    this.origin = null;
    this.stage = null;
  }


  /**
   * For testing, attempt to lose the WebGL context and get it back.
   */
  public testContextLoss(): void {
    if (!this.pixi) return;

    const renderer = this.pixi!.renderer as PIXI.WebGLRenderer;
    if (renderer.type !== PIXI.RendererType.WEBGL) return;

    const ext = renderer.context.extensions.loseContext; // WEBGL_lose_context extension
    if (!ext) return;  // I think all browsers we target should have this
    ext.loseContext();
    // We'll end up in `_handleGLContextLost()` listener above
  }

}
