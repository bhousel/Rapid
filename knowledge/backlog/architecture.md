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

## Move `@rapid-sdk` back into this repo
Decided Dec 8 2026: after pre.5 and after the Fotoshi PR (#16) merges, so it doesn't conflict with
it. `math` goes into `modules/geo`, `util` into `modules/util`. `@rapid-sdk/math` and `@rapid-sdk/util` were split out of iD
years ago to rewrite them in TypeScript as modular code. Rapid is now modular TypeScript, and the
packages have no known downstream users, so keeping them in another repo only costs a release step
for each change. Rapid can publish a bundle that other projects could pick parts from.
Notes for when it happens:
- Bring the history along with `git filter-repo` (`brew install git-filter-repo`; Apple's git has no
  `git subtree`): rewrite a clone so the files always lived at their new paths, then
  `git merge --allow-unrelated-histories`. Land it as a merge commit: a squash or rebase drops the
  history. Bring the tests too.
- Names collide: the SDK's `geom.ts`, `iterable.ts` and `string.ts` meet Rapid's files of the same
  names. Rename them during the rewrite, then merge their contents in a later commit.
- SDK `main` is 8 commits past `v1.0.0-pre.5`, which Rapid uses. They're mostly types, but `5934b8a`
  changes `geomLineIntersection` (null when segments share a start point), which `crossing_ways`
  and conflation use: run `accept-chain` before and after.
- Keep the folder free of imports from the rest of Rapid, so workers can import it cheaply and it
  stays easy to split out again.
- About 200 files import `@rapid-sdk/*`; tests reach it as `Rapid.sdk`. A path alias would avoid
  touching them all at once.
- Some code here already overlaps it (`modules/geo/geom.ts` has `geomPointInPolygonTester` next to
  the SDK's `geomPointInPolygon`): merge those once both live here.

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
