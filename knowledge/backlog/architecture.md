# Backlog: Systems and validators

Systems, startup, workers, the upload flow, and what a validator is. Items planned but not yet started.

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

## The math and utils from `@rapid-sdk`: what's left
Moved into `modules/geo` and `modules/util` in Dec 2026, and the old repo is retired. Cleanups left:
- **Nothing in Rapid uses these**: `utilAesEncrypt`, `utilArrayFlatten`, `utilEntityAndDeepMemberIDs`,
  `utilSessionMutex`, `geomEdgeEqual`, `geomToLocal`, `vecRound`, `vecTrunc`. Remove them, or keep for
  embedding apps.
- `geomPointInPolygonTester` and `geomPointInPolygon` are both in `geom.ts` now, and make the same test
  of each edge: share it.
- `Tiler`'s `tileSize`, `zoomRange`, `margin` and `skipNullIsland` are d3-style getter/setter methods.
  Options in the constructor and native accessors, as `Transform` and `Viewport` have, would be simpler.
- **Benchmarks** for the hot functions (`vecDot`, `vecProject`, `geoSphericalClosestPoint`): the forms
  that take numbers instead of vectors were added to save allocations, and the gain was never measured.

## Startup: what's still slow (Dec 4 2026)
**On the Surface Pro 4**, at Albany with no Rapid datasets: the build from before the day's startup
work (`f3c0a194`) against `99df5221`, served side by side, alternated, four reloads each (the first two
were disturbed: one froze for 24 s, one started at 18 s). In the clean ones:
- The UI starts at about 5 s in both, and the map has drawn OSM at 7.3 to 7.6 s.
- Before, NSI's setup was one task of 6.4 to 7.2 s right then, and in one reload it held the first
  view back to 14.2 s. Now it runs as idle tasks after the map is drawn: the longest 2.0 s
  (`buildMatchIndex`), and NSI is ready at 19 s instead of 14 s. Long frames add up to about 15 s in
  both: the work moved, it didn't shrink.
- Still a 1.4 to 1.5 s task at about 2.4 s, before the UI starts, in both: the core schema merge.
- November's numbers (UI 10.6 s, first view 18.2 s, at Seattle, measured differently) can't be
  compared directly.

**Measured again Dec 29** (the Surface, a reload until everything is quiet, production build): 8.5 s of script before the day's changes and 7.25 s after, the UI
at 5.7 s and 4.3 s, quiet at 15.5 s and 12.3 s. On the M4: 1.6 s of script and 1.4 s. What's left, from a CPU profile on the Surface (11 s busy with the profiler on):
the name suggestions' own setup 2.1 s, location sets resolved with polygon unions 1.8 s (`polyclip`, `BigNumber`), the search index 1.3 s (`minisearch`, in slices),
garbage collection 1.0 s, the NSI files arriving from the worker 0.5 s, making the WebGL context twice 0.45 s (Pixi tries one to see whether WebGL works), and parsing the icon sheets 0.4 s.

**The long tasks left** (reloads of the dev build on the M4):
- `Matcher.buildMatchIndex` (name-suggestion-index) is one pass over all 50,394 items, 0.3 to 0.7 s.
  It can't be split from outside (it returns early once built); NSI's `Matcher` would need a way to
  add categories to the index a batch at a time. osmlab/name-suggestion-index#13266.
- Location sets: every locationSet is resolved as it's registered, with polygon unions (polyclip,
  BigNumber): 0.13 s for the core presets, about 0.3 s in `buildLocationIndex` and more in NSI's
  `schema.merge`. Resolving them only to get their areas is the cost: rapideditor/location-conflation#89.
- NSI's `schema.merge` is still 0.43 s (constructing 41,333 presets, `_schemaChanged`).
- The core schema merge, 0.2 to 0.3 s, and the NSI files arriving from the worker (structured clone
  of about 22 MB of JSON), 0.3 to 0.55 s.
- A big dataset's garbage collector pauses (0.2 to 0.9 s while 440k buildings loaded at 1.13 GB)
  should be smaller now that they take 525 MB, and a dataset loads only where the map shows it.
  Not measured again.

**A lost request:** on Nov 27 one timed-out request on the Surface's Wi-Fi left the page blank for
good. Since Dec 4, assets are tried again and a failed startup says so (`completed.md`). Still
possible: a request that hangs takes 30 s before its first retry, and only assets retry.

## A place's load: what's still slow (Dec 29 2026)
From CPU and allocation profiles of loading Seattle and Staten Island from a tape, after startup is quiet (M4: 0.75 s and 1.6 s of script; Surface: 4.8 s and 8.3 s),
once the day's changes were in (`completed.md`). Biggest first.
- **Garbage collection: 14% of the script time on the M4, 24% on the Surface.** Halving what a load allocates (3.4 GB to 1.8 GB at Staten Island) didn't
  shorten it: the time goes with what stays, not with what's thrown away. What stays is the data itself: entities, their geometry, and an item in the
  spatial index for every segment of every way.
