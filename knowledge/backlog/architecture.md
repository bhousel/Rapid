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

The name suggestions' setup and the location sets are much quicker since Jan 1 2027 (`completed.md`).

**Measured again Jan 1 2027** (the Surface, production build, no profiler, the builds before and after that day's library updates in turns, four starts each, medians):
7.1 s of script before and 5.65 s after, the UI at 4.3 s and 3.9 s, NSI ready at 10.1 s and 8.5 s, and long tasks of 8.3 s and 5.4 s in all. What's left, in the dev build:
- The longest task is the same in both, 1.35 s (1.4 to 1.6 s in the dev build). It starts 1.1 s into the load, before the UI: running the script, making the systems, and starting
  Pixi, one after another. From light CPU profiles of five starts (a trace slows the GPU process, and makes its waits look several times longer):
  - *Waiting for the GPU process*, 0.25 to 0.45 s, in about a third of the starts. It lands on whichever WebGL call waits for an answer first: making one of the three contexts
    (Pixi makes two to test with), or asking whether a program linked, so a profile blames the shaders. **They aren't the cause:** linking Pixi's first program takes 3 ms from
    Chrome's shader cache, and 35 ms without it, so linking sooner has nothing to gain. Tried on the Surface, no help: making a context when the page starts to load, and
    sharing Pixi's test context and not losing it. What the GPU process is busy with isn't known.
  - *Installing the labels' bitmap font*, 0.06 s since Jan 1 (`label-normal`). It was 0.13 to 0.16 s, half of it kerning: Pixi measures every pair of 95 characters, twice. Now
    `LabelFont.prepare()` measures a pair when a label first has it (4,864 names from four places use 1,629 pairs, 12 ms in all). In starts without the wait above, the longest
    task went from 1.10 s to 1.03. The debug font took as long as this one, and is made when it's needed since Jan 1.
  - *Running the script itself*, 0.23 s. *Reading back the 29 symbols* from the GPU, 0.08 s. *Joining the two shapes of the blocked region* (`LocationSystem._resolveBlock`), 0.07 s.
- 4 of 32 starts weren't quiet until 20 to 68 s, in old and new builds. In the one that was looked at, one task waited in the scheduler for 9 s, with no pressure and nothing
  else going on. Maybe Chrome stopped asking for frames. Not looked into.
- NSI's own steps: `buildLocationIndex` 0.33 s, and the last task of `schema.mergeAsync` 0.15 s. The rest are slices, the longest about 50 ms.
  - *`buildIDPresets` itself* could be about 40% quicker with no change to its API (in name-suggestion-index, tried on copies, with the same presets made). Listing the source
    presets once, not once for each category, is one line, and about 25% quicker by itself. The rest: group them by key, and remember each set of tag keys' sorted order, which keys hold names,
    and each preset's `moreFields`.
- **The other systems' merges, and rebuilding once for a load** (the Surface, dev build): `imagery.merge` 77 ms for the editor-layer-index and 39 for Rapid's own, the core
  `schema.merge` 84, 13 and 9, `style.merge` 6, and `RapidSystem` 8. Slicing these would gain little, and the UI waits for them, so idle slices could make it start later.
  But imagery, schema and style rebuild their indexes after each file (imagery's spatial index took 87 ms in all). `RapidSystem` has the better shape: `_mergeInput()` for each
  file, then one rebuild. If the others' loads did the same, they'd save about 50 ms (imagery), 15 (schema) and 2 (style), and all four would work alike. The schema's
  `_mergeInput()` is ready for it. Check what listens to the change event of each file.

**The long tasks left** (reloads of the dev build on the M4):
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
