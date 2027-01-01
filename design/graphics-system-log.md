# GraphicsSystem: the log

How the renderer got to where it is, from Nov 18, 2026: what was measured, what was tried, what
was built in which order, and why. How it works now is in
[`graphics-system.md`](graphics-system.md), with the words used here ("Words used here").

This file is a record, and isn't kept up to date. What it says about the code was true on the
date it gives, and a lot has changed since: classes were renamed, steps were done another way,
and "today" means the day it was written. Numbers are from an M4 Mac in Chrome, at a device
pixel ratio of 2, unless they say otherwise. Section numbers are the ones this had when it was
the design doc, so "section N" here means a section of this file.

**Add to it** when you measure or try something: a dated section at the end, with what you did,
the numbers, and what they say. Then change `graphics-system.md` to say what's true now.

| Section | What it is |
|---|---|
| 1 | How a frame was made (Nov 19) |
| 2 | The first measurements, and the difficult places (Nov 18) |
| 3 | Frame stats: the design, and the decisions about it (Nov 18 and 19) |
| 4, 5 | Partial fills without a stencil mask, and dashed lines: the reasoning before section 15 built them |
| 6 | Where the GPU time goes (Nov 18) |
| 7 | The first plan, steps 1 to 7 |
| 8 | The cull box (Nov 19) |
| 9 | Frame pacing (Nov 19) |
| 10 | A deadline on the frame, and what a frame costs when little is done in it (Nov 19) |
| 11 | Against `main`, Rapid 2.5 and iD (Nov 19 and 20) |
| 12 | The pass, and the work done without one (Nov 19 and 20) |
| 13 | Garbage collection (Nov 19) |
| 14 | Label placement (Nov 20) |
| 15 | Where this could go: what other map renderers do, two tiers, and the line builder, steps 1 to 10 (Nov 22 to 24) |
| 16 | The other layers in batches (Nov 24) |
| 17 | The other layers keep their features (Nov 24) |
| 18 | The other layers follow the cull box, and cull later (Nov 24) |
| 19 | Data that arrives, from `SpatialSystem` (Nov 24) |
| 20 | What culling leaves for the collector (Nov 24) |
| 21 | The minimap draws again (Nov 24) |
| 22 | A weak machine: a Surface Pro 4 (Nov 27 and 28) |
| 23 | All the places on both machines, with Pixi 8.24 and Clipper 3 (Jan 1) |
| 24 | Labels along a line, only where the cull box is (Jan 1) |
| 25 | Markers and dashes far along a line (Jan 1) |

## 1. How a frame is made

`SchedulerSystem` owns the `requestAnimationFrame` loop and calls `GraphicsSystem._tick(deltaMS)` once
per tick. A tick does this:

1. **DRAW**, if an APP phase from the tick before is waiting for it, and nothing else.
2. Otherwise `_updateTransform()` moves an eased transform along and takes up a change of the map's
   size.
3. **APP**, if a frame is wanted: the view moved, or a redraw was requested. `_passAllowed()` asks the
   `FramePacer` whether this frame may do a pass (section 9).
   - If it may: when the zoom changed, or the map moved more than 100,000 px, every feature is
     marked to be drawn again (`scene.dirtyTransform()`); otherwise only the `origin` container
     moves. The frame takes the redraw requests made since the last one, and its cull box
     (section 8).
   - If it may not, the frame is **held**: it only moves the view. The redraw requests stay where
     they are and the cull box stays the same. If moving the view isn't enough (the zoom or the
     rotation changed, or the view didn't move), no frame is made on this tick.

   Then `scene.render(frame, viewport)`. The frame has a deadline: work that can wait is put off
   once it has passed, and if any was, another frame follows on the next tick (section 10).
4. **DRAW in the same tick**, if the tick has used less than 8 ms so far (`DRAW_SAME_TICK_MS`), as
   it has after a frame that only moved the view. Otherwise DRAW waits for the next tick. DRAW
   resizes the renderer if needed, calls `pixi.render()`, drops the CSS transform, emits `move` if
   the map is somewhere new on screen (the edit menu follows it) and `draw`, and counts the frame.
5. On a tick that drew nothing, `_followTransform()` follows the map's transform with a CSS
   transform on the `supersurface`, so a zoom still looks smooth while its pass waits.
6. **An animation draw**, on a tick with no frame to make or draw, when something shown moves by
   itself and `AnimationPacer` says one is due (section 15, step 10).

Both phases leave performance measures (`app-N`, `draw-N`) in a DevTools recording. The minimap renders
the same stage a second time into its own canvas (`UiMinimap`), which is why the renderer has
`multiView` on.

Until Nov 19 a tick did one phase or the other, and an APP phase waited 250 ms after the last DRAW
(`THROTTLE`) unless `immediateRedraw()` asked for one now, with the CSS transform carrying the view in
between. The measurements in sections 2 to 8 were taken that way, except where they say otherwise.

**What makes Rapid unlike a game:** we don't know what we're drawing until the APP phase has run. The
user can put the map anywhere in the world, at any zoom, with any layers on. A street grid in Seattle,
a parking lot with 5,000 individually mapped stalls, a wetland traced with thousands of nodes, and an
undersea cable crossing an ocean are all normal OpenStreetMap. So:

- Costs have to be **measured per frame**, as the frame is made, not designed per level ahead of time.
- An approach that works well in one place can fall over in another. A rendering change needs to be
  judged on a set of difficult places (section 7, step 2), not one.

## 2. What we know (Nov 18 measurements)

Downtown Seattle at `map=17.50/47.61040/-122.33450`: 2,921 OSM features, 814 of them two-value
dashed lines (footways and other paths). M4 Mac, Chrome, WebGL 2, high quality (MSAA, device pixel
ratio 2). Draw calls are counted by wrapping the GL context's draw functions, GPU time comes from
`EXT_disjoint_timer_query_webgl2`, and the instruction breakdown comes from Pixi's instruction list.

| | Draw calls | DRAW CPU | GPU |
|---|---|---|---|
| As drawn today | 771 | 0.8 ms | 9.2 ms |
| Dashed paths swapped to Pixi's `DashLineShader` | 2,368 | 3.0 ms | 9.1 ms |
| Partial-fill masks removed (experiment only) | 64 | | 8.3 ms |

Restyling everything (as after a zoom change) took 85 ms of APP and 15.6 ms of DRAW.

What that says:

- **The partial-fill masks cause most of the draw calls.** Each partially filled area is masked by a
  stencil: 177 masked fills became 708 `stencilMask` instructions and 707 of the 771 draw calls. Each
  mask breaks the batch around it, and needs its own calls to write and clear the stencil.
- **`DashLineShader` is the wrong tool for styled dashes.** A `Graphics` with a custom shader is never
  batched, it works only with `SmoothGraphics`, it supports one dash and one gap (our boundaries and
  barriers use four values), and it advises against round caps. It looked identical at this zoom.
- **Draw calls aren't where the GPU time goes.** It was about 9 ms in all three cases. See section 6.
- **36 `Graphics` were drawn on their own** (the `graphics` pipe), all casings and strokes of long ways.
  Pixi batches a `Graphics` only when its geometry has fewer than 400 floats, i.e. 200 vertices
  (`AbstractGraphicsContextSystem`), and a custom shader or `context.batchMode` overrides that. A `Mesh`
  batches with up to 100 vertices (`Mesh.mjs`).
- The instruction list in that view: 687 `batch`, 708 `stencilMask`, 46 `mesh`, 36 `graphics`, 2 `filter`
  (the hover glow).
- **Round caps and joins are probably far more detailed than they need to be when zoomed out.** Most
  line styles use round caps and joins (the style defaults do). Pixi's `buildLine` divides a round cap
  or join into `15 × angle × √radius / π + 1` slices, with the radius in the `Graphics`' own units. Rapid
  draws in z16 world units, so a line that stays 5 px wide on screen has a radius of 2.5 at z16, 10 at
  z14 and 40 at z12: a cap gets about 25, 48 and 95 slices, where a handful would look the same on
  screen. (Zoomed in, the radius drops below 1 and a cap gets a few slices, which is about right.) Not
  measured yet; frame stats should count vertices per layer to confirm it.

### Across the difficult places (Nov 18)

