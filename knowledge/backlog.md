# Backlog / Future Ideas

Items planned but not yet started.

## Editing a multiselection
Designed in `design/multiselection.md` (proposed Oct 2026): a selection pane (the list plus commands)
that slides to a command pane, like `UiInspector`; replace geometry first. It follows the data IDs work,
which made any mix of data selectable. Bryan wants to land the current branch for testers first.

## Remappable keyboard shortcuts (KeyboardSystem phases 2 & 3)
Phase 1 (the `KeyboardSystem` conversion + command scaffolding) is done — see
[`design/keyboard-system.md`](../design/keyboard-system.md) and
[facebook/Rapid#1076](https://github.com/facebook/Rapid/issues/1076). Remaining phases:

- **Phase 2 — persistence via SettingsSystem.** Make `settings` an optional dependency of
  `KeyboardSystem`. On start, hydrate a user overrides map (e.g. under a `keyboard.bindings`
  settings path: `{ [commandID]: combo }`) by calling `keyboard.rebind(commandID, combo)`; persist
  back on change. Resolution order is `userOverride ?? default`. Absent `SettingsSystem`
  (CLI/tests), fall back to defaults. Then start migrating existing `keyboard.global.on('⌘Z', …)`
  call sites to pass a `commandID` so their combos become remappable/persistable (incremental).
- **Phase 3 — UI.** Extend `UiShortcuts` (and/or a preferences pane) to capture a new combo,
  detect conflicts, reset-to-default, and call `keyboard.rebind(commandID, combo)`. Reflect changes
  live via the `bindingschange` event `KeyboardSystem` already emits.
- **Possible enhancement:** layout-independent matching via `KeyboardEvent.code` (physical key),
  for non-Latin keyboard layouts — the `event.key`-only matching dropped the old `keyCode`
  physical-key fallback.

## Weak hardware: what's left (after PR #15)
Measured on the Surface Pro 4 (Core m3-6Y30, Intel HD 515, 4 GB, Windows 10; touchscreen disabled
for ghost touches), driven from the Mac. Setup: AGENTS.md, "Testing on Other Devices". Numbers:
`design/graphics-system-log.md` section 22. A tester runs on weak hardware, so these count as stability.
- **Startup: 10 s before the UI starts and 18 s to the first view drawn** on the Surface, unchanged by
  PR #15. Next to look at.
- **What a merge still costs** ("What's left of a merge, again"): the spatial writes (about 50 ms, many
  of them RBush loads), the `merge` listeners, making entities.
- **Data arriving:** `structuredClone` of fresh props in `AbstractData` (`GeoJSONData` and `MarkerData`
  don't pass `adopt` on yet: thread it through when a service's loader shows up in a profile),
  `FilterSystem` matching new entities, labels, the pass over a batch's items after a change, and a
  style miss's cost (presets, every selector).
- **The `AnimationPacer` on a hover**: still not seen slowing an animation down on the Surface.
- **A packer for labels** (rows of one height); the guillotine packer fragments.
- **The minimap shown still pays the copy**: `design/scene.md` section 4, step 3.
- `DRAW_SAME_TICK_MS` and `APP_BUDGET_MS` may one day come from the `FramePacer`; constants for now.

## Pixi rendering follow-ups
How the renderer works is in [`design/graphics-system.md`](../design/graphics-system.md), and the
measurements and plans behind it in [`design/graphics-system-log.md`](../design/graphics-system-log.md)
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
  needs the small views on a renderer of their own (the plan is in [`design/scene.md`](../design/scene.md)
  section 4); decide whether device pixel ratio 2 needs MSAA (4 ms; compare screenshots).
- **A scene per view, and the turn restriction editor back** ([`design/scene.md`](../design/scene.md)
  section 4): `GraphicsSystem` runs several `PixiScene`s; the minimap becomes one (no more mock
  `gfx`), and the turn restriction editor, missing since the move to Pixi, a third.
- **Small things from the cull box** (section 8): vertices appear at effective zoom 16, which depends on
  latitude, so a north-south pan across that line shows them up to 256 px late; a held frame during a
  zoom could be drawn at the new zoom in place of the CSS transform.
- **The footer's count of hidden features is stale.** It's counted in the OSM layer's pass, which pans,
  zooms, edits and arrivals no longer do. Count it when `UiFilterStatus` renders
  (`design/filter-system.md` section 4).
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
- **Profiling pass** ([`design/profiling.md`](../design/profiling.md)): baselines for heap, GPU resources,
  the worker heap and listeners, and a `scripts/profile.ts` that cycles load → edit → `resetAsync()` and
  reports what grows.
- **Scene follow-ups** ([`design/scene.md`](../design/scene.md) section 5): reordering spatial IDs (lift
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

## Rapid dataset UI: live tuning instead of nested modals
- `UiRapidDatasetToggle` → `UiRapidDatasetSettings` (→ colorpicker, etc.) is a stack of modals, a holdover from
  earlier designs. The modals cover the map, so a user can't tweak conflation parameters and watch the result
  on the map at the same time.
- Explore: a separate, non-modal panel for conflation tuning (sidebar or docked pane, live counts of
  "Already mapped" / "New" in view), or rethink the modals-on-modals design overall.

## One "what is this way, really?" answer (`OsmWay.asFeature`)
- An untagged way that belongs to a multipolygon really is that relation (an area, with the relation's
  tags). At least 7 places work this out on their own, each slightly differently: `PixiLayerOsm`
  (styling), `FilterSystem` (filter matches), and the validators `crossing_ways` (`getTaggedEntityForWay`),
  `close_nodes`, `unsquare_way`, `disconnected_way`, `impossible_oneway`.
- `OsmWay.asFeature(graph)` now exists, and `ConflationSystem` uses it. Next, move the others over one at a
  time, watching for their small differences (untagged-only or not, inner roles, more than one parent
  multipolygon).
- Longer term: index generic features (`{ kind, tags, coords }`) rather than OSM ways, so conflation (and
  maybe validation) can work against non-OSM targets. See `design/conflation-system.md`.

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

## Renderer: keep the node answers in the layer, not in graph memos
The OSM layer's pass asks every visible entity for point, vertex, line or area, and vertices for their
kind (`OsmNode.vertexKind()`, memoized on the graph). Passes are rare now (a filter, a style change), so
this matters less than it did. Keeping the answers in the layer, recomputed when `dirtyData` names the
entity, would let the graph memos (and the lineage's set) go. Not measured.

## Debugging loop
`bun run start:chrome` and `bun run cdp` are done (documented in `AGENTS.md`, "Testing in a Real
Browser"). Still to do: one command that also starts the server, and maybe a project skill for the
`run` skill to find.

## A `DebugSystem`, maybe
Debug flags live on `Context` (`getDebug`/`setDebug`), which is an odd owner (Bryan, Nov 30: not
yet, but we may end up there). A system could own the flags, tell listeners when one changes (the
Debugging card and the layers poll the flags today), and say which views go together (the card
allows one at a time). Of the flags, only `tile`, `label` and `conflation` draw anything;
`imagery`, `target` and `downloaded` are left from iD and nothing reads them.

## Stable IDs for external data: follow-ups
Done (Oct 22): `${datasetID}:${isID value ?? content hash}:${partIndex}` for features, `${dataID}@${start}-${end}`
for pieces of lines, and acted ranges. See "Feature IDs" in `design/rapid-system.md`. Still to do:
- **Lock the `isID` field** of a dataset with accepted or ignored features in the current edit session
  (proposed in the design doc; otherwise earlier accepts are orphaned under the old IDs).
- **Warn about repeated `isID` values** in the dataset settings (they're numbered, so IDs stay unique,
  but the data probably isn't keyed the way the user thinks).
- **Restore the selection after a restart**, now that the IDs are stable.
- An `isID` row in a data mapping should normally use `ignore`, not `copy`, so the source ID
  isn't copied into OSM tags on accept. The settings UI could warn about `copy` + `isID`.
- Service datasets (Esri, Overture, MapWithAI) bring their own IDs; check that they're stable too.

## Custom datasets backed by a service
People have asked to point Rapid at their own data on a server, not just a file: a `sourceUrl` to an
Esri FeatureServer (`serviceID: 'esri'`, and `EsriService` walks the server's layers and loads tiles), or
to another OSM-like API (`serviceID: 'osm'`, to conflate it against the main OSM API, or an
OpenStreetMap ↔ OpenHistoricalMap bridge).
- The model already allows it: `custom` says who owns the definition (the user can edit or delete
  it), `serviceID` says who loads the data (a service, or Rapid itself from the file). They're independent.
- Done: `_loadDatasetSettings` doesn't call `setupCustomDatasetAsync()` for a custom dataset that has a
  `serviceID`. `setupCustomDatasetAsync()` and `PixiLayerRapid` test `serviceID`, not `custom`.
- Still assumes custom means no service: `_datasetsChanged` skips custom datasets when fetching a data
  dictionary from the service (a custom Esri dataset may want the service's dictionary as a start);
  the services find datasets by `datasetID` in their own catalogs, so they'd need to take a `sourceUrl`;
  `UiRapidAddDataset` only makes file and URL datasets.

## DatabaseSystem: schema upgrades with other tabs open
- `openDB` is called without `blocked` / `blocking` handlers. A schema bump (v2 → v3 added
  `datasets`) can't run while another tab still holds the older version open: the open waits, or
  fails over to the in-memory mock, and the session's data isn't durable.
- Add a `blocking` handler that closes our connection (and tells the user to reload) when a newer
  version wants to upgrade, and a `blocked` handler that tells the user to close their other Rapid tabs.
- Lesson from the dropped `rapid.custom.*` migration: never delete the source data unless the
  destination is durable (`database.isAvailable`).

## More end-to-end tests
`test/e2e` landed Nov 18 and has 23 tests now (`test/e2e/README.md`). Next, each its own PR:
- **Saving**, with the upload stubbed (tests never log in to OSM).
- **The issues panel** showing a validation warning for an edit.
- **Startup with the OSM API unreachable.** Rapid can't start today (see "Startup can't survive a slow
  CDN" below); a test would show it, then confirm the fix.
- **The modal stack and Esc/Backspace routing** (`UiSystem`, `KeyboardSystem` document listeners), which
  happy-dom can't cover: the nested Rapid dataset modals (catalog, add custom data, color picker).
- **The QA and photo layers**, which the pre.4 release check didn't cover either.
- **A test that presses a shortcut has to ask the page which key is bound.** Headless Chromium doesn't
  say it's a Mac, so `utilCmd()` binds `⌃Z` where Playwright's `ControlOrMeta` presses `⌘` on a Mac
  (`draw.test.js` does it right). Left over: `UiPresetList`'s own undo handler, which the binding's
  `inEmptyFields` now covers, could go.
- **CI speed, if it starts to matter:** the e2e job builds Rapid again after `build.yml` did (inside its
  95 s test step; not measured apart). Caching Playwright's Chromium would save only 10–15 s, and Playwright advises
  against it.

## Startup and recovery on slow machines (seen on the Surface Pro 4, Nov 27)
- **A startup request that times out leaves the page blank for good.** One reload on the Surface
  never started: `l10n`, `imagery`, `map`, `schema`, `ui`, `validator` and others had their
  `initAsync()` rejected with `AbortError` from `WorkerSystem.dispatch` (NetworkSystem's 30 s
  timeout), and nothing said so on screen. The next reloads started in 10 s. The Surface was on Wi-Fi
  (the Mac on Ethernet), so likely a Wi-Fi hiccup. Startup should retry, or at least show an error.

## Flaky tests
- `EditSystem` › `toBackup returns the structured object that toJSON stringifies`: builds two backups
  and expects them to be identical, so it fails when the clock ticks between the two calls.
- `DatabaseSystem` blob tests fail when that file runs alone (Blob through the in-memory clone),
  but pass in the full suite.

## The upload flow as promises
- The upload is callback code across `OsmService.sendChangeset`, `UploaderSystem._uploadCallback` and
  `SaveMode`, with two 2.5 s waits for postgres replication (iD#1646 iD#2678): the service waits before
  calling back, and the success screen waits before the reset. Hard to follow.
- Bryan's idea (Nov 10 2026): a promise chain the uploader owns, e.g. `osm.sendChangeset(...)` → clear
  the backup right away → wait → what `_uploadCallback` does now. Services shouldn't know about
  `EditSystem`, so the clearing belongs in the uploader, not the service.
- Bug-hunt item 35 closed the gap for now: Rapid stays in save mode until the reset, and
  `clearBackup` stops backups until then.

## MapRoulette authentication
- Rapid read the user's MapRoulette API key from the `maproulette_apikey_v2` OSM user preference.
  After a security incident (October 2026:
  https://community.openstreetmap.org/t/maproulette-security-incident-october-2026)
  MapRoulette stopped storing keys there and expired all the existing keys, so that can't work.
- **All MapRoulette auth is commented out (Nov 10 2026)**, marked "MapRoulette auth is turned off":
  the key fields and fetches in `UiMapRouletteEditor` and `UiMapRouletteMenu` (the menu's
  `_getApiKey` never worked anyway: it called `osm.loadMapRouletteKey`, which doesn't exist), the
  `mapRouletteApiKey` task prop, and the `apiKey` headers in `MapRouletteService.postUpdate`.
  The editor's action buttons still need the user to be logged in to OSM.
- Assumptions for now: MapRoulette works unauthenticated, and will soon give Rapid users a proper way
  to log in. When it does, wire that in (auth should probably move from the UI into
  `MapRouletteService`) and take out the commented-out code.

## Conflation: what JOSM users will ask for
From reading JOSM's Conflation plugin (see "Prior art" in `design/conflation-system.md`). Roughly in
the order people are likely to ask:
- **What's left, with counts:** a per-status count for the dataset and next/previous through it.
- **Tag merging into already-mapped features** (e.g. `surface` onto an existing sidewalk), with per-key
  policies (fill in missing / overwrite / keep existing), not a dialog per feature.
- **Batch accept** in one undo step.
- **"Why is this already mapped?"**: show the matching OSM way, distance and angle.
- Later: an "OSM only" view, a tag-difference badge on matched features, value normalization for
  `sameKeys`, mutual-best pairing for points and areas.
- "Needs review" and the review queue were removed (Oct 26). If they come back, a candidate source is
  a `sameKeys` disagreement (same place and direction, different tags).

## Conflation: preview what an accept will do
Deferred by Bryan (Dec 2 2026): other "bring your own data" features come first. Since the
validators join an accepted line, nothing shows beforehand where its ends will connect (the line
isn't trimmed to its joins, and the debug view has no dots at line ends), and crossings were
never shown.
- **How:** run the accept action itself on a scratch copy of the stable graph
  (`new Graph(stable)`, as `EditSystem.changes(action)` does), with the joins the inspector would
  pass, and diff the result. Being the real accept, it can't disagree with what happens on click:
  the trim, the end joins, the crossings, the other-side joins. About 0.1 ms a line,
  0.2 ms more to validate what it changed. For the selected run, cached, and dropped on
  `stablechange`.
- **What it returns:** `{ way, endJoins, crossings, movedEnds, issues }`, from a function on
  `RapidSystem` or beside `actionRapidAcceptFeature`.
- **On the map** (`PixiLayerRapid`, for everyone, not only the debug view): the halo along the
  line as it will be added, with a trimmed overshoot shown faint; a filled dot where an end reuses
  a node and a ring where it makes one; a marker for each crossing node (a crossing apart from a
  plain node); a tick where another way's end will move onto the new line.
- **In the inspector:** a line under the accept button, like "Adds 23 m. Connects at both ends.
  2 crossings (1 marked crossing reused). Leaves 1 warning: almost junction." The warnings that
  would be left come from validating the scratch result: Bryan's worry that a user accepts and
  then sees a list of warnings, answered before they click.
- **To settle:** selection only to start, or hover too (cheap, but markers churn as the pointer
  moves); whether to save and restore `context.sequences` around the dry run, so the preview's
  entity IDs are the ones the accept will make (check first that nothing keys a cache on the `v`
  counter, which rewinds with it); whether the inspector text is wanted; the cut-off stretches
  drawn with "show already mapped" would give way to the preview for the selected run.
- **Test:** an e2e test that selects a run, reads the preview, accepts, and checks they agree.

## Conflation: matching the datasets that arrive as OSM entities (MapWithAI)
Only MapWithAI's datasets do (`fbRoads`, `msBuildings`, and the walkthrough's); Esri and Overture
arrive as GeoJSON and can be matched already. Looked at Dec 2 2026, when autoconnect was retired
(which didn't need this: the joins on accept apply to unmatched datasets too). Not started, and
not worth much time: Bryan expects Meta to shut the roads service down at some point.
- **The code is the small part.** `ConflationSystem` reads a source's geometry and tags in four
  places (`_compute`, `_cellsOf`, `_makeRunData`), and for an `OsmWay` they'd come from the
  service's graph (`mapwithai.graph(ds.id).geometry(way)`, `way.tags`). `PixiLayerRapid` already
  asks for a result for each fbRoads line. A run's piece would be GeoJSON, accepted as new nodes,
  and connected by the joins on accept.
- **The hard part: the ways grow as tiles arrive.** The server splits a road into pieces per tile,
  differently each time, and `MapWithAIService._connectSplitWays` pieces them back together, so a
  way's geometry changes as the user pans (meta/Rapid#1579, #1288, #1313, #1426: jaggies where the
  pieces don't agree). Vector tile datasets will have the same problem.
  - *A grown way's result is worked out again*: it's a new `OsmWay` object, and results are cached
    by the data object (`CachedResult.datum`), so `_isStale` isn't even asked. That part works.
  - *What breaks is what's stored as a fraction of the line*: piece IDs (`…@0.2-0.6`) and the
    ranges the user accepted or ignored (`RapidSystem.actedRanges`). Once nodes are added at the
    start of a way, the same fractions cover another stretch: an ignored stretch comes back, and a
    neighbor is hidden. Accepted stretches mostly survive (they're OSM ways now, and match), but
    their pieces' IDs no longer point at anything.
  - *"Only match fully assembled ways" doesn't work*: there's no knowing that a way is complete
    until the user has loaded every tile around it (Bryan).
  - Ideas, unmeasured: store acted ranges as coordinates or lengths from a node of the way, not
    fractions; or match each piece as the server sends it, without reassembling.
- **The default rule is wrong for roads.** It wants the same `highway`, and ML roads are all
  `highway=residential` (around Albany, beside OSM `service` roads). A road dataset needs "any road
  matches any road" (`highway` in the road lists on both sides, no `sameKeys`, no `samePreset`),
  supplied by the service as its datasets' default `conflation` settings.
- **How much it would hide is unknown.** With `conflate_with_osm: false` the API still seems to
  leave out roads it considers mapped: around Albany it returned 7 roads, none on top of an OSM
  road, though one of 646 m runs about 6.5 m from an OSM service road all along. Judge it in a less
  mapped place. The end nodes carry `conn` (an OSM way and edge the end should join) and `dupe` (an
  OSM node it duplicates): server-side join hints that Rapid strips as metadata.
- **`msBuildings` are areas**: they wait for area matching (rollout step 8).

## Conflation / buffers follow-ups (beyond Step 3)
- **The validators still ask `OsmService.isDataLoaded`, which is true before a tile's data is in
  the editor** (Dec 1): it goes by the request, and the data is parsed and then merged a slice at a
  time after that. Conflation and the operations ask `EditSystem.isDataMergedAt` now. The six
  validators that give up where the map isn't loaded (`disconnected_way`, `almost_junction`,
  `impossible_oneway`, `unsquare_way`, `missing_tag`, `outdated_tags`) can't just switch: a tile is
  recorded after its last `merge` event, an entity validated before that would get an empty result,
  and nothing validates it again (a merge only brings back what a later tile has too). They'd need
  the tile's entities validated when the tile is recorded, in place of slice by slice. There's
  little to win today: validation runs in idle time, so it's mostly after the tile is all there.
  Loading a view of Albany, 860 of 58,610 validations on the M4 were of an entity whose tile was
  downloaded and not yet merged, and 1 of 27,569 on the Surface.
- **`lineToPoly` is gone** (Nov 22): `geomStrokeOutline()` in `modules/geo/stroke.ts` gives the rings at a distance from a line, for halos and labels. It doesn't clean up where an outline crosses itself, so it isn't a buffer polygon yet; that was step 5 of `design/graphics-system-log.md` section 15 (try Clipper2 first), and conflation's buffers want the same answer.
- **Precise buffer polygons** — only if a consumer needs the actual buffer polygon rather than coverage boxes + a distance/overlap predicate. Likely unnecessary given the two-phase query.

## Performer-inspired statistics display
- Now frame stats and a rendering info card (`UiRenderingCard`, ⌘⇧F) in [`design/graphics-system.md`](../design/graphics-system.md) ("Frame stats"). The card shows the scheduler's queue, pressure and dropped frames too.
- Also worth showing: texture usage, vertices per layer.
- Inspiration: SGI Performer's `pfStats`/`pfFrameStats` system (Chapter 23 of Performer Programmer's Guide)

## Validator class lifecycle
- Convert validators from factory functions to proper classes
- Subscribe to `schemachange` events, refresh cached prerequisites on change
- Current state: time-of-use lookups for rulesets/variables (done); full class lifecycle (future)

## A contract for validators (discussed Dec 2 2026)
Three things want the same change to what a validator is. Decide it once, before PR #5's
`registerValidator` makes today's signature public API. The reasoning and the numbers are in
`design/validation-system.md` ("Validators as the thing that runs on accept", "A contract for
validators").
- ✅ **Options**: `validateX(context, options)` (Dec 2: `almost_junction`, `close_nodes`,
  `crossing_ways`, `unsquare_way`, `y_shaped_connection`; plain data, fixed when the validator
  is made). So the instance that runs when data is accepted can differ from the one behind the
  Issues pane: accepting a line runs `almost_junction` with `sameKind`.
- **Three parts**: detect (plain findings out, reading only spatial searches, "is data loaded
  here" and the schema), present (message and fix buttons, main thread), fix (finding and graph
  to an action). Issues carry closures today, so they can't cross to a worker, and 20 of the 22
  validators reach for the staging graph, `l10n` and a d3 selection in those closures.
- **What it reads**: the entity, its neighborhood, or everything (PR #5's `revalidateAll`).
- **Workers**: the bulk pass on tile load is where it would pay. Not on accept (0.2 ms, and an
  action is synchronous). The graph and its index live on the main thread, which is the real
  obstacle.
- **The Accept step as a list of validators**: every registered validator with an autofix,
  as switches, so an embedding app's own validators can fix on accept.
- **A dry run as the preview of an accept**: see "Conflation: preview what an accept will do".

## Worker offloading — remaining opportunities
- **PMTiles fetch+parse on worker** — PMTiles library owns its own HTTP Range requests via `Source.getBytes()`. Moving the `PMTiles` instance to the worker requires thinking through lifecycle (header caching, archive identity). Could write a custom `Source` adapter that delegates to `network.fetchRaw()` with Range headers. VectorTileService PMTiles path currently decodes protobuf on the main thread.
- Esri, MapWithAI, KartaView, Streetside — remaining services with complex post-processing or graph integration
- Use `resultPriority: 'normal'` on any fetch that triggers `editor.merge()`

## d3-transition / d3-timer migration
- 49 `.transition()` call sites in UI code spin up a competing rAF loop via d3-timer
- Goal: replace with `scheduler.tween(workID, fn, { duration, easing })` or CSS transitions
- `d3-transition`: large surface area, best done alongside the UI TypeScript conversion

## Deferred test cleanup
- Replace non-assertive smoke tests like `assert.isTrue(true)` / bare rejection catches with stronger state or error assertions where practical

## Smaller follow-ups (moved from `current.md`, Nov 2026)
- **Validator tests:** one `it.skip` is left in `almost_junction.test.js` ("horizontal and tilted road").
  See `design/validation-system.md` for the rest.
- **Stored-files management UI** (`DatabaseSystem` Phase 4 design): list stored files with sizes so users
  can free space when `canStoreAsync()` says no. Only `UiRapidAddDataset` calls `canStoreAsync` today.
- **Custom-data consumer ownership**: move the `DragAndDropSystem` consumer registration out of
  `PixiLayerCustomData` (rendering layer, mild smell) into a proper system.
- **Stretch: images → EXIF → photo markers** (future local-photos consumer, wires into `PhotoSystem`).
- Open questions in `design/database-system.md` (DB name/scoping, graceful-degradation doc).
- **agent-practices:** consider adding the "folder-specific `AGENTS.md`" convention to the shared template.
- **Report upstream to Bun:** the transpiler cache key ignores whether a file was compiled as a test (see `quirks.md`).
- **`CycleHighwayTagOperation`'s module-level `_lastSelectedIDs`.** The one remaining module-level
  mutable global in `operations/`. Consider moving it onto a system per the system-ownership rule.
- **Imagery customizations, like the dataset ones.** The imagery offset is for the session only (Nov 9).
  Some sources always need the same offset, so Bryan could see saving an offset per source in a synced
  setting, the way `RapidSystem` keeps the user's changes to each dataset.
- **Open question:** delete the quarantined `sections/*.jsx` React demo files + `section.ts`/`uiSection`?
- **`design/network-system.md` has its original pre-implementation design appended** after "Implementation
  Status" (a second "Problem", "Goals", "Design", about half the 38 KB), some of it stale (`fetchFn` for
  OAuth, where interceptors are used now). Fold what's still true into the first half and delete the rest.

## From the pre.4 release check (Nov 2026)
Not covered by the check: the QA and photo layers.
- **Startup can't survive a slow CDN.** An asset fetch that hits `NetworkSystem`'s 30 s timeout rejects
  `l10n.initAsync()`, that rejects the rest of startup, and the user gets a blank grey page with no message
  and no retry. Seen when the debug Chrome was worn out; a slow connection would do the same. This used to
  happen with the big NSI files until their fetch was deferred. Known weakness, not fixing now; ideas: retry
  the core asset fetches, show an error with a reload button when `startAsync()` rejects, keep startup going
  without optional assets.
- **Overture IDs aren't stable across loads** (`overture-places:geojson-3159` is numbered as it loads), so
  accept/ignore records and `id=` links to Overture features don't survive a reload. Open question 3 in
  `design/data-ids.md`; the GERS ID is already kept as `props.stableID`, so the local ID could be built
  from it. `API.md` carries a caveat until then.
- **Overture place viewer shows `names:[object Object]`** for nested values (e.g. Brand). Render nested
  objects as their own rows, or JSON.
- **Saved conflation rules still carry `nearDist`/`nearAngle`**, which nothing reads any more. Drop them on
  load (and on save) so old settings stop carrying them around.
