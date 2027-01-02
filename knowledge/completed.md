# Completed

Newest first, by month. Details live in git history and the design docs; these are breadcrumbs.

## January 2027

- **A dataset that can't be loaded is tried again, and the Rapid menu says so** (Jan 1) — Overture's server answered 410 for all of its releases when
  the year changed (reported as OvertureMaps/stac#298). Before, a failed Esri tile or file stayed missing until a reload, and so did all of
  Overture's data if its catalog failed at startup. Overture also falls back to the release before (`DatasetLoads`, "When data can't be loaded" in
  `design/rapid-system.md`).
- **An ArcGIS server isn't asked for tiles where it has nothing** (Jan 1) — TIGERweb was asked for US roads in Serbia and China. `EsriService` skips tiles
  outside of each layer's own box, and once a tile is empty it asks whether there's anything in the 5.6° around it
  ("The user's own ArcGIS server" in `design/rapid-system.md`).
- **Markers and dashes are right far along a line** (Jan 1) — on a submarine cable or a long ferry route they were ragged from zoom 19 and gone at 23,
  because 32 bits are too few for the distance. A long line counts it in sections now (`STROKE_SECTION`). The old plan to place marker sprites only in
  view is dropped: the shader draws them, whatever the line's length (log section 25).
- **Labels along a line go only where the cull box is** (Jan 1) — a zoom at Smith Point (five transatlantic cables) stopped the Surface for 3.4 to 7.5 s, and
  takes 0.1 s now. A line remembers which stretches of it have been looked at (`RopePath`), and a pan looks at the new ones only
  ("Label placement" in `design/graphics-system.md`).
- **pixi.js 8.24 and clipper2-ts 3** (Jan 1) — Clipper's bands and overlaps are about 10% quicker to work out.
  A hole that's like a line has no band around it now (`design/graphics-system.md`, "The partial-fill band").
- **id-tagging-schema 7.4 and Pinhead 16** (Jan 1) — the two go together: schema 7.4 uses icon names that Pinhead 15 doesn't have, and it doesn't say
  which version it needs. `build:data` now prints an error for a preset icon that's missing from the installed icon packages.
- **NSI's presets are made and merged in idle slices** (Jan 1) — `NsiService` calls `buildIDPresets` with up to 250 items at a time, and the new
  `SchemaSystem.mergeAsync` makes the `Preset`s a slice at a time, then adds them all in one last task, so the indexes are still rebuilt once. Both use
  `utilRunSlicesAsync` (`util/slices.ts`). On the Surface these were tasks of 0.9 s and 0.5 s, and now the longest is 0.15 s. Long tasks while starting add up
  to 3.9 s, not 5.2, and the name suggestions are ready about 0.9 s later, because the slices wait for idle time.
- **location-conflation 5, name-suggestion-index 9.1 and country-coder 6.1** (Jan 1) — location sets are registered without resolving their geometry, the
  matcher's name index is smaller and is built over several idle tasks (`NsiService._buildMatcherAsync`), and places covered by the same regions share one
  `locationSetsAt()` result, now a `ReadonlyMap`. On the M4, starting takes 1.05 s of script, not 1.37, with half the time in long tasks and 28 MB less memory.
  On the Surface it's 5.65 s, not 7.1, and the name suggestions are ready 1.6 s sooner. Loading Seattle takes about 8% less script. The three go together: location-conflation 5 needs
  country-coder 6.1, and with 6.0 in `package.json` both copies are bundled (610 KB more).

## December 2026

- **Named formulas** (PR #26, merged Jan 1) — a `FormulaSystem` owns what formulas can read. `rapid_config.json5` (it was `osm_rulesets.json5`) has `vars` and
  `formulas` instead of `lists`, `rulesets` and `filters`, and each style selector has a `formula` instead of `match`. `PropMatcher` and `Ruleset` are gone, and
  files in the old formats aren't read. Loads and frames cost what they did with rulesets (`design/formula-system.md`).
- **A place loads in less than half the script time, and Rapid starts sooner** (Dec 29, found while measuring what formulas cost) — Seattle 1.8 s to 0.75 s,
  Staten Island 3.7 s to 1.6 s and Užice 10.9 s to 5.3 s on the M4; Seattle 9.9 s to 4.8 s and Staten Island 19.4 s to 8.3 s on the Surface. Starting takes about 15% less script
  on both, and the UI is there at 4.3 s on the Surface, not 5.7 s. The same presets, deprecated tags and issues for 112,000 features at four places. What changed:
  - *Presets:* matching looked up every location set at the feature's place and scored every preset that shares a tag with it (4.35 million scores for 44,000
    matches at Seattle). Now each preset is filed under its rarest tag, and the place is looked up only for a preset that's for one (`decisions/data.md`).
  - *Deprecated tags* are found through an index by key and value, not by trying all 499 rules.
  - *Validators:* `close_nodes` measures the distance first, `disconnected_way` remembers which ways reach the wider network, and what they ask of the
    editor and the graph makes less (`design/validation-system.md`, "What keeps the pass over a tile's data short").
  - *Starting:* presets, fields and imagery sources copy their props with `utilObjectClone`, not `structuredClone` (14 times quicker for 43,000 presets); their
    strings are made when they're read, not at each of the merges; an imagery source is checked against the blocklists when it could be shown, not all
    4,000 when the lists arrive (that was one task of 0.2 s on the M4).
  - What's left is "A place's load: what's still slow" and "Startup" in `backlog/architecture.md`.