`bun run measure --fresh` (`scripts/measure.ts`, plan step 2) on the same M4 and Chrome, window
1593×1067 at ratio 2, with the points, indoor, landuse and boundaries features hidden (the debug
profile's settings). Medians of 9 frames, in ms. This run is from after the imagery filter fix
(section 6), which took 1 to 2 ms off the GPU times. Three kinds of frame:

- **Redraw:** nothing changed, the scene is drawn again.
- **Pan:** the view moved 100 px since the last frame, over an area it has shown before. So it
  measures moving the view, not making new features or loading data.
- **Restyle:** every feature is restyled, as after a zoom change.

Draws are WebGL draw calls, masks are `stencilMask` instructions, unbatched are `Graphics` drawn on
their own (all three from the redraw frames).

| Place | Visible | APP | DRAW | GPU | Pan APP | Pan DRAW | Restyle APP | Restyle DRAW | Draws | Masks | Unbatched |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Seattle | 3,014 | 11.0 | 0.8 | 6.0 | 9.0 | 6.8 | 79 | 16.5 | 768 | 708 | 36 |
| Nuevo León | 1,076 | 6.3 | 0.6 | 3.7 | 5.7 | 3.9 | 30 | 8.4 | 113 | 8 | 68 |
| Miami-Dade | 2,596 | 8.0 | 0.5 | 3.6 | 6.7 | 4.2 | 51 | 8.4 | 77 | 12 | 43 |
| Užice | 61,124 | 194 | 3.0 | 18.0 | 218 | 109 | 1,538 | 197 | 2,059 | 168 | 1,213 |
| Bochum | 2,505 | 9.2 | 0.6 | 4.9 | 8.4 | 5.4 | 74 | 15.8 | 318 | 292 | 21 |
| Smith Point | 784 | 2.9 | 0.5 | 3.3 | 3.7 | 2.3 | 394 | 9.0 | 132 | 20 | 74 |
| DeKalb | 3,785 | 9.8 | 0.3 | 3.1 | 10.6 | 5.7 | 66 | 6.9 | 127 | 80 | 31 |
| Staten Island | 15,983 | 49.1 | 0.9 | 5.0 | 43.5 | 22.8 | 275 | 32.9 | 516 | 88 | 277 |
| Grant Park | 1,334 | 6.2 | 0.6 | 4.1 | 6.6 | 3.6 | 40 | 11.2 | 234 | 116 | 83 |
| Golmud | 10,304 | 37.1 | 0.3 | 5.6 | 35.5 | 27.8 | 343 | 57.9 | 40 | 4 | 27 |
| Jiangsu | 550 | 4.1 | 0.4 | 3.1 | 3.4 | 1.6 | 14 | 3.5 | 169 | 52 | 67 |
| Heybridge | 951 | 5.0 | 0.2 | 2.8 | 3.8 | 2.3 | 22 | 4.6 | 24 | 4 | 12 |

Numbers move 10–30% from run to run (Seattle's restyle APP was 79 to 123 ms in five runs), so compare
medians from the same session, and look for large differences.

What that says:

- **A frame where nothing changed still costs about 3 µs per visible feature**, almost all of it in
  the OSM layer's `render()`: 11 ms in Seattle, 49 ms at Staten Island, 194 ms in Užice.
  A CPU profile at Staten Island (59 ms in `render()`) puts 33 ms in
  `FilterSystem.filterScene()`, which checks every entity in view against the hidden features on every
  frame. Each entity's matches are cached, but `isHidden()` still runs per entity (copying the matches
  into an array), and each vertex asks all of its parent ways. It runs only when some feature is hidden,
  as in this profile. (Both fixed on Nov 19: section 8, "What the steps cost".) The rest is
  `renderPolygons()`, `renderVertices()` and `entitiesInBox()`. See
  "Renderer: classify a node only when it's dirty" in `backlog/rendering.md`.
- **Moving the view makes Pixi rebuild everything it knows about the scene.** A pan frame's APP phase
  costs about what a redraw's does, but its DRAW phase goes from under 1 ms to about 2 µs per visible
  feature: 7 ms in Seattle, 23 at Staten Island, 28 at Golmud, 109 in Užice (where a pan frame takes
  a third of a second in all). A CPU profile in Seattle puts it in Pixi's `_updateRenderGroups()`:
  about 7 ms collecting every renderable into a new instruction list (`_buildInstructions()`), and
  about 4 ms updating every object's transform. The whole scene is one render group, so a feature
  that scrolls into view (culling changes its `visible`) rebuilds the list for all of them, and
  moving `origin` moves every object. Pixi's own advice for a world that pans is to make it a render
  group, so that moving it costs one matrix. Tried from the console
  (`gfx.origin.enableRenderGroup()`): Seattle's pan DRAW went from 9.0 to 6.7 ms in the same session,
  the transform part. The instruction list is still rebuilt. **Done since (Nov 18):** every
  structural container of the scene is a render group now, each at an anchor near the view because
  world coordinates don't fit in a render group's 32-bit floats (that console experiment drew
  distorted shapes, which the timings didn't show). Pan DRAW went from 6.8 to 5.1 ms in Seattle and
  from 22.8 to 12.3 at Staten Island; a hover on one line there went from 13 ms to 1. What was left
  is that culling flipped some feature's `visible` on every pan frame: since Nov 19 the OSM layer
  leaves its features alone while only the view moves (section 8). See
  [`scene.md`](scene.md), section 3.
- **Labels on long lines walk the whole line.** Smith Point's restyle takes 394 ms for 784 features:
  the labels take it, not the shapes. Five transatlantic cables (TAT13, Apollo North, …) have 4 nodes
  each but are 2.4–2.9 million pixels long at that zoom. `placeRopeLabel()` covers each line with boxes
  of about 16 px (`geomLineSegments()`), about 180,000 per cable, tests every box against the labels
  already placed, and places labels all the way across the ocean: 157,000 boxes in the label index
  afterwards, 154,000 of them for those five cables. The cost doubles with each zoom level, so it's 16
  times worse at z20. This is the same blowup that per-dash geometry had (section 5). The fix is to
  clip a line to the view, with a margin, before covering it with boxes; labels are placed once per
  zoom and kept while panning, so clipping needs a rule for placing again after a long pan.
- **A zoom change rebuilds everything, and in dense places that's a stall:** 1.5 s of APP and 197 ms
  of DRAW in Užice, about 300 ms at Staten Island and Golmud (10,000 solar panels, each an area).
- **What drives draw calls depends on the place.** Masks dominate in Seattle (708 of 768) and Bochum
  (292 of 318). In Užice they're 168 of 2,059, and the 1,213 unbatched `Graphics` (ways over 200
  vertices) dominate. Steps 6 and 7 are both needed.
- **About 3 ms of GPU time is fixed** (5 before the imagery filter fix). Heybridge draws 24 calls and
  still takes 2.8 ms; only Užice goes far beyond 6 ms. So the GPU question is mostly about a fixed
  cost per frame, not about what we draw. Section 6 takes it apart.
- **Užice's background work runs for minutes.** Its data loaded within the minute, but the
  scheduler's idle queue still had work after 90 seconds and took several minutes to drain. Probably
  the validator working through everything that loaded (Bryan's guess); not confirmed yet.
- **A reload right after Užice sometimes showed no OSM data at all** (three times), with nothing in
  flight and no rate limit showing a minute later. Not explained. One thing that makes it stick:
  `OsmService.loadTiles()` returns early while the view is unchanged, so tiles that failed aren't
  asked for again until the map moves. `--fresh` downloads every place again from the OSM API (Užice
  is 36 tiles), so don't run it in a loop.
- Without `--fresh`, the scene keeps every feature from the places before (84,000 in the OSM layer at
  Bochum, 2,400 of them visible; culling them took 4.6 ms) and `FilterSystem` kept 434,000 cache
  entries. Rapid never drops data the user has scrolled away from; that's for
  [`profiling.md`](profiling.md).

## 3. Frame stats

A `GraphicsSystem` that knows what each frame contained and what it cost. The two phases see different
things, so stats come from both:

- **During APP**, from Rapid: time spent in each layer's `render()` and `cull()`, and counts that only
  the layers know (features in view, rebuilt because dirty, created, culled, destroyed; labels placed
  and dropped; textures queued).
- **After DRAW**, from Pixi: the instruction list by pipe, batch sizes and texture counts, what ended
  each batch, the `Graphics` that weren't batchable and why (size, shader, `batchMode`), and GPU time.

Since Rapid can't plan the frame ahead, the frame itself is the unit we gather stats on. A
`RenderFrame` (`modules/pixi/RenderFrame.ts`) is passed from `_app()` through `PixiScene.render()`
into every layer's `render()` and `cull()`: the frame number plus whatever the frame gathers as it's
made, compared against the frame budget (`scheduler.targetTickTime`, 16.7 ms by default). This is
the same idea as SGI Performer's `pfFrameStats`, which `backlog/rendering.md` already cites.

What a frame holds now (the class has the details):

```ts
class RenderFrame {
  id: number;
  zoom: number;
  dirtyScene: boolean;                 // every feature was marked dirty (zoom or rotation changed)
  contentChanged: boolean;             // a redraw was requested for the whole scene
  changedLayerIDs: Set<LayerID>;       // …or for these layers only
  cullBox: Extent;                     // what to have features ready for (section 8)
  appMs: number;
  layers: Map<LayerID, {
    enabled: boolean;
    kept: boolean;                     // the layer skipped its pass (section 8)
    renderMs: number; cullMs: number;
    features: number; visible: number;
    created: number; destroyed: number; updated: number; shown: number; hidden: number;
    steps: Record<string, number>;     // ms per step of render(), for layers that time them
  }>;
  draw: {                              // filled in after `pixi.render()`
    ms: number;
    renderGroups: number; rebuiltGroups: number; rebuiltInstructions: number;
    instructions: Record<string, number>;   // by renderPipeId
    batchTextures: Record<number, number>;
    unbatched: { label: string; reason: 'size' | 'shader' | 'batchMode' | 'unknown'; floats: number }[];
    gl?: { draws; programs; textureBinds; bufferUploads };   // with detailed stats on
    gpuMs?: number;                    // arrives a few frames later, when the timer query resolves
  } | null;
}
```

**How layers report (step 5, Nov 19).** A layer has a `work` record that it and its features count
into as they go, and the scene moves it onto the frame after the layer's pass (`takeWork()`):

- `created` and `destroyed` are counted where features join and leave the layer, `updated` where a
  dirty feature is rebuilt, `shown` and `hidden` where a feature's `visible` flips. Every layer gets
  these without changes of its own. `shown` and `hidden` are what makes Pixi rebuild instruction
  lists, and `draw.rebuiltGroups` says how many it rebuilt.
- `steps` is for a layer that wants to say where its time went. It calls `_endStep(name, since)`
  after each step of `render()`. Only the OSM layer does so far: `gather` (the spatial index),
  `vertexkinds` (leaving out the vertices that won't be drawn), `filter` (hidden features),
  `classify` (sorting by geometry), `polygons`, `lines`, `points`, `related`, `vertices`,
  `midpoints`. A frame where the layer followed the cull box without a pass has `box`.

**Decisions so far**

- **`GraphicsSystem` owns frame stats** (Bryan, Nov 18). It keeps the last N frames in a ring buffer.
  Code that wants them (a script, an info card) asks it; layers don't keep their own.
- **The frame object is a `RenderFrame`** (Bryan, Nov 18). `SchedulerSystem` already exports a
  `TickMetrics` (its moving averages of frame time), and the object will carry more than stats.
- **Reading Pixi's internals happens in one place.** The instruction list (`renderGroup.instructionSet`)
  and the GPU contexts (`renderer.graphicsContext.getGpuContext()`) aren't public API and can change in
  any Pixi release, so one module reads them, with a test that fails when their shape changes.
- **No e2e budget tests yet** (Bryan, Nov 18). Today's numbers are far from where we want them, and a
  budget now would lock them in. Frame stats are the part a budget test would use later.

**Cost and reach**

- Timing layers with `performance.now()` and counting instructions after DRAW are cheap enough to leave
  on. Measure that before deciding.
- Counting real draw calls means wrapping the GL context's functions, and GPU time needs a timer query
  around each DRAW. Both are for debug builds, or only while someone is watching the numbers.
- Instruction counts work the same on WebGL and WebGPU. Draw calls and GPU time each need a WebGPU
  version (wrap `GPURenderPassEncoder.draw*`; timestamp queries).
- The minimap's render and the label layer's texture renders aren't the map's frame. Count them apart.

**Open questions**

- ~~Whether layers report counts through the object or the scene works them out.~~ Settled (Nov 19):
  the layer and its features count as they work, and the scene collects the counts (above).

## 4. Partial fills without a stencil mask

*(Built Nov 23, as option B below with Clipper2: section 15, step 5. This section is the reasoning
from before, and "the mask" is what there was.)*

**Why it's a mask.** The code came from iD, which drew in SVG and cut the middle out of each area with
a clip path. Pixi used to be unable to hit-test a line, so Rapid builds the inside band as a stroke,
copies its triangles into a `Mesh` (`PIXI.buildContextBatches`), and uses that mesh both as the fill's
mask and as the area's hit target ([meta/Rapid#1636](https://github.com/meta/Rapid/issues/1636#issuecomment-2557848323)).
Pixi 8 can hit-test a stroke now (`Polygon.strokeContains(x, y, width, alignment)`), so that reason is
gone.

**The mask is always batched** (`batchMode = 'batch'` in `PixiFeaturePolygon._setMaskGeometry()`, Nov
20). In Pixi's `'auto'` mode a mesh is batched up to 100 vertices, and a mask that crossed that line in a
frame where its tile was rebuilt crashed every later frame that moved the tile (pixijs#12437; the same
cause as Rapid#1636). Measured with `bun run measure`: always batching costs the same as `'auto'`; never
batching costs about 1 ms of DRAW a frame in Seattle, where 261 of 300 masks are small enough to batch.
A mask is visible only while it masks a visible fill, because Pixi still writes a visible mask that
nothing draws into an old batch (pixijs#12388).

**What the mask does for us**, which any replacement has to keep:

1. **The band stays inside the area.** An inside stroke 32 px wide pokes out the far side wherever the
   area is narrower than that. The current small-shape check (`screenW` or `screenH` under 69 px) catches
   areas whose bounding box is small, not a long diagonal sliver or the arm of an L-shaped building.
2. **Each pixel is covered once.** Fills are translucent, so wherever the band overlaps itself it draws
   darker. Pixi's line builder joins most corners cleanly, but not where the stroke is wider than a
   segment is long, and traced outlines (woods, wetlands, coastlines) are mostly short segments.
3. **The band is the hit target**, so clicking inside the band selects the area and clicking the middle
   doesn't.

**Options**

- **A. Draw the band as an inside stroke** with the fill's color and pattern (strokes take textures).
  Simple, and it batches. It fails points 1 and 2.
- **B. Build the band as real geometry:** the area minus an inward offset of its outline (and the
  outward offset of each hole). It's exact on all three points, fills as an ordinary batched shape, and
  hit-tests with a custom `hitArea` (`contains()` on the outer ring minus the inner). The hard part is
  the inset: where the area is narrow or segments are short, the offset outline folds over itself and
  has to be cleaned up (or vanishes, and the whole area is filled). The band is 32 *screen* pixels, so it
  changes with zoom and has to be rebuilt for every visible area on a zoom change, or cached per whole
  zoom level.
- **C. A mix of A and the mask**, choosing per area. Cheap only if a quick test can tell the two cases
  apart, and as point 1 shows, the bounding box can't.

**Direction: B, with our own line builder** (Bryan, Nov 18). An experiment would show where A fails in
Seattle, but not in the next parking lot, so it can't settle the question. `lineToPoly` in
`modules/pixi/helpers.ts` is the naive version of this: it runs Pixi's `buildLine` and walks the
triangles back into an outline, which breaks on round joins and depends on Pixi's internals. It's used
for line hit areas, select halos, area outline hit areas, and the label layer's boxes along lines.
(It was, until Nov 22: section 15, step 4.)

One line builder of our own, producing offset outlines, would replace all of those, give us the
partial-fill band, and later the precise buffers that conflation may want (`backlog/conflation.md`, "Conflation /
buffers follow-ups"). Section 5 adds dashes to its list. It also lets us choose how finely to divide
round caps and joins, by screen size instead of world units (section 2).

**Open questions**

- Write the offsetting and its cleanup ourselves, or use a polygon clipping library (Clipper2 has
  JavaScript ports). Even if we write our own, a library makes a good reference to test against.
- Where it lives. It's plain geometry with no Pixi in it, so `modules/geo/` fits, next to the code
  conflation uses.
- Building bands on a zoom change, for every visible area: whether it fits in the APP phase, or needs
  caching per zoom level or a worker. Bryan expects it to fit: Pixi's line builder already does the same
  kind of math in the APP phase for every partial fill, and the result stays in the `Graphics` or `Mesh`
  until the next zoom change. Frame stats will say.

## 5. Dashed lines

*(`DashLine` is gone since Nov 22: lines and outlines with section 15's step 3, halos and the
lasso with step 4. This section is what it was.)*

**Today.** `lib/DashLine.ts` has two modes. Every caller uses the default, `useTexture: true`: one
small dash texture per pattern (cached in `PixiTextures`), repeated along each segment by a texture
matrix. The other mode (`useTexture: false`) builds geometry for every dash. Nothing uses it now, but
it's the mode that made long lines expensive at high zoom (see [meta/Rapid#544](https://github.com/meta/Rapid/issues/544)):
an undersea cable selected at z20 is millions of dashes.

Texture mode still costs more than it should:

- It strokes **each segment separately**, with its own copy of the matrix, because the pattern has to
  continue from where the last segment left off. So a dashed line is one stroke per segment, and in the
  view above one dashed way's stroke was a `Graphics` with 91 batches. Long dashed lines pass Pixi's
  200-vertex limit and are drawn on their own.
- Separate segments mean **no joins and no caps**. Corners have small gaps or overlaps, and the round
  caps some styles ask for are ignored.

**Direction.** If our line builder (section 4) gives each vertex its distance along the line as a
texture coordinate, a dash texture repeats along the whole line in one stroke, with proper joins. That's
the same shape of geometry as the partial-fill band, so it's one builder with two uses. Patterns of four
values work, and dash lengths stay in screen pixels by scaling the coordinate per zoom.

Then the per-dash mode can go.

## 6. GPU time

6 to 9 ms a frame on an M4 in Seattle, whatever the draw calls, and about 5 ms even where almost
nothing is drawn (section 2, the difficult places). Step 3 of the plan took it apart (Nov 18).

**Most of it is three fixed costs, and what Rapid draws is the small part.** In Seattle, of 6.1 ms:

| Part | GPU ms | What it is |
|---|---|---|
| An empty frame | 2.9 | Clearing and resolving a 2556×2334 canvas with 4× MSAA, and `multiView`'s copy (about 1.5 of it) |
| The imagery filter | 2.1 | The `AdjustmentFilter` on the base imagery, at its default values |
| The imagery itself | 0.1 | |
| All OSM features | 1.0 | 769 of the 771 draw calls. The partial-fill masks are about 0.6 of it |

How it was measured: each row below is a fresh load with one renderer option changed, or one part of
the scene hidden just before rendering. The number is the GPU time of one more render when the GPU is
busy (a burst of 32 renders against a burst of 8, ended by a `readPixels()`), from the timer query.
Wall-clock time for the same bursts agrees within about 1 ms, so the timer query can be trusted. A
single render on an idle GPU (what frame stats show) varies more, and reads up to 3 ms higher where
there's a lot to draw; the GPU probably runs at a lower clock when it has little to do.

| | Heybridge | Seattle | Staten Island | Bochum | Užice |
|---|---|---|---|---|---|
| As drawn today | 5.1 | 6.1 | 6.0 | 5.8 | 12.1 |
| Nothing drawn | 2.9 | 2.9 | 2.8 | 2.8 | 2.8 |
| Imagery only | 5.1 | 5.0 | 5.1 | 5.1 | 4.9 |
| Imagery only, without its filter | 3.1 | 3.0 | 3.0 | | |
| Everything, without the imagery filter | 3.1 | 3.8 | 3.7 | 3.8 | 10.1 |
| Masks removed (fills drawn in full) | 5.2 | 5.5 | 5.5 | 5.4 | 10.8 |
| No MSAA (`antialias: false`) | 1.4 | 2.1 | 1.9 | 2.0 | 4.2 |
| Ratio 1 (`resolution: 1`), with MSAA | 1.4 | 2.1 | 2.0 | | |
| Ratio 1, no MSAA (what `highQuality` off gives) | 0.5 | 0.8 | 0.8 | | |

What that says:

- **The imagery filter cost 2 ms and did nothing. Fixed (Nov 18).**
  `PixiLayerBackgroundTiles.applyFilters()` put an `AdjustmentFilter` on the base imagery on every
  frame, also when brightness, contrast and saturation were all 1, and made a new filter object each
  time. A filter makes Pixi draw the imagery into a full-size texture and then draw that texture
  through the filter's shader (0.6 ms without MSAA). Now a setting at its default gets no filter, and
  the filters are set only when the settings or the base imagery change. In frame stats, Seattle went
  from 7.1 to 6.0 ms and Heybridge from 4.7 to 3.5. The tables above are from before the fix. A user
  who changes a display setting still pays for the pass.
- **MSAA at ratio 2 triples everything.** Turning either one off brings Seattle from 6.1 to 2.1 ms, and
  both off to 0.8. At ratio 2 a pixel is small enough that 4× MSAA may not be worth it; that's a
  decision to make by looking at screenshots, not from these numbers.
- **`multiView` costs about 1.5 to 2 ms a frame.** Pixi renders into a hidden WebGL canvas, and copies
  it onto the visible canvas with a 2D `drawImage()` after every render
  (`GlRenderTargetAdaptor.postrender`); the copy has to resolve the MSAA buffer first. With
  `multiView: false` an empty frame went from 3.2 to 1.6 ms, and Seattle from 7.6 to about 6 (single
  renders; bursts don't work without it). We use it only so the minimap can share the renderer. The
  map could render straight to its own WebGL canvas, with the minimap (small, and seldom redrawn)
  paying for a copy instead.
- **The masks cost 0.4 to 1.3 ms**, more where there are more of them. Removing them is worth more for
  the draw calls and the batching than for the GPU.
- **What we draw matters in Užice only:** 7 ms for 61,000 features in 2,056 draw calls.
- `preserveDrawingBuffer: false` made no difference, and `useBackBuffer: true` made it worse (both
  tried at Heybridge only).
- `gl.finish()` returns at once in Chrome and can't be used to wait for the GPU; `readPixels()` can.

## 7. Plan

Each step is measured with frame stats on the same set of places.

1. **Frame stats, first version. Done (Nov 18).** `_app()` makes a `RenderFrame`
   (`modules/pixi/RenderFrame.ts`); `PixiScene.render()` records each layer's `render()` and `cull()`
   time and feature counts on it; `_draw()` adds the DRAW time and Pixi's instructions
   (`modules/pixi/lib/RenderStats.ts`). `gfx.renderFrames` keeps the last 120 frames, and
   `gfx.lastRenderFrame` is the newest. `gfx.enableDetailedStats(true)` adds WebGL call counts and GPU
   time (WebGL 2 only for now). Layers still receive the frame number; passing the `RenderFrame` itself
   is step 5. `test/e2e/rendering.test.js` checks that Pixi's internals still look as expected.
   What it showed in Seattle:
   - The always-on part costs little: reading the instruction list takes about 0.1 ms per DRAW.
   - **The OSM layer spends about 8 ms of every redraw even when nothing changed** (APP 9.5 ms with no
     dirty features, against 89 ms when everything is restyled). Worth its own look: see "Renderer:
     classify a node only when it's dirty" in `backlog/rendering.md`.
2. **A set of difficult places. Done (Nov 18).** Saved views that stress different things (Bryan's
   list, Nov 18). `bun run measure` (`scripts/measure.ts`) visits them in the debug Chrome and prints
   each one's frame stats, so every change below is compared the same way; `--fresh` reloads before each
   place, `--out` saves everything as JSON. It measures three kinds of frame: redraw, pan and restyle.
   The results are in section 2. Kept out of e2e tests for now.
   OSM changes, so a place can stop being difficult (the factories may have been reverted). The script
   holds the list; keep this table in step with it.

   | Place | `map=` | What it stresses |
   |---|---|---|
   | Downtown Seattle | `17.50/47.61040/-122.33450` | paths, dashes, buildings (section 2's baseline) |
   | Nuevo León, Mexico | `17.00/21.14900/-101.66980` | address points |
   | Miami-Dade, Florida | `19.00/25.53485/-80.37714` | lots of detail, fences |
   | Užice, Serbia | `16.00/43.8535/19.8433` | so much detail |
   | Bochum Hauptbahnhof, Germany | `18/51.47836/7.22315` | very dense mapping, light directions |
   | Smith Point Beach, New York | `15.95/40.7335/-72.8624` | submarine cables |
   | Market Square Plaza, DeKalb, Illinois | `17.50/41.94892/-88.72369` | every parking space mapped |
   | Staten Island Mall | `16.50/40.58201/-74.16480` | every parking space mapped |
   | Grant Park, Chicago | `17.86/41.87606/-87.61865` | micromapping |
   | Golmud Solar Park, Qinghai | `16.00/36.0677/100.2792` | solar panels, each one an area |
   | Factories, Jiangsu, China | `15/34.54897/119.58936` | building detail |
   | Heybridge, England | `18.00/51.72229/0.67766` | fences |
3. **GPU time. Done (Nov 18).** The toggles are in section 6: most of the GPU time is fixed (MSAA at
   ratio 2, the imagery filter, `multiView`'s copy), and the features are about 1 ms of it. Three
   changes come out of it: skip the imagery filter at its default values (2 ms; done), render the map
   without `multiView` (1.5 to 2 ms, larger; not done), and decide whether ratio 2 needs MSAA.
   The experiments needed a temporary hook to override Pixi's options at startup; it isn't in the code.
4. **A rendering info card. First version done (Nov 18).** `UiRenderingCard`
   (`modules/ui/cards/`) sits with the measurement and history cards and shows the frame stats live
   while panning. Turn it on with ⌘⇧F, or "Show Rendering Panel" in the Map Data pane. It has:
   - a chart of the last 120 frames, the DRAW phase stacked on the APP phase, with a line at the frame
     budget and red for a pass that went over it;
   - the APP and DRAW times as bars against the budget, averaged over the frames drawn in the last
     second, and the GPU time when detailed stats are on (its button turns them on, and hiding the
     card turns them off again);
   - features shown, the slowest layers, Pixi's instructions by pipe, WebGL calls (with detailed
     stats), and the scheduler's queue, pressure and dropped frames.

   The first thing it showed: **panning costs more than the frames `bun run measure` measures.** In
   Seattle, panning 6 px per tick from a script, a frame took 15 to 20 ms of APP and 7 to
   10 ms of DRAW, against 10 and 0.8 for a frame where nothing changed. The script measures pan
   frames now (section 2).

   It redraws at most four times a second. Ideas for later, from Performer's `pfFrameStats`: texture
   and atlas use, vertices per layer (after step 5), marking restyle frames in the chart, and a
   GPU line in the chart.
5. **Pass a `RenderFrame` through `render()` and `cull()`. Done (Nov 19),** together with the cull
   box for the OSM layer (section 8), which needs it. Every layer's `render()`, `cull()` and
   `retainFeature()` take the frame. Layers report what they did to their features, the OSM layer
   also where its time went, and the DRAW stats say how many instruction lists Pixi rebuilt
   (section 3). `bun run measure` saves all of it with `--out`, and the rendering card shows which
   layers kept their features and how many render groups were rebuilt.
6. **The line builder,** as plain geometry with unit tests (a band never leaves its area, never
   overlaps itself, holes, slivers, short segments). Then, one at a time and measured: partial-fill
   bands instead of masks; hit areas, halos and label boxes instead of `lineToPoly`; dashes as one
   stroke per line. Section 15 has this step in more detail, and suggests another order.
7. **Casings and strokes in grouped batches** with Pixi's `RenderLayer` ([`scene.md`](scene.md) section 4,
   [`profiling.md`](profiling.md)), measured after the masks are gone, since the masks break batches
   today anyway.

Done outside the numbered steps: the imagery filter fix (section 6), render groups with OSM
polygons split by tile ([`scene.md`](scene.md) section 3), and the cull box for the OSM layer
(section 8, Nov 19).

## 8. The cull box

**Built for the OSM layer (Nov 19).** Bryan's point: a layer doesn't need to decide what's visible
on every frame. SGI Performer had CULL as its own stage between APP and DRAW.

Before, every APP phase did everything, for every layer: ask the spatial index what's in the exact
view, visit each of those features (update it if it's dirty, mark it seen), then hide every feature
that wasn't seen. On a pan nothing is dirty, but all of that still ran (about 3 µs per visible
feature), and it changed some feature's `visible` on every frame, which made Pixi rebuild the
instructions of that feature's render group. Every layer but OSM still works that way.

**What a pan frame could cost.** Measured before building it, by turning off the OSM layer's
`render()` and `cull()` from the console and panning 20 px a frame (so nothing new scrolls in, but
nothing is rebuilt either):

| | APP | DRAW |
|---|---|---|
| Seattle, as now | 7.6 | 4.6 |
| Seattle, OSM layer skipped | 1.4 | 1.9 |
| Staten Island, as now | 42.9 | 6.7 |
| Staten Island, OSM layer skipped | 1.9 | 1.5 |

A pan frame of 3 to 4 ms instead of 12 to 50.

### How it works

- **The cull box** (`PixiScene.updateCullBox()`, on the frame as `frame.cullBox`). The view in world
  coordinates, with 256 px of padding on each side (`CULL_PADDING`). It's kept, as the same object,
  for as long as the view stays inside it at the same zoom; when the view leaves it, a new one is
  made around the view. A layer gathers its data by the box, so everything in it is made and shown,
  also the part outside the view.
  The first sketch snapped the box to a grid. Keeping the box until the view leaves it does the
  same job with less: the padding is 256 px, where a grid would hold 256 to 512, and a view that
  moves back and forth across a grid line would do a pass each time.
- **A frame says why it's being drawn.** `GraphicsSystem` has two ways in: a transform change (the
  view moved), and a redraw request, `deferredRedraw()` or `immediateRedraw()` (something changed).
  A request can name the one layer whose content changed (`deferredRedraw('background')`). The
  frame carries it: `contentChanged` (a request for the whole scene, or the whole scene is dirty),
  `changedLayerIDs`, and `changedFor(layerID)` for a layer to ask.
- **A layer keeps its features** when nothing changed for it and the frame's cull box is the one it
  already did a pass for: `AbstractPixiLayer.keepFeatures(frame)`. Its `render()` returns, and
  `cull()` leaves the features alone too. The OSM layer still asks for the view's tiles first
  (`context.loadTiles()`), so data keeps loading as the view moves.
- **Marking features dirty makes their layer do its next pass** (`dirtyLayer()`, `dirtyFeatures()`,
  `dirtyData()`, and the scene's versions, which go through the layers now), whatever the frame is
  for. So does a `render()` that returned before asking (the layer is off, or zoomed out too far).
- **Passes are counted, not frames.** `cull()` destroys a feature that 20 passes haven't seen. A
  frame where the layer kept its features isn't a pass.
- **Layers that don't use it** do their pass on every frame as before: the imagery tiles and the
  labels follow the view itself, and the data layers (Rapid, photos, QA) haven't been changed yet.

### What it does to a frame

`bun run measure --fresh` on the same machine and settings as section 2 (Nov 19), in ms. A pan
frame moves the view 100 px, so about one in three leaves the cull box. "Kept" is the pan frames
where the OSM layer kept its features, "cull" the ones where it did its pass for a new box. "Before"
is section 2's table (Nov 18), where every pan frame did the pass; it's from before the render
groups too, which took up to half off the pan DRAW at the dense places. "Shown" counts the
features in the padding as well.

| Place | Shown, before → now | Pan APP, before → kept | Pan DRAW, before → kept | Cull APP | Cull DRAW | Restyle APP, before → now |
|---|---|---|---|---|---|---|
| Seattle | 3,014 → 5,443 | 9.0 → 2.5 | 6.8 → 3.1 | 26.6 | 9.1 | 79 → 141 |
| Nuevo León | 1,076 → 1,637 | 5.7 → 1.7 | 3.9 → 1.3 | 20.7 | 5.8 | 30 → 42 |
| Miami-Dade | 2,596 → 4,787 | 6.7 → 2.2 | 4.2 → 1.4 | 22.9 | 6.5 | 51 → 97 |
| Užice | 61,124 → 65,798 | 218 → 11.8 | 109 → 5.4 | 224 | 52 | 1,538 → 1,690 |
| Bochum | 2,505 → 3,631 | 8.4 → 2.0 | 5.4 → 2.5 | 23.4 | 6.2 | 74 → 99 |
| Smith Point | 784 → 1,084 | 3.7 → 1.7 | 2.3 → 1.4 | 15.2 | 4.0 | 394 → 386 |
| DeKalb | 3,785 → 5,161 | 10.6 → 1.8 | 5.7 → 1.3 | 26.8 | 2.7 | 66 → 92 |
| Staten Island | 15,983 → 18,539 | 43.5 → 4.3 | 22.8 → 2.8 | 63.4 | 7.9 | 275 → 340 |
| Grant Park | 1,334 → 2,594 | 6.6 → 2.1 | 3.6 → 3.1 | 24.1 | 5.0 | 40 → 74 |
| Golmud | 10,304 → 14,227 | 35.5 → 3.7 | 27.8 → 1.8 | 59.6 | 3.9 | 343 → 462 |
| Heybridge | 951 → 1,320 | 3.8 → 1.3 | 2.3 → 1.6 | 15.3 | 2.8 | 22 → 33 |

(Jiangsu didn't load: the OSM API was rate limiting by then. `bun run measure` waits out a rate
limit now, before it measures.)

- **A pan frame that only moves the view costs 3 to 7 ms in all**, where it cost 6 to 66. In Užice
  it's 17 ms against 327. About 3 render groups are rebuilt in such a frame (the imagery and the
  labels), against 26 to 80 in a frame that does the pass.
- **The cull frames can't be compared with the old pan frames like for like.** The old ones were
  measured back to back; these came 250 ms apart (no redraw is requested for a pan, so each waited
  for the throttle). A pass that follows a 250 ms pause takes about twice as long as the same pass
  straight after another: 21.6 ms against 11 in Seattle with nothing moving at all (`gather` 1.9
  against 0.6, `filter` 12 against 5.9). That's the processor slowing down while the page is idle
  (section 9). It makes the script's numbers too high, not a real drag's: the pointer events of a
  drag keep the page busy.

Checked by screenshot at Seattle, Staten Island and Bochum: after each of 17 pans (some inside the
box, some out of it), the picture is the same, pixel for pixel, as after a full pass at the same
view.

**A real drag** (pointer events from a script, 600 px out and back over 2.5 s at Staten Island,
over an area already loaded): 19 frames, 16 of them kept at 1.4 ms APP and 1.3 ms DRAW, and 3
passes at 60 ms. Over a new area, more of the frames are passes, as OSM tiles arrive.

**What it costs:**

- **A pass covers more.** The box holds 1.2 to 1.8 times the features of the view, so a zoom change
  (which restyles all of them) costs more: Seattle's restyle went from about 80–120 ms to 140, and
  Golmud's from 343 to 460. With 128 px of padding it was 119 and 417, and Staten Island's hardly
  differed (313 against 326): its big features reach into the padding either way.
- **More is drawn outside the view:** 1,295 draw calls in Seattle where the view alone needed 782.
  The DRAW phase went from 0.8 to 1.0 ms, and GPU time didn't change.

### Redraw requests, checked

Skipping a pass is only safe if every change to what the OSM layer draws is followed by a redraw
request. Every path was traced (Nov 19): edits, undo and redo, restore and reset (`stagingchange`
and `merge` in `MapSystem`), OSM data arriving, feature filters, hover and select (`UiSidebar`,
`Context.enter()`), highlights, mode changes, wireframe and fill mode, styles, language, the
schema, and layers being turned on. All of them make a request. What turned up:

- **Imagery tiles and label textures asked for a redraw of everything**, several times a second
  while panning, so no pan frame would have been view-only. They name their layer now, and so do
  the Rapid layer's data (`MapWithAIService`, `EsriService`) and conflation results.
- **Spritesheets made no request when their icons were registered** (`UiDefs`). Points drawn before
  that waited for "the next frame, whatever it's for". Now a request is made.
- **Left alone:** the area fill setting arriving from another tab (settings sync) makes no request
  and marks nothing dirty; that was so before. And the effective zoom depends on latitude, so on a
  north-south pan the line where vertices appear (effective zoom 16) can be crossed inside a cull
  box: they show up to 256 px late.

### What the steps cost

The OSM layer's step times (section 3), medians of redraw frames (nothing changed, back to back),
in ms:

| Place | `render()` | gather | filter | classify | polygons | lines | vertices |
|---|---|---|---|---|---|---|---|
| Seattle | 16.3 | 0.9 | 7.7 | 1.1 | 0.7 | 2.7 | 3.1 |
| Staten Island | 54.8 | 3.1 | 30.0 | 5.0 | 8.2 | 1.7 | 6.4 |
| Golmud | 48.4 | 4.2 | 22.5 | 6.0 | 9.8 | 0 | 6.0 |
| Užice | 211 | 12.8 | 106 | 21.2 | 18.7 | 15.4 | 34.2 |

Hidden-feature filtering was about half of a pass wherever any feature is hidden (boundaries are,
by default). Sorting the entities by geometry (`classify`), the vertices and the spatial index come
next. On a restyle the shapes take over: in Užice 492 ms of polygons, 533 of lines and 429 of
vertices; at Golmud 416 ms of polygons; in Seattle 56 ms of lines and 42 of vertices.

**After the filter's quick fixes** (Nov 19, `design/filter-system.md` section 4: its cache is keyed
by the entity, not by a string built on every call, and it remembers each feature's answer):

| Place | `render()` | gather | filter | classify | polygons | lines | vertices |
|---|---|---|---|---|---|---|---|
| Seattle | 8.2 | 0.6 | 2.2 | 0.7 | 0.5 | 2.0 | 2.5 |
| Staten Island | 32.3 | 2.8 | 9.8 | 4.2 | 7.4 | 1.4 | 5.4 |
| Užice | 144 | 12.4 | 39.4 | 22.1 | 19.8 | 15.6 | 34.3 |

Most of what's left in `filter`, `classify` and `vertices` is the vertices: 65,695 of the 84,641
entities in Staten Island's cull box, of which the layer draws about 3,500.

**Compare builds in one session.** The same build measured hours apart differs by more than some
of these changes: Seattle's redraw frame was 10.8 and 17.5 ms in two runs of one build, and Staten
Island's cull frames 63 ms one night and 100 the next morning. Old build then new, back to back at
Staten Island: the redraw frame's APP phase went from 57.1 to 34.5 ms, a cull frame's from 100 to
72, and a kept frame's didn't change (6.0 and 5.8).

### What's left

- **Frame pacing in place of the 250 ms throttle:** done, section 9.
- **A deadline on the frame, and work that can wait:** section 10. Making features, drawing them
  again and placing labels wait now. The pass itself doesn't.
- **All layers alike.** Only the OSM layer keeps its features today. The others do their pass on
  every frame, which is cheap at the places measured (the Rapid layer 0.1 to 0.6 ms) but is
  different code for the same job, and the deadline above needs every layer to say whether it has
  work.
- **Make the pass cheaper.** The filter's quick fixes are done (above). Next, the vertices: don't
  gather, filter, sort and test each one when few are drawn (`design/filter-system.md` section 4).
- ~~More requests could name their layer.~~ Done (Nov 19): the photo and QA services, the notes,
  `VectorTileService` and `RapidDataset` name the layers that draw their data.

## 9. Frame pacing

Built Nov 19. Until then an APP phase waited 250 ms after the last DRAW, whatever it was for. The
number was a rough guess carried over from iD, and it did two jobs: it kept an expensive pass from
running too often, and it left time for input and for background work (tiles, validation). Since
the cull box, most frames of a pan are cheap, and the two jobs can be told apart.

Bryan's direction: let the frame rate float with what's going on, so that 60, 30 or 20 frames a
second are reached when the work allows. Rapid isn't a game and needn't hold 60. At 10 it's usable
and visibly laggy. Keep leaving time for the background work.

### The rule

A frame that has no pass to do is drawn on the next tick, APP and DRAW together. A pass frame waits
its turn, and how long depends on why it's wanted:

| Why the pass is wanted | It waits |
|---|---|
| `immediateRedraw()`: the user did something | Not at all |
| `immediateRedraw(layerID)`: one layer has something to show now (a label texture) | That layer is drawn on the next tick. Anything else that's waiting keeps waiting. |
| The view needs it: it left the cull box, or the zoom or rotation changed | The gap: twice what the last pass frame cost (APP and DRAW together), at most 250 ms |
| `deferredRedraw()`: data arrived | Twice what the last pass frame cost, at least 250 ms (so that arrivals batch up) and at most 1 s |

So passes take at most a third of the time, nothing waits longer than it did before, and data
arriving is drawn as often as before.

(The view's 250 ms limit breaks the "third" where a pass costs more than 125 ms: the view can't
wait longer for what it's missing. At first a pass for arriving data stopped at the same limit,
so in Užice, where a pass costs 250 ms, those passes took half of the time. Since Nov 19 it waits
the whole gap, up to a second. Since then, too, the OSM layer no longer needs a pass for either
reason: section 12.)

**While a pass frame waits**, the view doesn't have to: a held frame is drawn on every tick that the
view moved. It tells the layers that nothing changed and gives them the cull box they had, so the
OSM layer keeps its features (`keepFeatures()` says yes in a held frame even for features marked
dirty since). The view shows what the last pass made, in the right place, with the 256 px of
padding to move into. A held frame can't follow a change of zoom or rotation, because features are
styled for their zoom. Then no frame is made, and the CSS transform carries the view as it always
did.

`FramePacer` (`modules/pixi/lib/`) holds the rule. It has no clock of its own: `GraphicsSystem`
tells it when a pass begins and what it cost, and asks how long the next must wait
(`gfx.pacer`). A frame records whether it was held (`RenderFrame.held`), and the rendering card
shows how many frames were drawn in the last second.

### A pass after a pause costs twice as much, because the processor slowed down

The same pass (Staten Island, nothing changing, APP ms), run after a gap of the given length. In
one case the page did nothing during the gap, in the other it kept the main thread busy:

| Gap before the pass | 0 | 17 ms | 50 ms | 100 ms | 250 ms | 1 s |
|---|---|---|---|---|---|---|
| Page idle | 29 | 27 | 35 | 40 | 54 | 57 |
| Main thread busy | | 27 | 27 | 26 | 27 | 27 |

It isn't the JIT, the caches or garbage collection: a busy thread stays fast for a full second.
The processor (an M4) slows an idle thread down within 50 ms, and the spatial query suffers most
(`gather` 2.5 → 10 ms). What follows:

- **Frames on every tick keep it fast.** A pass in the middle of a pan drawn at 60 frames a second
  runs at the fast cost.
- **A drag was never slow this way.** Its pointer events keep the page busy. It was the measuring
  script's pans, with nothing happening between them, that paid double.
- **One action after a pause still pays it** (a hover, a click). Nothing to do about that.
- `bun run measure`'s redraw frames run back to back, so they show the fast cost.

### What it does

Staten Island (z16.5, 18,500 features shown), old build then new in one session (Nov 19).

**A drag with real pointer events**, 600 px out and back, about 30 events a second from the script:

| | Before | After |
|---|---|---|
| Frames drawn | 17 in 4.3 s (4 a second) | 134 in 4.6 s (29 a second, one per pointer event) |
| Between frames (median) | 296 ms | 33 ms |
| View-only frames, APP + DRAW | 1.5 + 1.5 ms | 1.1 + 1.1 ms |
| Pass frames when the view left the cull box | 3 at 42 + 8 ms | 4 at 38 + 8 ms |
| Main thread time in ticks | 0.42 s (10%) | 0.79 s (17%) |
| Ticks longer than 25 ms / 50 ms | 4 / 3 | 6 / 1 |

**A pan on every tick** (from a script, 5 px a frame): 237 frames in 4.1 s, 57 a
second, with 29% of the main thread's time in ticks. At 15 px a frame (900 px a second, into
unloaded territory): 46 a second, with a pass frame every 280 ms or so at 45 + 14 ms, and 20 of 240
ticks longer than 25 ms.

**Background work isn't held up.** Time until Staten Island had loaded and the scheduler's queues
were empty, one run each:

| | Before | After |
|---|---|---|
| Map still | 31.9 s (7 frames) | 31.9 s (5 frames) |
| Panning on every tick meanwhile | 37.9 s (133 frames, 8.8 s of main thread) | 37.4 s (2,163 frames, 13.2 s of main thread) |

Of the 32 s, the main thread works for about 6 (5 on the scheduler's queues, 1 drawing). Sixteen
times the frames made no difference to it, which is why the gap doesn't look at the scheduler's
pressure level. That can be added if a case turns up.

(Corrected later the same day: I first wrote that those 32 s are the network. They aren't. The 20
map tiles have arrived 2.6 s after the page opens, and everything is drawn after 8 s (section 11).
The rest is the scheduler working through its queues at its own pace, about 5 s of work spread
over 25. What that work is wasn't traced; validation is the likely one.)

**`bun run measure` (pan frames, ms), now that they come a tick apart:** Seattle's view-only frames
1.2 APP + 1.3 DRAW and its pass frames 18 + 12; Staten Island 1.4 + 1.3 and 40 + 9; Užice 5.0 +
4.6 and 182 + 54. The script also has a `glide` measurement now: the view moves on every tick
along the pan path, and it reports the frames drawn a second, the ticks longer
than 25 ms, and what a pass frame cost in the middle of it. Seattle: 58 a second, 2 long of 240,
31 ms. Staten Island: 57, 4 and 67 ms.

**Start-up in the e2e tests** (software rendering, five pages at once; medians of 40 runs): OSM
data is on screen 8.2 s after the page opens where it was 8.7, and a Rapid dataset shows 0.2 s
after it's turned on where it took 1.0. The first frame's DRAW phase used to block for 3.3 s there
and now takes 3 ms; the cost shows up later, in the first frame with features (1.4 s where it was
0.7). Why the first one blocked isn't traced. One side effect: the page answers the tests sooner,
while it's still busy starting, so the welcome screen (which fades out over ticks) took
longer to close after its Escape, and the tests' start-up helper waits longer for it now.

**Checked by screenshot** at Staten Island: after 6 pans, and after an eased zoom in, pan, rotation
and rotation back, the settled picture is the same, pixel for pixel, as after a full pass at the
same view. A held frame after a pan out of the cull box is the same as the full pass over the part
the old box covers.

### What it doesn't fix

- **A pass frame is one block of work.** When the view leaves the cull box at Staten Island, that's
  45 to 80 ms in two ticks, three to five ticks missed (21 ms since section 12, where
  the OSM layer follows the box without a pass). The first pass after a load is
  790 ms. Pacing decides how often that happens, not how long it takes: a cheaper pass, or a pass
  spread over frames (section 8, "What's left"), does.
- **Užice's pass frame is 240 ms.** With the longest gap after it, that's about two a second, as
  before.
- **Zooming was as it had been:** a restyle of everything, at most every 250 ms in dense places,
  with the CSS transform in between. (Section 10 makes the restyle much cheaper.)
- **Layers without `keepFeatures()` do their pass in a held frame too.** Cheap so far (section 8).
- **`draw` is emitted for every frame, up to 60 times a second** where it was 4. It has about 20
  listeners, and most throttle themselves. Together they took 0.3 ms a frame at Staten Island (cards
  closed), 0.6 with the minimap shown. A new listener should throttle itself.
- **The OSM layer asks for the view's tiles on every frame** (`context.loadTiles()`), which is part
  of the 1 to 2 ms a view-only frame's APP phase takes.

## 10. A deadline on the frame

Started Nov 19. A pass frame was one block of work, however long: 140 to 350 ms for a zoom in
Seattle or at Staten Island, 1.8 s in Užice. Now part of that work can wait for the frames after.

### First, most of a zoom's work wasn't needed at all

Measured before designing anything: where a restyle's 139 ms in the OSM layer go in Seattle
(5,354 features, each marked dirty as a zoom does).

| | ms |
|---|---|
| `styles.styleMatch()`: working out each feature's style from its tags | 65 |
| The `style` setter: merging that style with the defaults | 20 |
| The features' `update()`: drawing them at the new zoom | 30 |
| The rest of the pass | 24 |

A feature's style doesn't depend on the zoom. The layer worked it out again because its loops said
`if (feature.dirty)`, and a zoom makes every feature dirty. Two things are told apart now:

- **`feature.dirty`:** it has to be drawn again.
- **`feature.needsStyle`:** the layer should work out its style and label again from its data.
  True for a new feature, when its data is bound again, and when the layer or the scene marks it
  dirty (`dirtyLayer()`, `dirtyScene()`, `dirtyData()`: the styles, the language, the filters or
  the data changed). Not after a zoom or a rotation, which call `scene.dirtyTransform()`, and not
  for a class like hover or select.

The OSM layer's loops check `needsStyle` before matching a style. That alone took a zoom's APP
phase from 148 to 47 ms in Seattle and from 327 to 102 ms at Staten Island. The other layers still
check `dirty`, which works as before.

### What can wait, and how

`GraphicsSystem` gives each frame a deadline, and layers ask `frame.hasTime()`. The budget:

- **6 ms** (`APP_BUDGET_MS`) while the view is moving.
- **24 ms** (`STILL_BUDGET_MS`) once the view has been still for 150 ms. The frames then come at
  about 30 a second until the work is done. (At first this also needed the scheduler's queues to
  be empty. They never were while the map caught up: see "What a frame costs when little is done
  in it" below.)
- **At least half of what recent frames cost anyway,** up to 50 ms. Where a frame is expensive
  whatever changed in it, small steps cost more than they save.

The DRAW phase's share counts against the budget too. Drawing a feature takes little time in the
APP phase, because Pixi builds the geometry when it renders. So each feature drawn adds what it's
expected to cost there (`frame.drawDebt`: 4 µs for one drawn again after a zoom, 10 µs for a new
or changed one), and `hasTime()` counts it. Without that, one frame drew 7,000 new features in
19 ms of APP phase and then spent 212 ms in DRAW.

- **Making a feature.** After a load there are thousands to make, and making one (its Pixi
  objects, its style) costs about 35 µs. Where the OSM layer's loops find an entity with no
  feature, they ask `_waitToMake()`:
  - **Outside the view,** it waits until the view's are made and a frame has time to spare.
  - **In view,** it's made while the frame has time.
  - In a frame **the user asked for,** it's made whatever the time only if the user needs it at
    once: they just drew it, or it's a vertex of what they selected.

  The layer remembers the entities that waited. On later frames `continueWaiting()` runs them
  through the same `render…()` functions as a pass does, 64 at a time, the ones in view first.
  At least one chunk is made on each call.
- **Drawing a feature again.** A layer calls `this.updateFeature(feature, frame, viewport)` where
  it called `feature.update(viewport)`.
  - A dirty feature **in view** is drawn at once while the frame has time. After that it waits,
    and is shown as it was: after a zoom, at the old zoom's line widths, scaled.
  - A dirty feature **outside the view**, in the cull box's padding, always waits.
  - In a frame **the user asked for** (`immediateRedraw()`, `frame.urgent`), a feature in view that
    changed itself (its data, a class like hover) is drawn at once whatever the time. A feature
    that only the zoom made dirty (`feature.onlyTransformDirty`) still waits. So a hover in the
    middle of a zoom draws the hovered feature, not everything.
- **Going on with it.** On a frame where the layer keeps its features, it calls
  `continueWaiting()`, which draws the features in view that waited, at least 32 a frame and as
  many as the deadline allows. After every layer has rendered, the scene calls it again for the
  ones outside the view, with whatever time is left.
- **Placing labels.** The labels wait until no feature in view is waiting to be made or drawn
  (they go by the features' shapes), and one more frame if that frame is out of time. The labels
  that exist are still drawn. In a frame the user asked for, they're placed at once.
- **Another frame.** If any layer has work waiting after a frame (`frame.unfinished`), the next
  tick makes another, pass or no pass. These frames aren't paced: they're cheap by construction.
  (Except where DRAW has a big fixed cost, as in Užice: see "What a frame costs when little is
  done in it".) `gfx.requestFrame()` asks for such a frame from outside, when something the
  waiting work needed has arrived (a texture). The scene asks for one itself when a class
  changes (a hover) and when it's told of data that changed or arrived.
  `gfx.pending` is `true` until nothing is left, and scripts and tests wait for that.

### What it does

Old build (frame pacing) then new, Nov 19. A zoom in of one level, eased over 400 ms, and 60 steps
of +0.02 on every tick, as a wheel does:

| | Seattle, before | Seattle, after | Staten Island, before | Staten Island, after |
|---|---|---|---|---|
| Eased: frames at a new zoom | 2 at 147 + 30 ms | 5 at 17 + 10 ms | 2 at 334 + 47 ms | 3 at 64 + 18 ms |
| Eased: longest tick | 133 ms | 66 ms | 333 ms | 83 ms |
| 60 steps: time they took | 1.33 s | 1.01 s | 2.07 s | 1.22 s |
| 60 steps: longest tick | 150 ms | 18 ms | 300 ms | 50 ms |
| 60 steps: ticks over 50 ms | 3 | 0 | 6 | 1 |

(One run each. The longest tick varies from run to run: 33 to 66 ms in Seattle's eased
zoom.)

`bun run measure`'s restyle (every feature marked as a zoom does): the first frame, then how many
frames and how long until every feature was drawn again.

| | Before, one frame | After, first frame | Frames | Done in |
|---|---|---|---|---|
| Seattle | 139 + 22 ms | 25 + 8 ms | 4 | 130 ms |
| Staten Island | 310 + 34 ms | 50 + 3 ms | 8 | 237 ms |
| Užice | 1,600 + 197 ms | 287 + 5 ms | 64 | 2,080 ms |

(Seattle's first frame and frame count vary by run: 21 to 30 ms, 4 frames, 112 to 130 ms.)

**Making features, at Staten Island (18,587 features, map still).** While the page loads, the
longest frame of the map was 753 ms and is now about 145 (the first pass and the first DRAW,
see below). The content passes took 876 ms in two frames, and take about 300 ms in four, with
about 100 frames of 10 ms catching up between and after them. Loading takes the same 32 s. With
every feature destroyed and made again (`layer.reset()`): a first frame of 49 + 2 ms, then 47
frames of about 20 + 2 ms, done in 1.3 s. The longest frame was 360 ms before.

**Checked by screenshot** at Staten Island: after a jump in zoom, a rotation and a rotation back,
the settled picture is the same, pixel for pixel, as after every style is matched again
(`dirtyScene()`), and after each of 6 pans it's the same as after a full pass. After an eased zoom
the features are the same and a label can be in another place: labels placed as features arrive
don't always end up where labels placed all at once do. That was already so after a pan.

### What a frame costs when little is done in it (Užice)

Section 11 found one number where this branch was clearly behind `main`: in Užice (106,762
features at z16) everything was drawn 24 s after the page opened, against 10. Looked into on Nov
19, with every frame of a load logged. The tiles had all arrived 3.9 s into the log; making the
features took another 17.1 s. Where those went:

| | Frames | APP | DRAW | Features made |
|---|---|---|---|---|
| Passes | 27 | 5.6 s | 0.3 s | 1,744 |
| Frames that catch up (kept and held) | 260 | 5.1 s | 3.3 s | 103,635 |

Making a feature costs about 35 µs, so 3.7 s of this was the work itself. The rest was paid per
frame, whatever the frame did, and the frames did little: 273 features each. Five things, none
of which shows at Seattle or Staten Island:

1. **A pass every half second that made nothing.** Each icon is turned into a texture the first
   time a feature asks for it, and when it arrived `PixiTextures` asked for a redraw of
   everything: 267 times during that load. A pass in Užice walks 100,000 entities (190 ms) and,
   in the middle of a load, makes its one chunk of 64. Now a texture's arrival asks for a frame,
   not a pass: a feature drawn without its icon stays dirty, the layer remembers it, and
   `scene.texturesLoaded()` has those drawn again (`gfx.requestFrame()`).
2. **The budget was 6 to 13 ms, never 24.** The bigger budget needed an idle scheduler. But the
   UI's listeners to `draw` queue a task each on every frame, and the scheduler ran normal tasks
   only in what was left of a 16.7 ms tick, which was nothing: no normal task ran on 214 of the
   258 ticks that had one waiting, and the scale bar's update waited up to 2.4 s. So the queues
   were never empty, because of the frames themselves. Now the budget goes by the view alone,
   and the scheduler gives normal tasks 4 ms of every tick (`design/scheduler-system.md`): their
   longest wait in the same test is 141 ms.
3. **Bookkeeping that grew with what was waiting.** `_makeWaiting()` took the whole set of
   waiting entities and put back what it had no time for: a copy of up to 100,000 IDs, twice a
   frame (1.2 s of the 5.5 s that making took under the profiler). It looked through everything
   outside the view again every 100 ms, though the view hadn't moved, and the scene counted the
   visible features of every layer on every frame (1.1 ms). Now the waiting sets are consumed in
   place, they're sorted again only when the view has moved (`_sortWaiting()`), and a layer keeps
   count of its visible features as they change (`numVisible`).
4. **DRAW has a fixed cost per render group that changed,** and two groups are huge here: all
   49,259 points, and the 18,882 lines of level 0. One frame's DRAW, by what changed in it:

   | Changed in the frame | DRAW |
   |---|---|
   | Nothing | 5 to 7 ms |
   | 100 points drawn again | 5 ms |
   | 100 points made | 38 ms |
   | 100 lines drawn again, or made | 44 ms |
   | 100 polygons made, in tiles all over the view | 17 to 23 ms |
   | 100 features of every kind made | 85 ms |
   | 10,000 made | 135 ms |

   Pixi collects a whole group again when anything in it is added, removed, or has new geometry
   (86% of such a DRAW is `_buildInstructions`). After the fixed cost, a feature costs what the
   budget assumes: 4 to 5 µs. So a frame that makes 64 lines and one that makes 5,000 pay the
   same 44 ms first. **Fixed after the others** (see "Then the groups", below).
5. **The first frame after a zoom** (not part of a load) takes 365 to 400 ms here, and sometimes
   twice that after a pause (section 9). With the profiler on it's 480: the pass's usual 190,
   about 130 more in its loops because every feature is dirty, and 160 in the labels layer,
   which resets every label at once. **Not fixed.**

With 1 to 3 fixed (dev build, the same window, one load each):

| Užice | Before | After |
|---|---|---|
| Load: from the last tile until every feature is made | 17.1 s | 7.4 s |
| Load: passes meanwhile | 27 | 0 |
| Load: features made per frame (median) | 273 | 624 |
| Load: a frame's cost, median / 90th percentile / longest | 25 / 167 / 496 ms | 35 / 60 / 200 ms |
| Load: frames over 100 ms | 33 | 5 |
| Every feature made again (`layer.reset()`) | 11.1 s in 215 frames | 8.6 s in 149 |
| Every feature drawn again (restyle) | 3.4 s in 97 frames | 1.8 to 2.4 s in 29 |

At Staten Island a load's features are all made 2.0 s after the last tile, in 48 frames of 27 ms
(median), with the first pass the longest frame (117 ms).

What's left of Užice's 7.4 s is the work (3.5 s of APP) and item 4 (3.0 s of DRAW, 19 ms a
frame).

**From outside, on a tape.** `bun run compare` on the production bundle, the commit before
these fixes and then with them, two runs each. All four were answered from one recording of the
API's map tiles, each tile after the time it really took (`--tape`, see section 11), so they
loaded the same data at the same pace:

| Užice, `bun run compare` | Before | After |
|---|---|---|
| Drawn after | 24.1, 23.8 s | 14.8, 14.7 s |
| First pan: frames a second | 19.7, 18.6 | 18.0, 18.4 |
| First pan: longest gap | 345, 751 ms | 506, 520 ms |
| First pan: time its events took | 7.2, 7.2 s | 7.3, 7.4 s |
| Pan back: frames a second | 46.9, 47.0 | 43.1, 42.4 |
| Pinch in: frames a second, longest gap | 29.5 / 327, 29.8 / 302 ms | 28.5 / 319, 29.7 / 339 ms |
| Zoom key in: longest gap | 182, 202 ms | 182, 170 ms |

Everything is drawn 9 s sooner, and moving the view is about what it was. The pan back over
loaded data lost 4 frames a second of 47 in both runs; not looked into. Without the tape, two runs of the new build
against the live API had a slower first pan (14 and 16 frames a second, 931 and 656 ms) than
the one run of the old build earlier in the day (19, 377 ms). On the same data that difference
isn't there, so it was the network that day or the luck of one run. It's the reason the tape
exists.

**The first pan itself** (600 px into data that isn't loaded, 8.5 s, dev build on the tape) is
where items 4 and the pass show most. Of 8.6 s of ticks, 8.1 s were frames:

| | Frames | APP | DRAW | Features made |
|---|---|---|---|---|
| Passes (a tile arrived, or the view left the cull box) | 11 | 2.3 s (212 ms each) | 0.7 s | 710 |
| Frames that catch up, kept and held | 55 | 1.2 s | 3.4 s (80 to 95 ms each, when anything was made) | 19,673 |
| Frames that only moved the view | 21 | 0.1 s | 0.1 s | 0 |

Every frame that made a feature paid the 80 to 95 ms of DRAW for the points and lines groups,
and the budget sat at its 50 ms ceiling because of it. One DRAW took 533 ms (1,331 features made
in that frame; not explained, and the longest gap of each `compare` run is probably the same
thing). The scheduler's tasks took 143 ms in all, of which `UiContributors-render` 128 ms in 10
calls.

**Then the groups (item 4).** OSM lines and points are split into containers by map tile, as
polygons were: lines by level, road class and tile, points by tile (`design/scene.md` section 3
has how, and what it does to the draw order). From the same tape:

| Užice | Before the split | After |
|---|---|---|
| DRAW for one line drawn again, or one line or point made | 35 ms | 8 to 10 ms |
| First pan, dev build: time its events took | 8.5 s | 5.8 to 6.5 s (three runs) |
| First pan, dev build: frames a second | 18 | 28 to 31 |
| First pan: DRAW of a frame that makes features (median) | 80 to 95 ms | 11 ms |
| First pan: time in frames | 8.1 s | 4.2 s |
| `bun run compare`, first pan: frames a second | 18.0, 18.4 | 29.4, 24.8, 24.1, 19.6 |
| `bun run compare`, first pan: time its events took | 7.3, 7.4 s | 5.2, 5.7, 6.1, 7.4 s |
| `bun run compare`, first pan: longest gap | 506, 520 ms | 310, 519, 604, 935 ms |
| `bun run compare`, drawn after | 14.8, 14.7 s | 14.9, 14.8, 14.6, 14.6 s |
| Every feature made again: time, and DRAW in all | 8.6 s, 3.0 s | 7.0 s, 1.5 s |
| A frame that only moves the view: DRAW | 5.8 ms | 7.4 ms |

(Rapid 2.5.7's first pan there, live: 25 frames a second, 5.2 s.) The first two `compare` runs
after the split had tiles half the size; the frame costs were the same with either.

What a pan's time goes to now is passes: 8 to 11 of them at 205 to 250 ms each, 2.3 s of the
4.2 s. The longest gap of a `compare` run didn't improve and varies a lot (310 to 935 ms). In
the dev build's frame logs of the same pan it's 336 to 383 ms, and no frame is longer than a
pass (255 ms), so the long ones aren't the map's frames. Not looked into.

"Drawn after" didn't move, though the frames of a load got shorter (28 ms, where they were 35).
A load's 171 frames come 44 ms apart on average. Probably they're landing just past a display
refresh (a 24 ms budget plus 9 ms of DRAW is 33), and wait for the next. Not checked.

### What it doesn't do yet

- **The pass is the longest frame of a pan in Užice now:** 205 to 250 ms, 8 to 11 times in the
  first pan, most of them because a tile arrived. See section 12 for what a pass costs and what
  still asks for one.
- **Labels do their part of a zoom in one frame** (160 ms in Užice, item 5), and place
  everything at once when the last feature is made (128 ms in one frame of a load there).
- **Matching a style copies it twice** (`utilDeepMerge`, in `styleMatch()` and the `style`
  setter): 14% of the APP time of making Užice's features.
- **The pass itself can't wait:** gathering, filtering and sorting the data, and the loop over
  every entity. That's the 50 to 65 ms a frame at a new zoom still takes at Staten Island, and 270
  in Užice. It's also why a pass for a new cull box costs what it did (42 to 59 ms APP and 9 to
  14 DRAW at Staten Island): putting off the new features didn't change it. Most of it is vertices
  (section 8, `design/filter-system.md`).
- **The first pass after a load pays two things once:** `FilterSystem` matching every entity for
  the first time (87 of that pass's 141 ms at Staten Island), and the first DRAW phase that has
  anything in it (76 to 128 ms, whatever it draws).
- **No frame between passes during a zoom.** The CSS transform still carries a zoom between pass
  frames. Now that a feature can be shown at a zoom it wasn't drawn for, a held frame could be
  drawn at a new zoom too, sharp and with the right imagery.
- **Only the OSM layer** checks `needsStyle`, calls `updateFeature()` and puts off making features.
- **The numbers in the budget are first guesses** (6 and 24 ms, 150 ms of stillness, the two
  DRAW costs). They're measured on one machine, an M4.

**A note on measuring:** this work reloaded dense places about forty times in a day, and by the
end the OSM API answered every map request with 429 (too many requests). Rapid then showed an empty
map and didn't ask again until the view moved (fixed since, in `OsmService`). The numbers for making features
above are from before that; the last change to the budget rule was measured in Seattle only.

## 11. Against other versions, and iD

Measured Nov 19 to have a baseline, and again Nov 20 from tapes, after sections 12 and 13: the
tables below are the second measurement. Four editors, at three of the difficult places:

- **iD 2.42.0**, the release build at `ideditor-release.netlify.app`. It draws with SVG.
- **Rapid 2.5.7**, the last release of the old line, at `rapideditor.org/rapid`.
- **`main`**, Rapid 3.0.0-pre.4 as merged on Nov 16 (`ec180e880`), built locally (Pixi 8.20).
- **This branch** (`pixi-8.23`), the production bundle.

### How

`bun run compare` (`scripts/compare.ts`) measures from outside, because iD and the older Rapids
have no frame stats. It opens the page in a new tab of the debug Chrome (the real GPU, an M4, a
1593×1067 window at 2x), waits until the data has arrived and the map has stopped changing for 5
seconds, then pans and zooms with real input events, and watches the page's ticks:

- **Pan:** 60 two-finger scroll events, 600 px in all, into an area that isn't loaded yet.
- **Pinch:** 40 trackpad pinch events, 1.2 zoom levels in.
- **Zoom key:** `+` and then `-`, a whole level each, eased.

The events are sent 16 ms apart, and each one waits until the page has taken it, so a page that
can't keep up makes the gesture take longer. (Sending one takes about 35 ms at best, so the best
possible is 2.1 s for the pan and 1.4 s for the pinch.) Only boundaries are hidden, in all four:
the other feature filters don't mean the same in the older editors, where hiding landuse hides most
areas. So more is drawn here than in the other sections' measurements, which hide four groups.

Each number is from one run, except this branch's, which are from three. They vary: the same pan
in Seattle on this branch had a longest frame of 38, 46 and 104 ms.

**Record a place once.** With `--tape file.tape.json` (`scripts/tape.ts`, also on `bun run
measure`), the API's answers to map requests are kept in that file the first time, and later
runs are answered from it, each tile after the time it really took. A run from a tape costs the
API nothing, and two builds see the same data arrive at the same pace, which two live runs
don't: in Užice the first pan measured 14 to 19 frames a second live and 18 to 20 from the tape,
for the same builds. A tape of Užice is 119 MB (57 tiles); `*.tape.json` is gitignored. Each
editor asks for the tiles in its own way, so a tape has each one's requests (a tape answers a
page on any origin). The tables below are from tapes: every editor saw the same answers arrive,
after the time they took when they were recorded.

### Results

"Drawn after" is from opening the page until the map stopped changing. "Frames" are the page's
ticks while the gesture's events were sent, and "longest" the longest gap between two,
until 2.5 s after the gesture. "Redraws" is how often the map's content was drawn again, a
second: between redraws, all four move the last picture with a CSS transform. (Rapid reports its
redraws. For iD it's the ticks in which the OSM layer's elements changed, which isn't
quite the same thing.)

**Downtown Seattle** (z17.5, 6 map tiles)

| | Drawn after | On the map | Pan: frames, longest, redraws | Pinch: frames, longest, took | Zoom key: longest, in / out |
|---|---|---|---|---|---|
| iD 2.42 | 7.6 s | 17,646 SVG elements | 50 a second, 194 ms, 20 a second | 53 a second, 137 ms, 2.3 s | 97 / 89 ms |
| Rapid 2.5.7 | 9.7 s | 4,117 features | 55, 87 ms, 4 | 52, 166 ms, 1.6 s | 68 / 107 ms |
| `main` | 8.6 s | 4,314 features | 55, 98 ms, 6 | 33, 152 ms, 2.8 s | 70 / 129 ms |
| This branch | 8.0 to 8.5 s | 7,747 features | 57 to 59, 38 to 104 ms, 37 to 41 | 60, 36 to 38 ms, 1.4 s | 30 to 40 / 27 to 32 ms |

**Staten Island Mall** (z16.5, 20 map tiles)

| | Drawn after | On the map | Pan: frames, longest, redraws | Pinch: frames, longest, took | Zoom key: longest, in / out |
|---|---|---|---|---|---|
| iD 2.42 | 6.8 s | 142,117 SVG elements | 8 a second, 1,414 ms, 2 a second (took 30 s) | 12 a second, 1,082 ms, 16 s | 950 / 756 ms |
| Rapid 2.5.7 | 7.6 s | 19,147 features | 45, 149 ms, 3 | 32, 570 ms, 2.7 s | 125 / 233 ms |
| `main` | 8.6 s | 19,297 features | 40, 138 ms, 5 (took 3.3 s) | 15, 397 ms, 6.1 s | 183 / 343 ms |
| This branch | 8.6 to 8.9 s | 22,173 features | 59, 52 to 60 ms, 40 to 42 | 59 to 60, 40 to 46 ms, 1.5 s | 36 to 40 / 38 to 46 ms |

**Užice** (z16, 36 map tiles)

| | Drawn after | On the map | Pan: frames, longest, redraws | Pinch: frames, longest, took | Zoom key: longest, in / out |
|---|---|---|---|---|---|
| iD 2.42 | 26.8 s | 694,735 SVG elements | 1 a second, 10.8 s, 0.1 a second (5 of the 60 events in 55 s) | 0.6 a second, 7.6 s (6 of the 40 events in 48 s) | 6.2 / 3.7 s |
| Rapid 2.5.7 | 10.2 s | 64,440 features | 18, 579 ms, 2 (took 8.4 s) | 8, 2,089 ms, 9.8 s | 522 / 1,002 ms |
| `main` | 11.2 s | 78,708 features | 12, 780 ms, 2 (took 10.9 s) | 3, 2,369 ms, 32.5 s | 566 / 1,340 ms |
| This branch | 12.3 to 12.6 s | 84,606 features | 38 to 44, 130 to 437 ms, 26 to 29 (took 3.3 to 3.9 s) | 46 to 51, 84 to 103 ms, 1.9 to 2.1 s | 66 to 380 / 64 to 587 ms |

(This branch has more features on the map than `main` because it also makes the ones in the 256 px
around the view. iD loads fewer tiles: 16 at Staten Island and 25 in Užice. "Drawn after" includes
the 4 to 7 s the tapes take to deliver the tiles.)

**The editors don't draw the same thing, so this is a baseline and not a like-for-like test**
(Bryan, Nov 19). iD silently leaves out points and buildings beyond a certain number, so in the
dense places it's drawing less than Rapid does, and is still the slowest. The counts in the "On the
map" column aren't comparable between iD and Rapid either: an SVG element isn't a feature.

**The first measurement (Nov 19, live, before sections 12 and 13), for this branch:** Seattle
58 frames a second with a longest of 79 ms in the pan, 71 ms in the pinch; Staten Island 54 and
85 ms, pinch 50 and 104 ms; Užice drawn after 23.9 s, pan 19 frames a second with 377 ms and 11
redraws a second (took 6.7 s), pinch 29 frames a second with 429 ms (3.0 s), zoom key 205 / 253
ms. The other editors' numbers were close to the ones above, except Rapid 2.5.7's first pan in
Užice: 25 frames a second then (its events took 5.2 s), 18 now (8.4 s). One run each, and the
tiles of the pan arrived at another pace.

### What it says

- **The map's content is redrawn 7 to 14 times as often while panning:** 37 to 42 times a
  second at Seattle and Staten Island where `main` does 5 or 6 and Rapid 2.5 does 3 or 4, and
  26 to 29 in Užice where both do 2. The page's own frame rate hides this, because all of them
  slide the old picture along in between. It's the difference between the map following the hand
  and catching up with it a few times a second.
- **Zooming is where the branch differs most.** A pinch at Staten Island keeps 60 frames a second
  with nothing over 46 ms, where `main` drops to 15 with a 397 ms stall and takes 6.1 s to get
  through a gesture that takes 1.5. In Užice the same pinch takes 2 s on this branch and 32 s on
  `main`, with a longest stall of 0.1 s against 2.4.
- **`main` is slower than Rapid 2.5 at the dense places.** In Užice it pans at 12 frames a second
  to Rapid 2.5's 18, and its pinch takes 32 s to 2.5's 10. This branch is ahead of both
  everywhere now, Užice's first pan included: 38 to 44 frames a second, and the pan's events
  take 3.3 to 3.9 s where they take 8.4 s in Rapid 2.5 and 10.9 on `main`.
  A possible reason for `main` (Bryan's, not measured): Rapid 2.5 didn't precompute geometry in
  world coordinates, as Rapid 3 does. `main` also shows more of the features it has in Užice
  (78,708 against 64,440).
- **iD stops being usable somewhere between Seattle and Staten Island.** In Seattle it's close to
  the others. At Staten Island a 2-second pan takes 30 s with stalls over a second, and in Užice
  it got through 5 of the 60 pan events in 55 s, with one frame 11 s long.
- **Until everything is drawn, the branch takes about as long as the others now:** 8.6 to 8.9 s
  against `main`'s 8.6 at Staten Island, and 12.5 s against 11.2 in Užice, where it was 24 s
  at the first measurement. It makes its features over many frames, and the map is usable
  meanwhile.
- **What's left in Užice is garbage collection.** One of the three runs there had a pan with a
  stall of 437 ms and zoom keys with 380 and 587 ms; the other two had nothing over 150 ms.
  That's what a major collection looks like (section 13: every long frame traced during zooms
  was one), though these weren't traced.

### Not measured

- **Nine of the twelve places.** Each place asks the OSM API for 6 to 36 tiles for each editor,
  and the API had answered 429 earlier in the day. `bun run compare <label> <url> <place>` runs
  any of them.
- **Hover, select and edit.** Only moving the view.
- **How it looks.** A page can keep 50 frames a second and still show a stale picture: the redraw
  column says how often, not what the user sees in between.
- **Anything but an M4 with a trackpad's events.**

## 12. The pass, and what asks for it

Looked at Nov 19, in Užice (z16, from a tape). A pass is the OSM layer walking everything in its
cull box: 296,274 entities there, of which 223,044 are vertices. With nothing changed it takes
207 ms:

| Step | ms | What it is |
|---|---|---|
| gather | 13 | the spatial index's answer for the cull box |
| filter | 50 | hidden or not, for each entity (the vertices ask their ways) |
| classify | 41 | each entity's geometry, into a `Map` per kind |
| polygons, lines, points | 30, 21, 7 | finding each entity's feature, and finding nothing to do |
| vertices | 39 | testing each of the 223,044 for being worth drawing |

About half of it is the vertices, in three of the steps. `entity.geometry(graph)` is asked twice
per entity (once to filter, once to classify) and is 25 ms of it.

**So the first question is who asks for a pass.** A redraw request without a layer does, and so
does a view that leaves the cull box. Three kinds of request turned out to be most of them:

- **Each icon that loaded** (267 in one load). Fixed in section 10.
- **Each hover.** `UiSidebar` set the hover class and asked for a redraw of everything, every
  time the pointer crossed onto another feature. Moving the pointer across the map in Užice for
  what should take 4 seconds (240 pointer events, 60 a second) took 36.9 s: 116 frames, each one a
  pass of 175 ms or more.
- **Each edit, each click, each tile that arrives.** Edits and clicks are fixed below; tiles
  aren't.

### A hover without a pass

A class changes what a few features look like, and which vertices and midpoints are drawn above
everything. Nothing else.

- `PixiScene.setClass()` and `unsetClass()` tell the layers which data changed class
  (`AbstractPixiLayer.classChanged()`). The OSM layer remembers it.
- The scene asks for a frame, not for a redraw: `gfx.requestFrame()`. No layer has to do its
  pass for that. (`immediateRedraw()` still works after a class change, and still costs a pass.)
  Until Nov 24 the caller had to ask, and some asked for a redraw instead.
- On a frame where the OSM layer keeps its features, `_renderChanged()` runs the changed data,
  and whatever was or is now related to it, through the same `render…()` functions as a pass
  does. It leaves out what a pass wouldn't have gathered (hidden, or outside the cull box), and
  hides the features those functions didn't want anymore, as `cull()` would have. The vertices
  that were only drawn because their way was hovered are destroyed.

Checked on 152 hovers in Užice, in browse mode and with a way selected: after each, a full pass
changed no feature that was or is shown (its visibility, its container, its classes).

### Pixi was walking the scene on every pointer move

With the pass gone, a pointer move still cost 66 ms, 50 of them in Pixi's own hit test.
`GraphicsSystem` has asked Pixi to leave its `globalMove` events off since 2023, but under the key
`events`. Pixi 8 reads `eventFeatures`, and ignores what it doesn't know, so all of its event
features were on. With `globalMove` on, every pointer move visits every interactive object in
the scene (to tell each one that the pointer moved somewhere), whatever is under the pointer.
Its `wheel` events were on too: a hit test for each wheel event of a pan, for an event that
`PixiEvents` takes from the DOM. Both are off now.

| Užice: 240 pointer moves across the map | Before | Without the pass | And `globalMove` off |
|---|---|---|---|
| Time they took (4 s if the page keeps up) | 36.9 s | 15.7 s | 5.3 s |
| Between ticks, median / 90th percentile | 65 / 242 ms | 62 / 73 ms | 17 / 32 ms |
| Ticks over 100 ms | 117 | 1 | 1 |
| One pointer move: Pixi's hit test | 50 ms | 50 ms | 5 ms |
| One hover: APP + DRAW | 175 + 9 ms | 3 + 9 ms | 3 + 9 ms |

`bun run compare` in Užice after this, two runs from the tape: the first pan 24.9 and 27.4 frames
a second with a longest gap of 374 and 322 ms (it was 310 to 935 in the four runs before), and
"drawn after" 14.9 and 13.7 s.

### An edit and a change of mode without a pass

Measured next (Nov 19), with the real mouse in Užice: dragging a vertex for 60 pointer moves,
one second's worth, took 14.1 s. Each move is an edit, each edit asked for a redraw of
everything, and so did entering and leaving the drag mode: 61 passes of about 200 ms.

- **An edit.** `MapSystem` hears `stagingchange` with everything the edit affects
  (`Difference.complete()`: what changed, the nodes of changed ways, the members of changed
  relations, and all their parents). It passes that to `scene.dataChanged('osm', …)` and asks for
  a frame. The OSM layer marks those entities' features dirty and runs them through
  `_renderChanged()`, which already leaves out what's hidden or outside the cull box, makes what's
  new, and hides the features of what's gone. Beyond 5,000 entities (a big undo, a paste) it does
  its pass: that's cheaper.
- **A change of mode.** `Context.enter()` asks for a frame too. What a mode changes on the map
  reaches the layers some other way: classes (`setClass`), edits, and the entities that select
  mode keeps visible though a filter hides them (`FilterSystem.forceVisible()` now tells the scene
  which). The scene tells the layers that the mode changed, and the OSM layer draws its midpoints
  again, or takes them away: they're shown in select mode only.
- **`PhotoSystem`** asked for a redraw of everything each time select mode was left, photo or no
  photo. What it changes is classes, so it asks for a frame.
- **The order inside `_renderChanged()` matters.** It draws the shapes of what changed first,
  then works out what's related to the selection, then draws the vertices. The links between a
  way and its nodes are made when the way is drawn, and "related" goes by them. (Found by the
  e2e test that draws a line: the newest node of a selected line was drawn among the points and
  not above everything, until its way had been drawn again.)

| Užice: dragging a vertex, 60 pointer moves | Before | After |
|---|---|---|
| Time they took (1 s if the page keeps up) | 14.1 s | 1.5 s |
| Passes | 61 | 0 |
| A frame of the drag, APP + DRAW | 198 + 7 ms | 2.5 + 7 ms |
| Between ticks, 90th percentile / longest | 214 / 679 ms | 26 / 57 ms |

Selecting and deselecting (64 changes of mode, features of every kind) takes 2.7 ms of APP at
the median, where each was a pass.

**Checked against a full pass**, in Užice: after each of 110 edits (moving a vertex of a line, of
an area, a point; retagging so that the road class changes, or so that a filter hides the
feature; deleting a vertex, a way, a point; with and without a selection; and reverting each),
64 changes of mode and 74 hovers, a full pass changed nothing that was shown: no feature's
visibility, container, order, classes, position or the entity it's bound to. After a drag of a
junction of five ways, the screenshot is the same as after a full pass, pixel for pixel.
`test/e2e/` has `osmSceneState()` for the same check, used after a hover, a drag, and each click
of drawing a line.

**What this doesn't update:** the count of hidden features in the footer comes from the pass
(`FilterSystem.filterScene()`), so after an edit it's the last pass's count until the next one.

### A tile that arrives, and a cull box that moves, without a pass

The first pan in Užice still did 8 to 11 passes of 205 to 250 ms: 2.3 of its 4.2 s of frames.
Most were for tiles that arrived, the rest for the view leaving the cull box.

- **A tile that arrives.** `EditSystem` lists everything on the tile with its `merge` event (also
  what was there already, and what the new data reshaped: the list was made for redrawing).
  `MapSystem` passes that to `scene.dataArrived('osm', …)` and asks for a frame. The OSM layer
  remembers the IDs, and on each frame sorts and draws a batch of 1,000 at a time while the frame
  has time (`_renderArrived()`). New entities go through `_waitToMake()` like any others, so
  their features are made in view first, as the budget allows.
- **A cull box that moves** (`_moveBox()`). When the view leaves the box and nothing else
  changed, the frame's new box overlaps the old one, and what's in both stays as it is.
  - What the box left behind is hidden: the features of entities that the new box doesn't reach
    (by the entity's whole shape, as a pass gathers it).
  - What it moved over is asked of the spatial index, for the up to four strips of the new box
    that the old one didn't cover, and remembered as having arrived, what's in view first.
- **Hidden features age by moves of the box.** A pass destroys a feature it hasn't seen for 20
  passes. With no passes, the layer counts the moves of the cull box, notes when each feature
  was hidden (`visibilityChanged()`), and destroys the ones hidden for more than 20 moves
  (`_forgetHidden()`).
- **Other services name their layer.** A photo tile or a QA marker that arrived asked for a
  redraw of everything, which was a pass of the OSM layer for another layer's data.
- **The pacer** lets a pass for arriving data wait the whole gap its cost asks for (section 9).
  On its own that took the first pan from 8 to 11 passes to 8; with the rest there are none.

| Užice, from the tape | Before | After |
|---|---|---|
| First pan, dev build: time its events took | 5.5 to 6.5 s | 4.7, 5.5 s |
| First pan: passes | 8 to 11 | 0 |
| First pan: frames a second | 28 to 34 | 39, 36 |
| First pan: a frame's cost, 90th percentile / longest | 60 to 100 / 250 ms | 42 / 77 ms (one run had a frame of 520) |
| A frame where the cull box moves, APP (`bun run measure`) | 195 ms | 29 ms |
| Pan back over loaded data: frames a second, longest gap | 47 to 50, 205 to 260 ms | 54, under 100 ms |
| Load, while tiles arrive: longest frame | 265 to 400 ms | 63 to 70 ms |
| Load: from the last tile until every feature is made | 7.4 to 8.0 s | 6.2 to 6.8 s |
| `bun run compare`, first pan: frames a second | 24.9, 27.4, 26.3 | 32.5, 35.5, 39.1 |
| `bun run compare`, first pan: time its events took | 6.1, 5.6, 5.6 s | 4.4, 4.1, 3.9 s |
| `bun run compare`, pan back: frames a second, longest gap | 43 to 49, 222 to 339 ms | 50 to 56, 59 to 139 ms |

At Staten Island a frame where the cull box moves went from 63 to 9 ms of APP, and in Seattle from
15 to 9. (Rapid 2.5.7's first pan in Užice, live: 25 frames a second, 5.2 s; `main`'s: 12, 11.4 s.)

**Checked against a full pass**, in Užice: after the load, and after each of eight pans in all
directions (12 moves of the cull box, with tiles arriving during the first ones), a full pass
changed nothing that was shown. No frame of any of it was a pass.

### The vertices that aren't drawn

A zoom, a filter and a change of style still need the pass, so its own cost matters. Half of it
was the vertices: 223,044 of the 296,274 entities in Užice's cull box, of which 33,324 are drawn.
Each one was asked about by the filter (which asks its ways), put in a `Map`, and tested for
being worth drawing, on every pass.

- **`OsmNode.vertexKind(graph)`** says what a node is to its ways, in one memoized answer:
  `'tagged'` (it has interesting tags), `'structural'` (untagged, but its ways end or intersect
  there), `'shape'` (it only gives its way its shape), or `null` for a point. The first two are
  what the layer called an interesting vertex: they're drawn from effective zoom 16. A shape
  vertex is drawn only while it's related to what's selected, hovered or being drawn.
- **The pass leaves the shape vertices out** right after the spatial index returns them (the
  `vertexkinds` step), before the filter or anything else is asked about them. Below zoom 16 it
  leaves the structural ones out too. The tagged ones stay whatever the zoom, because
  `FilterSystem.filterScene()` counts the ones it hides for the footer: the counts are the same
  as before.
- **The related vertices are added back** once the pass knows what's related
  (`_addRelatedVertices()`): the nodes of what's selected or hovered, if they're in the cull box
  and not hidden.
- **Arrivals pass them by too.** Three quarters of a tile that arrives is shape vertices, and
  each was sorted and asked about. `_renderArrived()` skips a shape vertex that isn't related and
  has no feature (`_isIdleVertex()`), looking at up to 8,000 for each chunk of 1,000 it draws.
- **The zoom for vertices is the map's effective zoom**, which grows with the latitude, so a
  view that only moves north or south can cross it. That used to be noticed at the next pass, and
  a pan has no passes now. The layer notices it on a kept frame, and remembers the tagged and
  structural vertices in the cull box as having arrived (`_checkVertexZoom()`).

| The OSM layer's pass, ms | Before | After |
|---|---|---|
| Seattle | 11.5 | 9.5 |
| Staten Island | 37.2 | 24.5 |
| Užice | 181 | 134 |
| Užice: the frame of a jump in zoom (APP) | 262, 286 | 210, 227 |
| Užice: every feature drawn again as after a zoom, first frame (APP) | 246 | 187 |

(Medians from `bun run measure --fresh` and a zoom of half a level, one build after the other,
from tapes.) In Užice the steps went from gather 12, filter 48, classify 30, vertices 41 to
gather 13, vertexkinds 19, filter 15, classify 15, vertices 21; polygons, lines and points are
as they were (26, 17, 8).

**Checked against the build before:** in Užice, after a pass in eleven situations (nothing
selected; a road of 358 nodes, a building of 151, a shape vertex selected; three filters hidden,
and a hidden road selected; all of those below zoom 16), the two builds show exactly the same
features, in the same containers, with the same classes, and the filter counts the same hidden
features. The checks of work done without a pass still find no differences (after a load and
eight pans, 64 changes of mode, 110 edits, 74 hovers).

### A zoom without a pass

A zoom or a rotation changes how every feature is drawn, not which features there are. But the
frame of a zoom did the whole pass (210 to 330 ms of APP in Užice), because that's where each
feature was put in line to be drawn again and placed in its tile's container.

- **The frame says why it changed.** `frame.changedFor()` is true after a zoom, as before.
  `frame.requestedFor()` is true only when a redraw was asked for. When the first is true and
  the second isn't, the data is what it was.
- **The OSM layer keeps its cull box through `dirtyTransform()`** (the other ways of marking
  features dirty still forget it, so they still mean a pass). On the frame of the zoom it
  follows the box to its new size as it does for a pan (`_moveBox()`): it hides what the new
  box doesn't reach, and looks up what it grew over.
- **What stays is remembered as having arrived.** Its features go through the `render…()`
  functions again a batch at a time, in view first, on that frame and the next ones. That's
  the pass's work for a zoom (a place in line to be drawn, a line's details for the new zoom),
  spread over the frames that draw the features again anyway. The features that hid themselves
  for being too small at the old zoom are included.
- **Crossing a whole zoom level moves every feature to another tile's container**, a whole old
  tile at a time (`_retile()`). Three ways were tried in Užice:
  - *As each feature is drawn again:* Pixi rebuilds the containers at both ends on every frame,
    40 to 100 ms of DRAW each, for 30 frames.
  - *All at once on the frame of the zoom:* 100 ms of APP to move them and 150 ms of DRAW for
    one rebuild of everything. That frame was 250 to 420 ms.
  - *A whole old tile at a time:* the old container is emptied in one go and removed, and the
    new ones are rebuilt once, or a few times. `_findOldTiles()` lists the containers of the
    other zoom on the frame of the zoom, in view first, and each frame takes at least four, and
    more when it has time left after drawing. Meanwhile a feature that's drawn again stays in
    its old tile (`_setTile()`), and old and new tiles are drawn side by side. The features that
    are bigger than a tile at one of the two zooms only move at once (`_placeLarge()`), so that
    the `large` containers are rebuilt once. That frame is 80 to 140 ms.
- **Following the box looks nothing up for a feature whose own shape is still in the box**
  (most of them). That took the `box` step of a zoom frame from 30 to 35 ms to about 10 at
  z16, and it's the step that decides how often a zoom gets a real frame (below).
- **What's related is worked out again** on that frame: which vertices and midpoints are
  shown depends on the zoom.

| Užice, from the tape (two runs each) | Before | After |
|---|---|---|
| Jump of half a level: the zoom frame, APP + DRAW | 210 + 16, 227 + 21 | 56 to 65 + 9 to 21 |
| ..longest tick | 200, 217 ms | 50 ms (one run: 483, a garbage collection) |
| ..until everything is drawn again | 1.3, 1.4 s | 1.5 s (one run: 1.9) |
| Eased zoom of a whole level, in: the costliest zoom frame, APP + DRAW | 499 ms | 118, 142 ms |
| ..out | 445 ms | 80, 82 ms |
| ..until everything is drawn again, in / out | 2.1 / 1.6 s | 2.5 / 2.1 to 2.2 s |
| Wheel-like zoom (60 steps of 0.02): zoom frames, median APP | 226, 231 ms | 34 to 50 ms |
| ..the costliest zoom frame | 466 to 492 ms | 79 to 114 ms |
| ..frames drawn while it zooms | 5 | 7, 8 |

Everything is drawn again 0.1 to 0.5 s later than before: the pass's work and the move
between tiles are still done, in smaller pieces between and after the drawing.

**What's still long during a zoom isn't the zoom.** Across sixteen zooms, the frames that cost
more than 150 ms were not zoom frames. They were six frames of 250 to 710 ms, and a trace
shows 230 to 650 ms of garbage collection on the main thread inside each (see "Seen on the
way"). That's where the ticks of 450 ms in some runs come from.

**A zoom gets a real frame every 110 to 250 ms**, and the CSS transform scales the last one in
between. `FramePacer` waits twice what a zoom frame cost before the next, as for any frame
with layer work, and a zoom frame costs 55 to 100 ms. Before, it was every 450 ms or more.

**Labels wait for the drawing** (Bryan, Nov 20: they're placed around the points and
vertices, so those have to be there first). They're placed when nothing in view is waiting:
no feature to draw again, none to make, and nothing that arrived and hasn't been looked at
(`numWaitingInView`; the last was missing while arrivals and zooms were drawn without a pass,
so labels could be placed before the vertices of a tile that had just arrived). A point that
appears later still pushes a label out of its way on the next placement (`gatherAvoids()`).
(Until Nov 20 that function made a box for each map tile of points, not for each point: it
walked the children of the points' container, which are tiles since section 12. It finds the
features wherever they are now, and leaves the ones that are waiting to be drawn for later.)

**Labels are still placed in one frame**, after the features in view are drawn: 37 to 55 ms
in Užice. About half is `gatherAvoids()` asking Pixi for the bounds of every point
(`getBounds()`), a quarter placing the points' labels. They're gone from the zoom until then.

**Checked against a full pass**, in Užice: after jumps and eased zooms in and out across a
whole level, rotations, a wheel-like zoom with a road selected, and a pan followed by a zoom,
a full pass changed nothing that was shown, and no frame was a pass. An e2e test does the same
on the small test map.

### What still asks for a pass

- **Anything that marks the whole layer dirty:** a filter, the styles, the language.
- **A redraw request without a layer.** A few are left: `Context.setDebug()`, the lasso, the
  systems that change how everything looks.

And the pass itself, for when it's needed. In Užice it's 134 ms with nothing to do:

- **The features, 71 ms:** for each of the 84,606 that are shown, finding it by an ID made from
  a string, checking its data and its classes, and noting that it was seen (`polygons`, `lines`,
  `points`, `vertices`). On the frame of a zoom these steps take 130 ms: every feature is put in
  line to be drawn again, and the points are placed in their tiles again.
- **The vertices that aren't drawn, still about 30 ms:** the spatial index returns them (most
  of `gather`), and each is asked for its kind (`vertexkinds`: 80 ns each, for the entity's type,
  the check that graphs agree about it, and the memo). To get under that, the index would have
  to keep vertices apart from the features, and the layer reach the ones worth drawing through
  their ways.
- **`entity.geometry(graph)` twice** for what's left (once to filter, once to classify), and a
  `Map` entry per entity to sort them: 30 ms.
- **Following the box** (the `box` step) is 5 to 19 ms for a pan in Užice and 12 to 24 for a
  zoom. After a pan, the spatial index says what the box left behind (the parts of the old box
  that the new one doesn't cover), as it says what the box moved over; nodes are asked for
  their location, so that moving over them doesn't build their geometry. After a zoom every
  feature that stays is walked, to be drawn again. Most of what's left is the index's answer
  for the part moved over, which includes every vertex there.

### Seen on the way

- **Užice uses 2.4 GB of JavaScript heap** after one load (the limit is 4.4). The debug Chrome's
  tab crashed once during this work, after about twenty loads of it and several CPU profiles.
  Not looked into.
- **Merging a tile is the longest thing in a pan now.** `EditSystem._mergeEntities()` took 80 to
  134 ms for each of the dense tiles (10,000 to 15,000 entities), on the main thread and outside
  any frame: 0.9 s of a 5 s pan, and its longest gaps (159 ms twice). The gaps of 400 to 700 ms
  that some runs still show aren't frames or merges; garbage collection is the guess.
- **A major garbage collection stops the page for half a second** (Nov 19, traced during
  zooms; section 13 has what was done about it). In 55 s of zooming in Užice there were six, and each long frame that wasn't a zoom
  frame had one inside it: 230 to 650 ms of collection work on the main thread, in frames of
  250 to 710 ms. (The trace's `MajorGC` event is only the last 35 to 50 ms of it; the rest is
  in the `V8.GC_…` events around it, which the first look below didn't count.) Minor
  collections took another 2.5 s of the 55, a few ms at a time. Drawing every feature again
  makes a lot of garbage, and the live heap is 2.1 GB. Both are worth going after: fewer
  objects made per feature drawn, and a smaller heap.
- **The rare long frame of a selection or a hover comes with a major garbage collection**
  (Bryan's guess, then traced). Now and then one takes 140 to 430 ms without a pass, one to
  three in 64 changes of mode. It isn't the selection: the same one takes 8 to 40 ms the next
  time, and the first time after a load. In a trace of 64 changes of mode, the three slowest
  frames (141, 176 and 218 ms) each had a major collection end inside them. The pause itself is
  21 to 27 ms, so the rest of those frames isn't accounted for yet. The live
  heap is 2.1 GB after each collection, and marking it runs all the time: 2.5 s of 5 ms steps
  on the main thread in 27 s, and another 1.8 s of minor collections (the check itself makes a
  lot of garbage, so real use has less of both). A smaller heap is what would help.
- **Loading a place marks entities as edited.** `ValidationSystem` tries fixes on a scratch
  graph and commits it (`crossing_ways`, `outdated_tags`), and a commit tells every graph of the
  lineage that answers about those entities can't be shared anymore
  (`Graph._markTopologyChanged()`). After loading Užice that's 1,438 entities nobody edited,
  whose memoized answers (`geometry()`, `vertexKind()`) are worked out on every call. Small
  today; it grows with the data that's loaded.

## 13. Garbage collection

Looked at Nov 19, in Užice. Once a zoom no longer did a pass, the long frames left were
collections: every frame over 150 ms in sixteen zooms that wasn't a zoom frame had one inside it.

### What a collection costs, and when it comes

- **A major collection takes 400 to 650 ms of the main thread**, nearly all of it marking
  (`V8.GC_MC_INCREMENTAL`): 390 ms with 2.2 GB alive, 540 to 610 with 3.2 GB. V8 does the
  marking in steps of up to 5 ms, between other work when it can. But it starts when the heap
  has grown by about a gigabyte, and while a zoom is being drawn the page allocates so fast
  that the steps have to run back to back to finish in time. Then they land in one or two
  frames, which take half a second.
- **A page can't ask for a collection, or put one off.** There's no API for it. V8 collects
  in idle time by itself when the page lets the main thread rest. What a page decides is how
  much garbage it makes (how often a collection comes, and how hurried it is) and how much is
  alive (how long the marking takes).
- **Minor collections** take 4% of the time while zooming (1.8 to 2.5 s in 46 to 55 s), a few
  ms each.

### What was alive: 2.27 GB after a load, and 3 GB after some zooms

Sampled from the start of a load (`HeapProfiler.startSampling`), then asked what's still alive:

| After the load | MB | |
|---|---|---|
| OSM data, as merged | 764 | 301,243 entities, 2.5 KB each. A node is 1.3 KB: its `GeometryPart` keeps the location three times (original, world, local), each with an `Extent` |
| The OSM layer's features | 800 | 106,762 features, 7.5 KB each. Pixi's `Container` objects alone are 285 MB: a point is three of them (container, marker, icon) |
| What Pixi built to draw them | 230 | instructions, batches, buffers |
| The rest | 470 | presets, the spatial indexes, imagery, strings |

**After sixteen zooms it was 2.96 GB, and 3.06 after sixteen more.** Two things:

- **Pixi keeps what it built for an object until the object is destroyed**, or until its own
  collector finds it unused a minute later (`gcMaxUnusedTime`). `PixiFeaturePolygon` made new
  stroke `Graphics` on every redraw and only removed the old ones (`removeChildren()`), and
  replaced its mask's geometry without destroying the old one. Line markers and viewfields were
  removed the same way. So everything drawn in the last minute stayed alive: 550 MB after
  those zooms (the heap fell to 2.5 GB after 100 idle seconds). Now each is destroyed where
  it's replaced.
- **A polygon kept its full geometry while it showed a `lowRes` sprite, or nothing.** Zoom in
  and out once, and every building had a fill, a mask and strokes it didn't show: 240 MB.
  Now `update()` clears what the level of detail doesn't show.

After the same zooms the heap is now 2.34 GB, and 2.37 after sixteen more. That's also the
distance from the limit (4.4 GB), where the tab crashed once.

### What was allocated: 350 MB a second while zooming

Sampled with what was collected included (18.1 GB in 51 s). The biggest, and what was done:

| | Share | |
|---|---|---|
| Pixi building lines and polygons in DRAW (`buildContextBatches`) | 34% | Left. `buildLine` and its `round` joins and caps are most of it: a quarter of everything allocated is line vertices |
| `lineToPoly()`: the buffer around every line and ring, for its hit area and halo | 19% | **Gone.** `BufferHitArea` keeps what's needed to work it out, and does so when the pointer is inside the line's box, or for a halo |
| The labels layer's two walks over every feature, on every frame | 6 to 8% | **Gone.** `for (const [id, feature] of map)` made an array per entry |
| Pixi's `syncShader` (the `unsafe-eval` polyfill Rapid needs for its CSP) | 5% | Left. A `for…in` over the shader's groups on every draw call; it's Pixi's code |
| Tile containers: a label string and a tile for every feature drawn | 4% | Left |

| Sixteen zooms in Užice | Before | After |
|---|---|---|
| Allocated | 18.1 GB | 13.7 GB |
| Major collections | 6 in 55 s | 3 in 46 s |
| ..main thread in each | 530 to 650 ms | 420 to 480 ms |
| Minor collections | 2.5 s | 1.8 s |
| Heap after them, collected | 2.96 GB | 2.34 GB |

So the half-second stalls are half as frequent and a quarter shorter. They're still there.

### Keeping less alive (Nov 19)

Marking takes as long as there is to mark, so the next thing was the 2.27 GB after a load.

- **A node's `Geometry` is built when it's first asked for** (`OsmEntity.geoms`). It was 1.2 KB
  of the 1.4 KB a node takes, and four nodes in five only give a way its shape, which the way
  builds from their locations. What looked at every node now asks for less: the spatial index
  for `node.worldCoord()`, validation for `graph.extent(node)`, which answers from the location.
  Of 243,565 nodes in Užice, 49,153 have a geometry after a load: the ones that are drawn.
  (This is "slim nodes" in `design/graph-geometry.md`, without moving the coordinates.)
- **A `GeometryPart` of a way took 3.1 KB before anything read it**, 2.3 KB of that for the
  closures and accessors of its lazy products (hull, centroid, pole of inaccessability, area,
  surround, flat), made for every part. They're getters on two classes now (`LocalFrame`,
  `WorldFrame`): a part of five coordinates takes 1.5 KB.
- **A polygon feature makes its Pixi objects for the level of detail it's drawn at.** It made
  a sprite, a fill, a mask with its source, and a container of strokes for every polygon. Of
  the 36,000 around the view at z16, 1,900 are drawn in full and 12,000 as a sprite; the rest
  are too small to draw. Now `update()` makes what the level needs and destroys the rest.

- **The other features, the same way** (smaller: their objects are mostly ones they draw).
  A point's icon sprite is made when its style has an icon; two points in three around the
  view have none (vertices). A line's casing `Graphics` is made from zoom 16, for a style whose
  casing can be seen: the photo and data layers' lines have none. A label already made its
  display object when it was first drawn. Every feature also made a copy of the default style
  before it got its own; they share the defaults now until one is assigned (a label never is).
  Together 30 MB of the heap after a load.

| Užice | Before | After |
|---|---|---|
| Heap after a load, collected | 2.26 GB | 1.69 GB |
| ..the OSM data in it | 764 MB | 434 MB |
| ..what polygon features hold | 357 MB | 111 MB |
| Heap after sixteen zooms | 2.34 GB | 1.94 GB |
| A major collection while zooming: main thread | 420 to 480 ms | 340 to 400 ms |
| ..how often | every 12 s | every 15 s |
| From the last tile until every feature is made | 6.1 to 6.8 s | 5.6 s |

Screenshots of Seattle, Staten Island and Užice (z16 and z18) differ from the build before by
no more than two loads of one build differ from each other (dashes start at another phase).

### What's left

- **A major collection every 15 s of zooming, of 340 to 400 ms.** Each zoom replaces what Pixi built for every
  feature, and what's replaced has lived long enough to be in the old generation: a gigabyte
  of it every two or three zooms. Less per feature would mean fewer collections (the line
  builder of section 4 would say how many vertices a line needs; round joins on a line 2 px
  wide make most of them).
- **1.7 GB alive.** Still the reason marking takes a third of a second. By size: the OSM
  layer's features (about 520 MB; every feature has a full copy of its style, 51 MB in all,
  where features of one kind could share one; a Pixi `Container` is 0.7 KB before anything is
  drawn, and a point is two or three of them), the OSM data (434
  MB; a way's part keeps its coordinates three times as arrays of pairs, where `Float64Array`s
  would take a quarter), and what Pixi built for drawing (235 MB).
- **V8 marks in idle time when there is any.** After a load the scheduler's queues keep every
  tick busy for another 25 s (`backlog/rendering.md`). Whether that keeps collections from happening at
  the quiet moments wasn't measured.
- `design/profiling.md` has the plan for a profile of the heap by kind of object, which this
  section didn't do (a snapshot of 2 GB is a risk to the tab).

## 14. Label placement

Written Nov 20, after `pixi-8.23` merged. All seven steps are built and merged (PR #11; see "What
was built" and "Order of work"). What's still open is under "Open questions".

### Words used here

- **Avoid:** a place where no label may go, because something is drawn there that a label would
  cover: a pin, a vertex.
- **Label space:** the coordinates labels are placed in. It's the screen, minus an offset that
  moves with the map, so a pan changes nothing in it. A new zoom or rotation makes a new label
  space, and everything is placed again.
- **Placement:** working out where a feature's label goes (`placeTextLabel()`,
  `placeRopeLabel()`). It's arithmetic and lookups, with no drawing. Showing the labels that
  are in view (`renderLabels()`) is a separate, cheap step, and stays as it is.

### What happened

Bryan loaded Manhattan and panned south: labels lay over the pins in some places, and other
places had no labels at all. `gatherAvoids()` made its boxes from the children of the points'
container, which were the features until section 12 split them into a container per map tile.
After that it made one box per tile, wherever the tile's points were at that moment.

Fixed on this branch: it walks down to the containers that belong to a feature, and skips a
feature that's waiting to be drawn (it isn't where it will be yet). A DOM test and an e2e test
check that every point in view has a box and that no label is over a point.

**With that right, the cost shows.** Užice at z16:

| | |
|---|---|
| Avoid boxes in the index | 53,298 |
| Features tried for a label, labels placed | 3,338, 119 |
| The frame that places everything, after a load or a zoom | 100 to 130 ms |
| ..of which Pixi's `getBounds()` for each pin | about a quarter |
| Every frame of a pan | 5 to 6 ms |

The pan's 5 to 6 ms is three walks: twice over every feature in the scene (who has
`_labelDirty`; who has no label yet), and once over every point (who has no box yet). They
find nothing, on most frames.

### What placement needs, and what it doesn't

- **It needs the features to have been drawn in APP.** A point's position, its marker and its
  scale are set in `update()`. That's what Bryan's rule protects: labels are placed around the
  points and vertices, so those have to be there first.
- **It doesn't need DRAW.** Nothing it reads comes from what Pixi put on the screen.
  `getBounds()` works from the containers' transforms. So a third pass after DRAW would wait
  for something placement doesn't use.
- **So "LABEL" is work that follows APP's, with its own budget:** a list of features that
  need placing, worked through at the end of APP while the frame has time, and on later
  frames when it hasn't. Layers don't have to say which pass draws them. In Performer's
  terms it's a stage of the application's own, fed by what APP produced, not a draw.

### The design

**1. A feature says when it has been drawn. Nobody walks the scene to find out.**

`_labelDirty` is set when something about a feature changes, which is before it's drawn again
(Bryan: "maybe we are setting this flag too early"). The labels layer then looks at every
feature on every frame to find the flags. Turn it around:

- When a feature's `update()` finishes, and when it's shown, hidden or destroyed, it tells the
  scene: `scene.featureChanged(feature)`. The scene keeps the IDs in a set.
- The labels layer takes that set and nothing else. A frame in which nothing was drawn has
  nothing to place, and costs nothing.
- `_labelDirty` stays as the feature's own note that its label is out of date. What changes is
  when the labels layer hears of it: at the draw, not at the change.

**2. Points mark themselves in a grid as they're drawn. No boxes in the index.**

`PixiScene` owns the label space and an **avoid grid** over it (it already owns the world
containers and the cull box, which are the same kind of thing: where things are, for every
layer).

- The grid is label space cut into cells of a few pixels. Each cell holds a count of the avoids
  that cover it. Marking a pin adds one to the cells under it, a dozen array writes. Taking it
  away subtracts. A label fits where every cell under it is zero.
- The cells are kept in blocks (say 64 by 64 cells in a typed array), made when first written
  to, in a map by block. The map can be panned any distance, and a cloud of points fills each
  block once, however many points there are.
- A point marks itself at the end of `update()`, from what it has just set: its position, its
  marker's size, anchor and scale. The scene gives it the transform from world coordinates to
  label space, worked out once a frame. No `getBounds()` (except for a point with viewfields,
  see "Decided"), and no list of containers to look in: whatever draws a point that labels
  should avoid marks it.
- Each feature remembers the cells it marked (four numbers), so that it can unmark them when
  it moves, is hidden or is destroyed.
- A new zoom or rotation empties the grid (`scene.dirtyTransform()`). Every feature is drawn
  again after that anyway, and marks itself again.

Labels stay in the spatial index, with their boxes: there are a hundred of them, and a label
has to be found again by its feature.

**3. A pin that lands on a label takes the label away.** That's today's rule (a tile arrives,
and a junction turns out to matter). To keep it cheap, placed labels mark a second count in the
same cells. Marking a pin looks at that count, which is nearly always zero; only when it isn't
does it ask the index which label is there, and put that feature back on the list.

**4. Placement takes the list in parts.**

- Each frame, after the layers have rendered: sort what's on the list (in view first; then
  points, lines, polygons, as now), and place while `frame.hasTime()`, with a small minimum.
  What's left waits, and the layer reports it (`numWaiting`), so another frame follows.
- **The gate stays:** nothing in view is placed while features in view are waiting to be
  drawn or made (`frame.waitingInView`). With marks made at the draw, a label placed too early
  would be taken away again by rule 3, so the gate isn't needed to be right, only not to flicker.
- A frame the user asked for (`frame.urgent`) places everything on its list, as now.

### What it should cost

| Užice, z16 | Now | Expected |
|---|---|---|
| A frame of a pan with nothing new | 5 to 6 ms | under 0.5 ms |
| Avoids after a load or a zoom | 53,000 boxes made and indexed in one frame | marked as each point is drawn, a fraction of a microsecond each |
| The longest frame of placement | 100 to 130 ms | the frame's budget (6 to 24 ms) |
| Until every label in view is placed | one frame after the drawing | a few frames after the drawing |

The last row is the price: labels come in over a few frames, where they came all at once.

### What was built (Nov 20: steps 2, 3, 4 and 7)

`AvoidGrid` (`modules/pixi/lib`), `PixiScene.avoidGrid`, `updateLabelSpace()`, `worldToLabel()`
and `avoidHit()`, `AbstractPixiFeature.labelAvoid` and `updateAvoid()`, and
`PixiLayerLabels.resolveAvoidHits()`. `gatherAvoids()` and its boxes are gone. What turned out
differently from the plan above:

- **Cells are 2 px.** Labels placed after a load in downtown Seattle, where a box for each pin
  gave 232: 208 with cells of 2 px, 219 with 1 px (four times the blocks and the writes).
  Užice: 117 against 119.
- **A point's own cells are set aside while its label is placed.** Its label goes right next
  to it, and with cells every place tried touched the point's own mark: 104 labels in Seattle
  before this.
- **Labels are compared with each other by their boxes, as before,** in the spatial index,
  which holds only labels now (435 boxes in Užice, where it held 53,723). Cells kept two
  labels further apart than they need to be. Labels mark the grid too, but only so that a
  point can tell cheaply that it's being drawn over one.
- **The transform has to be this frame's.** `origin.getGlobalTransform(m, true)` returns the
  one cached at the last render: marks were off by one step of a pan.
- **A frame is asked for when a point lands on a label** after the frame's placement
  (`numWaiting`), or the label would stay there until something else drew a frame.
- **The label debug view (`context.setDebug('label')`) shows the avoids in red again,** one
  box for each feature that has marked cells (`renderDebugAvoids()`, from `feature.avoidCells`).

| Užice, z16 | Boxes | Grid |
|---|---|---|
| The frame that places everything after a zoom | 104 to 132 ms | 28 to 30 ms |
| The longest labels frame of a load | 122 to 130 ms | 39 to 44 ms |
| A frame of a pan (median) | 4.9 to 6.3 ms | 1.1 to 1.4 ms |
| Boxes in the labels' index | 53,723 | 435 |

Checked in Užice after a load, a zoom in to where viewfields are drawn, two rotations, a zoom
back out and pans: every drawn point in view is marked where it's drawn, and none is under
another feature's label. The e2e test does the same on the small map, turned and zoomed too.

### What was built (Nov 20: step 5)

A feature tells the scene when it's drawn again, hidden, shown, given another label or
destroyed (`PixiScene.featureChanged()`), and the labels layer looks at those features only
(`takeChangedFeatures()`, kept in `_pending` until a frame places). After a zoom or a reset
it looks at every feature once (`_placeAll`). A frame of a pan in Užice went from 1.1 to
1.4 ms to 0.1 ms (median); the frame that places everything after a zoom is 26 ms.

- **A class doesn't mark the label out of date** (`setClass()`, `unsetClass()`). The feature
  is drawn again and says so, the labels layer finds `labelDirty` false, and leaves the label.
- **That wasn't enough for a hover.** A hovered way gets its vertices and midpoints drawn, and
  those were avoids: in downtown Seattle 30 hovers took 189 labels away and moved 89. Now the
  layer says which of them are **handles** (`RelatedIDs.handleIDs` in `PixiLayerOsm`: related
  to what's selected or being drawn, not to what's only hovered), and only handles and the
  vertices that are always drawn get `labelAvoid`. The same 30 hovers move nothing. A hovered
  way's vertices can be under a label until the way is selected; then the label moves.
- **A feature that found no room is tried again when room is made.** With the walk, every
  unlabeled feature was tried in every placement. Without it, a way that lost its label to
  the vertices of a selection never got one back. So the layer keeps the features that got no
  label with the box where it would have gone (`_unplaced`), and puts them back on the list
  when something is freed there: an avoid is hidden, moved or destroyed
  (`PixiScene.avoidFreed()`), or a label is taken away. Past 64 freed boxes in a frame they're
  compared as one box around them all.
- A label that moved for a selection stays where it went when the selection ends, as decided.
  Of the labels a selection takes, one in a few doesn't come back afterwards, because another
  label took its place in the meantime.
- Not done: a selected way with many vertices often has no run between its handles that's
  long enough, so it has no label while it's selected. See "Open questions".

### What was built (Nov 20: step 6)

The features that are ready for a label go on a queue (`PixiLayerLabels._queue`), and each
frame places what it has time for (`_placeQueued()`): the features in view first, and of
those the points, then the lines, then the polygons. It stops when `frame.hasTime()` says no,
after a minimum of 25 features, and reports itself waiting so that another frame follows.

- **No labels while the zoom or rotation is changing.** Every label is taken away when
  either changes, so during a pinch or a turn the labels placed between two steps only flashed
  (Bryan saw it as a flicker; frames that the gesture asked for placed everything at once,
  whatever the time). Now placement waits until zoom and rotation have stayed the same for
  150 ms (`SETTLE_MS`), urgent frames too. Checked with 60 small steps of each, a short pause
  in the middle: no label at any step, all of them 0.4 to 0.8 s after the last one in Seattle.
- **A frame the user asked for places what changed in it, not the whole queue.** An edit's own
  labels are there at once; a queue left over from a zoom still goes by the time.
- **The gate is as planned:** nothing but the user's own change is placed while features in
  view are waiting to be drawn.
- In Užice after a zoom, labels come in over four to seven frames of 2 to 8 ms each, inside
  the frame's budget (24 ms for APP when nothing else is going on), where one frame took 26 to
  44 ms. They're all there about 0.4 s after the zoom, 0.15 s of which is the wait.

### Order of work

Each step is measured with the label check (every point in view avoided, no point under a
label) and against the table above, and can ship on its own.

1. **The fix** (done on this branch): `gatherAvoids()` finds features, skips undrawn ones.
2. **(Done.) The avoid grid, by itself:** a class with `mark`, `unmark`, `isFree` and `clear`, and unit
   tests. No Pixi in it.
3. **(Done.) The scene owns the label space and the grid.** The offset that `PixiLayerLabels` works out
   each frame moves to the scene, with the transform from world coordinates.
4. **(Done.) Points mark themselves; `gatherAvoids()` and its boxes go.** Placement asks the grid.
   Compare the labels placed before and after at the test places: they'll differ a little
   (cells are coarser than boxes), and that needs a look, not just a count.
5. **(Done.) `scene.featureChanged()` replaces the walks.** A class change doesn't place the
   label again, and neither do the vertices of a hovered way.
6. **(Done.) Placement in parts,** with the gate, and not while the zoom or rotation changes.
7. **(Done, with step 4.) Labels mark their cells; a pin on a label takes it away** (rule 3). Until this step the
   index is asked for every new pin, as today. Only the label that's hit moves.

### Decided (Bryan, Nov 20)

- **Which points are avoids: as today.** Everything in the `points` group (OSM, the Rapid
  datasets, custom data) and the selected vertices. Photo and QA markers aren't. With points
  marking themselves it becomes a property of the feature, set by its layer.
- **A point's viewfields are part of its avoid.** A label for a railway shouldn't cover the
  viewfields of the signals along it. Viewfields keep their direction on the ground, so their
  box in label space changes as the map rotates; that's why the first version used Pixi's
  `getBounds()`, which gives what's drawn. So: a point without viewfields marks its marker's
  box from arithmetic, and a point with viewfields asks `getBounds()` at the end of its
  `update()`. Few points have them, and the answer is right by construction.
- **A label stays where it is unless something is drawn on top of it.**
  - A hover or a selection changes a label's color, not its place. Today `setClass()` marks the
    label out of date, the label is taken away and placed again, and it can land somewhere
    else, which is what makes labels jump under the pointer. A class change is to reach the
    label as a new tint, and nothing else.
  - A selected way gets vertices and midpoints, which are avoids, and its label may be under
    one. That label has to move (the handle has to be reachable), and Bryan wants a selected
    way to keep a label. But only the labels that are hit move, each to the nearest place that
    fits, and the others aren't touched. When the selection ends, a label that moved stays
    where it went: moving back would be a second jump.

### Open questions

- **A selected way's own label.** Bryan wants a selected way to keep a label. Its vertices and
  midpoints are avoids, and a short segment has no room between them, so the label is often
  gone while the way is selected (as before this work). It could be let through for the
  selected way's own handles, drawn beside the way, or shown some other way (the sidebar
  has the name).

- **Order between frames.** Within a batch, points are placed before lines, so line labels
  fit around point labels. Across batches a line's label can be there first. Today has the
  same thing between tiles that arrive. If it shows, a point's label could take a line's
  label away, as a pin does.
- **Cell size.** Measured: 2 px (see "What was built"). Seattle still places a tenth fewer
  labels than with boxes, and 1 px only gets half of that back, so part of it isn't the cells.
  Not found what.
- **Between frames?** Placement touches no GL, so it could be a scheduler task and not the
  tail of APP. The tail of APP is simpler and has the frame's deadline; revisit if labels
  hold frames back.

### Notes for whoever builds it

- **The check that matters** is `test/e2e/rendering.test.js`, "gives every point in view a box
  for labels to avoid, and puts no label over a point". It reads the avoid boxes from the
  spatial index, so step 4 has to change how it asks (the grid), not what it asserts. Add to
  it: a rotated view, a point with viewfields, and a hover that leaves every label where it was.
- **Label space under rotation.** The labels' group undoes the stage's rotation, so label
  space is the unrotated screen, and a point's place in it is its world coordinate through
  `origin`'s transform and then the offset (`_labelOffset` in `PixiLayerLabels.render()`, with
  a long comment on why the offset is what it is: keep that). Work the transform out once a
  frame, after `GraphicsSystem._app()` has positioned `origin` and before the layers render.
- **A point is drawn at a size on screen, not in the world:** its container counter-scales
  and counter-rotates (`PixiFeaturePoint.updateStyle()`), so its marker's box in label space
  is the texture's size times the marker's scale and the 0.8 or 1.0 of the zoom, placed by the
  anchor. Pins are anchored at the bottom, circles in the middle.
- **Unmark before marking again.** A point that's drawn again has usually not moved. Compare
  the cells first and do nothing if they're the same.
- **Measure in Užice from the tape** (`bun run compare … --tape`, section 11), and look at the
  labels at Seattle too, where there's room for them: the number placed should not drop.
- **Rules that apply:** `modules/pixi/AGENTS.md` (find features by `container.__feature__`,
  not by depth; destroy what's replaced; no object per feature in a loop over all of them).

## 15. Where this could go

Written Nov 22, after Bryan asked what we'd do differently if the renderer were started over.
It's a direction and an order of work. **Every step of the order is built and measured**
(the "What was built" parts below) but step 7, which was skipped. What the direction says
beyond those steps isn't built, and none of that is measured except where another section is
named.

**The short answer: keep the frame, change the unit of work.** APP, CULL and DRAW, the scheduler,
the deadline, and drawing only when something changed all hold up (Unreal's render thread and
Bevy's extract step are the same stages on other threads). The part of Performer we haven't built
is its load management: lowering the level of detail when a frame runs over. That's the filter in
[`filter-system.md`](filter-system.md) section 6.

What has dated is one JavaScript object and one Pixi object for every feature. Most of what's left
in sections 12 and 13 is the price of those objects on the main thread: 1.7 GB alive, a collection
of 340 to 400 ms every 15 s of zooming, Pixi's line builder making a quarter of a zoom's garbage,
212 ms of DRAW to build 7,000 new features.

### Words used here

- **Builder:** plain code that turns a line's coordinates into typed arrays. No Pixi in it, so it
  can run in a unit test or a worker.
- **Stroke mesh:** the triangles that draw a line (a casing, a stroke, an area's outline).
- **Outline:** the ring around a line at a distance from it, or inside an area at a distance from
  its edge. The partial-fill band, a halo and a label's path inside an area are made from outlines.
- **Static tier:** the features nobody is touching, which is nearly all of them.
- **Editing tier:** the features that are selected, hovered, drawn or dragged. A handful.
- **Range:** the part of a tile's buffers that holds one feature's vertices.

### What the other map renderers do, checked (Nov 22)

For years people have suggested moving iD, and then Rapid, onto Mapbox GL or MapLibre. The attempts
failed on making geometry editable. Bryan's recollection of why was checked against the source of
MapLibre GL JS 6.19, Mapbox GL JS 3.37, mapbox-gl-draw, Placemark, terra-draw and deck.gl's editable
layers, and against what their authors wrote. Read, not run: every number below is quoted from an
issue or a pull request.

**How a GeoJSON source reaches the GPU** (both libraries):

1. The data goes to a worker. Mapbox still sends it as a `JSON.stringify` of the whole source
   (200 ms for 200 lines of 4,500 coordinates each, maplibre-gl-js#106). MapLibre stopped in 5.13
   (Nov 2025) and walks and clones the objects instead, which is still in proportion to the data.
2. The worker cuts it into tiles (geojson-vt), encodes each tile, and builds each tile's vertex
   arrays: lines are tessellated and polygons triangulated there.
3. The arrays are transferred back without a copy, and uploaded when the tile is next drawn.

Vertices are 16-bit integers on a grid of 8,192 units that belongs to the tile. A line's width is
applied in the vertex shader, so a zoom inside one zoom level needs no new vertices; crossing a
whole level means new tiles from the worker. The only path that doesn't go through the worker is a
custom layer, where the application brings its own buffers and shaders.

**What a change costs:**

| | The unit that's sent | What's built again |
|---|---|---|
| `setData()`, both libraries | The whole source | Every tile of the source in view |
| MapLibre `updateData()` (3.0, 2022) | A whole feature | Until 5.11 every tile; until 5.20 the whole index |
| ..since 5.20 (Mar 2026) | A whole feature | Every tile in view inside the feature's box, old and new |
| Mapbox `updateData()` with `dynamic: true` (3.4) | Whole features | The tiles the features touch, from an index without simplification |
| `setFeatureState()` | Nothing (main thread) | That feature's range of the paint arrays; the buffer is uploaded again |

- **The smallest change is a whole feature.** Move one vertex of a forest or a river, and every tile
  in view that its box covers is cut, encoded and tessellated again, in the worker, and shown a
  frame or more later. That's as Bryan remembered it, for exactly the features OSM is full of.
- **MapLibre has improved a lot for small features among many.** Moving one point among 100,000
  took 500 to 700 ms on 5.17; on 5.20 a user reported it 20 times faster than 5.7 at zoom 10
  (maplibre-gl-js#4364). No number is published for dragging a vertex of a large polygon; the
  benchmarks are all points.
- **Feature state can't change geometry,** nor dashes, patterns, caps or joins: only color, opacity,
  width, gap width, offset and blur.

**What the editors built on them do:**

- **mapbox-gl-draw** keeps two sources: "hot" for the features that changed since the last frame,
  "cold" for the rest. Each frame of a drag is a `setData()` on hot with the whole dragged feature
  and a point for each of its vertices and midpoints. Cold is set again in full whenever a feature
  moves between the two, which its maintainers named as the main cost (mapbox-gl-draw#329, #332).
  Still open: under 10 frames a second while dragging on a 4K screen (#1132), and trouble with
  lines of thousands of vertices (#1383).
- **Placemark** does the same: the selected feature in an `ephemeral` source, its handles in
  another, everything else in a third. deck.gl was only ever used for the vertex dots and the
  lasso, and was removed in Aug 2026. Its `docs/performance.md` lists as the first bottleneck:
  "Updating MapLibre GL JS with new data. Specifically: sending new values across the postMessage
  boundary, and generating new tiles in geojson-vt." Tom MacWright also tried cutting tiles on the
  main thread (`@placemarkio/fast-source`: "trades off smoothness for latency"; it needed a custom
  build of the library). He didn't consider it solved: "Products end up either sacrificing some
  data-scalability (like Placemark) or sacrificing some edibility"
  ([2024](https://macwright.com/2024/01/09/scalable-editable-geo)).
- **terra-draw** sets all the features of a geometry type again, once a frame.
- **deck.gl's editable layers** build on the main thread, and a change of data builds every
  feature's buffers again unless the application arranges otherwise.
- **Felt** draws the base map with MapLibre and what the user edits in a layer of its own, in
  Canvas 2D, drawn from scratch on every frame.

**What that says:**

- **Nobody who edits through a tiled source has made large features fast.** Everyone arrives at the
  split between a few hot features and many cold ones. The split is right. What it's built on
  isn't, for an editor.
- **The GPU buffers and the worker aren't the problem.** Three things about how they're used are:
  1. *Features are cut into tiles,* so a change has to find and redo each piece.
  2. *The worker is the only way to the screen,* so even one small feature waits for a round trip.
  3. *Moving a feature between cold and hot rebuilds cold,* since a source is the unit.
- **Rapid's renderer doesn't have these three, and shouldn't acquire them.** A feature is drawn
  whole, in one tile's container (or `large`), and what changed is drawn again in the same frame.
  That's why editing works here. What Rapid lacks is the other half: cheap drawing for the features
  nobody is touching.

### The design this points to

Two tiers and one builder. It's hot and cold with the three problems above left out.

- **Features stay whole.** A tile is where a feature is kept and culled, not something it's cut
  by. A river is one run of vertices in one tile's buffers, or in `large`.
- **One builder, run in two places.** For the editing tier it runs on the main thread, in the frame
  of the change, as drawing does today. For the static tier it runs where there's time: in the
  scheduler's batches first, and in a worker if measurements ask for it. Typed arrays cross to and
  from a worker without a copy. It's the same code, so the two tiers look the same.
- **The static tier is a few meshes per tile,** not a display object per feature: the stroke meshes
  of a tile's lines of one class in one pair of buffers, each feature with its range. Widths are in
  screen pixels and applied in the vertex shader, so a zoom changes a number and builds nothing.
  (Today a zoom draws every feature again, because widths are in world units.)
- **The editing tier is what we have now:** a display object per feature, built again whenever it
  changes. A drag changes the ways that share the dragged node, usually one to four.
- **Moving a feature between tiers touches only its range.** To take it out of the static tier,
  its range is hidden (its indices are zeroed, and that part of the buffer is uploaded). To put it
  back, the range is written again in place if it has as many vertices as before, as after a move.
  If it has more, it goes at the end of the tile's buffers, and the tile is packed again when
  there's time. No tile is rebuilt because one feature was touched.
- **Approximate while it moves, exact when it rests.** What's costly to build exactly (a partial
  fill's band, a large area's triangles) can be drawn roughly during a drag and built properly
  when it stops. The frame's deadline already works this way for features that are waiting.
- **Hover and selection are drawn in the editing tier.** They're a handful of features, so they
  don't need per-feature state in a shader.
- **The pointer finds features through the spatial index** (`editor.waySegments()`, and the
  distance from the pointer to a segment), since a static feature has no display object to hit.
  That's in `backlog/rendering.md` already, and the static tier can't be built before it.
- **Pixi stays** for what it's good at: the WebGL state, textures and the atlas, sprites, text,
  the UI overlays, and the editing tier. A `Mesh` with our own shader is drawn on its own, which is
  what we want for a tile's mesh: Užice's 61,000 features were 2,056 draw calls and 7 ms of GPU
  (section 6), so draw calls aren't what to save.

**Not part of it:** a rewrite in Rust (the garbage is the problem, not JavaScript's speed, and
typed arrays fix it in either language; WebAssembly is for single hot routines such as offsetting,
when a profile asks), WebGPU (the cost is building geometry, not drawing it), and MapLibre as the
renderer (above).

### The line builder

It has two products, from one walk along the line:

- **A stroke mesh that doesn't know its width.** Each vertex is a point on the centerline, a
  direction to push it out along (longer at a miter), and its distance along the line. The
  position on screen is `point + direction × half the width`. So one mesh serves every zoom and
  every width. At first that sum is done on the CPU, into a `MeshGeometry` that Pixi batches: a
  zoom rewrites the positions in place, with no new arrays. Later the same arrays go to a shader
  that does the sum. The distance along the line is the texture coordinate for dashes
  (section 5): one stroke per line, with joins, and patterns of four values.
- **An outline at a distance,** as rings. A halo needs it for a selected feature, a label for its
  path inside an area (`PixiLayerLabels`, 12 px in), and the partial-fill band for every area
  (section 4, option B). The band is the hard one: where an area is narrow or its segments short,
  the offset ring folds over itself and has to be cleaned up.

A hit area needs neither: whether the pointer is within a distance of a line is a sum over its
segments, with no polygon (`geomStrokeContains()`, step 4).

It's plain geometry, so it goes in `modules/geo/`, with unit tests (two points, repeated points,
a turn of 180°, a closed ring, a sliver, segments shorter than the width) and a run over seeded
random lines, as `graph_model.test.js` does for `Graph`.

### What was built (Nov 22: step 2, and step 1 outside the browser)

`modules/geo/stroke.ts`, on the `linebuilder_refactor` branch. (Step 3, below, draws with it.)

- **`geomStrokeMesh(coords, options)`** builds the mesh: butt, square and round caps; bevel, miter
  and round joins; open lines and rings. It writes into scratch arrays and copies the result
  out, so a line costs three typed arrays and nothing else. The mesh says how it was built
  (`cap`, `join`, `closed`), so whoever holds one can tell whether it's still the one it needs.
- **`geomStrokePositions(mesh, halfWidth, out)`** and **`geomStrokeUVs(mesh, halfWidth, perUnit,
  out)`** work out where the vertices are, and their texture coordinates, for a width. Both write
  into an array they're given.
- **A vertex is 7 numbers:** its point on the line, its direction away from it, the distance along
  the line and how much further along the vertex is (so a dash pattern runs straight along each
  edge of a segment, and isn't sheared at a corner), and its side.
- **A round join or cap is 10 slices for a half circle,** in proportion to the turn (`roundSlices`).
- **A corner that turns less than about 16° is a miter on both sides,** whatever join was asked
  for: 2 vertices that both segments share. The difference from a round join is under 1% of the
  half width. Traced curves are mostly such corners.
- **The inside of a sharper corner is the one thing that depends on the width.** While the line
  is narrow enough, both segments end where their inside edges cross, and nothing is covered
  twice. When that crossing would be past the end of the shorter segment (Pixi's rule too), each
  segment keeps its square end and they overlap. The triangles are the same in both cases: three
  vertices have a second place to be, and the half width from which to use it (`fallbacks`).
  A shader can make the same choice with a `step()`.
- **A miter is two vertices on each side** (added with step 3): the segments run on to the tip
  outside and to the inside miter inside, as Pixi's do. Two and not one, because each segment
  counts its own distance to get there, for dashes. One triangle fills what opens when the inside
  vertices move back. It was six vertices at first, half again what Pixi makes for a building.

**Tests** (`test/unit/geo/stroke.test.js`): the cases by hand, and three checks over seeded random
lines, 200 by default (`STROKE_SEEDS=5000` passes too). They test against the definition, not
against Pixi: a round stroke covers every point within half a width of the line, nothing further
away, and on a line that doesn't come near itself, every point once. Ten deliberate mistakes in the
builder were each caught.

**Against Pixi's `buildLine`,** in Bun, on every way of the three tapes (lines, and the outlines
of areas), each as one stroke 5 px wide. Median of 5 runs. This is the line builder alone, not
the rest of what Pixi does to draw a `Graphics`.

Round caps and joins (the style defaults):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Ways, and their nodes | 5,700, 35,844 | 20,491, 169,706 | 50,252, 415,059 |
| Pixi at z14: vertices a node, ms | 45.9, 16 | 33.7, 50 | 37.2, 143 |
| ..z16 | 25.8, 10 | 19.9, 33 | 21.7, 95 |
| ..z18 | 15.7, 7 | 13.0, 25 | 14.0, 69 |
| ..z20 | 10.7, 6 | 9.6, 18 | 10.1, 53 |
| `geomStrokeMesh`, once for every zoom | 7.1, 4 | 6.2, 15 | 6.3, 35 |
| ..positions for a new zoom, ms | 0.4 | 2 | 6 |
| ..the meshes | 10 MB | 42 MB | 101 MB |

- **Pixi makes 20 to 26 vertices for each node at z16, and 34 to 46 at z14,** and makes them again
  at every zoom. The mesh has 6 or 7, once: a zoom in Užice is 6 ms of sums where it was 95 ms of
  building, and no new arrays.
- **It's the round joins and caps.** With butt caps and miter joins Pixi makes 2.9 to 4.2 vertices
  a node at z16 and the mesh 2.8 to 3.0, in about the same time.
- **Most inside corners overlap at z16 and below, at this width:** 46% in Seattle, 75% at Staten
  Island, 67% in Užice (10%, 7% and 37% at z18). OSM's corners have short segments: a turn of 90° in
  a line 5 px wide needs 2.5 world units of each, about 4 m. It only shows on a translucent line,
  and Pixi's rule gives the same.
- What Pixi built in the app (which features, at which widths, casings included) is counted
  below, with step 3.

### What was built (Nov 22: step 3, and the rest of step 1)

A line's casing and stroke, and each ring of an area's outline, is a **`LineMesh`**
(`modules/pixi/lib/LineMesh.ts`): a Pixi `Mesh` that draws a stroke mesh at a width.

- **`setStroke(strokeMesh, halfWidth, dashTexture, dashLength)` does only what changed.** A new
  stroke mesh gets a new array of positions. A new width (every zoom, in world units) is worked
  out in the array the mesh has, and Pixi is told that the buffer changed. Nothing is built.
- **A feature builds a stroke mesh when its line, cap or join changes,** and not for a zoom, a
  hover or a restyle (`PixiFeatureLine._drawPart()`). It knows the line is the same by its
  `GeometryPart`: data is immutable, so a line that changed is another part.
- **A casing and its stroke share one stroke mesh** when they have the same cap and join (the
  style defaults do): one set of triangles and indices, two arrays of positions.
- **A line that ends where it starts is built as a ring.** It gets a join there, where it had two
  caps on top of each other, and its dashes run on around.
- **Always batched** (`batchMode = 'batch'`, set once). A `Graphics` is batched only under 200
  vertices, so long lines were each a draw call with a shader switch.
- **Dashes are a texture that repeats along the line** (`PixiTextures.getDashTexture()`): one
  repeat of the pattern, 1 texel high, 4 texels to the pixel, white where the line is. The color
  and opacity come from the mesh. `DashLine` drew each segment as a stroke of its own with a
  texture matrix, so a dashed line had no joins; now it has the joins its style asks for.
- **A line that isn't dashed has no texture coordinates of its own.** They'd all be zero (one
  texel of `Texture.WHITE`), so such lines share one array of zeros.
- **Frame stats count triangles** (`draw.triangles`, the `tris` column of `bun run measure`):
  everything in Pixi's instruction lists, from the sizes of its batches.

**What the lines of a view are made of** (casings and strokes of the OSM layer after a load;
Pixi's count is read from what it built for each `Graphics`):

| | Seattle z17.5 | Staten Island z16.5 | Užice z16 | Užice z18 |
|---|---|---|---|---|
| Lines shown, and their nodes | 2,020, 7,863 | 1,837, 23,210 | 21,370, 104,835 | 6,550, 34,022 |
| Casing vertices, before and after | 171,656 → 58,727 | 325,438 → 106,571 | 1,711,664 → 481,759 | 375,400 → 147,892 |
| Stroke vertices | 67,136 → 32,183 | 224,056 → 95,545 | 606,574 → 464,060 | 163,618 → 133,141 |
| ..both, for each node | 30.4 → 11.6 | 23.7 → 8.7 | 22.1 → 9.0 | 15.8 → 8.3 |
| Lines drawn outside a batch | 48 → 0 | 490 → 0 | 1,197 → 0 | 182 → 0 |
| Outline vertices (areas drawn in full) | 19,974 → 28,289 | 84,706 → 102,850 | 261,574 → 285,094 | 168,854 → 189,541 |
| Outlines drawn outside a batch | 1 → 0 | 94 → 0 | 371 → 0 | 142 → 0 |

Casings are where Pixi's round joins cost most. Strokes fall less, because many are dashed, and a
dashed stroke was already butt-ended segments. Outlines (butt caps, miter joins) have about a
tenth more vertices than Pixi's: the mesh has two vertices on each side of a corner where Pixi
has one, for the dashes.

**Sixteen zooms in Užice** (the script of section 13; one run of each build):

| | `Graphics` | Lines as meshes | ..and outlines |
|---|---|---|---|
| Allocated | 13.3 GB | 7.2 GB | 6.6 GB |
| ..by Pixi building lines and polygons (`buildContextBatches`) | 5.3 GB | 1.1 GB | 0.6 GB |
| Frames over 120 ms | 5, up to 442 ms | 7, up to 145 ms | 4, up to 130 ms |
| Minor collections (in sixteen more, traced) | 483, 1.8 s | 237, 0.75 s | 204, 0.62 s |
| Major collections (the same) | 3 | 3 | 6 |
| Heap after a load, collected | 1,628 MB | 1,470 MB | 1,469 MB |
| ..after sixteen zooms | 1,745 MB | 1,554 MB | 1,476 MB |
| ..after sixteen more | 1,798 MB | 1,629 MB | 1,478 MB |

- **A zoom allocates half of what it did,** and the heap no longer grows over zooms: nothing is
  replaced, so there's nothing for Pixi to keep until its collector comes around.
- **The stop condition wasn't met.** A `Mesh` and its geometry per line hold less than the
  `Graphics` they replace: 159 MB less after a load in Užice. What Pixi built in DRAW for every
  `Graphics` (its vertices as arrays of numbers, 8 bytes each) is gone, and the stroke meshes and
  positions that replace it are typed arrays, half as many vertices.
- **The long frames that are left are the frames of a zoom itself,** 125 to 130 ms each (65 of APP
  and 60 of DRAW), as before. In the traced run of the old build, three of the six long frames
  had 105 to 186 ms of the collector's work in them; the four of the last build had 2 to 4 ms.
  That build had six major collections where the others had three, none of them in a long frame,
  and I don't know why there were more. It's one run of each, and collections don't come on a
  schedule: the amounts allocated are the numbers to trust.
- **A `LineMesh` is 1.9 KB before it has a line** (the `Mesh`, its geometry and three buffers;
  71 MB for 38,000 of them in Užice). That's the cost per object that step 6 removes.

**`bun run measure`** on the three tapes (`--fresh`, 9 frames a mode, boundaries hidden):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Redraw: APP, DRAW (ms) | 11.9, 2.1 → 9.2, 1.6 | 32.4, 3.0 → 24.5, 0.9 | 141.8, 6.8 → 117.2, 1.8 |
| ..draw calls | 1,687 → 1,619 | 1,434 → 684 | 3,437 → 1,197 |
| ..shader switches | 64 → 2 | 652 → 56 | 2,086 → 132 |
| ..triangles | 192,939 → 156,454 | 563,141 → 444,187 | 1,819,394 → 1,484,476 |
| A pan's frame: DRAW | 2.1 → 1.9 | 4.3 → 1.2 | 7.2 → 1.9 |
| After a zoom: the first frame's DRAW | 21.2 → 8.3 | 5.8 → 4.3 | 7.2 → 2.5 |
| ..until every feature is drawn again | 217 → 151 ms | 259 → 184 ms | 1,304 → 720 ms |

- **DRAW is a third of what it was in the dense places.** The masks are most of what's left to
  draw one at a time (step 5): Seattle has 1,336 mask instructions, and 1,619 draw calls.
- **GPU time didn't clearly change:** 22 ms in Užice with either build when it's measured alone.
- **A pan's APP in Užice is the labels layer** (5 to 9 ms in the frames after the cull box moves,
  in both builds). It read 1.1 ms in the run before and 6.1 after, because of where the run was
  in its queue, not because of the lines.

**The heap and zoom numbers above were taken with landuse hidden** (found with step 4, below:
a filter left on in the debug Chrome). They compare like with like, but the whole scene is 4%
more features: step 3's build allocates 7.4 GB over sixteen zooms there, and holds 1,517 MB.

**Screenshots** of Seattle, Staten Island and Užice (z16 and z18), and of a tunnel and a closed
line at z19.5: 0.15 to 1.1% of the pixels differ from the build before. Where I looked (the
parts that differ most), it's the dashes: they start at another phase and their ends are sharper.
Round joins at 10 slices, translucent strokes (tunnels are drawn at 0.5) and corners look the
same. The renderers `webgl1` and `webgpu` draw them too (one view of each).

**What changed that someone might notice:**

- **With `renderer=canvas`, the map is blank.** Pixi's canvas renderer has no mesh pipe, and it
  doesn't skip a mesh: the first frame that updates one throws (`validateRenderable` of
  `undefined`), and so does every frame after it. I reported this as "lines and outlines aren't
  drawn" at first, from a screenshot of the last frame that had worked; step 5 found the rest.
  The option stays as it is (Bryan, Nov 22, on the first report): it was an experiment, nobody
  relies on it, and meshes on canvas are Pixi's to add.
- **Dashed lines have joins and caps now,** the ones their style asks for: round joins by
  default, and butt caps in all but a few of the dashed styles. A cap is at the end of the line,
  not of each dash.
- **A frame can switch shaders zero times** (the e2e test of the WebGL counters expected at least one).

**Tests:** `test/dom/pixi/LineMesh.test.js`, more in `PixiFeatureLine.test.js` and
`PixiFeaturePolygon.test.js`, and an e2e test that zooms the real app and checks that every line
and outline is batched, kept its stroke mesh and its array, and moved.

### What was built (Nov 22: step 4)

**A line is hit by its distance from the pointer.** `LineHitArea` (it was `BufferHitArea`) asks
`geomStrokeContains()`: is the point within half the line's width and 5 pixels of the line? It's
a sum over the line's segments, done only for a point inside the line's box. There's no polygon to
build, and a zoom changes one number, so a feature keeps its hit area and calls `set()`.

- **It's round** at a line's ends and corners, where the polygon was cut square and beveled. Of
  4,800 points on a grid, the same feature is hit at all but 10 in Seattle and 38 in Užice: a line
  that now reaches around its corner or past its end, over what was hit there before. (Loading
  the same build twice differs at 1 point.)

**The builder's second product, an outline at a distance:** `geomStrokeOutline(coords, distance,
{ closed, cap, join })` in `modules/geo/stroke.ts`. One ring around an open line; one outside and
one inside a closed one, told apart by the ring's area. Each side is walked corner by corner. The
outside of a corner gets a miter, a bevel or an arc. The inside is one point, where the edges of
the two segments cross.

- **It has no cleanup, and that's the limit of it.** Where a segment is shorter than the crossing
  needs, the outline doubles back and leaves a loop. Where a curve is tighter than the distance,
  or an area narrower than twice the distance, it crosses itself. That's what the code before it
  did too (Pixi's `buildLine`, walked back into a path by `lineToPoly()`), and it's step 5's
  first job: a partial fill's band shows every fold, a dashed halo few of them.
- **Three rules for the inside of a corner, measured on 3,000 random lines that bend gently**
  (steps of 1 to 5, turns of up to 34°, distances of 0.5 to 8.5):

  | Rule | Lines with a loop | Loop's length, in distances (median) | |
  |---|---|---|---|
  | Stop at half the shorter segment | 122 | 0.55 | A notch towards the line wherever it wiggles |
  | Two corners that share a short segment meet where their bisectors cross | 39 | 0.46 | Notches too, fewer |
  | Go to the crossing anyway (built) | 547 | 0.07 | No notches. 90% of the loops are under 0.23 |

  The first two never fold along a segment, and look worse: a notch can be as deep as the
  distance, and a loop of 0.07 distances is half a pixel in a halo. So the count of loops isn't the
  measure; I drew them (the pictures are in the session's scratchpad, not in the repo). The built
  rule has one limit: a sharp corner whose segments are too short goes no further than 2
  distances from the corner.

**Drawn from it:**

- **Select halos** of lines, polygons and points, and **the lasso**: `drawHalo()` and
  `drawRings()` in `modules/pixi/helpers.ts` draw each ring as a dashed `LineMesh`, in a container
  that keeps its meshes from one call to the next. A halo's rings are its feature's outline at
  the distance a click reaches, with round corners and ends, as the hit area has.
- **The path of a label inside an area** (`PixiLayerLabels.labelPolygons()`): the inside ring,
  12 pixels in.

**Gone:** `lineToPoly()` and `lineToPolygon()` (250 lines), `lib/DashLine.ts` (549 lines) and its
texture cache. Nothing of ours calls Pixi's `buildLine` anymore.

**What changed that someone might notice:**

- **A halo is rounder and a little brighter.** It follows corners in arcs, not bevels, and it's
  as opaque as its style says (0.9): `DashLine`'s texture drew it at about 0.81. Around tight
  curves it's tangled, as before, a little less.
- **A selected polygon that's drawn as a sprite has a halo** (around its real shape). It had one
  only if it had been drawn in full before, at the distance of that zoom.
- **A click a few pixels past the end of a line hits it.** A vertex is usually there, and on top.

**Measured** (one run of each, except where it says):

| | Step 3 | Step 4 |
|---|---|---|
| A hit test in Seattle, mean of 4,800 points | 0.30 ms | 0.28 ms |
| A hit test in Užice | 8.4 ms | 7.4 ms (two runs) |
| Užice, sixteen zooms: allocated | 7.4 GB | 7.3 GB |
| ..heap after a load | 1,517 MB | 1,519 MB |
| ..heap after sixteen zooms, and sixteen more | 1,523, 1,525 MB | 1,524, 1,525 MB |
| ..minor collections | 240 (728 ms) | 247 (717 ms) |
| `bun run measure`, Užice: redraw APP, every feature redrawn after a zoom | 117 ms, 720 ms | 120 ms, 717 ms |

- **Nothing moved but the code,** which is what was expected: section 13 had already made the hit
  shapes lazy, and halos are a handful of features. `bun run measure` draws the same scene in
  all three places (same triangles, draw calls and masks).
- **A hit test in Užice is 8 ms, and it's Pixi's walk** over 107,000 features. In a profile
  (of step 3's build), 60% of the time is `EventBoundary.hitTestRecursive` itself and 12% the
  `visible`, `renderable` and `worldTransform` getters it reads; every `contains()` together is
  under 1%, and the rest isn't JavaScript. That's what a pointer move costs before anything is
  drawn, and it's what the spatial index is for (step 6).
- **Step 3's heap and zoom numbers were taken with landuse hidden.** The debug Chrome had that
  filter on, left from an earlier session, and I didn't see it: 102,510 features where the whole
  scene has 106,801 (892 areas drawn in full, not 1,880). All three of step 3's runs had it, so
  its comparison stands, but its numbers (6.6 GB, 1,469 MB) aren't the whole scene's. The table
  above is the whole scene, with step 3's build measured again beside step 4's.
  `bun run measure` sets its own filters, so its numbers weren't affected.

**Tests:** unit tests of the outline and of the distance test in `test/unit/geo/stroke.test.js`,
with seeded lines (5,000 with `STROKE_SEEDS`): a round outline has inside it what's within the
distance of a gentle line and nothing else; an outline of any cap and join is closed, finite and
within reach; the distance test agrees with a plain distance. DOM tests of `LineHitArea`, of
`drawRings()` and `drawHalo()`, and of the halos and hit areas of lines, polygons and points, and
of a polygon's label path. Two e2e tests: a click 5 pixels beside a road selects it and draws
its halo that far out, and a shift-drag draws the lasso and selects what's inside. Twenty ways
of breaking the new code were each caught by a test.

### What was built (Nov 23: step 5)

**The trial that was asked for first: Clipper2, or code of our own.** The data is every partial
fill in the three views: 334 in Seattle (5,776 nodes), 124 in Staten Island (20,442) and 167 in
Užice (30,484). Shrinking each by 32 pixels, the costly part, outside the browser (Bun, the best
of five runs, with mitered corners):

| Library | Seattle | Staten Island | Užice | Gzipped | |
|---|---|---|---|---|---|
| `clipper2-ts` 2.0.1-19 | 6.4 ms | 46 ms | 74 ms | 18 KB | A TypeScript port that follows Clipper2. **Chosen** |
| `clipper2-wasm` 0.4.0 | 3.3 ms | 19 ms | 29 ms | 96 KB | Needs `'wasm-unsafe-eval'` in our CSP, and starts asynchronously |
| `clipper-lib` 6.4.2 (Clipper 1) | 7.9 ms | 49 ms | 83 ms | 26 KB | Last released in 2019 |
| `clipper2-js` 1.2.4 | 9.5 ms | 291 ms | 243 ms | 19 KB | Another answer than the others (8,700 points where they have 1,127) |

- **It's right.** For each fill, 40 random points: in the band if and only if inside the area
  and within 32 pixels of its edge, and in no two triangles. Of 25,000 points, 4 disagree, at
  the tolerance of an arc.
- **Code of our own isn't worth writing.** The cleanup is a sweep over all the edges, which is
  what Clipper is, and 18 KB buys the years of corner cases behind it. What it costs in garbage
  is 1 to 9 MB for all the fills of a view (a zoom allocates 400 MB there).
- **Most partial fills have no middle.** 241 of Seattle's 334, 84 of Staten Island's 124 and 140
  of Užice's 167 are narrower than 64 pixels everywhere: the band is the whole area. Each had a
  stencil mask all the same. And most of Clipper's time went to finding that out (12 ms for a
  relation of 2,375 nodes): the fills that do have a middle take 12, 16 and 18 ms in all, from
  the rings to the triangles (in V8, mitered; round corners add a third).
- **What masks cost now is draw calls, not time.** With every area filled whole, which is the
  most that removing masks can save, DRAW is 0.1 to 0.4 ms less and the draw calls 45 to 77%
  fewer. Step 3 had already taken the lines out of the frame's cost.

**`geomAreaBand(rings, width)`** in `modules/geo/band.ts` is the band as polygons: the area
without its middle, where the middle is the area shrunk by the width (`inflatePaths`, cleaned up
by Clipper). It returns `null` when there's no middle.

- **The area is the outer ring minus its holes,** whichever way the rings go around and wherever
  the holes are. A forest in Užice has a "hole" as large as its outer ring and mostly outside it;
  taken as given, the band was the whole view.
- **Its inside edge is round** around a corner that points into the area: the band is everything
  within the width. I tried miter and bevel: they're 30% cheaper, and they look blocky where a
  wood's edge wiggles.
- **A polygon's `inradius`** (`GeometryPart`: how far its pole of inaccessibility is from its
  edge) says whether it has a middle without asking Clipper. `polylabel` finds the pole to within
  1 unit, once per polygon; Clipper is asked when the band is narrower than that radius plus 1.

**`PixiFeaturePolygon` draws the band with its fill:** the band's polygons, each with its holes
cut out, in the `Graphics` that drew the whole polygon before. The mask, its `Mesh`, and the
`Graphics` it was built from are gone, and so is our call to Pixi's `buildContextBatches`.

- **The band is kept** while the polygon and the width are the same (a hover or a new style
  draws again without either changing). A zoom works it out again.
- **A click hits the band,** as it hit the mask: Pixi's `Graphics` knows its holes.
- **One `cut()` for all of a polygon's holes.** A second `cut()` also cuts the fill before it
  (Pixi looks back two instructions), which a band in several pieces has.

**Measured** (`bun run measure` on the tapes, step 4 → step 5, and with every area filled whole
for comparison):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 1,619 → 385 (376) | 684 → 279 (263) | 1,197 → 672 (663) |
| Stencil mask instructions | 1,336 → 0 | 496 → 0 | 668 → 0 |
| Triangles | 156,454 → 132,621 | 444,207 → 345,600 | 1,484,476 → 1,333,339 |
| Graphics outside a batch | 1 → 6 | 28 → 36 | 66 → 71 |
| DRAW | 1.4 → 1.3 ms | 0.9 → 0.7 ms | 2.0 → 1.8 ms |
| GPU | 6.2 → 4.9 ms | 6.2 → 6.2 ms | 23.9 → 19.7 ms |
| Every feature redrawn after a zoom | 150 → 149 ms | 182 → 167 ms | 717 → 683 ms |

- **The offsetting doesn't show in a zoom.** It replaces Pixi's stroke for the mask, and it runs
  for a sixth to a third of the fills.
- **Sixteen zooms in Užice** (one run, the whole scene): 7.3 → 6.9 GB allocated, of which
  `geomAreaBand()` is 217 MB (the masks' `buildLine` was 226 MB, and is gone). The heap after a
  load is 1,519 → 1,511 MB, and 1,525 → 1,512 MB after thirty-two zooms. (The trace of
  collections came back empty for this run, so there's no count of those.)
- **A hit test costs what it did** (0.27 ms in Seattle, 7.4 in Užice). The feature that's hit
  changed at 8 of 4,800 grid points in Seattle and 11 in Užice. The ones I looked at were hits
  on a mask's stray triangles, 35 to 51 units inside an area whose band is 11 wide, and the
  forest above, which is hit along its edge now.
- **The bundle** is 68 KB larger minified (5.07 → 5.14 MB), 18 KB gzipped.
- **Screenshots:** 0.1 to 0.7% of the pixels differ from step 4, at the inside edges of bands
  (round now, without the spikes a beveled stroke left) and at that forest.

**What changed that someone might notice:**

- **A band's inside edge is smooth.**
- **An area with rings that OSM got wrong** is filled as its outer ring minus its holes.
- **Nothing else:** an area with no middle looks as it did under its mask.

**Tests:** `test/unit/geo/band.test.js` (squares, holes near the edge and in the middle, a hole
that sticks out, and seeded random areas checked point by point against the definition: 2,000
with `BAND_SEEDS`), the `inradius` in `GeometryPart.test.js`, partial fills in
`PixiFeaturePolygon.test.js`, and an e2e test that no area fill mode leaves a stencil mask, a
band that fills its middle, or an area with a middle that's filled whole. The e2e test of
pixijs#12437 moved from the mask to a `LineMesh` (it fails with `'auto'` batching, as it should).
Sixteen ways of breaking the new code were each caught by a test.

### What was built (Nov 23: step 6, the first two parts)

Step 6 is the static tier for lines. Two of its parts are built: the pointer finds the OSM
layer's features through the spatial index, and the lines are drawn in batches with a shader of
our own. A line still has a feature with a container, which the last part is about ("What's
left of step 6", below).

**The pointer.** Pixi's hit test asks every interactive container in the scene, on every pointer
event. Now the OSM layer finds its own features (`PixiLayerOsm.hitTest()`), and Pixi's walk skips
the layer's containers. How it's put together is in [`scene.md`](scene.md) section 2.

- **The spatial index says which features to ask.** `editor.entitiesInBox()` for a box around
  the pointer, and then the features of those entities (`_dataHasFeature`): a few dozen, of
  Užice's 107,000.
- **Each feature answers as it did to Pixi** (`AbstractPixiFeature.hitTest()`): its hit area, or
  what it draws, by Pixi's rules for one container (`containerHit()` in `helpers.ts`). The one
  drawn on top wins (`drawOrder()`), also against what Pixi found in the other layers. So this
  changes how the feature is found, not which one: the same feature as Pixi's hit test over the
  whole scene at every one of 86,400 points (a grid of 4,800 in Seattle and in Užice, in nine
  states each: two zooms in and out, rotated, wireframe, full fill, a way selected).
- **The box is as large as the furthest any feature can be hit from its geometry.** Each feature
  says how far that is when it draws (`hitReach`: a line 5 pixels beyond its casing, a pin to
  the top of its marker), and the layer keeps the largest. A fixed 48 pixels found 1,672
  entities for a pointer in Užice at zoom 16, three quarters of them vertices that aren't
  drawn; 16 pixels find 222, and the features there need 14.

| One pointer event (hit test, ms) | Seattle z17.5 | Užice z16 | Užice z17 | Užice z18 |
|---|---|---|---|---|
| Pixi over the whole scene | 0.28 to 0.30 | 8.0 to 8.7 | 5.9 | 2.7 |
| Through the index | 0.023 | 0.07 to 0.08 | 0.11 | 0.06 |
| ..of which Pixi, over the other layers | 0.004 | 0.007 | 0.005 | 0.004 |

**Lines in batches.** `LineBatchMesh` (`modules/pixi/lib/LineBatchMesh.ts`) is one `Mesh`, with a shader
of our own, for the casings and strokes of many lines. The OSM layer has one for each level,
road class and map tile of zoom 14 (`_lineBatch()`), and gives each line feature its batch. A
line feature in a batch has no `LineMesh`: its casing and its stroke are two runs of vertices in
the batch's buffers, copied from its stroke mesh.

- **A vertex is 56 bytes:** the point on the line, how far the vertex is from it for a half
  width of 1 (and the second place it has at an inside corner, with the half width that's from),
  the distance along the line, and how the line is drawn: width in pixels, color, opacity,
  dashes.
- **The shader does the sum that `LineMesh` does on the CPU** (`point + offset × half width`),
  from four numbers the layer sets on every frame (`LineBatchShader.setView()`): what a pixel is in
  world units, how much narrower lines are at this zoom, whether casings are drawn, wireframe.
  So a zoom changes nothing in any batch, and every line gets its new width in the same frame.
  (Before, each line was drawn again over the frames after a zoom.)
- **Dashes are made in the fragment shader** from the distance along the line, so a batch needs
  no texture and one draw call serves any mix of patterns. A vertex has room for two dashes and
  two gaps of up to 255 whole pixels, which every pattern in Rapid's styles fits; a line with
  another gets `LineMesh`es.
- **The order is what it was:** a line's casing, then its stroke, then the next line's. Batches
  are drawn just below their class's containers, which still hold what a line's feature draws
  itself (oneway arrows).
- **A line that changes is written where it was** if it has as many vertices as before, and that
  part of the buffer is sent to the GPU. Otherwise it goes at the end, and the batch packs
  itself when half of it is unused.
- **A hidden line stays where it is, with an opacity of 0 in its vertices,** which the shader
  draws nothing for. (First it was left out of the index buffer, which had to be built again
  for every batch at the edge of the view whenever the cull box moved: 7 ms more DRAW on those
  frames in Užice.)
- **The shader is written twice,** in GLSL and in WGSL. WebGL 2, WebGL 1 and WebGPU all draw it
  (looked at in Seattle).

Užice at zoom 16 has 83 batches for 21,370 lines: 36,964 casings and strokes, 945,819 vertices
(53 MB, in buffers with room for 64 MB).

**Measured** (the three places from their tapes; lines as a mesh each → in batches, in the same
build, labels on, alternating, two runs of each):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 385 → 296 | 279 → 242 | 672 → 495 |
| DRAW, nothing changed | 1.3, 1.3 → 1.3, 1.4 ms | 0.8, 0.8 → 0.9, 0.8 ms | 1.9, 1.7 → 1.4, 1.4 ms |
| DRAW, a pan frame | 1.9, 1.6 → 1.6, 1.7 ms | 1.1, 1.0 → 1.4, 1.2 ms | 2.0, 1.9 → 1.9, 1.8 ms |
| A frame that moves the cull box, APP + DRAW | 21.0, 19.3 → 16.6, 18.7 ms | 18.1, 16.9 → 16.3, 16.1 ms | 24.8, 26.1 → 24.7, 22.8 ms |
| GPU | 4.8, 4.9 → 3.9, 5.1 ms | 6.2, 6.5 → 6.4, 6.6 ms | 17.1, 19.7 → 20.4, 19.6 ms |
| Every feature redrawn after a zoom | 148, 149 → 134, 147 ms | 195, 183 → 202, 185 ms | 696, 711 → 683, 667 ms |

- **Fewer draw calls, and little else.** A quarter fewer in Seattle and Užice, and 0.4 ms less
  DRAW on a frame in Užice. The rest is inside what two runs differ by. Step 3 had taken the
  lines out of a zoom's cost already (a `LineMesh` moves the vertices it has), so what batches
  could still save was objects, not time.
- **The heap after a load in Užice is 1,442 MB** (1,511 with step 5's build), and 1,451 after
  thirty-two zooms (1,512). That's the 37,000 `LineMesh`es and their geometry, less the batches'
  buffers. Sixteen zooms allocate 6.8 GB (6.9), with one major collection in 34 s.

- **A drag costs what it did.** Moving a middle vertex of the line with the most nodes on each
  of 60 frames: 0.7 ms of APP and 1.2 of DRAW in Seattle (92 nodes; 0.8 and 1.6 with meshes),
  2.5 and 1.8 in Užice (886 nodes; 2.4 and 2.1). So there's no editing tier yet: every line is
  in a batch, also the one being dragged.
- **A zoom allocates about what it did:** the lines stopped making garbage in step 3. New in
  the profile: 80 MB in Pixi's `syncShader`, which sets every uniform again for each mesh with
  a shader of its own (its `unsafe-eval` polyfill, which our CSP needs).
- **Lines are 1.5% of a zoom's work now.** In a profile of eight zooms in Užice, `renderLines()`
  and everything under it is 108 ms of the 7,000 that the frames took. What's left: Pixi
  building its render groups again (1,800 ms; one in five of the containers it walks is a
  line's, with nothing in it now), polygons (500 ms in `renderPolygons()` and 470 in their
  `update()`), points and vertices (400 ms in `renderVertices()` and 375 in the points'
  `update()`), moving features to the new zoom's tile containers (670 ms), and labels (1,100
  ms, placing them and making their textures).

**What changed that someone might notice:**

- **Dashes have smooth ends.** A dash's end was a quarter of a pixel of a texture; now it's one
  pixel of the shader's own antialiasing.
- **Two lines of one road class that overlap** (a wall along a building's edge) are drawn in
  the order of their batch's tile and then their way's ID, at every zoom. It used to follow the
  tiles of the view's zoom, and could change from one zoom level to the next.
- **Every line changes width at once** at zooms 16 and 17, not over a few frames.
- Screenshots differ from the unbatched lines in 0.3 to 2% of the pixels: those, and line edges
  that moved by a hundredth of a pixel.

**Found on the way:**

- **Street names were gone.** The labels layer asked each line's container for its bounds, and
  skipped a line under 40 pixels. A line in a batch has an empty container. It works the size
  out from the line's points and width now. An e2e test about hovering showed it (a pin's label
  had moved into the room).
- **A batch could be destroyed before the line it was made for was drawn.** A feature gets its
  batch in the pass, and may be drawn some frames later; the pass ended by removing empty
  batches. A batch counts the features it was given to (`users`).
- **`bun run measure` didn't say that the two runs it compared had different layers on.** Step
  5's numbers were taken with the labels layer off (the debug Chrome's stored layers), and the
  first run of this step with it on. `--setup` runs a snippet in the page before each place, to
  set what's shown and to compare two ways of drawing in one build.

**What was left of step 6** is the next part: lines without a place in the scene, and Bryan's
answer about casings and strokes.

**Tests:** `test/dom/pixi/LineBatchMesh.test.js` (vertices, styles, order, hiding, a changed line in
place and at the end, packing, growing), batches in `PixiFeatureLine.test.js` and
`PixiLayerOsm.test.js`, the hit test in `helpers.test.js`, `PixiScene.test.js`,
`PixiLayerOsm.test.js`, `AbstractPixiFeature.test.js` and `test/dom/behaviors/`, line labels in
`PixiLayerLabels.test.js`, and e2e tests that both ways of finding the feature under the pointer
agree at 1,200 points, and that a zoom changes nothing in a batch. Seventy ways of breaking the new
code were each caught by a test.

### What was built (Nov 23: step 6, the rest)

**A regression first: the first two parts took the glow off a hovered line.** A hover's glow is
a filter on the feature's container, and a line in a batch had nothing in its container. It went
out in the commit of the first two parts (`6860f8d1d`), where the e2e test for hovering looked
at classes and vertices, and nothing looked at the picture. It's fixed here (below), and that
test now checks that a hovered line is drawn in its container with the filter on.

**Decided (Bryan, Nov 23):**

- **Every casing of a level in one pass, then every stroke.** "At the junctions it will look
  very slightly different, but it will be like a few pixels that nobody would notice, or might
  actually look better than what we do currently, and often covered up by a vertex marker."
- **Draw calls count, whatever this machine's timings say.** The measurements are from an M4,
  which hides what a draw call costs. "Many of our users will be on worse hardware (maybe even
  mobile devices), and every reduction in draw calls makes Rapid perform better for them."
  Numbers from other devices are on the backlog, and don't block this.

**Two batches for each level.** One `LineBatchMesh` for every casing of the level, and one for
every stroke, drawn in that order (`PixiLayerOsm._lineBatch()`). In each, the lines are in the
order of their road class and then their way's ID, as the classes' containers were.

- **Roads join without a casing between them:** neither's casing crosses the other's stroke.
- **16 batches draw Seattle's 2,021 lines and Užice's 21,370** (8 levels each), where the first
  two parts had 42 and 83, and a mesh for each casing and stroke before that. A batch has no
  tile and no road class: how a line is drawn is in its vertices.
- **A batch's place in the world follows the view.** Its vertices are 32-bit floats relative
  to that place, which is where its first line was. When the view is so far from it that a
  float could be off by 1/32 of a pixel at the view's zoom (260,000 pixels at zoom 16, 4,000
  world units at zoom 22), the layer moves the place to the view's center, and the batch
  shifts its vertices (`LineBatchMesh.moveOrigin()`, `_moveBatchOrigins()`).
- **The largest batch is all 18,882 lines of Užice's level 0.** Its index buffer is built again
  when a line joins or leaves it (not when one is hidden, shown or changed). Making all of
  Užice's 107,000 features again takes 5.1 to 5.4 s with batches and 5.2 to 5.6 with a mesh per
  line, and building index buffers is 81 ms of it.

**A line that its batches draw isn't in the scene.** Its feature still has a `Container`, for
its position and its `zIndex`, but the container has no parent: Pixi doesn't collect it, give
it a transform or move it to another tile's container after a zoom. The layer asks the feature
before it draws (`drawsInContainer()`), and puts it in its road class's tile container only if
it will draw something there:

- **A hovered or highlighted line draws itself,** with meshes of its own under the glow's
  filter, and hides in its batches meanwhile (a byte per vertex). This is section 15's editing
  tier, for the one case that needs it.
- **A line with oneway arrows or sided markers** has those sprites in its container: 296 of
  Seattle's lines, 2,259 of Užice's.
- **A line with dashes that a batch can't draw,** and any line of a layer that gives no batches.

What that needed:

- **A line's hit test has nothing of Pixi's in it** (`PixiFeatureLine.hitTest()`): the pointer's
  place in the world, less the line's position, against its `LineHitArea`.
- **Which feature is on top is asked of the feature** (`sceneContainer`, `sceneOrder`,
  `featureOrder()` in `helpers.ts`): the place in the scene of what draws it, which for a line
  is its strokes' batch, and its order in that. The pointer still gets what's drawn on top.
- **A line's label is placed from the line's points and the world's place on screen,** not
  through the line's container. The more important roads still get their labels first; that
  came from the label of the line's parent container, and is the feature's `zIndex` now.

**The pointer, again.** Bryan remembered a ticker in Pixi for hit testing. It's there
(`EventsTicker`, on `Ticker.system`), it's called on every tick, and it does nothing
for us: it sends a pointer move again for objects that move under a still pointer, which only
`eventMode: 'dynamic'` asks for, and we have none. `Ticker.system` runs anyway, for Pixi's own
scheduler. What Pixi still does for a pointer move is make its event and test the other
layers' features: 0.01 ms of the 0.09 that a move costs in Užice, where our hit test is 0.07
(a third of that is the points' own hit areas, still asked by Pixi's rules). Nothing there is
worth turning off.

**Measured** (the three places from their tapes; a mesh for each casing and stroke → two
batches a level, in the same build, labels on, alternating, two runs of each):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 385 → 270 | 279 → 211 | 672 → 428 |
| ..of them for the lines' casings and strokes | 16 | 7 | 16 |
| Render groups | 412 → 287 | 246 → 179 | 580 → 347 |
| DRAW, nothing changed | 1.4, 1.4 → 1.3, 1.0 ms | 0.8, 0.8 → 0.6, 0.7 ms | 1.7, 1.7 → 1.3, 1.3 ms |
| DRAW, a pan frame | 1.5, 1.7 → 1.9, 1.5 ms | 1.3, 1.3 → 1.0, 1.0 ms | 2.3, 2.0 → 1.9, 1.6 ms |
| A frame that moves the cull box, APP + DRAW | 18.9, 20.5 → 19.4, 18.0 ms | 17.3, 18.3 → 15.1, 16.1 ms | 28.6, 26.6 → 27.1, 25.6 ms |
| GPU | 5.0, 4.9 → 4.9, 5.0 ms | 6.3, 6.3 → 6.7, 6.0 ms | 20.4, 19.8 → 19.1, 20.1 ms |
| Every feature redrawn after a zoom | 145, 134 → 151, 134 ms | 183, 188 → 182, 184 ms | 765, 733 → 685, 667 ms |

- **A quarter to a third fewer draw calls** than a mesh for each casing and stroke (which Pixi
  batched where it could), and 0.2 to 0.4 ms less DRAW on a frame. The other differences are
  inside what two runs differ by, on this machine.
- **A drag:** moving a middle vertex of the line with the most nodes on each of 60 frames is
  0.8 ms of APP and 1.1 of DRAW in Seattle (92 nodes; 0.8 and 1.5 with meshes), and 2.7 and 1.8
  in Užice (886 nodes; 2.2 and 1.9): the line is written into two batches there, half a
  millisecond more than moving the vertices of two meshes.
- **The heap after a load in Užice is 1,447 MB** (1,511 with step 5's build), and 1,458 after
  thirty-two zooms (1,512). Sixteen zooms allocate 6.3 GB (6.9), with three major collections
  in 34 s (96 ms in all).

**What changed that someone might notice:** the junctions, and the glow that's back.

**What's left for lines:**

- **Oneway arrows in the batch.** They're why one line in ten is still in the scene, and they're
  built again at every zoom. An arrow is the same sprite every 35 pixels along a line, which
  the stroke's shader could draw from the distance along the line.
- **The `Container` itself** (0.7 KB a line, in the heap and nowhere else): a line needs a
  position and an order, not a display object. `AbstractPixiFeature` assumes one.
- **A line's `update()` still runs after a zoom,** to give its hit area the new width.
  `renderLines()` and everything under it is 1% of a zoom's work in Užice (80 ms of the 6,850
  that eight zooms' frames took; polygons, points, vertices, labels and Pixi's render groups
  are the rest, as in the first part's profile).

**Tests:** two batches, a glowing line, `drawsInContainer()`, `hitTest()` and where a line is
drawn in `PixiFeatureLine.test.js`; the batches of a level, their order and their moving origin
in `PixiLayerOsm.test.js`; `moveOrigin()` in `LineBatchMesh.test.js`; `featureOrder()` in
`helpers.test.js`; line labels without a container in `PixiLayerLabels.test.js`. The e2e tests:
a hovered line glows in its own container and goes back to its batches; the scene's hit test
finds what asking every feature would, lines that aren't in the scene among them (Pixi can't
be asked about those anymore); casings are under strokes and lines in the order of their road
class. Ninety-nine ways of breaking the new code were each caught by a test.

### What was built (Nov 23: step 8, the first part: areas)

**Decided (Bryan, Nov 23):** the casings under every stroke look better than before, and stay.
Step 7 (a worker) is probably unnecessary. Line markers in the stroke shader are step 9, after
this one. And Pixi's events ticker should go, small as it is, "if for no other reason than that
it makes debugging and profiling easier if things like that don't even appear in the flame
chart".

**Pixi's tickers are off.** `GraphicsSystem` already stopped the shared ticker and the
application's. The system ticker ran its own `requestAnimationFrame` loop for two things: Pixi's
events ticker (which sends a pointer move again for objects that move under a still pointer: only
`eventMode: 'dynamic'` asks for that, and nothing of ours has it), and Pixi's own scheduler, which
looks every half minute for GPU resources to free. The events ticker's listener is removed, the
system ticker is stopped, and `_tick()` gives it a turn once a second for the scheduler.

**Where the hit test happens, since Bryan asked** (Performer did it in an ISECT pass). Ours isn't
a pass of the frame: `PixiEvents` asks the scene for the feature under the pointer on each
pointer event, before the behaviors hear of it (`scene.hitTest()`, 0.03 to 0.07 ms). Nothing is
under the pointer when Pixi's own test finds only the stage, which covers the whole map and
catches every event, and no layer's index finds a feature: that's the background, and a drag
there moves the map. What we don't do is ask again when the scene changes under a pointer that's
still (data arrives, a zoom ends): the hover is as of the last pointer event. That was the events
ticker's job, for `dynamic` objects only. If it's wanted, the place is the end of a frame that
changed what's drawn, with the last pointer position.

**What polygons and points were made of** (a census, before this part):

| | Seattle z17.5 | Užice z16 |
|---|---|---|
| Draw calls | 270 | 428 |
| ..for areas | 112, in 102 render groups | 295, in 168 |
| ..for lines | 119, of which 103 are oneway arrows | 72, of which 56 |
| ..for points | 38 | 58 |
| Areas | 684: 627 fills, 639 outlines, 55 sprites | 36,133: 1,880 fills, 1,918 outlines, 12,097 sprites |
| Points and vertices | 5,049, as 13,937 display objects | 49,259, as 120,949 |

**Areas are in two batches:** every fill in a `FillBatchMesh`, then every outline in a `LineBatchMesh`,
both in the order of the areas' size, the largest first (`PixiLayerOsm._polygonBatch()`).
An area that its batches draw has nothing in its container and isn't in the scene, like a line.

- **`FillBatchMesh`** (`modules/pixi/lib/FillBatchMesh.ts`) is to fills what `LineBatchMesh` is to lines: a
  vertex is a corner of a triangle (16 bytes: where it is, its color and opacity, its pattern).
  What the two have in common (the buffers, a thing that changes in place, hiding by opacity,
  order, the origin that follows the view) is `BatchMesh`.
- **A fill's triangles are worked out once** (`triangulate()` in `helpers.ts`, with the `earcut`
  that Pixi uses and exports), for any zoom. A `Graphics` fill was triangulated again at every
  zoom.
- **A partial fill's band is triangles in the same batch.** Most areas have no middle and are
  filled whole (step 5). One that has a middle gets its band, worked out again when the zoom
  changes the band's width in world units. Nothing else in the batch is touched by a zoom.
- **Patterns come from one texture.** A batch draws fills with any mix of patterns in one draw
  call, so `PixiTextures` draws the 27 patterns into an atlas, each in a cell with a border of
  the texels that wrap around to it, and the shader lays the tiles out: 32 pixels on screen at
  every zoom, upright however the map is turned. (They're anchored to the batch now, not to
  each area, so the patterns of neighboring areas line up.)
- **There's no low-resolution sprite for a small area in a batch.** It was there to spare a
  `Graphics` for an area under 20 pixels. A small area's own triangles cost a batch no more,
  so it's drawn as it is, at any size. (Under 4 pixels it's still hidden.)
- **Outlines are over every fill.** Before, an area's fill and outline were drawn together, the
  largest area first, so a small area's fill covered the outline of the larger one it's in.
  Now every outline is on top, as in iD. **This is a change in the look that Bryan hasn't
  seen.**
- **The order of areas is by size everywhere.** It used to be by size inside a tile's
  container, and by tile between them; two small areas that overlapped across a tile's edge
  could be in either order.
- **A hovered or highlighted area draws its outlines itself,** under the glow's filter, and
  hides them in the batch. Its fill stays in the batch, so hovering a park doesn't lift its
  fill over what's in the park.
- **An area's hit test has nothing of Pixi's in it** when batches draw it: within a few pixels
  of a ring (`geomStrokeContains()`), or in its fill (`ringsContain()`, of the band's polygons
  for a partial fill; nothing in wireframe). And its label is placed from its outer ring, not
  its container's bounds.

**Measured** (the three places from their tapes; display objects for each feature → batches,
in the same build, labels on, alternating, two runs of each; in brackets, the build before this
part, where only lines were in batches):

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 385 → 160 [270] | 279 → 82 [211] | 672 → 135 [428] |
| ..of them for areas | 2 | 2 | 2 |
| Render groups | 412 → 186 | 246 → 113 | 580 → 180 |
| Graphics that Pixi draws outside a batch | 6 → 0 | 36 → 0 | 71 → 0 |
| Triangles | 132,700 → 133,800 | 345,600 → 562,200 | 1,333,000 → 1,687,000 |
| DRAW, nothing changed | 1.2, 1.7 → 0.8, 0.7 ms | 0.9, 1.0 → 0.4, 0.4 ms | 1.8, 1.7 → 0.7, 0.6 ms |
| DRAW, a pan frame | 1.7, 2.3 → 1.1, 1.2 ms | 1.3, 1.0 → 0.7, 0.7 ms | 2.3, 2.1 → 0.8, 0.8 ms |
| DRAW, a frame that moves the cull box | 10.1, 11.3 → 6.6, 4.8 ms | 9.5, 5.6 → 3.4, 3.1 ms | 13.9, 11.7 → 5.9, 7.8 ms |
| DRAW, the first frame after a zoom | 7.7, 8.5 → 4.1, 4.0 ms | 4.7, 4.5 → 0.6, 0.7 ms | 1.6, 1.6 → 0.6, 0.5 ms |
| GPU | 4.9, 4.9 → 4.9, 5.0 ms | 6.4, 6.1 → 8.0, 7.8 ms | 20.2, 19.8 → 18.4, 21.1 ms |
| Every feature redrawn after a zoom | 134, 153 → 136, 134 ms | 183, 185 → 177, 157 ms | 732, 702 → 816, 685 ms |

- **Draw calls are down by 41 to 68% from the build before,** and by 58 to 80% from a display
  object for each feature. Pixi's DRAW phase is half of what it was or less on every kind of
  frame: it has fewer render groups to walk and nothing to triangulate.
- **GPU time is up 1.5 ms in Staten Island,** with 63% more triangles. Its small buildings were
  a sprite each, two triangles; drawn as they are, with a 2 pixel outline around five corners,
  each is about 17 (this said 45 at first: see "A lower level of detail for small areas" in the
  next part). Užice has 26% more. On this machine that's the only cost; a weaker GPU may
  feel triangles more, or draw calls more (Bryan expects the latter). If it's the triangles:
  the outlines of areas under 20 pixels can be hidden, a byte per vertex, for the look of a
  fill with no border.
- **Sixteen zooms in Užice allocate 3.9 GB** (6.3 with the build before, 6.9 at step 5): Pixi
  no longer triangulates every fill at every zoom. What's left of the areas there is
  `geomAreaBand()`, 226 MB, for the ones that have a middle. The heap after a load is 1,393 MB
  (1,447), and 1,456 after thirty-two zooms (1,458). (The trace of collections came back empty
  for this run, so there's no count of those.)
- **Eight zooms' frames in Užice take 6.0 to 6.4 s of work** in a profile (6.9 before), and
  DRAW is 1.1 s of it (2.1). `renderPolygons()` is 440 ms, the vertices 410, labels 400,
  moving features to the new zoom's tile containers 430, and the lines 1 to 4%.
- **Making all of Užice's 107,000 features again** takes 5.5 s, as before (5.1 to 5.4).

**What changed that someone might notice:**

- **Outlines over fills** (above).
- **Two ways on top of each other, both dashed** (the monorail's two tracks) show both sets of
  dashes, out of step. That's from step 6: the upper way's casing used to hide the lower way's
  stroke, and every casing is under every stroke now.
- **Small areas are drawn as they are,** not as a square or a circle.
- **Patterns line up between neighboring areas.**

**Not done in this part:** points (the next part of this step), and line markers (step 9).

**Tests:** `FillBatchMesh.test.js`; `triangulate()` and `ringsContain()` in `helpers.test.js`; an
area in batches in `PixiFeaturePolygon.test.js` (the fill and each ring, a small one, a zoom
that changes nothing, a band, a pattern, the hit test, a glow); the layer's batches of areas in
`PixiLayerOsm.test.js`; area labels without a container in `PixiLayerLabels.test.js`. The e2e
tests: lines and areas are in batches that a zoom leaves alone except for bands, a partial fill
is a band that a click in the middle misses, the index finds what asking every feature does,
and none of Pixi's tickers runs. Fifty-nine ways of breaking the new code were each caught by a
test.

### What was built (Nov 23: step 8, the rest: points)

**Decided (Bryan, Nov 23):** the changes in the look from the first part are fine ("ok (very
minor) changes"): outlines over every fill, small areas as they are, patterns that line up, both
sets of dashes of two ways on top of each other. A hit test when the scene changes under a
pointer that's still isn't needed: "Our scene doesn't have animation or movement - aside from
having new data pop in as tiles load - and I'm very ok with not hit testing against that newly
arrived data (it might be surprising to the user anyway)." A hovered area's fill has to change
somehow, though he didn't love the old glow: "users might complain if we take it out without
replacing the fill hover some other way." Dashes of more than one color (meta/Rapid#1291) are
for another time.

**Points are in one batch:** the points, the vertices and the pins of areas, a `PointBatchMesh` in
the points' container (`PixiLayerOsm._pointBatch()`, `_placePoint()`). A point that the batch
draws has no sprites, nothing in its container and no place in the scene, like a line and an area.

- **`PointBatchMesh`** (`modules/pixi/lib/PointBatchMesh.ts`) is a `BatchMesh` of pictures. A point is
  up to a few: its viewfields, its marker, its icon, in that order. A picture is four vertices
  of 32 bytes: where the point is in the world (the same in all four), where the corner is in
  pixels from the point, where the corner is in the texture, the tint and opacity, and two
  flags.
- **The shader does what a point's container did.** A container was scaled by the inverse of
  the zoom and turned against the map's rotation, so that its sprites came out at their size
  and upright; every point's container was set again at every zoom. The shader works out where
  the point is on screen and adds the corner's pixels there, so a zoom or a rotation writes
  nothing. A viewfield points somewhere on the ground: its corners are added along the map's
  axes as they are on screen, which the shader reads from the same matrix. The batch needs no
  numbers from the view at all.
- **What a zoom does change is in the vertices:** below zoom 17 points are drawn at 0.8 of
  their size, pins as circles, without viewfields, and below 16 not at all. Crossing 17 writes
  every point again, once, where it was. (Hiding is a byte.)
- **One texture.** Every marker, icon and viewfield is in the symbol atlas of `PixiTextures`,
  which has only ever had one texture (8192 pixels across; 2048 without `highQuality`). The
  batches draw from that one (`PointBatchShader.setTexture()`). An icon that hasn't loaded is left
  out, and the point is written again when it arrives. A picture from any other texture makes
  its point draw itself with sprites; nothing does today.
- **What a point is drawn with is worked out once,** for the batch and for sprites alike
  (`PixiFeaturePoint._layout()`): the pictures, as a sprite would be told, in a list that every
  point uses in turn. `updateStyle()` used to set sprites as it went.
- **North to south, everywhere.** A pin overlaps the pins above it on the map. In tiles'
  containers that held within a tile and between rows of tiles, not between two tiles side by
  side (1% of overlapping pairs in Užice). Points with viewfields are last, as before.
- **A point's sprites are made when it first draws itself,** which most never do. That is: a
  hovered or highlighted point (its glow is a filter on its container), and the vertices and
  midpoints of what's hovered or selected, which are drawn above everything in the map UI's
  container, where Pixi's hit test finds them first. Every point used to have a marker sprite
  from the moment it was made.
- **A point is hit without Pixi:** its hit area is a rectangle or a circle in pixels, and the
  pointer's distance from the point in the world, through the world's matrix as it was last
  drawn, is in pixels too.
- **Labels and the avoid grid ask the point where it's drawn** (`labelBox()`), which it knows
  from its pictures. They asked Pixi for the container's bounds.
- **A hovered or highlighted area's fill is twice as opaque** while it is, in its batch (0.3
  to 0.6). Its outlines glow as before.

**Checked against the sprites,** in one build (`layer.useBatches`), Seattle at zoom 17.5:

- **The same pixels,** with the labels off: at zoom 19, turned, 1,085 of 6.8 million pixels
  differ, none by more than 2 levels of 255 (how a translucent viewfield's color is rounded).
  At zoom 17.5, 1,399 differ by more than that: pins that overlap across what were tile edges,
  which are in the other order now.
- **The same points hit:** at each of 19,200 places on a grid, with the map turned 34°, the set
  of points whose hit area the pointer is in is the same, for 6,011 points. Which one is on top
  differs at 79 places, where the order of the pins does.
- **The same boxes:** `labelBox()` and Pixi's bounds of the container agree to 1e-13 pixels for
  all 6,011 points, turned viewfields included. (One difference, wanted: viewfields that
  aren't drawn below zoom 17 counted in Pixi's bounds, and pushed labels away.)

**Measured** (the three places from their tapes; points as sprites → points in the batch, in
the same build, labels on, alternating, two runs of each. The sprites' side is what the build
before drew: lines and areas in batches.)

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 160 → 123 | 82 → 52 | 135 → 78 |
| ..of them for points | 38 → 1 | 31 → 1 | 58 → 1 |
| Render groups | 187 → 149 | 114 → 83 | 181 → 123 |
| DRAW, nothing changed | 0.8, 0.7 → 0.6, 0.6 ms | 0.3, 0.4 → 0.3, 0.4 ms | 0.6, 0.6 → 0.5, 0.4 ms |
| DRAW, a pan frame | 0.9, 1.0 → 1.0, 0.9 ms | 0.7, 0.7 → 0.6, 0.7 ms | 0.9, 0.7 → 0.6, 0.7 ms |
| DRAW, a frame that moves the cull box | 4.3, 4.9 → 1.8, 1.7 ms | 3.1, 2.8 → 1.4, 1.1 ms | 7.8, 5.2 → 1.4, 1.4 ms |
| DRAW, the first frame after a zoom | 3.5, 3.4 → 3.9, 2.8 ms | 0.6, 0.6 → 0.6, 0.6 ms | 0.5, 0.5 → 0.4, 0.4 ms |
| APP, the frames after a zoom | 8.3, 8.4 → 8.1, 7.1 ms | 4.5, 4.8 → 4.8, 4.9 ms | 7.1, 6.4 → 5.8, 5.5 ms |
| GPU | 5.0, 4.0 → 4.0, 3.8 ms | 6.2, 5.8 → 5.9, 6.1 ms | 20.5, 20.1 → 18.4, 16.2 ms |
| Every feature redrawn after a zoom | 133, 134 → 133, 116 ms | 158, 148 → 140, 167 ms | 705, 655 → 650, 650 ms |

- **Draw calls are down by 23 to 42% again,** to a third, a fifth and an eighth of the 385,
  279 and 672 that a display object for each feature made. What's left in Seattle: 103 for the oneway arrows
  (step 9), 16 for the lines' batches, 2 for the areas', 1 for the points', 1 for the labels.
- **The frame that moves the cull box is where DRAW fell,** to a third or less. That frame
  shows and hides the features at the edge of what's drawn; shown or hidden sprites made Pixi
  build their tile's instructions again, and a point in the batch is a byte in four vertices.
- **GPU time can only be compared within a session.** The first part of this step read 7.8 and
  8.0 ms in Staten Island with the areas in batches. All four runs here draw the same 562,000
  triangles there and read 5.8 to 6.2 ms; an hour later the same drawing read 6.6 and 7.7. So
  the points' batch costs the GPU nothing that shows, and what the small areas' triangles
  cost is measured below, in one session.
- **Sixteen zooms in Užice allocate 3.1 GB** (3.9 with the areas' part, 6.3 at step 6). A point
  comes through `update()` after a zoom and finds nothing to do, where it used to set its
  container's scale, its sprites and a new hit area. The heap after a load is 1,352 MB
  (1,393), and 1,368 after thirty-two zooms (1,456): the marker sprite that every point had,
  and what the zooms left behind. (The trace of collections came back empty again.)

**Seen on the way:**

- **Labels aren't placed the same on every load.** Two loads of the same build and place
  differ in 9,000 of 6.8 million pixels in Seattle, all of it labels (which ones got room, and
  on which side of their pin). Placement goes in the order features are drawn in, and that
  depends on when the frames had time. It makes screenshot comparisons of labels noisy.
- **With the labels layer off, a pan left Rapid drawing sixty frames a second for good.** The
  layer counted what the scene noted for it (something drawn over a label, room made for one)
  as placement that was waiting, and took none of it while it was off: 1,800 notes after one
  pan, and another frame asked for after every frame. It's `quirks.md`'s "`gfx.pending` seemed
  to stay true". Fixed: a layer that shows no labels forgets what it placed, once, and throws
  the scene's notes away. (Nothing in the UI turns labels off; a script that waits for the map
  to be idle did, and ran to its timeout.)
- **A selected photo's marker didn't stay on top.** `PixiFeaturePoint` gave a marker with
  viewfields a `zIndex` of 99000 when it had the `selectphoto` or `highlightphoto` class, but
  only inside the loop that makes the viewfields' sprites, and the next redraw set it back. It's
  set from the class now.

**A lower level of detail for small areas** (Bryan, Nov 23: "Rapid is unusual, we do draw a
_lot_ of buildings, and at low zooms it's exponential, so it is worth thinking about how to do it
efficiently"; perhaps low-detail meshes, so that nothing changes from a mesh to a sprite, and
the shaders stay as they are). Nothing is built; this is what was measured, with the batches
changed from the console (`_drawBatched` patched in the page).

What a small area costs now, in Staten Island at zoom 16.5 (the mall, with every parking space
mapped): 14,095 of the 14,724 areas drawn are under 20 pixels, and 2,668 of those are
buildings. They have 5.0 corners each. A fill is 3.0 triangles, and an outline 14.4: three for
each corner (two for the segment, one for the join). **A small area is 17 triangles where its
sprite was 2, and 14 of them are its outline.** (The first part of this step said "about 45":
that was wrong.) Together they're 245,000 of the frame's 562,000 triangles.

Four ways of drawing the areas under 20 pixels, two rounds in one session, alternating:

| | Triangles, Staten Island | GPU: nothing changed, a pan, a zoom | Triangles, Užice | GPU, nothing changed |
|---|---|---|---|---|
| As they are (now) | 562,000 | 7.7, 6.6 / 7.2, 7.8 / 9.4, 9.2 ms | 1,687,000 | 23.2, 21.6 ms |
| A: its surrounding rectangle, filled and outlined | 515,000 | 8.0, 7.7 / 6.8, 6.9 / 8.8, 8.6 ms | 1,479,000 | 21.6, 19.7 ms |
| B: its own fill, no outline | 359,000 | 5.2, 6.3 / 6.0, 6.5 / 6.5, 6.5 ms | 1,394,000 | 19.8, 20.0 ms |
| C: the rectangle's fill, no outline (the sprite's triangles) | 346,000 | 6.4, 6.5 / 6.4, 6.5 / 6.5, 6.5 ms | 1,333,000 | 18.6, 18.6 ms |

- **A simpler shape saves almost nothing.** The small areas are rectangles already, so a
  rectangle in their place (A) takes off 8% of the triangles and none of the time.
- **The outlines are the cost:** without them (B) Staten Island has 36% fewer triangles, and
  the GPU takes 1 to 3 ms less of 7 to 9 on the M4. That's the 1.5 ms the first part saw.
- **The fill's own shape is nearly free** (B against C: 13,000 triangles).
- **What B looks like:** a block of its fill's color, a third opaque, with no edge. A row of
  parking spaces becomes one grey band; with outlines it's a grid.

So the efficient small area keeps its own fill and gets its edge some cheaper way than a stroke
mesh. Ways, cheapest first:

1. **No edge under 20 pixels** (B). A few lines in `PixiFeaturePolygon`. The look changes.
2. **The edge drawn by the fills' shader.** A fill's triangles know which of their sides are
   the area's edge: with a flag for each side in the vertices (there are three unused bytes in
   each, but the corners of a triangle can't be shared then), the fragment shader can draw the
   two pixels inside those sides in the outline's color. A small area is then its fill's 3
   triangles, edge included, and looks as it does now. It needs screen-space derivatives
   (`fwidth`), which WebGL 1 has as an extension.
3. **A thinner stroke mesh:** two triangles a segment and no joins, 10 for a rectangle where
   there are 14. A notch of a pixel at each corner. Saves under a third of what the outlines cost.

The second is the one that draws the same picture for the sprite's price, and it changes the
fills' shader, not the lines'. *Decided (Bryan, Nov 23): the first. Built with step 9, below.*

**Not done:** the other layers' points (Rapid's vertices, the photo layers' markers) are sprites
as before; a layer has to give its points a batch.

**Tests:** `PointBatchMesh.test.js`; a point with sprites and a point in a batch in
`PixiFeaturePoint.test.js` (its pictures, the levels of detail, a zoom that writes nothing, a
move, an icon that arrives, a glow, the hit test at four zooms and rotations, the label box, the
halo); the layer's batch and the place of a point in `PixiLayerOsm.test.js`; point labels from
the point's own box, and no waiting while labels are off, in `PixiLayerLabels.test.js`; a
hovered area's fill in `PixiFeaturePolygon.test.js`. The e2e tests:
every point is in the batch, which a zoom leaves alone; the avoid grid has every point where the
batch draws it; a hovered pin draws itself and goes back; the vertices of a hovered road draw
themselves above everything; and the batch's points are hit where Pixi hits them drawn with
sprites. A hundred and one ways of breaking the new code were each caught by a test.

### What was built (Nov 23: step 9, line markers)

**Decided (Bryan, Nov 23):**
- **A hovered area's fill is tinted, for now.** "My biggest concern today is just that a user
  won't see what they are hovering on." The old glow's yellow was jarring, "but it was at
  least visible".
- **A small area without its outline is fine:** "at least _something_ is drawn, and if a user
  hovers over it, they will see the parking stuff. As a general rule, I'd prefer to draw
  something imperfect than draw nothing that the user can see and risk them thinking there is
  nothing mapped there."
- **Where hovers and selections should go:** drawn and animated by shader code, which would
  also stop them leaning on color alone (colorblind users), and would do better than the dashed
  halos around lines. It means frames at regular intervals while something is hovered or
  selected, not only when something changed, "but this should be ok, as our passes are a lot
  faster now". Not built: `backlog/rendering.md`.

**The markers along a line are drawn by the lines' shader.** Oneway arrows, arrows with two
heads (a way that alternates) and the triangles on the right of a line with sides were sprites:
one every 35 or 30 pixels, all made again at every zoom, in the line's own container, which
kept the line in the scene. Now:

- **A line's markers are a strip in the strokes' batch** of its level
  (`LineBatchMesh.addMarkers()`): a copy of the line's stroke mesh, without caps, as wide as the
  markers need (7 pixels for arrows, 21 for sided markers, at every zoom), ordered after every
  stroke of the level. No draw call is added.
- **The fragment shader draws the markers in the strip.** It has the distance along the line
  in pixels, as for dashes, and now the distance to the line's side (a vertex knows which
  side of the line it's on: the stroke mesh always had that). The nearest marker's middle is
  the nearest multiple of the spacing, and each shape is a few lines of arithmetic that say
  how far inside it a pixel is: a shaft and a triangle for an arrow, a triangle 4.5 to 9.5
  pixels to the right for a sided marker. Half a pixel either side of the edge is smoothed.
- **No bytes were added to a vertex.** A strip says what it is with a least width of 0, and
  its four dash bytes hold the kind, the spacing and the vertex's side.
- **They're left out below zoom 16** by one more of the view's numbers (`uMarkers`).
- **A line that glows draws its markers as sprites, with the rest of itself,** as before. So
  do the lines of the layers that have no batches (Rapid's).
- **A line whose style has a marker image that the shader has no shape for** draws its
  markers as sprites, in the scene. None of Rapid's styles has one.

**What looks different:**

- **The arrows are sharper.** A sprite was a 10 by 5 texture, turned and smoothed.
- **A marker follows its line around a corner,** where a sprite stuck straight out past it.
- **A long segment has a marker every 35 pixels.** Sprites were limited to 100 a segment
  (Rapid#544), spread out.
- **Arrows point back along a way tagged `oneway=-1`** (or `conveying=backward`,
  `flow_direction=backward`). They used to point the way the line was drawn whatever the tag,
  which is the wrong way for those. `OsmWay.isOneWayBackward()` says so, the layers turn the
  marker around in the style (`lineMarker.scale: [-1, 1]`), and both the shader and the
  sprites follow it. **Bryan didn't ask for this one.**

**With it, from Bryan's answers:**

- **An area under 20 pixels is its fill alone** (way 1 of "A lower level of detail for small
  areas", above): no outline in the batch, except in wireframe mode, where there's no fill.
  Its outline comes with a zoom that makes it large enough, and with a hover.
- **A hovered or highlighted area's fill is tinted halfway to the glow's color,** yellow or
  blue, as well as twice as opaque.

**Checked against the sprites,** in one build, with the labels off: in Seattle at zoom 17.5,
the pixels that differ are the edges of the arrows (13,600 of 6.8 million by more than a tenth
of full brightness, for 281 lines with arrows and 15 with sides), at zoom 19 turned 34° 7,000.
In the test map, 91% of the pixels that the shader's arrows cover are covered by the sprites',
and 99% the other way around.

**Measured** (the three places from their tapes; markers as sprites → markers in the batch, in
the same build, labels on, alternating, two runs of each. Both sides have the small areas
without outlines; in brackets, the build before this step.)

| | Seattle | Staten Island | Užice |
|---|---|---|---|
| Draw calls | 123 → 20 | 52 → 13 | 78 → 22 |
| Render groups | 149 → 40 | 83 → 36 | 123 → 40 |
| Triangles | 132,800 → 132,500 [133,800] | 359,100 → 362,700 [562,200] | 1,394,000 → 1,432,000 [1,687,000] |
| DRAW, nothing changed | 0.7, 0.7 → 0.3, 0.3 ms | 0.3, 0.4 → 0.2, 0.2 ms | 0.5, 0.5 → 0.3, 0.2 ms |
| DRAW, a pan frame | 1.1, 1.0 → 0.6, 0.6 ms | 0.7, 0.6 → 0.5, 0.5 ms | 0.7, 0.7 → 0.5, 0.6 ms |
| DRAW, a frame that moves the cull box | 2.0, 1.9 → 0.9, 0.9 ms | 1.2, 1.4 → 0.8, 0.9 ms | 1.6, 1.3 → 0.8, 0.9 ms |
| DRAW, the first frame after a zoom | 3.7, 3.6 → 3.0, 2.6 ms | 0.5, 0.6 → 0.5, 0.4 ms | 0.4, 0.4 → 0.3, 0.2 ms |
| APP, the frames after a zoom | 8.4, 7.8 → 7.1, 7.3 ms | 4.7, 4.5 → 4.7, 4.6 ms | 5.9, 5.8 → 5.8, 6.0 ms |
| GPU | 4.1, 5.1 → 4.2, 4.2 ms | 5.2, 6.2 → 6.4, 6.0 ms | 19.3, 19.9 → 19.1, 21.7 ms |

- **Seattle is 20 draw calls, where it was 385** with a display object for each feature: 16
  for the lines (a batch of casings and one of strokes for each of 8 levels), 2 for the areas,
  1 for the points, 1 for the labels. Staten Island is 13 of 279, Užice 22 of 672. No line,
  area or point of the OSM layer is in Pixi's scene unless it's hovered, highlighted, or a
  vertex of what's selected.
- **Pixi's DRAW phase is 0.2 to 0.3 ms on a frame where nothing changed,** from 0.95 to 1.75
  with a display object for each feature. It has 36 to 40 render groups to walk where it had
  246 to 580.
- **GPU time didn't move** on the M4, with the strips' triangles (38,000 in Užice) and their
  pixels that draw nothing.
- **The small areas' outlines were 203,000 of Staten Island's 562,000 triangles,** and 293,000
  of Užice's 1,687,000. ("A lower level of detail for small areas", above, measured what that
  is in GPU time: 1 to 3 ms in Staten Island.)
- **Sixteen zooms in Užice allocate 2.9 GB** (3.1 before this step, 13.7 at the start of this
  section). The heap after a load is 1,371 MB (1,352), and 1,404 after thirty-two zooms
  (1,368): the outlines' batch keeps the room that its busiest zoom needed, since outlines now
  come and go with the zoom ("Seen on the way", below). The trace of collections came back
  empty again.

**Seen on the way:**

- **A batch whose things come and go kept getting larger buffers.** When its buffers were
  full, a `BatchMesh` packed itself in place only if what was in use fit in half of them,
  and otherwise took buffers half as large again. With outlines that come and go at every zoom
  across 20 pixels, Užice's outlines batch had room for 861,000 vertices after two zooms in
  and out, with 285,000 in use (48 MB where 16 are needed), and was still growing. It packs in
  place now up to three quarters full, and takes smaller buffers when less than a third is in
  use: the same two zooms end with room for 575,000.
- **A marker was drawn twice** in the first version here, when a line had one marker that the
  shader has a shape for and one that it hasn't: in the batch and as a sprite. Found by the
  pixel comparison's first run, which is why that's a test now.

**Tests:** markers in `LineBatchMesh.test.js` (the strip, the bytes, the sides, another line,
hiding) and `PixiFeatureLine.test.js` (the strip over the strokes, its own mesh, a zoom that
changes nothing, a restyle, a glow, an image with no shape, sprites without batches, a way
that runs backward); `OsmWay.isOneWayBackward()`; a small area's fill alone, and a tinted
hover, in `PixiFeaturePolygon.test.js`. The e2e tests: every oneway line's arrows are in its
level's strokes' batch and no line is in the scene; an area has outlines only from 20 pixels;
and the shader's arrows cover the pixels that sprites' do. Sixty-seven ways of breaking the new
code were each caught by a test.

### What was built (Nov 23: step 10, hovers and selections in the shaders)

**Decided (Bryan, Nov 23):**
- **The tinted hover fill stays:** "hover fill is looking really good now, I can easily tell
  what's being hovered."
- **A midpoint points the way its line is drawn,** whatever the tags say: with `oneway=-1`
  "the triangular midpoints also switch direction - this feels wrong to me - these should
  always point in the direction the line is drawn."
- **What's below is as he wants it** (Nov 23, after seeing it): "wouldn't change anything
  about it."

**The midpoints first.** Nothing reverses the way, and it wasn't new: `_gatherMidpoints()` has
swapped a segment's two nodes for `oneway=-1` since January 2022 (`5224863af`). That was a
month after the whole line was drawn reversed for that tag, so that its arrows pointed the way
of travel (`a3130ead2`). The arrows got their own reversal later (Oct 2022, and a marker style
now), and the midpoints kept theirs. The swap is gone; `actionAddMidpoint` finds the edge either
way around.

**A hover's glow and a selection's halo are drawn by the batches' shaders, and they move.**
Until now a glow was a `GlowFilter` on a feature's container, so a hovered line or point left
its batch and drew itself in the scene, with sprites for its arrows, and a hovered area drew
its outlines there. A halo was a `LineMesh` for each ring, with a dash texture. Now:

- **A line's glow is a strip along it** (`LineBatchMesh.addGlow()`): the line's stroke mesh with
  round ends and corners, as wide as the line and 12 pixels more on each side. The fragment
  shader fades it from the line's edge outward, and draws nothing over the line itself. For
  that it needs the distance from the line at every pixel, so each vertex has where it is from
  the nearest point of the line (`_writeAround()`): across a segment that runs from one
  side's normal to the other's through 0, and the length of what's interpolated is the
  distance. (It's in the two floats where a line has its distance along itself: a glow has no
  dashes.)
- **An area's glow is the same strip around each ring,** on both sides of its outline, and
  its fill is tinted as before. A small area gets its outline while it's hovered.
- **A point's glow is a picture:** a disc that fades out (`PixiTextures._cacheGlow()`, in the
  symbol atlas), behind the middle of the marker, twice its size and at least 30 pixels. A
  point that draws itself (a vertex above everything, a midpoint, another layer's marker) has
  it as a sprite, and no filter either.
- **Glows are in small batches of their own** (`LineBatchMesh.glows`, `PointBatchMesh.glows`): one
  after each level's strokes, one after the areas' outlines, one under the points. The first
  version put a glow in the batch of what it's around, and a hover in Užice took 11 ms of
  DRAW: a batch that gets or loses a thing builds its index buffer again, for a town's roads.
  In a batch of its own a glow costs what it weighs. An empty batch draws nothing.
- **A halo is two lines along each ring, in one batch for all halos** in the map UI layer
  (`haloBatchAt()`, `drawHalo()`): a dark line 4 pixels wide, and yellow dashes 2 pixels wide
  over it, so the dashes show on a yellow road and on a pale background alike. They **march**
  (a negative width says so): as wide as they say at every zoom and in wireframe, with
  dashes that the shader moves along the line.
- **So nothing of the OSM layer is in the scene for a hover or a selection,** apart from the
  vertices and midpoints that are drawn above everything. A hovered oneway keeps its arrows
  in the batch. `GlowFilter` is left for the lines and areas of layers without batches.

**The clock.** Two numbers move everything, and they're uniforms that every batch shares
(`LineBatchShader.setTime()`, `PointBatchShader.setTime()`): how bright a glow is (it breathes: down to
55% and back in 1.6 seconds) and how far the dashes have marched (20 pixels a second).
`PixiScene.animate(now)` sets them before each frame is drawn, and the opacity of the sprites
that pulse. Nothing in a batch is written, and no feature is drawn again. (The view's uniforms
moved to the scene too, `setBatchViews()`: the halo batch isn't the OSM layer's.)

**Animation draws.** Rapid has drawn a frame only when something changed. While something
is hovered, highlighted or selected (`PixiScene.animated`), `GraphicsSystem` now draws the
scene again as it is, with the clock further on (`_drawAnimation()`): no APP, no frame in the
stats, no `draw` event. `AnimationPacer` says when:

- **20 a second** on a screen that shows 60: every third tick, and none while other frames
  are drawn that often (they move the clock too).
- **A third of the ticks at most.** After an animation draw the next waits two and a half
  times as long as the browser took to come back, up to half a second. Where the GPU needs
  longer than a tick for a frame, the animation slows down instead of taking all of its time.
- **It rests** after 30 seconds in which nothing else was drawn, with one last frame that
  leaves the glows at their brightest, and goes on when something is drawn again. An editor
  left open with something selected doesn't keep the GPU busy.
- **Not at all with `prefers-reduced-motion`:** the glow and the halo are there, and still.

An animation draw costs what any DRAW costs, because Pixi draws the whole scene:

| | Seattle (z17.5) | Užice (z16) |
|---|---|---|
| DRAW, on the CPU | 0.2 ms | 0.2 ms |
| on the GPU (timer query) | 5.3 ms | 13.6 ms |
| animation draws a second | 20 | 20 |
| `requestAnimationFrame` a second meanwhile | 60 | 60 |

So in Užice a selection keeps this machine's GPU busy a quarter of the time. That's an M4;
see the open questions.

**What a hover costs,** the frame after the class changes, medians of 12 features in Užice
(APP + DRAW, ms):

| | before | glows in their features' batches | glows in their own |
|---|---|---|---|
| a road | 2.2 + 2.2 | 2.2 + 11.4 | 1.3 + 0.8 |
| an area | 3.8 + 1.7 | 1.9 + 7.2 | 1.8 + 2.7 |
| a pin | (drew itself) | 1.2 + 9.1 | 1.3 + 0.7 |

**What changed that someone might notice:**
- **Glows are softer and they breathe;** halos have a dark line under their dashes, and the
  dashes move.
- **A line's glow is over everything of its level,** where the filter's was at the line's
  own place among the others. A point's is under every point.
- **An area's pin glows with it,** and so does any vertex or midpoint that's hovered.
- **Other layers' points have the new glow** (they use `PixiFeaturePoint`); their lines and
  areas have the filter still.

**Two things found by looking, which no test had caught:**
- **The first glow drew nothing.** Its strip said only whether a vertex was at the edge, and
  both sides of a segment are: the distance was the same all the way across, and the shader
  faded everything out. The feature had its glow item, visible, in the right batch. The e2e
  tests now count the pixels that a glow changes (`glowPixels()` in `select.test.js`).
- **The map was black with `renderer=webgpu`:** the WGSL named a variable `from`, which WGSL
  reserves and GLSL doesn't. Nothing compiles the WGSL in a test, so `shaders.test.js` checks
  the names each shader declares against WGSL's lists. Also under WebGPU, the atlas uploaded
  its pictures without premultiplying them (the WebGL uploader does), which made the glow a
  hard disc and every picture's faint edge too bright; `AtlasAllocator` passes
  `premultipliedAlpha` now.

**Open:**
- **Weak hardware.** The pacer is the guard against an animation that the GPU can't keep up
  with, and it's untested on a machine where that happens. The lasting answer is to not draw
  the scene again: draw what's still to a texture once, and an animation draw is that
  texture and what moves over it. Then the rate could be 60.
- **The animation runs while what's selected is off screen** (`animated` looks at classes).
  It rests after 30 seconds like any other.
- **30 seconds, 20 frames a second, 1.6 seconds a breath, 12 pixels of glow** are first
  guesses, each a constant.
- **Where a line turns sharply between short segments, the glow is brighter inside the
  corner,** and can reach over the line: the strip overlaps itself there, as a wide stroke
  does (see "Translucent strokes" below).
- **Color still does most of the work.** Movement helps a colorblind user find the halo and
  the glow; the glow's yellow on a yellow road is still weak, and its shape is all it has.

**Tests:** the glow, its distance vector, a line that marches and the clock in
`LineBatchMesh.test.js`; pictures that pulse and from where in `PointBatchMesh.test.js`;
`AnimationPacer.test.js`; the frame loop's animation draws in `GraphicsSystem.test.js`;
`animated`, `animate()`, `setBatchViews()` and the sprites that pulse in `PixiScene.test.js`;
`drawHalo()`, `setGlowFilter()`, the halo of any feature in `helpers.test.js` and
`AbstractPixiFeature.test.js`; the halo batch in `PixiLayerMapUI.test.js`; glows and halos of
lines, areas and points in their features' tests; the glow batches, and the midpoints, in
`PixiLayerOsm.test.js`; the glow's picture in `PixiTextures.test.js`; WGSL names in
`shaders.test.js`. The e2e tests: a hovered road, area and pin stay in their batches and
their glow changes the pixels around them, on both sides, and none elsewhere; a halo is a
click's reach from its road, marches, holds still for a user who asked for less motion, and
keeps its width in wireframe; the animation stops when nothing is hovered or selected; and
with less motion asked for, a glow is on the screen after the one frame that a hover makes, and
off it after the next. Seventy-eight ways of breaking the new code were each caught by a test.

### Order of work

Each step is measured on the tapes of Seattle, Staten Island and Užice (`bun run measure --tape`),
and compared by screenshot with the build before it.

1. **Count what Pixi builds now.** Vertices per layer in frame stats (section 2 asked for it), and
   for a zoom in each place: vertices, bytes allocated, and time in `buildLine`. This is what the
   builder is judged against. **Done (Nov 22):** outside the browser and in the app (above).
   Frame stats count triangles for everything; vertices per layer weren't worth a walk on every
   frame.
2. **The builder's stroke mesh. Done (Nov 22).** In `modules/geo/`, with its tests. Round joins and caps get a
   fixed number of slices, not one that grows with the width in world units (section 2: a cap
   gets 25 to 95 slices where a handful would look the same).
3. **Casings and strokes drawn from it. Done (Nov 22),** and the outlines of areas (above). Each
   is a `Mesh` with a fixed `batchMode` (pixijs#12437) and a dash texture of its own kind. A zoom
   rewrites positions and builds nothing. (`lib/DashLine.ts` went with step 4.)
   *Measured by:* bytes allocated over sixteen zooms in Užice (13.7 GB now; `buildContextBatches`
   was 6 GB of it in section 13 and nothing has reduced it), how often a major collection comes,
   the heap after a load, DRAW.
   *Stop if:* a `Mesh` and its geometry per line hold more than the `Graphics` they replace. Then
   keep `Graphics` for now, and bring step 6 forward.
4. **Hit areas by distance, and the halo and label path from the outline. Done (Nov 22).**
   `lineToPoly()` and its dependence on Pixi's `buildLine` are gone, and `DashLine` with them
   (above). The outline has no cleanup yet: that's the next step's.
5. **Partial-fill bands instead of stencil masks** (section 4). **Done (Nov 23),** with Clipper2
   for the offsetting and its cleanup (above). The masks were most of the draw calls, and the
   mask's `Mesh` was where pixijs#12437 and #12388 bit. Bands depend on the zoom, and are built
   again over the frames after one, as the masks were.
6. **The static tier, for lines first.** A mesh per tile and class with our own shader, ranges, and
   the editing tier for what's touched. Needs hit-testing through the spatial index first. The
   check against a pass (`osmSceneState()`) has to learn to read ranges.
   *Measured by:* the heap (the OSM layer's features are about 520 MB of it), what a zoom
   allocates, a pan's frames, and a drag of one vertex of the largest line and area in each place.
   **Done (Nov 23):** the hit test, lines in two batches a level, and no place in the scene
   for a line that its batches draw (above). The editing tier is a hovered line and nothing
   else: a dragged line is written again in its batches, at the cost it had.
7. **Building in a worker,** when the numbers say main-thread building is what's left: a tile that
   arrives, and the first draw after a load. **Probably not needed** (Bryan, Nov 23: "sounds
   like it may be unnecessary"): building a stroke mesh or a fill's triangles is a small part of
   making a feature now. Skipped; a profile of a load would have to ask for it.
8. **Polygons and points in the static tier.** A point is two or three `Container`s today, and
   a `Container` is 0.7 KB before it draws anything (section 13).
   **Done (Nov 23):** every fill in a `FillBatchMesh` and every outline in a `LineBatchMesh`, and
   every point in a `PointBatchMesh` (above). The other layers' features are as they were.
9. **Line markers in the stroke shader** (Bryan, Nov 23: after step 8). Oneway arrows and sided
   markers are a sprite every 30 or 35 pixels along a line, built again at every zoom, and they
   keep one line in ten in the scene: 103 of Seattle's 160 draw calls. The stroke's shader has
   the distance along the line, and can draw them from it.
   **Done (Nov 23):** a strip in the strokes' batch for each line with markers (above).
10. **Hovers and selections in the shaders, animated** (Bryan, Nov 23). The glow of a hover
   was a filter on a container, which kept hovered features in the scene; a halo was a mesh
   with a dash texture.
   **Done (Nov 23):** glows and halos in batches, a clock in the shaders, and animation draws
   (above).

Steps 2 to 5 are section 7's step 6, in more detail and in a different order: strokes before
bands, because the stroke mesh is the simpler product and the larger share of the garbage, and it
settles how typed arrays reach Pixi before the hard geometry starts.

### Decided (Bryan, Nov 22)

- **Strokes first, then bands.** Strokes are simpler, and a band is a stroke with an offset.
- **Try Clipper2 for the band's offsetting,** and measure its size and time before deciding
  between it and code of our own. Conflation's buffers (`backlog/conflation.md`) want the same answer.
  *The trial's outcome (Nov 23, step 5): `clipper2-ts`, 18 KB gzipped. Bryan agreed (Nov 23):
  it works well on our data. `clipper2-wasm` is worth keeping in mind, but not at the cost of
  relaxing the CSP now.*
- **Round joins and caps start at 10 slices for a half circle,** more only if they look jagged.
  The lines are thin, and a vertex marker often covers the join anyway.
- **Every casing of a level before every stroke** (Nov 23, built in step 6), and **fewer draw
  calls are a result in themselves** (Nov 23: the test machine is an M4, and many users have
  less). Both are quoted in "What was built (Nov 23: step 6, the rest)".

### Open questions

- **The frame of a zoom is still 125 ms in Užice,** half of it DRAW. Not looked at yet: every
  mesh's vertices are copied into Pixi's batch again (24 bytes a vertex), and the features move
  to other tiles when a whole zoom level is crossed.
- **Dashes without textures everywhere.** The OSM layer's lines and outlines get their dashes
  from the batch's shader (steps 6 and 8), and halos too (step 10). The lasso and the other
  layers' lines are `LineMesh`es with a texture per pattern, and Pixi's batch holds 16 textures.
- **A halo that doesn't cross itself.** It's the outline as built (step 4), loops and all: fine
  around most features, tangled around a tight curve or a staircase's arcs at z16, as it was
  before. Clipper would clean it (step 5 has it now): under 0.1 ms for a way of a few dozen
  nodes, 12 to 18 ms for a relation of 2,400, on every frame of a drag. If halos and the label
  path both moved to it, `geomStrokeOutline()` would have no caller left.
- **A band that doesn't depend on the zoom.** The band is worked out again at every zoom, because
  its width is in pixels. Inside one face of an area's straight skeleton, the distance to the
  edge is the distance to one line, which a triangle's corners interpolate exactly. So a mesh of
  those faces with the distance at each vertex, built once, could be cut at any width by a
  shader (or by clipping each face on the CPU). That's for the static tier, and it needs a
  straight skeleton that survives OSM's polygons.
- **The `inradius` is good to 1 unit,** which is 8 pixels at zoom 19. Clipper is asked in that
  margin, so nothing is drawn wrong; a finer `polylabel` would ask it less often.
- **Snapping by distance.** The pointer finds the OSM layer's features through the spatial index
  (step 6), and each still answers with its drawn hit area, in drawing order. Choosing the
  nearest line, or a vertex before a line, is a redesign of hover and snapping
  ([`scene.md`](scene.md) section 5).
- **The other layers' features are still found by Pixi's walk.** Rapid's datasets, custom data,
  photos and QA items: few features next to OSM's, until a dataset of buildings is on.
  A layer takes its own with `scene.setHitTester()` and a `hitTest()` like the OSM layer's.
- **Translucent strokes.** A stroke mesh overlaps itself where a line is wider than a segment is
  long: most corners at z16 (above). An opaque line doesn't show it. Tunnels are drawn at 0.5
  (`StyleSystem`), and some other layers' lines at 0.7. Looked at with step 3: Seattle's tunnels
  look the same as with Pixi's builder, which overlaps there too. Not looked at: the data layers.
- **A smaller vertex.** 28 bytes in a stroke mesh (56 in a batch, 16 of them how the line is
  drawn, and the casing and the stroke each have their own copy), and every vertex at a corner
  repeats the corner's point and distance. An index into the line's own coordinates would take it to 16 to 20, for the CPU's
  sums; a shader wants the point in each vertex. Step 3's heap numbers say it isn't urgent: the
  heap fell 159 MB with the vertex as it is, and the objects cost more than the arrays.
- **A casing and its stroke could share their vertices.** They're in two batches (step 6), each
  with its own copy of the line's triangles, 56 bytes a vertex. One buffer of the triangles and
  two of how they're drawn (16 bytes a vertex each) would be a third less memory. A line
  without a casing would then cost the casings' batch its vertices for nothing: 27% of Užice's
  lines.
- **`syncShader` for each batch.** Pixi sets every uniform again for each mesh with a shader of
  its own (its `unsafe-eval` polyfill makes garbage doing it: 80 MB over sixteen zooms in Užice
  with 83 batches; there are 16 now).
- **Where a worker gets coordinates from.** Packed by the main thread and transferred, or built
  where the OSM data is parsed.

## 16. The other layers in batches (Nov 24)

Until now only the OSM layer drew in batches. The photo layers (Mapillary, KartaView, Streetside),
Mapillary's detections and signs, the QA layers (KeepRight, Osmose, MapRoulette, OSM notes), the
Rapid datasets, custom data and GeoScribble drew a display object for each feature, and Pixi's
hit test walked all of them. They draw in batches now, through two shared pieces:
`AbstractPixiLayer._drawInBatches()` (in place of `feature.update()`: the feature takes its
container's batches with `placeInBatches()`, and goes in the scene only if it draws something
itself) and a hit test for any layer, from an R-tree of where its features are
(`AbstractPixiLayer.hitTest()`). The edit blocks were left: they draw into a group, are never
interactive, and seldom have anything.

**Where they cost, first.** Bellevue at z17.5 (`map=17.5/47.6155/-122.2005`), live, with
Mapillary's photos and detections and signs, Streetside, the QA layers and the City of Bellevue's
buildings on (KartaView had nothing there): 13,093 photos, 6,389 detections, 964 Streetside
photos, 107 buildings, about 100 QA markers. M4, Chrome, medians.

| | Before | Mapillary photos in batches | All of them |
|---|---|---|---|
| Draw calls | 25 | 26 | 28 |
| Render groups | 51 | 51 | 55 |
| Containers in the scene | 87,121 | 29,339 | 413 |
| A pan frame (20 px a tick, inside the cull box): APP | 29.9 ms | 20.8 ms | 22.1 ms |
| ..DRAW | 22.6 ms | 5.8 ms | 1.5 ms |
| A redraw frame: DRAW | 1.2 ms | 0.5 ms | 0.2 ms |
| A pointer event: Pixi's hit test | 1.79 ms | 0.36 ms | 0.006 ms |
| ..the layers' own | 0.02 ms | 0.03 ms | 0.04 ms |

- **Draw calls weren't the problem here, and went up by 3.** Pixi merged the photo and QA
  markers into a few batches of its own, across layers. Each layer has its own batches now: a
  photo layer one for its sequences and one for its markers, a QA layer one for its markers.
- **A pan's DRAW was the markers at the edges** being shown and hidden: each made Pixi collect its
  layer's render group again, 13,000 containers and their sprites for Mapillary. In a batch,
  showing or hiding a marker is a byte in its vertices.
- **The APP phase didn't move:** those layers still do their pass on every frame (Mapillary 15 ms,
  the detections 4 to 8). That's `keepFeatures()`, the next thing for them.
- **The first version of the layers' hit test asked every feature** whose box the pointer was near,
  by walking them all: 0.46 ms for Mapillary's 13,000. The R-tree, written only when a feature's box
  changes, takes it to 0.03.

**Checked against sprites,** one layer at a time in one build (`layer.useBatches`), the others
on: the map's pixels, and the feature that the scene's hit test finds at 4,800 points.

| Layer | Pixels that differ (of 6 million) | Points where the hit differs |
|---|---|---|
| Mapillary photos | 7 | 31, then 0 (below) |
| Mapillary detections | 50 | 0 |
| Mapillary signs, MapRoulette, KeepRight, Streetside | 0 or 1 | 0 |
| Osmose | 2,312, then 0 (below) | 0 |
| The Bellevue buildings | 883 | 2 |

- **Photos taken at one place have the same order in the batch,** and the hit test took whichever
  the R-tree found first, where the batch draws the one it was given last on top. `featureOrder()`
  now asks the batch which it draws later (`BatchMesh.drawIndex()`), so the feature that's hit is
  the one that's seen. (The OSM layer's points at one place were the same.)
- **The Osmose layer moved its icons after drawing** (`feature.icon?.position.set(0, -17)`), into
  the head of its taller pin, and a batch has no icon sprite. The height is in
  `PixiFeaturePoint._layout()` now, for each kind of pin; MapRoulette had the same line.
- **The buildings that differ are the ones under 20 pixels:** in a batch an area that small is its
  fill alone (section 15, step 9), and those fills are what's hit at the 2 points.
- **A photo that's selected or highlighted** was drawn over the others by its container's
  `zIndex`. In the batch it has an order above every other photo's.

Clicking a photo with the real mouse hovers it, selects it and opens the viewer, and its yellow
viewfield is drawn over the rest.

## 17. The other layers keep their features (Nov 24)

With every data layer in batches (section 16), what was left of a pan in Bellevue was their
passes: Mapillary's 15 ms and the detections' 4 to 8, on every frame. Now each keeps its
features as the OSM layer did after section 8, before section 12: it asks its service for the
tiles that cover the view on every frame, calls `keepFeatures()`, and gathers its data by the
frame's cull box on a pass. The services' getters take an extent for that, passed to
`spatial.getVisibleItems()`. A class on the layer's own data, a zoom, a feature still waiting
for a texture, and anything that marks it dirty still mean a pass.

**What had to ask for a redraw, and didn't.** Keeping features is safe only if every change to
what a layer draws names it. Traced for each layer:

- **Its data arriving:** every service already named its layer (section 12, and the requests
  that name their layer, Nov 24).
- **The photo filters** (dates, usernames, flat or panoramic) asked for nothing at all. That was a
  bug before this: since the scene asks for a frame when a class changes, `PhotoSystem` stopped
  asking for one in `_photoChanged()`, and a filter showed on whatever frame came next. Now the
  filters ask each photo and detection layer for a redraw.
- **A QA issue that changed** (`replaceItem()`, `removeItem()` in the KeepRight, Osmose and
  MapRoulette services, called by their editors) asked for nothing; the layer's next pass picked
  it up. Now they name their layer.
- **Accepting or ignoring a Rapid feature** is an edit, which only the OSM layer is told of. Now
  `RapidSystem` asks the Rapid layer for a redraw when what was accepted or ignored changes
  (an undo too).
- Left as they were: a photo's viewfield turning with the viewer (it names its layer), a selected
  photo or issue (classes), custom data loaded (the layer is turned on again, which names it),
  a dataset turned on or off, or restyled (`RapidSystem`, the dataset settings).

**What it does** (Bellevue, z17.5, the same layers as section 16, M4, two runs each, old build
then new). A glide: the view moves 6 px on every tick for 240 ticks, out and back.

| | Before | After |
|---|---|---|
| A pan frame inside the cull box: APP + DRAW (median) | 22 + 1.5 ms | 0.8 + 0.6 ms |
| Glide: a frame, median / 90th percentile | 22.5 / 29 ms | 2.1 to 2.6 / 3.3 ms |
| Glide: ticks over 25 ms, of 240 | 112 | 12 |
| Glide: ticks over 50 ms | 1 | 4, 5 |
| Glide: the longest frame | 63, 65 ms | 89, 90 ms |
| Features made (Mapillary's photos) | 13,093 | 25,549 |

- **Nearly every frame is under 3 ms where it was over 20.**
- **The frame where the view leaves the cull box is longer,** and there's one every 256 px of
  pan: every data layer does its pass in that frame, over the cull box, which holds about twice
  what the view does. 47 ms at the median, up to 90 when the box moves over photos not made yet.
  The OSM layer had the same, until it followed the box without a pass (section 12) and put off
  what's outside the view (section 10). The other layers can do both; not done yet.
- **The glide drew 28 to 29 frames a second in both builds,** a frame on every other tick of the
  script. It's the same in both, so it isn't the layers; not looked into.

Checked in the browser: a pan inside the cull box keeps every data layer's features (29 frames
of 30, the other being the pass for a new box), turning panoramas off and on hides and shows them
at once (25,549 photos, 10,918 without panoramas), and the e2e test that adds a Rapid feature
checks that the Rapid layer keeps its features on a small pan and stops drawing the feature once
it's accepted.

## 18. The other layers follow the cull box, and cull later (Nov 24)

Section 17 left a frame that every data layer did its pass in, when the view left the cull box:
47 ms at the median in Bellevue, up to 90. Split by what each layer did in it:

| Bellevue, frames where the view left the box | Mapillary: render + cull | Detections | Streetside | Rapid |
|---|---|---|---|---|
| Over photos already made (made 0) | 20 to 34 + 1 to 5 ms | 7 to 12 + 1 to 2 | 1.5 to 2 | |
| Over new ones (made 100 to 300) | 22 to 27 + 2 to 5 | 9 to 10 + 1 to 2 | 4 to 5 | 2.6 to 3.6 |

So it wasn't making features, and only a little the cull: Mapillary's render took 20 to 34 ms with
nothing to make or draw. That's walking and filtering every photo in the box again (and a date
parsed for each, in `filterMarkers()`).

**Following the box.** A data layer now asks `_gatherExtents()` what to gather: nothing while the
view is inside the box, the strips the new box covers that the old one didn't when it leaves
(`extentMinus()`, moved here from the OSM layer), and the whole box for a pass. What it gathers
in the strips belongs to the last pass, and `cull()` leaves the features alone on that frame.
Features are drawn with `updateFeature()` (with the container they're drawn for), so what's
outside the view waits for later frames.

**Culling later** (Bryan's idea: CULL as a phase of its own, done when there's time). What the
box left behind is outside the view. A layer that followed its box notes a cull as due, and after
every layer has rendered, a frame with time left hides what's outside the box and destroys what's
been hidden for 20 moves of the box (`cullLater()`; the aging by moves came from the OSM layer).
Without time, another frame follows. The OSM layer's `_moveBox()` still hides at once, by its
index.

| Bellevue, the same layers, M4 | Section 17 | Now |
|---|---|---|
| 12 pans of 300 px, out and back: the worst frame's APP | 47 (median of the box moves), 90 | 26 ms |
| ..a frame that follows the box: Mapillary, detections | a pass, 20 to 34, 7 to 12 ms | 7 to 11, 3 to 5 ms |
| Glide (240 ticks): the longest frame | 89, 90 ms | 25, 27, 35 ms |
| Glide: ticks over 25 ms | 12 | 10, 11 |
| Glide: median frame | 2.1 to 2.6 ms | 2.1 to 2.4 ms |

The longest tick of a glide was 83 ms in one run of three, with no frame over 27 ms in it.

**Checked against a pass:** after six pans out of the box in all directions, and again after six
more, a full pass of each data layer (`gfx.immediateRedraw(layerID)`) changed nothing that was
shown: no feature hidden, shown, or drawn in another order, for 28,000 photos, 14,500 detections,
2,000 Streetside photos, the Rapid buildings and roads, and the QA markers. Getting there took two
fixes to the deferred cull:

- **It hid by each feature's own shape,** and a photo sequence is a feature for each of its parts:
  281 parts outside the box were hidden that a pass keeps, because the sequence reaches in. It
  keeps a feature while any feature of its data reaches in now.
- **The Rapid layer draws the ends of the roads it gathers,** whatever box the ends are in: 3 were
  hidden that a pass shows. Which data a layer draws because of other data is the layer's to say
  (`_gatheredInBox()`). The first try used the layers' parent and child data instead, which hid
  3,245 Mapillary photos too few: their sequence is their parent, but a pass gathers each photo by
  its own place.

What's left is in "Where it's heading": a tile that arrives is still a pass of its layer, and so is
a hovered photo.

## 19. Data that arrives, from `SpatialSystem` (Nov 24)

After section 18, a tile that arrived was still a pass of its layer: each service wrote its tile to
its spatial cache, then asked for a redraw of the layer that draws it (`gfx.deferredRedraw(layerID)`).
That was a pass (Mapillary's 15 to 34 ms in Bellevue), every service had to know which layer draws
its data, and had to remember to ask: the QA issues that their editors changed didn't (section 17).

Bryan's call: `SpatialSystem` is the natural place to know where data arrived. Now every write to a
cache is noted (where items appeared or moved from, which were replaced or removed, a cache cleared)
and reported once the task that wrote it is done (`datachange`). The scene passes each change to the
layers that draw from that cache (`gathersFrom()`, `spatialChanged()`), and asks for a frame. A layer
gathers where data arrived as it gathers the strips of a moved box, with no pass; the features of
replaced or removed data are hidden if that gathering doesn't find them again. A cleared cache is a
pass. About 18 redraw calls left the services, and so did the three `loaded…` events Mapillary
emitted, which nothing listened to anymore. Vector tiles are cached per source and zoom, so the
Rapid layer (Overture) and custom data ask the vector tile service which caches are theirs
(`holdsData()`).

The OSM layer was told by `MapSystem`, which heard `merge` and `stagingchange` from the editor and
cleared the filter cache. Now the OSM layer listens to the editor itself (as the Rapid layer listens
to conflation), and `FilterSystem` clears its own cache. OSM keeps its own path because `merge` says
what a tile reshaped, which a cache can't, and its local indexes are written on every edit.

**Measured** (Bellevue, the same layers as section 16, five pans of 700 to 900 px into places not
loaded yet, live): no pass of any data layer while tiles arrived, but 4 or 5 of the Rapid layer's,
for conflation results. The longest frames, 25 to 46 ms, were making features: 1,084 Mapillary
photos made in one frame (13.7 ms), since the drawing waits but making doesn't.

**Checked against a pass** after those pans: a full pass of each data layer changed nothing shown.
The first time, 3 parts of one Mapillary sequence were shown by the pass and not before: the
sequence curved around the cull box, so its box reached in and none of its parts did. The deferred
cull of section 18 went by the parts. It goes by the data's own box now, which is what a cache finds
it by (the Rapid layer, whose roads are OSM entities, still goes by its features).

**A flaky e2e test that wasn't.** "leaves every label where it is while features are hovered" had
failed now and then in full parallel runs, and passed alone. With this change it failed 3 times in 6
full runs, against none in 4 of the commit before, so I looked. A copy of the test that traced one
point (a Subway, which got a label after a hover and had none before) showed it every time: the
point's change notice was still in label space when the map went idle. A feature that changes after
the labels layer has placed this frame's labels (drawn in the scene's catch-up after every layer, or
hidden by a deferred cull) leaves its notice there, and the labels layer didn't count it as waiting,
so no frame came to look at it: its label waited for whatever drew the next frame (here, the hover).
This change put more work after the layers render, which made it likelier. Now the labels layer
counts untaken notices as waiting (`labelSpace.numChangedFeatures`), and throws them away while
labels are off (or they'd ask for frames forever). Four full runs passed after the fix.

**Seen on the way:** downtown Seattle at z17.5 has 107,000 Mapillary photo features and 295,000
detection features in the cull box (280,000 visible), where Bellevue has 28,000 and 14,500. After a
load the layers spend a few seconds drawing what's outside the view, at about 20 frames a second.
That's a question for a level of detail (`design/filter-system.md` section 6), not for this.

## 20. What culling leaves for the collector (Nov 24)

Bryan's worry: a feature hidden for 20 moves of the cull box is destroyed (a number picked by
feel), so a lot may become garbage at once, and a major collection may follow. Measured in Bellevue
with the photo, detection, QA and Rapid layers on: 50 pans of 300 px in one direction, every one
out of the cull box, with a trace of the collector's work on the main thread.

| | First run (much not loaded yet) | Second run (loaded) |
|---|---|---|
| Features destroyed in all / at most in a frame | 968 / 477 | 789 / 328 |
| The collector on the main thread | 5.5 s | 3.6 s |
| ..major collections | 2, 109 ms (longest 55) | 2, 130 ms (longest 65) |
| ..minor collections | 1.6 s | 0.76 s |
| Ticks over 50 / 100 ms | 26 / 14 | 21 / 10 |
| Mapillary's features afterwards | 92,600 | 114,300 |

- **Destroying isn't where the garbage comes from here.** A few hundred features in a frame, and
  each move's are destroyed together 20 moves later, so the destroying is already spread over
  the moves. Most of the collector's time goes with making features and gathering data: each strip
  the box moves over makes thousands of photos.
- **What's hidden is kept until the box has moved 20 more times, however much it is.** After the
  pans, the layers held 79,500 hidden features (57,500 of them Mapillary's), 147 MB of a 2.76 GB
  heap (measured by destroying them between two collections): about 1.85 KB each. If the view
  stops, they stay. A heap that size is also what makes marking slow (section 13).

So the fix is less about time-slicing the destroys than about how much is kept: destroying the
oldest hidden features first, as frames have time, and keeping about as many as a cull box shows
(enough to pan back), would bound it. Reusing features' objects (a pool per kind) would take away
both the making and the destroying, and is the bigger change.


## 21. The minimap draws again (Nov 24)

The minimap had been black since the layers began drawing in world coordinates (commit
`9d46afca3`). It gives its background tile layer a mock `gfx` whose `origin` was the minimap's stage,
with no transform, so the tiles were drawn at their world coordinates, millions of pixels off its
200×150 canvas. Its stage now has an `origin` container under it, which `UiMinimap._updateOrigin`
places for the minimap's viewport (`screen = (world - WORLD_HALF) * scale + translation`, as
`GraphicsSystem` does, without the rotation), and the tile layer's group goes in that. The
viewport box stays on the stage, in canvas pixels.

`test/e2e/minimap.test.js` checks that a tile covers the middle of the minimap's canvas. The
tests' imagery is a transparent pixel, so it looks at where the tiles are, not at the pixels.


## 22. A weak machine: a Surface Pro 4 (Nov 27)

The first numbers from hardware weaker than the M4: a Surface Pro 4 (Core m3-6Y30, Intel HD 515,
4 GB, no fan, Windows 10, Chrome 158, ANGLE on Direct3D 11), its window 1368×785 at a pixel ratio
of 2. The Mac drove its Chrome over the network (`RAPID_CDP_URL`, "Testing on Other Devices" in
AGENTS.md), with one tape for both machines and the M4 at the same window size.

| Surface / M4 | Redraw APP | Redraw GPU | Glide fps | Ticks > 25 ms (of 240) | Restyle done |
|---|---|---|---|---|---|
| Seattle | 40.4 / 7.8 | 21.2 / 3.6 | 17.4 / 57.4 | 122 / 1 | 524 / 84 ms |
| Staten Island | 127.7 / 20.9 | 33.6 / 5.2 | 20.4 / 57.5 | 148 / 2 | 615 / 134 ms |
| Seattle, imagery only | 2.6 / 0.5 | 5.9 / 2.3 | 59.3 / 60 | 0 / 0 | |
| Seattle, no imagery | 51.3 / 9.8 | 21.8 / 3.8 | 12.9 / 57.3 | 151 / 1 | |

- **The GPU limited panning.** Imagery alone glided at 60 frames a second. The OSM layer added 16 ms
  of GPU a frame in Seattle, in 21 draw calls: not the number of draw calls, but what they drew.
- **CPU work was 5 to 6 times slower** (Staten Island's `gather` 10 times). The 6 ms APP budget
  spread a restyle over 13 frames; it held.

**What the GPU spent it on.** Redraw GPU ms, Seattle / Staten Island, one session:

| Antialiasing, resolution | GPU |
|---|---|
| on, 2 (what Rapid did) | 20.6 / 30.6 |
| off, 2 | 9.2 / 12.3 |
| on, 1 | 8.0 / 13.2 |
| off, 1 (`quality=low`) | 4.7 / 7.9 |

Each halved it. With antialiasing off at a ratio of 2, screenshots looked the same as with it:
lines and the edges of areas included, since the steps it smooths are half a CSS pixel there. So
`GraphicsSystem._quality()` turns it off at a ratio of 2 or more, and keeps it below, where the
steps show and there are a quarter as many pixels to smooth. Measured after the change: 8.9 /
13.0 ms. (A resolution of 1 at a ratio of 2 blurs text and icons, so it's only `quality=low` and
what a lost context falls back to.)

**The pixel ratio can change while Rapid runs**: the window moves to another display, or the
browser zooms. Antialiasing is chosen when the WebGL context is made, so `_tick()` compares the
ratio with the one Pixi was made for, and Pixi is replaced (`_replacePixiAsync()`, the same path as
after a lost context) when its resolution or antialiasing should change. The scene keeps its
classes then, so what's selected stays selected. (A `matchMedia()` listener would have done it
without looking on every tick, but Chromium didn't send it its change in a headless test.)

**A lost context hadn't been survived since the glows.** A batch of glows was destroyed with its
batch and again with their container, and Pixi's `Mesh` throws the second time; then
`PixiScene.reset()` kept containers from the destroyed stage. Both fixed, with an e2e test. The
minimap's reset, done while `statuschange` was being sent, made the listeners after it miss the
event; it waits for the event to finish now.

Still open from here:

- **The atlases are 8192 square on the HD 515**, three of them: 768 MB of texture if all are
  allocated, on a machine with 4 GB shared with the GPU. It reports a `MAX_TEXTURE_SIZE` of 16384.
  Older hardware has reported sizes it then lost its context over (meta/Rapid#1658).
- **`preserveDrawingBuffer` and `multiView`'s copy** are the next fixed GPU costs to measure.
- **A pass is 90 ms of CPU in Staten Island** on this machine, where glide frames now wait.

**Profiles on the Surface** (Nov 28, Chrome's sampling profiler over CDP, the build with
antialiasing off). Three cases:

- **A full pass in Staten Island:** 90 to 115 ms of APP, against 19 to 20 on the M4. What chases
  memory slowed most: `entitiesInBox` 21 ms a pass against 2.5 (8×), `vertexKind`,
  `syncFeatureClasses` and the `geometry` getters 7 to 10×. What computes slowed 3 to 4×
  (`renderPolygons` 34 ms against 8). A full pass is rare now (a filter, the styles), so this
  matters less than it looks.
- **A glide over what's loaded:** a frame is 1.8 ms of APP and 0.9 of DRAW, and a frame with a new
  cull box 34. The long ticks (39 of 240) are mostly outside any long task: the GPU and the
  compositor, not the main thread.
- **A glide into new places** (what a user does): 171 to 187 long ticks of 480, and in one run
  single frames of 4.4 s and 0.9 s of APP (not caught in the profiled run). Of 14.5 s profiled:
  the gfx tick 25% (APP 2.5 s, Pixi rebuilding render groups for new features 1.1 s), the
  validator 16% (outdated and deprecated tags on new entities, on the main thread), OSM data
  arriving 10% (worker messages, `structuredClone`, the spatial index's bulk load, merging),
  rasterizing labels 5%, UI work on `draw` 3%, unattributed native time ("(program)") 18%.
  - **A label costs 16 ms to rasterize** there (3.5 on the M4): `PixiLayerLabels` renders it
    with WebGL and reads it back with `readPixels`, a GPU stall. Pixi's `CanvasTextGenerator`
    draws it in a 2D canvas, which the atlas can take as it is.
  - **`UiContributors` runs `editor.intersects()` on the whole view every second** while the
    map draws (about 30 ms there), and the overlay list redraws on the same beat.
  - **The frame stats' `performance.measure()`** is 0.4 ms a frame there.

**What came of the profiles** (Nov 28, the Surface; a glide of 480 ticks east into places not
loaded yet, so each run sees other data, and the numbers are rough):

- **Labels** are drawn in a 2D canvas with Pixi's `CanvasTextGenerator` and given to the atlas as
  they are: 1.0 ms a label, where `readPixels` made it 16 (the worst drain went from 66 ms to 2).
  A label's texture is a pixel larger each way than before, the size `measureLabel()` gives.
- **`UiContributors` and the overlay list wait until the map stops drawing** (debounced, not
  throttled).
- **The validator gives its chunk back after 4 ms** (`SLICE_MS`). Its idle tasks were up to 130 ms
  (and once 2 s); now the 90th percentile is 5.7 ms, and the longest one entity (a bus route
  relation, 21 ms).
- **Memory was what made the multi-second stalls.** A memory dump (`memory-infra` over CDP) had
  Chrome's GPU process at 2,040 MB and the renderer at 1,340, on a machine with 3.9 GB: Windows was
  paging, and a profile of one glide was 34% garbage collection. The atlases were three 8192
  textures, which ANGLE's Direct3D 11 keeps twice. At 4096 the GPU process is 620 to 850 MB.
  - **The bin packer fragments:** in a test of labels coming and going, a slab refused a label
    after 500 to 3,000 of them with 3 to 13% of it used, at either size. A new slab was made, and
    an empty one was never destroyed (the code was commented out), so the text atlas grew all
    session. Now an empty slab is destroyed, except the first. A packer for rows of one height
    would suit labels better.
- After all of it, the same glide: 118 to 138 long ticks of 480 (171 to 253 before), 5 to 7 s
  of them (10 to 39 s), and no stall over 400 ms seen. Most long ticks are outside long tasks now.

**`multiView` and `preserveDrawingBuffer`** (Nov 28, the Surface, `measure --fresh`, long ticks of
a glide of 240, Seattle / Staten Island; the GPU column barely moves, since the copy isn't in the
timer query):

| | Long ticks |
|---|---|
| both on (what Rapid did) | 21 / 60, and 22 / 59 at the end |
| `preserveDrawingBuffer` off | 19 / 59 |
| `multiView` off | 6 / 25 |
| both off | 11 / 18 |

So `multiView`'s copy was most of what the glide waited for, and `preserveDrawingBuffer` nothing
(as on the M4). `multiView` is on only while the minimap is shown now (`gfx.setMultiView()`, a new
Pixi on a new canvas each time). Measured after: 9 / 21, and 17 / 26 in a second run.

**The validator's slices cost throughput.** At 4 ms a task and one task a tick, `measure`'s loads
(which wait for the scheduler to empty) went from 10 to 21 s in Seattle on the M4. Validation
uses what's left of the tick now (`scheduler.timeRemaining()`, as `requestIdleCallback`'s), across
chunks: the M4 loads Seattle in 5.4 s and Staten Island in 8.1 (10.3 and 31.1 before any of this),
the Surface in 23 and 33 s. Its idle tasks there: 90th percentile 7.2 ms, longest 13.6.

**The glide into new places, after all of this:** 48 long ticks of 480, 2.5 s of them, where it was
171 to 253 and 10 to 39 s. On the M4, Seattle's redraw is 1.1 ms of GPU and Staten Island's 1.7
(3.6 and 5.2 before antialiasing went at ratio 2 and `multiView` went). (`scene.md` warns that
timer queries misbehaved in bursts with `multiView` off; these are single frames.)

**What new data costs** (Nov 28, the Surface, a CPU profile of the glide into new places, 12.5 s):
the OSM layer making and restyling features 1.2 s, of which `styleMatch` was 1 s (80 µs a call,
nothing cached); labels 0.8 s; `EditSystem.merge` 0.7 s (building entities, a `structuredClone`
of each one's fresh props among it: 0.23 s); Pixi's render groups 0.8 s, mostly our
`BatchMesh._buildIndices` building whole index buffers again as features join (0.3 s); the worker's
messages 0.3 s; validation 0.2 to 0.4 s; `(program)`, native work on the main thread, 3.9 s.
- **`styleMatch` caches its matches** by scope, geometry and tags (`style-system.md`): 6 µs a
  cached call. A full restyle in Seattle went from 356 to 136 ms of matching; in the glide, 1 s to
  0.6 s (new data has new tag sets).
- **Chunks of what arrived are sized by what they cost.** `_renderArrived` drew 1,000 entities
  before it looked at the time, 30 to 65 ms on the Surface (the comment said a millisecond, from
  the M4), and a tile's first chunk was in every 80 to 150 ms frame. Now a chunk is what the last
  ones say fits in 4 ms. The OSM layer's longest render in the glide went from 78 to 149 ms to 27 to
  38 ms. The M4 loads Seattle in 5.9 s and Staten Island in 7.6 (5.4 and 8.1 before).
- **Long ticks didn't change** (72 to 98 of 480 either way, unprofiled): the work is the same, and
  while the view moves the budget is half of what recent frames cost, which settles at 15 to 25 ms
  on the Surface. Most long ticks are frames that used their budget. That's the budget sweep.

**The budget sweep** (Nov 28, the Surface, the same glide, two runs or more each). The budget itself
barely mattered: 6 ms flat while moving, a quarter of recent frames instead of half, or 3 ms, all
gave 58 to 108 long ticks of 480, as the budget as it is did (68 to 77). Timing the long ticks said
why: APP was half of their time (1.4 to 1.6 s of 3 to 4), and frames with a budget of 6 ran 30 to
50 ms. The OSM layer's `continueWaiting` (now timed in its steps: `changed`, `arrived`, `redraw`,
`make`) made 64 features in each call to `_renderChanged` and 64 more in `_makeWaiting` whatever the
time, and drew 32 again; labels placed 25. Those floors were sized on the M4, and on the Surface
each cost 10 to 20 ms.
- **The floors are time now:** a millisecond of each kind of work in a frame that's out of time
  (`frame.mayGoOn()`, `PROGRESS_MS`). Long ticks went to 20 to 34 (fewer than half), the 90th
  percentile tick from 33 ms to 16.9, and APP's share of the long ticks from 1.4 s to 0.24.
  The price: the map catches up after the glide in 0.6 to 0.9 s instead of at once, and while it
  moves about twice as many features in view are waiting. The M4 doesn't change (Seattle 5.4 s,
  Staten Island 8.2; glides 58 frames a second, one long tick).
- **Drawing in the same tick after a longer APP** (`DRAW_SAME_TICK_MS` 12 or 16, against 8) draws
  more frames (400 to 450 against 295) but misses more refreshes: 72 to 105 long ticks. 8 stays.
- **What's left in the long ticks** is outside the frames: `EditSystem.merge` 0.45 s, the worker's
  messages 0.23 s, and 0.25 s of other work (promise callbacks after the ticks, the garbage
  collector). Inside, `_renderArrived` still overruns its chunks (10 to 14 ms for a 4 ms chunk):
  the cost of an entity varies by tens of times, and most of it is `styleMatch` missing its cache,
  because the key has every tag (names, addresses), and a point's tags are nearly all different.

**`styleMatch`'s cache key** (Nov 28). The key had every tag, so most points missed (names,
addresses). Now it has only the tags that can change the match (`style-system.md`). In Seattle,
2,500 different tag sets make 920 keys (Staten Island: 3,800 and 570), and no feature matched
differently. In the Surface glide, misses went from 1,850 to 480 of about 5,000 matches, and
matching from 436 to 273 ms. A hit costs 3 to 5 µs there; a miss in the glide, 150 µs or more
(points: the presets for the icon, and every selector). The OSM layer's `arrived` step went from
465 to 400 ms, and the map caught up 0.5 to 0.6 s after the glide (0.6 to 0.9). Long ticks didn't
move (28 and 31): they're the merge and the worker's messages now.

**What a merge costs** (Nov 28, the Surface glide: 6 merges, 16,000 entities given, 11,500 new).
They took 481 ms, 16 to 90 ms each, and each was a long tick of its own. Making the entities was
half of it: `structuredClone` of each one's props, 7 µs a node there, of 7.7. Then the rebase
(way shapes, 100 ms), the spatial indexes (a bulk load per way for its segments, 125 ms), and the
validator's listener gathering what's related, in the merge's own task (80 ms).
- **Merged props are kept as they are** (`edit-system.md`), and other copies of OSM props are a
  deep copy of plain data instead of `structuredClone` (a node: 1.7 µs, of 7.7). Making the
  entities went from 240 ms to 4.
- **Way segments go in the index in one write**, and spatial items are built as single literals.
- **Validation of what merged waits for a task of its own.**
- Merges went from 481 ms to 200 to 215 (the biggest from 90 to 60), long ticks in the glide from
  28 to 31 to 24 to 28. The M4 loads Seattle in 5.3 s and Staten Island in 7.5 (5.4 and 8.2).
- **What's left:** the rebase's way shapes (65 ms) and the indexes (100), which are the work itself.
  Outside the merge, the worker's messages are 215 to 250 ms: deserializing 16,000 entities' props
  (a node is an object, its `loc` and its `tags`). And in the same profiles, `BatchMesh._buildIndices`
  was 500 ms, the biggest single cost in the glide now.

**What building index buffers costs** (Nov 28, the Surface glide). `BatchMesh._buildIndices` ran
680 times in 280 frames, on batches of up to 205,000 indices (a level's strokes), and wrote every
index each time: 43 million, 612 ms, up to 14 ms in a frame. Sorting all the items again was 150 ms
of it, and sending the whole buffer to the GPU most of the rest outside the loop.
- **Only what changed is written** (`graphics-system.md`, "Batches"): what's before the first
  change stays, the items after it that didn't change are copied in runs from where they were,
  and only new and changed items are written. Only from the first change on goes to the GPU.
- **New and reordered items are merged into the drawing order,** which is by `order` and then by
  when an item was added (as the stable sort had it).
- 612 ms to 315 to 345, and the worst frame's share from 14 ms to 5. Long ticks in the glide 20 to
  31 (one run of 69), the longest 117 to 133 ms (150 to 166), DRAW 3.0 ms a frame (3.5 to 4.0).
- **What's left** is a pass over the items after the first change, to merge and to note where each
  one's triangles are now: on average half of a batch's items, in every build. Smaller batches, or
  positions kept relative to the changes, would take that away.

**What the worker's messages cost** (Nov 28, the Surface glide). Receiving a tile of parsed
elements from the worker, the browser rebuilding 16,000 elements' objects, was 215 to 250 ms of
the main thread. Now the worker packs them into typed arrays and one string, transferred
(`network-system.md`, "What crosses the worker boundary"), and the main thread makes the objects:
receiving went to 2 ms, and making them is 20. Long ticks in the glide 19 and 20, the longest 83 to
100 ms (117 to 133); their time from 1.25 s to 0.73. What's left in them: the merge 0.24 s, APP 0.21,
and 0.19 s of other work (garbage collection, promise callbacks).

**What's left of a merge** (Nov 28, the Surface glide, timed directly). Of 245 ms: the rebase 110
(way shapes 60, its bookkeeping 40), the spatial indexes 92 (the bulk loads 25), and 31 for making
the entities and the rest. The bookkeeping made arrays and sets for every entity: a new way's
parents were compared as sets with nothing, every node's children were gathered in an array, and
whether anything was near the user's edits was asked of every entity, where it's the edits that
are few. Those, and fewer lookups for each item written to an index: 226 ms.
- **A tile is merged a slice at a time** (`edit-system.md`), each a whole piece of the tile, in
  what's left of a tick. The slices add 50 ms of their own (65 of them), and the longest is 18 ms.
  With slices of 4 to 12 ms, against a tile at once (in the same session, two runs each): long
  ticks 30 and 36 against 29 and 33, ticks over 50 ms 1 and 2 against 3 and 5, the 99th percentile
  33.5 ms against 50, the longest 67 to 83 against 83 to 100. Larger slices (8 to 20, 16 to 30)
  did no better. So no more freezes from merges, at the price of a few more ticks that miss one
  refresh. (The Surface was warmer by then: the same build had 19 to 20 long ticks earlier.)
- A check that would have caught it if slices weren't whole: `test/e2e/rendering.test.js` compares
  what the OSM layer shows without a pass to what a pass shows, and failed when a way came in a
  later slice than its nodes (they were drawn as points, and nothing drew them again).

**Way shapes, flat** (Nov 28). A way's `GeometryPart` made three arrays for each coordinate (the
copy of its location, the world coordinate, the local one), and the renderer then flattened the
local ones again. Now a LineString's or Polygon's part keeps `orig` and `world` as flat rings
(`[x, y, x, y, …]`), makes `local.flat` when it's first drawn, and makes pairs only for what asks
for `coords` or `outer`. Pixi already drew from `local.flat`; labels now do too, and a line makes
its pairs only for markers. After a glide in Seattle, 873 of 5,318 ways have local pairs (all of
them before).
- **Plain arrays, not `Float64Array`s.** Making 120,000 coordinates in Node (V8), as ways of 6:
  pairs 10.4 ms, `Float64Array`s 11.8 ms, plain flat arrays 6.7 ms; as ways of 40, the flat ones
  tie at 5 ms against 15 for pairs. A build with `Float64Array`s was no faster on the Surface, and
  the stroke and hit-test loops would see two kinds of array.
- **What it bought on the Surface** (same session, two runs each): heap after a glide 400 MB
  against 404 (32,600 way coordinates, about 130 B each). The merge's shapes and the glide's long
  ticks (34 and 35 against 36 and 37) didn't move beyond the noise. Building a way's part was only
  10 to 15 ms of a glide's shapes: the rest of a way's 45 to 60 ms is `OsmWay.asGeoJSON` looking up
  its nodes (15 to 27) and the `Geometry` around the part.
- **Relations cost more than ways.** Non-multipolygon relations (routes) are built again whenever
  a member arrives: 690 to 760 builds of about 170 relations in the glide, 57 to 73 ms, most of it
  looking up members that aren't loaded (185,000 lookups, 30,000 found). A 1,597-member bicycle
  route was built 22 times. Merging a tile in slices doubled the builds (384 and 54 ms with tiles
  merged whole), because a tile's member ways now arrive in several merges.

**Relations that only gain members** (Nov 28). A rebase now keeps the parts of a relation whose
new members are new to the base, and adds theirs (`graph-geometry.md`, "A rebase adds to a
relation's parts"). In the glide on the Surface (same session, two runs each): relations built whole
80 and 81 against 732 and 733 (11 to 12 ms against 95 to 112), the rebase's shapes 55 to 59 ms
against 113 to 114, and the merges 252 to 256 ms against 296 to 303. The 1,597-member route is
built whole 4 times, when something it reaches changes shape. Long ticks in the glide 28 and 32.

**What's left of a merge, again** (Nov 28, the Surface glide). Of about 260 ms in 61 merges: the
rebase 124 (way shapes 45, finding containers and clearing memos 30, parent sets 13), the base
index 30 and the segment index 43, the `merge` event 13, and 25 for making the entities. Four
changes, each small:
- **A way's shape is made from its nodes' locations**, straight into flat rings
  (`OsmWay.buildGeometry`, `GeometryPart.setFlat`), not through `asGeoJSON`, whose GeoJSON and
  memo nothing kept (16 to 27 ms).
- **Segment boxes come from the way's world coordinates** when all its nodes are loaded, instead
  of two lookups and two projections for each segment (17 → 12 ms).
- **`isArea()` is kept on the way** until the schema's `areaGeneration` changes. It was asked 2.4
  times for each new way, and a closed way's answer looks up each tag (about 5 µs on the Surface).
  Not a memo: a rebase drops those whenever the way gets new parents.
- **A rebase doesn't climb from what arrived to what arrived**: a new node's container is
  nearly always its new way, which is visited anyway (containers 18 → 9 ms), and what arrived has
  its memos cleared as it's visited, not looked up again.

Same session, two runs each: merges 221 and 252 ms against 265 and 269 (the rebase 115 to 123
against 138 to 141, the indexes 64 to 70 against 80 to 85). The glide's long ticks were too noisy
to compare (24 to 65 in either build). Left: the spatial writes (about 50 ms, 19 of them RBush
loads), the `merge` listeners (15), making entities (25).


**The branch against main** (Nov 28). Main (`6e82eef9d`) and this branch, built side by side and
served in turn from the same server, measured in one session with the same tapes.

The Surface's glide (480 ticks from Seattle, four runs of each, medians):

| | main | branch |
|---|---|---|
| glide | 25.0 s, 19 fps | 9.6 s, 50 fps |
| ticks over 25 / 50 ms | 292 / 91 | 48 / 8 |
| longest tick | 2.5 s (up to 6.3) | 0.29 s |
| long tasks' time over 50 ms | 11.6 s | 0.52 s |
| merges / the longest | 1,730 / 970 ms | 300 / 44 ms |
| quiet after the glide | 16 s | 6.4 s |
| heap after loading | 371 MB | 370 MB |
| started / first view drawn | 9.9 / 17.9 s | 10.6 / 18.2 s |

The branch ends the glide with fewer entities (30,154 against 32,826): it passes tiles before
they load, and their requests are cancelled. The last view's tiles are loaded in both. It also
takes about a second to catch up after the glide, where main has caught up by the time it ends.
Startup didn't change: 10 s before the UI starts and 18 s before the first view is drawn, on the
Surface, is the next thing to look at.

`measure --fresh`, one run of each on the Surface (main took 14 minutes):

| | load | APP | GPU | pan APP | cull APP | glide fps / long | restyle done |
|---|---|---|---|---|---|---|---|
| seattle | 29.4 → 17.0 s | 35.6 → 28.1 | 21.7 → 8.2 | 7.0 → 6.8 | 49.4 → 21.3 | 13.6 / 126 → 50 / 9 | 532 → 304 |
| bochum | 28.1 → 16.6 s | 37.8 → 20.2 | 22.3 → 7.8 | 7.1 → 6.2 | 22.8 → 12.6 | 20.5 / 149 → 55.3 / 4 | 437 → 251 |
| staten-island | 60 s! → 27.3 s | 93.7 → 75.0 | 31.9 → 11.2 | 3.4 → 3.5 | 27.8 → 22.1 | 13.3 / 125 → 37.9 / 26 | 655 → 396 |
| uzice | 60 s! both | (40,000 features shown against 68,000: not comparable) | | | | 1.2 / 198 → 18.1 / 187 | 11,978 → 1,932 |

On the Mac (two runs of each): loads 10 → 6 s at Seattle, 31 → 8 s at Staten Island, over 60 → 16 s
at Užice; GPU a third of main's; no long ticks in the glide (1 to 7 on main); merges in the Seattle
glide 114 → 44 ms; heap 394 → 380 MB after loading. A pan frame at Užice costs more (app 5.3 ms
against 2.2 to 3.5): frames that only move the view now draw some of what arrived (section 22,
"The floors are time now"), and the frames a second didn't drop.

**After a review** (Nov 28). `mergeAsync` learned what merging an entity costs by dividing a slice's
time by all its entities, also those already there (a relation's member ways from earlier slices,
what tiles share), which cost next to nothing: the estimate could fall far enough for a slice of
4,000. It divides by the entities the slice made now. The Surface's glide: merges 236 and 271 ms in
122 and 136 slices (271 to 358 in 60 to 70 before), the longest 13 and 25 ms (18 to 85), 51 fps.
With 150 edits in the history first: 367 ms in 164 slices, still 51 fps (each merge does some work
for each graph of the history, and slices multiply it).


## 23. All the places on both machines, with Pixi 8.24 and Clipper 3 (Jan 1)

Commit `3f7e136cd`. One run each of `measure --fresh` (9 frames a mode) for every place in
`scripts/places.ts`, from tapes, with the window at 1368×785@2x on both machines and no Rapid data.
Times in ms unless they say otherwise; "long" is ticks over 25 ms of 240.

The Surface Pro 4 (Chrome 159):

| | load | shown | APP | GPU | pan APP / GPU | cull APP | glide fps / long | restyle APP | restyle done |
|---|---|---|---|---|---|---|---|---|---|
| seattle | 14.4 s | 6,114 | 24.5 | 11.08 | 6.3 / 11.43 | 21.5 | 43.6 / 3 | 45.6 | 284 |
| staten-island | 20.9 s | 19,249 | 87.7 | 14.74 | 5.3 / 11.18 | 19.8 | 46 / 6 | 91.5 | 453 |
| grant-park | 12.7 s | 4,187 | 12.9 | 9.43 | 4.6 / 8.94 | 20.8 | 52.7 / 2 | 35.2 | 159 |
| bochum | 13.8 s | 4,518 | 20.1 | 9.8 | 6.2 / 10.55 | 13.8 | 48.7 / 5 | 37.3 | 195 |
| miami-dade | 11.4 s | 4,452 | 16.6 | 7.43 | 1.9 / 7.75 | 17.2 | 55.1 / 0 | 29.3 | 142 |
| smith-point | 16.0 s | 880 | 5.2 | 6.09 | 2.2 / 7.06 | 7.4 | 55.8 / 0 | 3592.4 | 3,737 |
| heybridge | 11.3 s | 1,252 | 6.9 | 5.38 | 0.9 / 4.79 | 7.2 | 54.8 / 1 | 16.9 | 71 |
| nuevo-leon | 13.5 s | 6,473 | 20.9 | 7.97 | 5.4 / 7.65 | 17.8 | 53.7 / 2 | 39 | 197 |
| dekalb | 12.9 s | 4,669 | 17.7 | 6.98 | 1.7 / 7.56 | 8.5 | 52.2 / 2 | 25.7 | 142 |
| golmud | 15.8 s | 19,725 | 50.8 | 15.55 | 1.4 / 12.56 | 26 | 43.6 / 6 | 62.4 | 315 |
| jiangsu | 10.6 s | 425 | 4.1 | 4.29 | 2 / 3.95 | 3.3 | 55.7 / 0 | 8.3 | 53 |
| uzice | 60.3 s! | 79,848 | 379 | 50.3 | 10.5 / 37.9 | 52.8 | 14.8 / 138 | 618.6 | 2,400 |

The M4 Mac (Chrome 162), its window set to the Surface's size:

| | load | shown | APP | GPU | pan APP / GPU | cull APP | glide fps / long | restyle APP | restyle done |
|---|---|---|---|---|---|---|---|---|---|
| seattle | 3.6 s | 6,114 | 10.8 | 1.2 | 3.6 / 1.24 | 10.5 | 57.4 / 0 | 18.3 | 83 |
| staten-island | 4.6 s | 19,248 | 18.8 | 1.84 | 0.4 / 1.51 | 8.9 | 57.8 / 0 | 31.5 | 133 |
| grant-park | 3.5 s | 4,197 | 6.8 | 1.02 | 2.8 / 0.99 | 14.6 | 58.8 / 0 | 17.7 | 83 |
| bochum | 4.6 s | 4,522 | 12 | 1.19 | 5 / 1.21 | 10.5 | 58.7 / 0 | 17.1 | 83 |
| miami-dade | 3.5 s | 4,454 | 8.5 | 0.7 | 0.8 / 0.84 | 16.1 | 58.7 / 0 | 19.9 | 83 |
| smith-point | 4.5 s | 881 | 5.3 | 0.81 | 1.1 / 0.85 | 9 | 59.9 / 0 | 500.4 | 556 |
| heybridge | 2.6 s | 1,252 | 8.5 | 0.64 | 0.8 / 0.58 | 8.6 | 59.4 / 0 | 14.2 | 67 |
| nuevo-leon | 2.8 s | 6,476 | 11 | 0.93 | 0.3 / 0.75 | 6.9 | 58.8 / 0 | 18.9 | 100 |
| dekalb | 3.5 s | 4,670 | 6.5 | 0.79 | 1 / 0.94 | 10.2 | 58.3 / 0 | 17.7 | 83 |
| golmud | 3.3 s | 19,725 | 17.6 | 1.25 | 0.5 / 1.46 | 16.2 | 58.3 / 0 | 23.1 | 100 |
| jiangsu | 3.6 s | 425 | 4.5 | 0.63 | 1 / 0.6 | 2.4 | 60 / 0 | 8.8 | 50 |
| uzice | 10.4 s | 79,847 | 118.3 | 5.59 | 6 / 5.48 | 24.5 | 55.8 / 2 | 153.4 | 567 |

- **Užice on the Surface was still loading after a minute**, so its other numbers are of a map that
  was still taking in data.
- The Mac's Seattle again, at the end: APP 11.8 (10.8 before), GPU 1.03 (1.2). Differences of that
  size between two runs say nothing.
- On the Surface, 11 of the 12 places glide at 43 to 56 fps, and a frame that only moves the view
  takes 4 to 13 ms of GPU. Užice is the one that doesn't fit, at 38 ms.

**Smith Point's restyle stops the Surface for 3.6 s**, and it's nearly all `placeRopeLabel()`,
placing labels along transatlantic cables that run millions of pixels past the screen. Section 2 has
it at 394 ms on the M4, and it was 500 to 709 in these runs. It isn't from these upgrades or from the
label work of Jan 1: the build before both (`b15ba1c26`) takes as long.

**Pixi 8.24 is no slower than 8.23.** The same code built with each, in turn in one session, at
Seattle. The range of the rounds' median GPU times (3 rounds of 100 frames on the Mac, in its own
window of 1799×1145@2x, and 2 on the Surface):

| | 8.23 | 8.24 |
|---|---|---|
| Mac, redraw | 2.08 to 2.23 | 1.92 to 2.13 |
| Mac, view moving | 2.14 to 2.18 | 1.88 to 2.08 |
| Surface, redraw | 10.45 to 10.99 | 9.31 to 10.21 |
| Surface, view moving | 9.08 to 10.03 | 8.60 to 9.73 |

Both make the same number of WebGL calls in a frame. The message of commit `dd3b09726` says that a full
redraw at Seattle went from about 1.9 to 2.3 ms: that was noise, from too few frames.

**Holes like a line, looked at on both machines** (partial fill, Staten Island). They look the same on
both. In 8 places, 16 of 436 multipolygons have such a hole at some zoom, mostly the long narrow islands
of parking lots; 22 more multipolygons in 4 other places have none. Among islands that are
nearly alike, side by side, the straight ones have no band and the slightly curved ones do, which looks
uneven (19/40.611815/-74.176531). It stays so (Bryan, Jan 1): it doesn't stand out on the map.

**Measuring: what the Mac's Chrome had on.** A first run there hid the trees (a filter of the
developer's own), and showed 2,491 features at Grant Park where the Surface showed 4,197. Loads
before that waited up to 30 s for TIGERweb, from a dataset that was on. This run had both out of the way.


## 24. Labels along a line, only where the cull box is (Jan 1)

A zoom at Smith Point placed 30,000 labels in 157,000 boxes, along all of five transatlantic cables, to
show about 20 to 40. Now a line is looked at in stretches, those in the cull box, and the rest when the
box gets there ("Label placement" in `graphics-system.md`).

Old and new build in turn in one session, from tapes. Four zoom restyles each, then a pan of 24 steps of
75 px. Times in ms. "Labels" is the labels layer's time over all the frames.

| | restyle, old | new | of it labels, old | new | labels in the pan, old | new |
|---|---|---|---|---|---|---|
| Smith Point, Surface | 3,372 to 7,484 | 69 to 108 | 3,305 to 7,382 | 14 to 25 | 63 | 33 |
| Smith Point, Mac | 685 to 966 | 66 to 69 | 660 to 906 | 10 to 14 | 22 | 21 |
| Staten Island, Surface | 391 to 463 | 392 to 446 | 39 to 48 | 38 to 54 | 78 | 76 |
| Seattle, Mac | 183 to 228 | 151 to 226 | 41 to 48 | 28 to 53 | 38 | 38 |
| Seattle turned by 40°, Mac | 184 to 281 | 183 to 275 | 50 to 69 | 44 to 69 | 54 | 53 |

- **Smith Point holds 56 to 77 labels now**, in 330 to 470 boxes. Ordinary places cost what they did: few
  of their lines go far past the cull box.
- **The same labels:** on 9,000 random lines among things to avoid, a line looked at in one go got the
  same 26,788 labels as from the old code, in the same places. Looked at in six parts they got 27,990,
  not all in the same places: with something in the way, it matters where a part starts.
- In view after the loads and the pans, Seattle had the same number of labels from both, Staten Island 27
  and 28. At Smith Point 35 and 39 on the Mac, 21 and 20 on the Surface.


## 25. Markers and dashes far along a line (Jan 1)

Bryan asked whether the markers along a line have the cables' problem too, as they once did
([meta/Rapid#544](https://github.com/meta/Rapid/issues/544)). Tried at Smith Point, on an M4 in a browser
of its own, with arrows put on two cables, triangles on two and a ferry's dashes on one.

- **They cost next to nothing:** since step 9 of section 15 the shader draws them, in a strip of 8 or 10
  vertices for each cable. The frame that added them took 3.4 ms of APP.
- **They were drawn wrong.** From zoom 19 the arrows and triangles were ragged, at 21 mostly slivers, and
  at 23 gone; the dashes went the same way. The shader has the distance along the line in 32 bits, and
  millions of units along a cable that's good to a quarter of a unit: 32 pixels at zoom 23.
- **Now a long line counts its distance in sections** of 8,400 units (`STROKE_SECTION`, "The line
  builder" in `graphics-system.md`), and they're right at 17, 19, 21 and 23. A cable's strip has about
  1,200 vertices, and the frame took 3.7 ms. Nothing changes for a line of up to 16,800 units (40 km at the
  equator, 20 at 60° north).
- **They aren't clipped to the view,** as the labels are: then a pan would change the batch.
