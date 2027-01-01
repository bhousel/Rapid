# Backlog: Rendering

The renderer, styles and measuring frames. Design: `design/graphics-system.md`, with the measurements in `design/graphics-system-log.md`. Items planned but not yet started.

## Weak hardware: what's left (after PR #15)
Measured on the Surface Pro 4 (Core m3-6Y30, Intel HD 515, 4 GB, Windows 10; touchscreen disabled
for ghost touches), driven from the Mac. Setup: AGENTS.md, "Testing on Other Devices". Numbers:
`design/graphics-system-log.md` section 22. A tester runs on weak hardware, so these count as stability.
- **Startup: 10 s before the UI starts and 18 s to the first view drawn** on the Surface, unchanged by
  PR #15. Measured again Dec 4, after NSI moved to idle tasks: the UI starts at about 5 s and the map
  draws at 7.5 s, with tasks of up to 2 s after it ("Startup" in `backlog/architecture.md`).
- **What a merge still costs** ("What's left of a merge, again"): the spatial writes (about 50 ms, many
  of them RBush loads), the `merge` listeners, making entities.
- **Data arriving:** `structuredClone` of fresh props in `AbstractData` (done Dec 4 where props are
  made fresh: `GeoJSONData` and `MarkerData` take `adopt`, and the services and layers pass it),
  `FilterSystem` matching new entities, labels, the pass over a batch's items after a change, and a
  style miss's cost (presets, every selector).