- **Sharpening formulas, filters and datasets** (PR #25, merged Dec 29) — simpler code after PRs #21 and #24. Each kind of
  formula has an environment that says what it can read, the editors are in `modules/ui/formula/`, and a Transform row's
  `value` is now `formula` (rows saved with `value` aren't read). A small dataset shows at any zoom, and Overture's
  register like any other service's. `design/transform.md`, `filter-system.md` and `vector-tiles.md` say only how things
  work now, each with a log beside it. What's left is "Dataset data: simpler" in `backlog/conflation.md`.
- **Custom filters** (PR #24, merged Dec 28) — every map filter is a formula that users can change or delete, and
  they can write their own in the Formula Editor; "Restore defaults" brings Rapid's 16 back. Also ranges of levels
  and layers, and of dates (`start_date`, `end_date`), to show (`design/filter-system.md`, sections 7 to 9). In dense
  cities, the formulas cost about what the matchers did, and changing a filter costs what a redraw does.
- **`@rapid-sdk` is back in this repo** (Dec 26) — `math` in `modules/geo` and `util` in `modules/util`,
  with their tests and their history since 2019 (PR #22; why is in `decisions/architecture.md`). The old
  repo is archived, and the `@rapid-sdk/*` and older `@id-sdk/*` packages are deprecated on npm: they still
  install, but get no updates (rapideditor/rapid-sdk#321). `Rapid.sdk` is gone: its names are on `Rapid` (`Rapid.Extent`). It came with
  a fix that Rapid didn't have yet: `geomLineIntersection` missed a segment that starts on the other one.
  Joining ways no longer fails near longitude 0, where a calculated intersection is a rounding error
  away from the shared node.
- **Fotoshi** (PR #16 by cbeddow, merged Dec 26) — a layer of photographed places, with a photo viewer
  and reading text from a photo. It writes no tags, and does nothing until the layer is turned on.
  Merged as it was: its place markers, styling and code will likely change if its places move to the
  dataset catalog (`backlog/conflation.md`). Its design doc is `design/fotoshi-integration.md`.
- **Vector tiles, Overture and the data mapping** (PR #21, merged Dec 24) — Overture's data can be matched
  and accepted: pieces cut by tile edges are merged, features are named by GERS ID and know when they're
  complete, and tiles are prepared in a worker (`design/vector-tiles.md`). Data mapping, Match and Clean
  rules are CEL formulas, with shared lookup tables and one Formula Editor (`design/transform.md`). Users
  can add layers of any public ArcGIS server, and the catalog has datasets of Rapid's own: TIGER Roads,
  NHD and NAD+ (`design/rapid-system.md`). Roads join at 20 m, and a piece is trimmed to its joins when
  it's accepted (`design/conflation-system-log.md`, sections 17 to 20). A frame no longer waits for matching.
- **Panoramax** (PR #20, merged Dec 9) — a photo layer from its catalog's vector tiles, with a viewer for
  flat and 360° photos, and stepping along a sequence (`design/panoramax.md`).
- **pre.5** (Dec 7) — the version is 3.0.0-pre.5, for TDEI's staging. A new e2e test accepts one
  piece and ignores another, reloads, restores the session, and checks both stay acted on (it found
  two things: restoring logged an `AbortError` from the validation queue that the reset cancelled,
  and the base versions were asked for in whatever order the map had them, so the recording missed).
  Saved conflation rules lose the `nearDist`/`nearAngle` that nothing reads since Oct 26.

The rest, to Dec 5, was PR #19 (`conflation-followups`, merged Dec 5).

- **Conflation, made simpler** (Dec 5, a sharpen pass) — a node's world coordinates come from
  `node.worldCoord()` in 34 places (lasso, actions, validators, conflation) instead of building its
  `Geometry`; the accept action reads a piece's joins from its props (`getJoins` and `LineJoins` are
  gone); the debug layer's bar and area links are gone; small duplicates went. Words settled, in
  "Words" in `design/conflation-system.md`: sample (not box), trim (not cut off), piece
  (`ConflationPieceProps`, `_makePieces`), `_meetsSide` / `_tagsAgree`. Coverage boxes are gone
  (`GeometryPart.computeCoverage`, `geomCoverageBoxes`): a line is sampled with `geomSamplesAlong`,
  and has no candidates (its samples say what matched). The end-join rules are in `lib/end_join.ts`
  once (`END_JOIN_METERS`, `mayJoinEnd`, `STUB_METERS`, `END_AT_METERS`), for the conflation's
  short-line check and the almost junction validator; the check gained the validator's level test.
  No score (it decided nothing): an area has `covered`, and a candidate is `{ entityID, distance,
  overlap, coord }`. The design doc is split: how it works now in `conflation-system.md` (1,450 lines,
  from 2,040), and the measurements and history in `conflation-system-log.md`. The accept-chain replay on 336 lines around
  Albany is the same, line for line, before and after. The rest is in `backlog/conflation.md`,
  "Conflation: simpler".
- **Big datasets and startup don't freeze Rapid** (Dec 4) — a 448 MB file of 440,099 buildings
  froze Rapid for 8.5 s at every startup. `featureKey` only hashes when it must, data just parsed
  is adopted instead of copied (`GeoJSONData`/`MarkerData` take `adopt`, as OSM entities did), and
  `RapidDataset` makes the features in scheduler slices, so they stream in; the Add Dataset screen
  shows a progress bar and Cancel stops the load. At startup, the dev build no longer loads Spector
  (a 1 s GLSL parser) until its panel opens, NSI's setup runs as five idle tasks instead of one of
  1.5 s, and the preset search index is built in idle slices (or on the first search) instead of
  after every schema merge. Design: "Load makes the features a slice at a time" in
  `design/dataset-flow.md`.
- **A dataset's ID field is picked when it's added, and doesn't change** (Dec 4) — the first of the
  usual names (`OBJECTID`, `FID`, `id`, …) that each of the first 1,000 features has, with a value of
  its own. It's the dataset's own `idField` now, not the data mapping's `isID` row, which only shows
  it. So adding a file loads it once (it used to hash every feature, then load again when the user
  chose the ID), and what the user accepted or ignored can't be orphaned by a change of ID. Design:
  "Decided: the ID field doesn't change" in `design/rapid-system.md`.
- **A GeoJSON file is read as a stream, in a worker** (Dec 4) — `GeoJSONStreamSplitter` splits it
  into batches of features as its bytes are read, so there's no parse freeze and no 512 MB limit (an
  896 MB file loads). The worker transfers each batch's bytes; parsing posted objects on the main
  thread was slower than parsing the whole file there. `WorkerSystem.dispatch` takes an `affinity`
  key, so a stream's requests all go to the worker that holds it. The Add Dataset bar fills by the
  bytes read. Design: "A GeoJSON file is read as a stream, in a worker" in `design/dataset-flow.md`.
- **A geometry's frames are made when they're read, and a dataset's are dropped out of view** (Dec 4)
  — a LineString's or Polygon's part makes only its world extent with it, so the county's 440,096
  buildings take 826 MB instead of 1.13 GB. What drawing and matching computed (+2.2 KB a building)
  used to stay forever; now `PixiLayerRapid` trims a feature's geometry once the layer has forgotten
  it. Design: "Memory" in `design/dataset-flow.md`.
- **A dataset loads only where the map shows it** (Dec 4) — a dataset that Rapid loads itself loads
  once it's enabled, the map is zoomed in to z12, and the view reaches its extent
  (`RapidDataset.loadIfInView`, from `PixiLayerRapid`), instead of every custom dataset at startup. A
  load learns the extent, and a custom dataset saves it. At Lansdale, Albany's datasets don't load.
  Design: `design/rapid-system.md` (Decisions).
- **A dataset's features keep their coordinates once, and share repeated values** (Dec 4) — a
  `compact` `GeoJSONData` keeps its GeoJSON without the geometry, and makes it from its `Geometry` when
  asked; a load keeps one string for each repeated property value. The county's buildings take 525 MB,
  from 1.13 GB that morning (about 1.2 KB a building, from 2.6 KB).
- **A lost startup request is tried again, and a failed startup says so** (Dec 4) — an asset request
  that times out, loses its connection or gets a 5xx is tried again after 2 s and 5 s; a timeout
  rejects with `FetchTimeoutError` (still an `AbortError`) so `AssetSystem` can tell it from a cancel.
  If startup still fails, `UiSystem.showStartupError` shows a message with a Try again button (the
  page was left blank). From the Surface, Nov 27. Design: `design/network-system.md`.

- **Points are matched** (Dec 3, rollout step 8) — four default rules: an address is mapped if OSM
  has the same number and street within 50 m, on a node or an area; anything else if OSM has the
  same kind within 3 m, or an area of that kind around it. Most point datasets in the catalog are
  addresses (33). On 2,191 addresses in five US cities, 98.6% of those OSM has are within 20 m. A
  `sameKeys` value that's a list (`9;11;13`, common on Boston's buildings) agrees with any item. A
  closed way's change now makes everything in its box stale (a building that gets an address).
  Design: "Points" in `design/conflation-system.md`.
- **Buildings are matched** (Dec 3, rollout step 8) — a dataset's building is already mapped when
  OSM's buildings cover at least half of it (`ConflationRule.minOverlap`, measured with Clipper2 in
  `modules/geo/overlap.ts`). The default rule asks for `building` on both sides; `building:part`
  and other areas don't match. Measuring the share of the smaller area, as first planned, called 13
  of 1,943 Bellevue buildings mapped because OSM had a shed inside them; the share of the source
  doesn't. A threshold from 0.3 to 0.6 makes a difference of 19 buildings. The Match table has an
  Overlap (%) column. Design: "Areas (buildings)" in `design/conflation-system.md`.

- **Validators wait for a tile's data to be merged, not only downloaded** (Dec 3) — the six that
  give up where the map isn't loaded asked `OsmService.isDataLoaded`, which is true when a tile's
  request completes, a while before its data is merged a slice at a time. They ask
  `EditSystem.isDataMergedAt` now, like conflation and the operations, and `ValidationSystem`
  validates a tile's data once all of it is merged (`tilemerged`), not slice by slice: otherwise an
  entity of an early slice would keep an empty result. Loading a view of Albany: the same 76 issues
  as before, and the same number of validations (about 25,000; on the M4 validation ran after the
  merges anyway).

- **The validators join an accepted line** (Dec 2, `design/conflation-system.md`, "Joining" and
  "Joining, what's next") — a dataset has two switches, `joinEnds` and `joinCrossings`, and says
  nothing about what may connect to what. Where a line crosses a way, the crossing ways validator's
  fix makes the node (a crossing tag where a path crosses a street, a nearby node reused, bridges
  left alone). Its ends are joined by the almost junction validator's fix, which now finds what an
  end connects to with the conflation's own finder, moved to `lib/end_join.ts` (`findEndJoin`): 3 m
  all around, a node before a new one, not a way the line runs along, a trim of what goes past,
  and only the nearer end of a short way at a spot both ends reach. That's the validator mappers
  see too: looking straight ahead (from iD) is gone. Accepting passes `sameKind` (a path joins
  paths, a road joins roads). On 349 lines accepted one after another: the same lines arrive whole
  as when the conflation joined the ends, and the issues left went from 197 (no crossing joins) to
  98. On the way: a table of join rules per dataset was built and removed the same day (its
  crossing rows filtered nothing), and the conflation's end joins went with step 4: a run has a
  join only where it was cut. The crossing ways fix no longer reuses nodes so that two ways share a
  segment, and "a path" and "a road" are kinds, not networks (Bryan: "network" means a route in OSM; the
  lists are `endJoinKind` in `lib/end_join.ts` since Dec 5).
- **Validators take options** (Dec 2, `design/validation-system.md`, "Options") —
  `validateX(context, options?)`, plain data, fixed when the validator is made. `almost_junction`
  (`reachDist`, `sameKind`), `close_nodes`, `crossing_ways`, `unsquare_way` (the user's threshold,
  which `ValidationSystem` now passes in, and makes the validator again when it changes),
  `y_shaped_connection`. A contract for validators (detect / present / fix, for PR #5's
  registration and for workers) is in the backlog.
- **The Dataset Settings screen is a flow chart** (Dec 2, from Bryan's mockup;
  `design/dataset-flow.md`, "The settings screen follows the flow") — boxes Source → Transform →
  Match → Filter → Accept, one panel at a time under them, each with help text, and one component
  per part. Source became a box because the details above the chart left 157 px for the panel in a
  720 px window. The Match table edits a side's conditions as text.
- **Matching, from the accept-chain stress test and real lines around Albany** (Nov 30 to Dec 1,
  `design/conflation-system.md`, "Accepting and joining") — the default rule needs the same
  `highway` and the same kind of thing (`samePreset`, from the presets); a target is the same where
  it's beside the line, and a sample looks across the segment it's on; a way doesn't reach past its
  own end; a short connector that passes one junction is that junction; at a cut, a junction of the
  matched way comes before a new node. `bun run accept-chain` accepts a few hundred lines in a row
  and counts what each change does (95% of 350 lines arrive whole, from 42%).
- **What matching costs** (Dec 1) — only the results near a change are worked out again (a grid of
  27 m cells), and a line isn't matched until its tiles are merged into the editor
  (`EditSystem.isDataMergedAt`). An edit at zoom 16.6 went from 283 ms of matching on a Surface to 4.
- **Poweruser features need poweruser mode, and autoconnect is retired** (Dec 1 and 2) —
  autoconnect was running for everyone. It's gone now: the accept action's joins apply to every
  dataset by its switches, matched or not, so MapWithAI's roads and unmatched files get them too.

## November 2026

- **Rapid on weak hardware** (Nov 28 2026, PR #15, `graphics-system-log.md` section 22) — measured on
  a Surface Pro 4 driven from the Mac (`RAPID_CDP_URL`, AGENTS.md "Testing on Other Devices"), for a
  tester on a weak machine. A glide into new places on the Surface went from 19 to 50 frames a second,
  and long tasks' time from 11.6 s to 0.5 s; loads got faster on both machines. What did it:
  antialiasing off at a pixel ratio of 2 or more, labels drawn in a 2D canvas, `multiView` only with
  the minimap shown, frame floors measured in time, a cached `styleMatch`, tiles merged a slice at a
  time with a lighter rebase, parsed elements sent from the worker in transferred buffers, index
  buffers rebuilt only where they changed, and validation in what's left of a tick. Also `quality=low`,
  and recovery from a lost WebGL context again (broken since the glows; an e2e test covers it).
  Startup didn't change (18 s to the first view on the Surface).

- **Every data layer works like the OSM layer** (Nov 25 2026, PR #13, `graphics-system-log.md`
  sections 16 to 20) — the photo, detection, QA, Rapid, custom data and GeoScribble layers draw in
  batches, find their own features under the pointer, keep their features while the view moves,
  follow the cull box by the strips it moved over, and hide what it left when a frame has time.
  `SpatialSystem` reports what changed in its caches (`datachange`), so data that arrives is drawn
  without a pass, and the services stopped asking for redraws. In Bellevue with photos on, a pan's
  DRAW went from 22.6 to 1.5 ms, its APP from 22 to 0.8, and the worst frame of a pan from 90 to
  26–35 ms. It began as a `/sharpen` pass: settled names (`BatchMesh`; tick, frame, phase, pass),
  owners for the batch shaders, a layer's batches and label space, and layers named in redraw
  requests. Also: the minimap draws again (black since the move to world coordinates in May), and
  the design doc split into how it works now and a log.

- **A line builder of our own** (Nov 23 2026, PR #12, `graphics-system-log.md` section 15) — the
  OSM layer's lines, areas and points are drawn in a few batches with shaders of our own, from
  stroke meshes and bands built once (`modules/geo/stroke.ts`, `band.ts`); partial fills are real
  geometry, not stencil masks; a line is hit by its distance; oneway arrows come from the lines'
  shader; hovers and selections are drawn by the shaders, and move. Seattle went from 385 draw
  calls to 20, and sixteen zooms in Užice allocate 2.9 GB where they took 13.7.

- **id-tagging-schema 7.3 and name-suggestion-index 9** (Nov 22 2026, Bryan) — pinhead stays at 15.

- **Partial fill masks are always batched** (Nov 20 2026) — a mask that crossed Pixi's 100-vertex
  batching line in a frame where its tile was rebuilt crashed every later frame that moved the tile
  (seen loading Newark). Same cause as Rapid#1636, whose workaround had been removed in May when
  pixijs#11207 looked fixed. Filed as pixijs#12437; `batchMode = 'batch'` measured the same as `'auto'`.
  E2e tests for the crash and for a mask never showing without its fill (pixijs#12388).

- **Label placement against a grid, over several frames** (Nov 20 2026, PR #11,
  `graphics-system-log.md` section 14) — points mark what labels avoid in `scene.avoidGrid` as they're drawn (they had stopped
  being avoided one by one when points were split by tile), features tell the scene when they change
  so the labels layer walks nothing, a hover moves no label, and labels are placed from a queue, not
  during a zoom or rotation. In Užice the frame that placed everything after a zoom went from 104 to
  132 ms to about 27, then into frames of 2 to 8 ms; a pan frame from 5 ms to 0.1.

- **pixi.js 8.23 and the frame work** (Nov 20 2026, PR #10, `design/graphics-system.md`,
  `design/scene.md`) — frame stats, the rendering card and `bun run measure`/`compare` with tapes; the
  scene's containers are render groups at an anchor, OSM polygons, lines and points split by map tile;
  a cull box, frame pacing in place of the 250 ms throttle, and a deadline on the frame. A hover, an
  edit, a change of mode, arriving tiles and a zoom no longer do the OSM layer's whole pass, and a
  smaller heap (Užice 2.26 → 1.69 GB) means fewer, shorter collections. Against `main` in Užice: a pan
  into new data at 38 to 44 frames a second (was 12), a pinch in 2 s (was 32). Also: the rate limit bar
  is back, ⌘Z works from an empty text field, and Pixi's `globalMove` events are really off.

- **Bryan's own packages, ESM-only now** (Nov 20 2026): country-coder 6, location-conflation 4,
  osm-community-index 7, node-diff3 4 and osm-auth 4, with patch bumps (maplibre-gl 6.19, marked,
  togeojson, oxlint). osm-auth is a class now (`new osmAuth()`), with its own types; `OsmService`
  dropped its copies of them and the unused `client_secret`.

- **Version 3.0.0-pre.4** (Nov 18 2026) — `package.json` and `Context.ts`; `package.json`'s project links
  point at bhousel/Rapid now.

- **End-to-end tests with Playwright** (Nov 18 2026, PR #9, `test/e2e/README.md`) — tests that drive the
  dev build in Chromium: startup with no console errors, OSM data drawn, the 3D map, selecting a road,
  drawing a line and undoing it, adding a Rapid dataset feature. Requests are live, recorded in a HAR,
  stubbed or blocked, by host. CI runs them on every PR to `main` (about 2 minutes). `test/browser`
  became `test/dom` (it needed a DOM, not a browser), and mocha is gone. See `decisions/tooling.md`.

- **OSM tiles no longer load their `bounds` as an entity** (Nov 18 2026, PR #8) — found by the first e2e
  startup test. Since the `skipSeen` removal (Oct), `EditSystem.merge` had made the map response's
  `bounds` an `OsmEntity` with an empty ID, so `crossing_ways` and `missing_tag` threw on every tile load.

- **maplibre-gl 6** (Nov 18 2026) — ESM-only, so `Map3dSystem` loads `maplibre-gl.mjs` with `import()`.
  It hands MapLibre its worker as a blob, because the CSP's `'strict-dynamic'` blocks the worker's own
  import (`quirks.md`). The e2e 3D map test fails without that.

- **CDN pins come from `package.json`** (Nov 18 2026) — `utilCDNPath()` and `utilDependencyVersion()` in
  `modules/util/dependencies.ts`. What users loaded had drifted from what was installed and tested
  (MapLibre 5.15 vs 5.24, id-tagging-schema 6.6 vs 6.19, osm-community-index 5.9 vs 6.2). See
  `decisions/tooling.md`.

- **Dependency checkup** (Nov 18 2026) — removed `@pixi/jsdoc-template` and `@mapbox/geojson-area`
  (unused); happy-dom 21, geojson-vt 5, cssnano 9, @transifex/api 8 and in-range updates; current
  Actions pins; CI enabled on the fork. What's left is in `current.md`.

- **TypeScript 7** (Nov 17 2026) — `tsc --noEmit` ~4× faster. One fix: `window.Rapid` only typed because
  TS 6 inferred a global from the `globalThis.Rapid = …` assignment in `main_dev.js`. JS tests stay
  untype-checked for now (226 files, not worth the churn).

- **ESLint → oxlint** (Nov 17 2026) — same rules and warnings, lint ~10× faster, 160 fewer packages.
  The protected-`_` and no-`private` conventions live in a local plugin (`scripts/oxlint_plugin.js`).
  `prefer-const`/`no-var`/`prefer-rest-params`/`prefer-spread` now cover JS tests too. Clears the way
  for TypeScript 7.

- **`conflation-system` merged into `main`** (Nov 16 2026, PR #7, for v3.0.0-pre.4) — data IDs, graph
  geometry, the validation audit, both bug hunts, edit props and backup v4, the upload path, the scene,
  and conflation Steps 1–6 (first version). Last fix before merging: an accept from a custom dataset
  records the dataset ID in `data_used` (an empty `dataUsed` used to win over the fallback).

- **pre.4 release check** (Nov 10 2026, agency sidewalk and crossing data) — accept with joins,
  autoconnect, undo/redo, Autofix All, panning while editing, backup restore and a faked upload conflict
  all passed, plus ~220 random UI steps with invariant checks. Its one bug (matched Rapid lines taking
  the pointer in draw mode) became the scene work; the rest is in `backlog/rendering.md`.

- **The scene stacks by spatial ID, and a mode says what the pointer can reach** (Nov 11 2026, `design/scene.md`) — every layer draws under `<group>/<spatialID>` (`basemap/osm/lines/<level>`, `points/<dataset>`, `qa/<layer>`), never straight into a group, and `AbstractMode.interactiveSpatialIDs` (`['osm']` for draw, add-point and drag-node) has the scene skip the other subtrees. Fixes drawing not connecting to the OSM line under an already-mapped Rapid line, a photo marker or a QA item (pre.4 release check). Checked live on agency sidewalk data: 22 of 22 OSM midpoints hit in draw mode (was 39 of 50), browse unchanged. See `decisions/rendering.md`.
- **A data ID's first part is its `spatialID`** (Nov 10 2026, `design/data-ids.md` Terms) — the data prop `namespace` is now `spatialID`, like the `SpatialID` type, `SpatialSystem`'s parameters and `RapidDataset.spatialID` (Bryan found "namespace" confusing: it's the spatial cache's ID, or a resolver's for OSM and vector tiles). Code, tests and docs; data IDs themselves didn't change.

- **Mapillary traffic signs have their own cache** (Nov 10 2026, `design/data-ids.md`) — `mapillary-signs`, apart from the other detections. A sign's data ID starts with that cache ID, and the layer has the same ID, so a link to a sign turns on the signs layer, and nothing guesses the layer from `object_type`. Signs' data IDs changed (no shim, per the pre.4 plan).

- **Switching the API offers that API's sessions** (Nov 10 2026, `design/database-system.md`) — startup is always on live, so dev sessions were never offered. `editor.findRestorableSessionsAsync()` (also used by startup) settles the API's interrupted uploads and finds its sessions; the source switcher shows the restore screen after switching. From the first bug hunt.

- **A new changeset when OSM closed the open one** (Nov 10 2026, `design/uploader-system.md` "A closed changeset") — the service forgets a changeset the API says is closed (it used to keep it, so every save got the same 409 until a reload), and the uploader uploads again in a new changeset, once.

- **Settings declare how they're kept** (Nov 10 2026, `design/settings-system.md` "What syncs") — `registerSync`, `registerLocal` and `unregister`, like Chrome or VS Code. The sync deletes the account's copies of local and retired settings and v1's `meta`; unknown keys are left alone. `imagery.lastUsed` and `imagery.overlays` sync; datasets stay local. See `decisions/data.md`.

- **Second bug hunt** (Nov 4–10 2026, `/bughunt`) — 40 findings before handing the branch to testers, all fixed except the conflation ones (now "Known bugs" in `design/conflation-system.md`): the database upgrade blocked by another tab, upload marks and "can't tell" uploads, conflict choices on shared nodes, redacted base versions, settings sync, the selection after undo and redo, custom-data links, walkthrough sessions, MapRoulette (auth turned off: MapRoulette expired the keys), layer parent-child links and midpoints, editing between an upload and the reset, arrow keys, validating the nodes next to a connection, building crossings, curbs on short crossings. Clean coverage: 400 seeds × 250 steps of random `EditSystem` histories with 2,432 backup round trips, and two live soaks on Seattle data. See `decisions/data.md`.

- **The url holds overrides, not state** (Nov 9 2026, `design/settings-system.md` Step 1 bullets) — Rapid only writes `map`, `id`, `photo` and `detection` as you go. Every other param (layers, filters, imagery, datasets, photo filters, MapRoulette challenges, `map3d`) is read, stays as the link had it until the state no longer matches, then is dropped; changes are saved one at a time. New `imagery.overlays` setting; the system saves `imagery.lastUsed`. See `decisions/data.md`.

- **First bug hunt** (Nov 3 2026, `/bughunt`) — 36 findings before handing the branch to testers, all fixed: iD#2085 restores per graph, sessions per API, the conflict screen's choices and Cancel, conflation runs as their own data, QA editors that keep their state while typing, undo during drag and draw, stable IDs in links and backups.

- **One autofix runner** (Nov 2 2026, `design/validation-system.md` rollout item 5) — `actionAutofix` applies one fix at a time and validates again, for autoconnect and Autofix All (`ValidationSystem.autofixAction`, which finds the shown issues again by kind and entities, via `issue.foundOnID`). Closes the validation audit.

- **Graph versions and their geometry** (Oct 30 – Nov 2 2026, `design/graph-geometry.md` steps 0–10) — Fixed validation audit findings 1 (shared geometry) and 2 (wrong spatial index) by construction. Graphs share structure (`PersistentVector` records, O(1) derive, structural diffs), emit from a change journal, keep their own shapes, and catch up with rebases and schema changes (`syncWithBase()`). Backups hold each edit's own changes. One base spatial index plus local indexes for stable and staging, searchable for any graph (`editor.entitiesInBox`). No data changed in place: `touch()` gone, every layer rebinds by object. Reference model test in `test/unit/lib/graph_model.test.js`. Step 7 (memos in records) measured and left for later. See `decisions/data.md`.

## October 2026

- **Validation audit** (Oct 29–30 2026, `design/validation-system.md`) — Autoconnect applies one fix at a time, a throwing validator no longer hides other issues, Autofix All and `curb_nodes` fixes repaired, no side effects while detecting, edits validated again when data loads near them, fixes look up the graph they run on. Findings 1 and 2 became the graph-geometry rollout.

- **Data IDs and selecting any mix of data** (Oct 28–29 2026, `design/data-ids.md` steps 1–5) — `${namespace}:${localID}` data IDs, `spatial.getData()` with resolvers, deterministic IDs for file datasets, pieces, Esri and custom data, one `SelectMode` for any mix of data, and `id=` takes data IDs. Step 6 became `design/multiselection.md`.

- **Upload path and conflicts** (Oct 27 2026, `design/uploader-system.md`) — the conflict path had been
  broken for years, several bugs deep (iD#7199, Rapid#1361/#1366/#1480): checks use versioned
  multi-fetch, merges reach the upload, 409 retries are limited, local deletions merge, the conflict
  screen opens. Every upload failure ends the save; an upload with no answer checks the changeset;
  the session is kept until the upload succeeds and the next tab settles interrupted uploads.

- **What an edit records, steps 2–5** (Oct 26–27 2026, `design/edit-system.md`) — undone edits aren't
  backed up; `Edit<P>` carries typed props with a `stringID` label; edits record extent and the
  selection before and after, so undo/redo restore both and move the map only when needed; backups are
  v4, saving base versions that restore fetches from the OSM API.

- **Conflation Steps 1–6, first version** (Oct 2026, `design/conflation-system.md`) — coverage boxes,
  `ConflationSystem` line matching with source/target rules, drawing matched/partial lines, accepting a
  run with its joins (trimmed to them), even sampling with smoothed headings, stable feature and piece
  IDs with acted ranges, and the Conflation Settings UI (switches and a rules table). The "near" band
  and "needs review" were dropped after the first demo (Oct 26).

- **Settings v2 Steps 1–2** (Oct 2026, `design/settings-system.md`, `design/rapid-system.md`) — only
  registered settings sync to the OSM account; custom datasets and changes to shipped datasets are
  kept in the `DatabaseSystem` `datasets` store.

- **OSM features lost after a cancelled request** (Oct 2026) — Removed `skipSeen` and the parsers' seen cache (and the `osmService:reset` / `network:reset` listeners that cleared it); `EditSystem.merge` now skips entities already in the base graph instead. A tile request cancelled or timed out after the worker parsed it no longer hides its features until reload. See `decisions/data.md`.

- **Agent tooling for Claude Code + Copilot** (Oct 2026) — Prompts → Agent Skills in `.claude/skills/` (agent-practices PR #1, then `/sync` to AGENTS.md v4). `.github/instructions/` → nested `modules/{ui,pixi}/AGENTS.md`. See `decisions/tooling.md`.

- **File-backed custom Rapid datasets** (Oct 2026, facebook/Rapid#1078) — `UiRapidAddDataset` file picker restored, plus a `priority: 1` `DragAndDropSystem` consumer. Files are stored through `DatabaseSystem` and referenced by `RapidDataset.sourceFileID`, and deleted with their dataset.

- **Default imagery selection** (Oct 2026) — `visibleSources()` tests the viewport center instead of the bbox. `chooseDefaultSource()` skips overlays, `none`, and custom sources without a template.

- **NSI startup off the main startup chain** (Oct 2026) — `NsiService` now starts on its own promise chain, so it no longer blocks Rapid startup.

- **Global-symbol leak in browser bundles** (Oct 2026) — `scripts/build_js.ts` sets `format: 'iife'` on every browser bundle. Bun's default `esm` left our export-less entry points' top-level declarations on `window`, and d3-selection's `dispatchEvent` clobbered the native one. See `lessons/build.md` and `decisions/tooling.md`.

- **`DatabaseSystem` phase 4, storage management** (Oct 2026) — `estimateQuotaAsync` / `canStoreAsync` / `requestPersistentAsync`. Write-time per-store stats counters were tried and reverted (a `JSON.stringify` on the hot path, and drift on overwrites). See `design/database-system.md`.

## September 2026

- **TypeScript conversion of `modules/` complete** — every folder is TS. Only the entry points (`index.js`, `main_dev.js`, `main_prod.js`, `headless.js`) and the 2 quarantined React-demo `ui/sections/*.jsx` remain JS.
- **`DatabaseSystem` + `DragAndDropSystem`** (facebook/Rapid#1078, `design/database-system.md`, `design/draganddrop-system.md`) — an IndexedDB store (`idb`) with a manifest-driven schema; edit backups go to IndexedDB, `UiRestore` lists sessions, and a heartbeat keeps tabs from offering each other's live sessions; files are stored as Blobs; drops go through a claim-based registry.
- **`KeyboardSystem`** (`design/keyboard-system.md`) — `utilKeybinding` became a system with named scopes that can be turned on and off; one callback per key event across all scopes, matching on `event.key` only. Remapping phases 2–3 are in `backlog/editing.md`.
- **Operations are `ThingOperation` classes** — 17 factories became `AbstractOperation` subclasses with `run()` and an `operations.available` registry. See `decisions/architecture.md`.
- **UI rerender guards** — listeners call zero-arg wrappers, so an event's arguments can't be taken for a parent selection.

## August 2026

- **UI primitives became classes** — `UiModal` / `UiConfirm` with the modal stack owned by `UiSystem` (Esc and Backspace go to the top modal; the nested-modal hacks are gone), `UiTooltip` (about 28 `any`s removed), `UiCombobox`, `UiDisclosure`, `UiLoading`. `d3_dispatch` and `utilRebind` were replaced by `EventEmitter` (tseep) everywhere. See `decisions/architecture.md`.
- **UI fields: inheritance over composition** — the 14 `UiFieldX` classes extend `UiField`, built by `createUiField()`; this broke an import cycle. `UiFieldRestrictions` is a stub until the turn-restriction editor is redone in Pixi.
- **UI modernization Phases 6, 7 and 9** — `modules/ui/` is all TypeScript. Fixed the `UiCurtain` `botom` typo (the bottom-toolbar trim never applied).

## July 2026

- **UI modernization Phases 1–5 and 8** — primitives, fields, the sidebar and inspector, the QA editors, panes, and the walkthrough became TS classes (chapters on `AbstractIntroChapter`, their step chains as async/await).
- **HTML injection hardening** — upstream XSS fixes, an allowlist sanitizer, safe URL handling, and a hash-based CSP checked in CI.
- **`TreeStore`** (`modules/lib/TreeStore.ts`) — the nested store behind `SettingsSystem` and `LocalizationSystem`; `<TX_DOT>` retired (dots are percent-encoded).
- **`design/settings-system.md`** proposed typed, versioned settings with adapters for local and OSM-synced storage.

## June 2026

- **All spatial indexes in `SpatialSystem`** — no standalone RBush left (labels, Nominatim, validation, vector tiles); one RBush per spatial ID.
- **Rope labels use `geomLineSegments`** — `geomCoverageBoxes` isn't evenly spaced, which squished text on roads of many short segments. Coverage boxes are for conflation.
- **`NetworkSystem` records outcomes** — `_completed` maps request IDs to an HTTP status or a sentinel; `FetchEnvelope<T>` from every worker listener; services that retry call `network.forget(id)`.

## May 2026

- **Rendering in world coordinates** (branch `render_worldcoord`) — native z16 world coordinates end to end; `PixiGeometryPart` and the screen-coordinate paths deleted (about 1,000 lines); labels, line markers and pattern textures ported.
- **`actionMove` in world space** — fixed spurious vertices when moving a U-shaped way joined to a road at both ends.
- **Pixi fixes** — label textures made outside `render()` through `SchedulerSystem`; atlas uploads straight from their sources (#1650); DashLine halos use `textureSpace: 'global'` with the pow2-padded texture scaled to match.

## April 2026

- **Every fetch goes through `NetworkSystem`**, on workers by default: OSM fetch and parse on a worker, MVT parsing on a worker, results resolved through `SchedulerSystem` (`resultPriority`), and request interceptors for OSM auth (osm-auth 3.2).
- **Pixi canvas renderer** (`renderer=canvas`, experimental), with canvas-backed atlas textures.
- xmldom 0.9, NSI v7 types in `NsiService`, and tooling that fails loudly (`validate_json.ts`, `build_data.ts`).

## March 2026

- **`SchedulerSystem` phases 1–5** — owns the frame loop, priority queues within a frame budget, keyed timers (replacing lodash debounce/throttle), and backpressure.
- **`WorkerSystem`** split out of the scheduler and network systems; `*.worker.ts` companion files.
- **`NetworkSystem`** centralizes fetches (inflight, dedup, timeouts, workers, concurrency); every service migrated.
- Validators in TypeScript (`modules/validations/` → `modules/validators/`), data class renames (`OsmTags`, `GeoJSONData`, `MarkerData`), the context lifecycle (`prepareAsync` → `initAsync` → `startAsync` → `run`), JSON Schemas for `data/`, tag rulesets owned by scopes, and `var()` variables.

## February 2026

- Scoped customization in `StyleSystem` and `SchemaSystem`, dynamic styling fixes, and services in TypeScript (generic `MarkerData<P>` / `GeoJSONData<P>`).