- **The index of way segments** (`editor_base-segments`): building it is 90 ms of 1.9 s at Staten Island and searching it 60 ms (`segmentsInBox`, for `crossing_ways`
  and `almost_junction`); `rbush` is 5% of the load on the Surface. Its items are much of what the collector keeps copying. An index of ways, with a way's
  segments tested when it's found, would be far smaller.
- **Looking up location sets, in the libraries.** `name-suggestion-index`'s `Matcher.match()` asks for every location set at the feature's place for
  each name it tries, before it knows whether it has a hit: 160 ms of 8 s at Seattle on the Surface. It could ask when a hit has a location set, as `matchTags` does now.
  And `location-conflation`'s `locationSetsAt()` builds a Map of thousands of sets each time: the answer is the same for every place inside the same regions,
  so it could keep one for each set of regions.
- **Where the rest goes** (Staten Island, M4, of 1.9 s): validating 0.5 s (`crossing_ways` 0.2 s, `close_nodes` 0.08 s), drawing 0.45 s (polygons 0.23 s), merging 0.28 s.
- **Formulas, 90 ms of 1.9 s.** Mostly reading the tags. A validator that asked for its formulas once for a run, not once for each entity, would save about 30 ms.
- **Each validator's inner functions are made on every call** (see "What keeps the pass over a tile's data short" in `design/validation-system.md`).
- **`polylabel`, 35 ms of 1.9 s**: the widest circle in a polygon over 69 pixels, to tell whether a partial fill leaves its middle empty, and where an area's pin goes.
  `hasMiddle()` answers the first without it when the center of the polygon's box is inside it and far from an edge, but at Staten Island's zoom few polygons are that wide.
- **`almost_junction` names either of two ways that are equally near**, by the order the data arrived, and a `disconnected_way` issue lists an island's ways in the
  order they were found: two loads of one build differ in an issue or two of 4,928 at Užice.
- On the Surface, linking shaders (`getProgramParameter`) blocks for 0.15 to 0.6 s during the first load.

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

## DatabaseSystem: schema upgrades with other tabs open
- `openDB` is called without `blocked` / `blocking` handlers. A schema bump (v2 → v3 added
  `datasets`) can't run while another tab still holds the older version open: the open waits, or
  fails over to the in-memory mock, and the session's data isn't durable.
- Add a `blocking` handler that closes our connection (and tells the user to reload) when a newer
  version wants to upgrade, and a `blocked` handler that tells the user to close their other Rapid tabs.
- Lesson from the dropped `rapid.custom.*` migration: never delete the source data unless the
  destination is durable (`database.isAvailable`).

## The upload flow as promises
- The upload is callback code across `OsmService.sendChangeset`, `UploaderSystem._uploadCallback` and
  `SaveMode`, with two 2.5 s waits for postgres replication (iD#1646 iD#2678): the service waits before
  calling back, and the success screen waits before the reset. Hard to follow.
- Bryan's idea (Nov 10 2026): a promise chain the uploader owns, e.g. `osm.sendChangeset(...)` → clear
  the backup right away → wait → what `_uploadCallback` does now. Services shouldn't know about
  `EditSystem`, so the clearing belongs in the uploader, not the service.
- Bug-hunt item 35 closed the gap for now: Rapid stays in save mode until the reset, and
  `clearBackup` stops backups until then.

## Formulas: later ideas
The reasoning is in "Later" in `design/formula-system.md`.
- **Scopes.** Decide how variables and formulas of another scope would work, such as OpenHistoricalMap's: a formula would have to know its scope.
- **Lookup tables as variables.** `vars.road_types` works already. `tables` could go once users can make variables of their own.
- **One file for everything a user sets up** (variables, formulas, styles, datasets and lookup tables), and a way for a user to add one.
- Elsewhere: refreshing validators on `schemachange` (next section), and a "show only this" action for filters (`editing.md`).

## Validator class lifecycle
- Convert validators from factory functions to proper classes
- Subscribe to `schemachange` events, refresh cached prerequisites on change
- Current state: time-of-use lookups for formulas/variables (done); full class lifecycle (future)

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
- Esri, MapWithAI, KartaView, Streetside — remaining services with complex post-processing or graph integration
- Use `resultPriority: 'normal'` on any fetch that triggers `editor.merge()`

## d3-transition / d3-timer migration
- 49 `.transition()` call sites in UI code spin up a competing rAF loop via d3-timer
- Goal: replace with `scheduler.tween(workID, fn, { duration, easing })` or CSS transitions
- `d3-transition`: large surface area, best done alongside the UI TypeScript conversion