- **The `AnimationPacer` on a hover**: still not seen slowing an animation down on the Surface.
- **A packer for labels** (rows of one height); the guillotine packer fragments.
- **Draw line labels character by character** (Bryan's idea of splitting labels, prototyped Jan 1 by patching a running build; not built). A point's ASCII label is a `BitmapText`
  already, so its characters come from one small texture. A line's or area's label is a texture of its own on a `MeshRope`, drawn again each time it comes into view. The
  prototype made one mesh per label, a quad per character from the `label-normal` font, each turned to the line under it. Užice at zoom 15.5 (40 labels, 22 different) on the Surface:
  19 ms as it is now, 23 ms split into words, 3.4 ms split into characters. They look the same. Words don't help: a texture costs by the piece more than by its size, and words make
  more of them (28 for 23), even where street names repeat (158 names in Seattle are 154 words, in a third of the area).
  The `text` atlas (4096 px, 64 MB) would only be made for scripts that need shaping (Arabic, Indic) and combining marks, which stay whole. Points' labels in Cyrillic, Greek
  or accented Latin could be `BitmapText` too. To settle: the font going over to a second page (one holds about 350 characters), what a new character costs (it uploads the
  whole 1024 px page again; the 3.4 ms is with all of them there), CJK, and when to drop characters.
- **The minimap shown still pays the copy**: `design/scene.md` section 4, step 3.
- `DRAW_SAME_TICK_MS` and `APP_BUDGET_MS` may one day come from the `FramePacer`; constants for now.

## Pixi rendering follow-ups
How the renderer works is in [`design/graphics-system.md`](../../design/graphics-system.md), and the
measurements and plans behind it in [`design/graphics-system-log.md`](../../design/graphics-system-log.md)
(frame stats, partial fills without stencil masks, our own line builder, dashes, GPU time, the cull
box, frame pacing, the frame's deadline, the pass, garbage, labels): "section N" below means a
section of the log. Numbers below are Užice at z16 unless
said otherwise. Biggest or most wanted first.

- **Garbage collection is the longest stall left** (section 13). A major collection is 420 to 480 ms of
  the main thread, every 12 s of zooming. Left, by size: (1) Pixi's line builder was a quarter of what a
  zoom allocates: done in PR #12 (section 15, steps 3 to 5: a zoom allocates half of what it
  did, and nothing of ours calls `buildLine` now; what Pixi still builds at every zoom is the areas' fills); (2) the 1.7 GB alive: a full copy of the style per feature (51 MB, below),
  a way's coordinates kept three times as arrays of pairs (`Float64Array`s would take a quarter), and
  an `Extent` each on a `Geometry` and its part; (3) Pixi's `syncShader` polyfill allocates on every
  draw call (5%, upstream); (4) a tile label string per feature drawn (4%); (5) whether the scheduler's
  long tail after a load leaves V8 idle time to collect in.
- **Left from the `/sharpen` review** (Nov 24), for Bryan to pick: the features' two ways of
  drawing (batch or own objects), the near-duplicate QA and photo layers, label rasterization out
  of `PixiLayerLabels`, a class for `AbstractPixiLayer`'s data bindings, `triangulate()` and
  `ringsContain()` to `modules/geo/`, splitting `GraphicsSystem._app()`, and a sentence for each
  class's job in the READMEs.
- **Features keep a full copy of their style, and matching makes two** (Bryan: "this could be better").
  `styleMatch()` returns a copy, and `feature.style =` merges it with the defaults into another: 14% of
  the APP time of making features. `styleMatch()` once returned the base style by reference and
  rendering changed it by accident; the layers still change what they get (`markerStyle.marker.image =
  'pin'`), so sharing needs frozen styles with overrides built apart, or a cache of the finished style
  per kind of feature.
- **The other data layers without a pass for a hover or a zoom, and making features in chunks.**
  They keep their features, follow the cull box, cull later, and draw what arrived without a pass
  since Nov 24 (sections 17 to 19), but a hovered photo or a zoom is a pass of its layer (15 to
  34 ms for Mapillary in Bellevue), and a tile of 1,000 photos is made in one frame (13.7 ms).
- **How many hidden features are kept.** A feature hidden for 20 moves of the cull box is destroyed
  (a number picked by feel), so what's hidden stays however much it is: 79,500 features (147 MB)
  after 50 pans in Bellevue with photos on, and if the view stops they stay (log section 20).
  Destroying wasn't where the garbage came from (a few hundred a frame); making features was.
  Ideas (Bryan, Nov 24): destroy the oldest hidden first as frames have time, keeping about a cull
  box's worth; reuse features' objects (a pool per kind).
- **Mapillary's layers in a dense city:** downtown Seattle at z17.5 has 107,000 photo features and
  295,000 detection features in the cull box, all drawn (Nov 24). A level of detail would leave
  most out at that zoom (`design/filter-system.md` section 6).
- **What still asks for the OSM layer's pass** (section 12): a filter and the styles. The pass is 134 ms:
  71 of looking at each shown feature and finding nothing to do, 30 of vertices in the spatial index,
  30 of sorting, plus asking each entity for its geometry twice (`FilterSystem.filterScene()`, then to
  sort by kind). Going further means an index that keeps vertices apart from features. Also open from
  `design/filter-system.md` section 4: remember a vertex's answer in the filter, build `entity.key` once.
- **A filter that decides the level of detail** (`design/filter-system.md` section 6; Bryan, Nov 19):
  leave details out at low zooms instead of broad categories that are in or out. Its own project.
  Who would do what (importance, the threshold, telling the user) was discussed on Dec 28, and is in
  that section.
- **Custom map data's points show only from zoom 16**, though its lines and areas show at any zoom.
  `PixiLayerCustomData` could set `minZoom`, as `PixiLayerRapid` does for a small dataset (Dec 28).
- **Following the cull box** is 12 to 24 ms of a zoom frame and 5 to 19 of a pan's, mostly the spatial
  index's answer for the strip the box moved over, every vertex included.
- **The first pass and the first DRAW after a load** (section 8): `FilterSystem` matches every entity
  for the first time (87 ms at Staten Island), and the first DRAW phase with anything in it costs 76 to
  128 ms.
- **Every render group costs a few microseconds on every frame** (Bryan: backlog). The split of lines
  and points by tile added 1 to 2 ms to a frame that only moves the view (580 groups). Ideas: no
  container per tile for a class of lines with few members; hide the tiles outside the view so Pixi
  skips them. Watch for: wrong overlaps at tile edges (polygons; pins side by side across a tile edge
  are ordered by tile, 1% of overlapping pairs).
- **Animation draws that don't draw the whole scene.** A glow breathes and a halo marches
  (step 10 of section 15) by drawing every batch again 20 times a second: 13 ms of GPU a frame
  in Užice on an M4. Drawing what's still into a texture once, and then that texture with what
  moves over it, would make an animation draw two draw calls, and 60 a second affordable.
  Wants numbers from weak hardware first: `AnimationPacer` slows the animation down there, and
  nobody has seen it do so.
- **How hovers and selections look, now that a shader draws them.** The first version is a
  soft yellow glow that breathes and yellow dashes that march over a dark line. Open: more
  than color and movement for a colorblind user (a pattern in the glow, a second color in the
  dashes), and a glow that shows on a yellow road.
- **A small area's edge, drawn by the fills' shader.** An area under 20 pixels is its fill
  alone since step 9 (Bryan: a grey block is fine, something is drawn; a hover shows its
  outline). Section 15 ("A lower level of detail for small areas") has a way to give it back
  its edge for no more triangles, if the blocks turn out to be missed.
- **Dashes of two colors** (meta/Rapid#1291, Bryan: for another time). An unpaved road's dashed
  casing goes away on a background of its own color; alternating two contrasting colors would
  show on any. The lines' batch makes its dashes in the shader from the distance along the
  line, so a second color for the gaps is 4 more bytes a vertex and a line of the fragment
  shader. (`LineMesh`es dash with a texture, which could hold two colors as it is.)
- **Budget frames by the display's refresh, and show the misses** (Bryan, Nov 20). The gaps between
  tick timestamps give the refresh interval and the missed refreshes. `SchedulerSystem`
  could set a frame's budget so APP plus the expected DRAW ends just before a refresh, and the
  Rendering card could draw a bar per refresh with the misses marked (SGI Performer's statistics).
- **Labels: what's left** (section 14, "Open questions"): a selected way often has no room for its own
  label between its vertices; line labels can land before point labels across batches; Seattle places a
  tenth fewer labels than with boxes, not all of it the 2 px cells. Labels on long lines walk the whole
  line (five transatlantic cables at Smith Point: 350 ms a zoom; clip to the view before
  `placeRopeLabel()`).
- **GPU time is mostly fixed costs** (section 6): render without `multiView` (1.5 to 2 ms), which
  needs the small views on a renderer of their own (the plan is in [`design/scene.md`](../../design/scene.md)
  section 4); decide whether device pixel ratio 2 needs MSAA (4 ms; compare screenshots).
- **A scene per view, and the turn restriction editor back** ([`design/scene.md`](../../design/scene.md)
  section 4): `GraphicsSystem` runs several `PixiScene`s; the minimap becomes one (no more mock
  `gfx`), and the turn restriction editor, missing since the move to Pixi, a third.
- **Small things from the cull box** (section 8): vertices appear at effective zoom 16, which depends on
  latitude, so a north-south pan across that line shows them up to 256 px late; a held frame during a
  zoom could be drawn at the new zoom in place of the CSS transform.
- **Imagery tiles of the old zoom stay after a zoom out** until something else draws a frame:
  `PixiLayerBackgroundTiles` drops them on the first `render()` 3 s later. A request 3 s after the last
  new tile would fix it.
- **After a dense place is drawn, the scheduler's queues take another 25 s to empty** (Staten Island:
  drawn after 8 s, `scheduler.numPending` above zero until about 32 s, 5 s of work). Not traced
  (validation is the likely one).
- **Validators mark entities as edited for every graph.** `crossing_ways` and `outdated_tags` run a fix
  on a scratch graph whose commit calls `Graph._markTopologyChanged()` for the whole lineage: after a
  load, 1,438 entities nobody edited have answers that can't be memoized. Cheap today.
- **Dashes differ from one load to the next, and after a big zoom change** (up to 12,000 pixels along
  sidewalks in Seattle), which makes screenshot comparisons noisy. Seen with `DashLine`, which is
  gone (Nov 22): a line's dashes are now a texture along its stroke mesh, by the distance along
  the line. Not checked again since.
- **OSM tiles that fail to load aren't retried until the map moves** (`OsmService.loadTiles()` returns
  early when the view is unchanged). A 429 is handled (the status bar counts down and the view loads
  when it's over); a 500 or a dropped connection still waits.
- **Profiling pass** ([`design/profiling.md`](../../design/profiling.md)): baselines for heap, GPU resources,
  the worker heap and listeners, and a `scripts/profile.ts` that cycles load → edit → `resetAsync()` and
  reports what grows.
- **Scene follow-ups** ([`design/scene.md`](../../design/scene.md) section 5): reordering spatial IDs (lift
  OSM while drawing, or a layer-order UI); snapping by distance instead of by what's drawn on top, so
  it doesn't depend on stroke width and z-order (the OSM layer's features are found through the
  spatial index since Nov 23, with the answer Pixi gave, and every other layer's that draws data
  through an index of its own since Nov 24).
- **Text rasterization without `Pixi.Text`**: canvas2D on the main thread first, or an `OffscreenCanvas`
  worker, fed to `PixiTextures.allocate('text', …)`; avoids nested `renderer.generateTexture()` and
  `readPixels`. A worker needs the same fonts (`FontFace` and a transferable `ArrayBuffer`).
- **Tile padding off-thread, if it shows in profiles**: `_fromEdgePaddedCanvas()` does two canvas draws
  per tile on the main thread; a worker `OffscreenCanvas` could build it and transfer an `ImageBitmap`.

## Render relations (at least the selected one)
Rapid doesn't draw relations today: `PixiLayerOsm` skips `'relation'` geometry (a commented-out
branch), and only multipolygons show, as areas. Showing a relation would help mappers a lot, routes
especially, which are hard to check today.
- Start with the selected (or hovered) relation: draw its member ways as one highlighted path, like
  the blue line on a car navigation map, with an animation (moving dashes or chevrons) to show
  direction. Members that aren't ways (stops, platforms) as markers on it.
- Direction needs ordered members: `osmJoinWays` gives the sequence; `forward`/`backward` roles and
  gaps in the route should show.
- The geometry is already there: per `design/graph-geometry.md` section 3, a relation's geometry
  references its members' parts, so drawing it reuses them instead of building new shapes.
- **Empty relations should be shown, not deleted.** `SelectMode.exit()` deletes a relation the user
  just made if it has no tags and at most one member with no role (from iD 9d029a37, 2019). Bryan
  sees that as a UI problem, not a data one: a mapper may want to make a relation and add members
  later. Show relations that draw nothing (e.g. a legend beside the map, with a label and color
  swatch), keep them, and let validation at save time say what's missing. Then remove the cleanup.
  It's commented out since Nov 2026 (bug hunt 2, item 7): undo and redo re-enter select mode, so it
  committed a deletion in the middle of a history jump. `missing_tag` already flags an empty relation
  as an error with a delete fix; what's missing is a way to see it on the map.

## Line marker placement (oneway arrows, sided markers)
- Today `geomGetPositionsAlongLine` (moved from `pixi/helpers.ts` to `geo/geom.ts`) regenerates marker positions per-frame in the feature's update path, with an arbitrary 100-marker cap (`Rapid#544`, the `isLimited` param) to keep long lines from spawning thousands of sprites.
- Better approach (mirrors the label system): compute marker placement once in stable world coordinates, store as a list of `{worldCoord, angle}` records on the feature, and emit sprites only for the subset whose world position intersects the viewport. The cap (and the `isLimited` param) goes away naturally — a 100km road only emits sprites for the ~few-dozen markers actually on screen.
- Spacing should be expressed in world units derived from a target screen-px spacing at a reference zoom, so density stays visually consistent.
- Sprite lifecycle would mirror PixiLayerLabels' RBush+renderObjects pattern: reuse sprites, destroy when scrolled offscreen, repopulate when scrolled back in.

## Deferred styling work
- Move PixiLayerRapid's hardcoded styles into the style asset file (colors are currently dynamic from `dataset.color`)
- Have PixiLayerRapid call `styleMatch()` with a dataset/scope ID
- Per-dataset schema querying (different presets for Rapid vs OSM data)

## External data styling (usability)
- Today each Rapid dataset is drawn in a **single color** (`dataset.color`), a holdover from the original
  Rapid. External data can be hard to tell apart from OSM features: for example, a yellow dataset looks
  like OSM tertiary roads.
- Make external data obviously "not yet in OSM". Ideas: an animated WebGL shader effect (shimmer,
  sparkle, marching dashes), a distinct casing or halo treatment, or an overlay pattern that no OSM style uses.
- Styles for the matching statuses: "Already mapped" (muted) and "New" (the default external-data look).
  The muted style is commented out in `PixiLayerRapid._lineStyle` for now. See `design/conflation-system.md`.
- Related to the deferred styling work above: move `PixiLayerRapid`'s hardcoded styles into style data, so
  these treatments go through `StyleSystem`.

## Renderer: keep the node answers in the layer, not in graph memos
The OSM layer's pass asks every visible entity for point, vertex, line or area, and vertices for their
kind (`OsmNode.vertexKind()`, memoized on the graph). Passes are rare now (a filter, a style change), so
this matters less than it did. Keeping the answers in the layer, recomputed when `dirtyData` names the
entity, would let the graph memos (and the lineage's set) go. Not measured.

## Benchmark suite and plan
Until late October 2026, performance work was manual profiling in Chrome. The graph work
(`design/graph-geometry.md`) showed an agent can measure on its own and find regressions early, but
its harnesses lived in a session's scratch folder and are gone. Make it a suite:
- Scenarios worth keeping: an edit, a MoveMode frame and undo/redo at a large L (200 accepted roads),
  the backup after an edit, a merge over edits, a validator pass over a real tile, a render-like pass.
- Both engines: Bun (JavaScriptCore) directly, and V8 through a Bun bundle of `modules/headless.js`
  run in Node (`bun build --target=node`; Node can't load the TS sources). Chrome over CDP for
  rendering, which needs WebGL: `bun run measure` (Nov 18) does this for frame stats on a set of
  difficult places.
- Count operations where we can (copies per derive, recomputes per merge, O(L) scans per event), and
  keep wall-clock numbers for reports: timing limits in CI are flaky.
- A baseline to compare a branch against, and a plan for which numbers each design doc tracks.
- A drag frame, not only a full pass: a full pass is mostly restyling, which hides per-frame costs
  (graph step 7 measured 5.7 vs 9.4 ms per drag frame where the full pass showed no difference).

## Performer-inspired statistics display
- Now frame stats and a rendering info card (`UiRenderingCard`, ⌘⇧F) in [`design/graphics-system.md`](../../design/graphics-system.md) ("Frame stats"). The card shows the scheduler's queue, pressure and dropped frames too.
- Also worth showing: texture usage, vertices per layer.
- Inspiration: SGI Performer's `pfStats`/`pfFrameStats` system (Chapter 23 of Performer Programmer's Guide)
