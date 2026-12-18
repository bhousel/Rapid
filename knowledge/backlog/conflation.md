# Backlog: Third-party data and conflation

Rapid datasets, the Dataset Settings screen, matching against OSM, and joining what's accepted. Design: `design/conflation-system.md`, `design/dataset-flow.md`, `design/rapid-system.md`. Items planned but not yet started.

## Rapid dataset UI: live tuning instead of nested modals
- `UiRapidDatasetToggle` → `UiRapidDatasetSettings` (→ colorpicker, etc.) is a stack of modals, a holdover from
  earlier designs. The modals cover the map, so a user can't tweak conflation parameters and watch the result
  on the map at the same time.
- Explore: a separate, non-modal panel for conflation tuning (sidebar or docked pane, live counts of
  "Already mapped" / "New" in view), or rethink the modals-on-modals design overall.
- Counts for the whole dataset were turned down for the settings screen (Bryan, Dec 3): they change
  with what OSM data is loaded. Counts in view, in a panel beside the map, don't have that problem
  as much, but check with Bryan before adding them.

## Stable IDs for external data: follow-ups
Done (Oct 22): `${datasetID}:${isID value ?? content hash}:${partIndex}` for features, `${dataID}@${start}-${end}`
for pieces of lines, and acted ranges. See "Feature IDs" in `design/rapid-system.md`. Still to do:
- ✅ **The ID field doesn't change** (Dec 4): it's the dataset's own `idField`, picked when it's added
  (a field whose values are all there and unique in the first 1,000 features), then read-only, so
  earlier accepts can't be orphaned under new IDs. "Decided: the ID field doesn't change" in
  `design/rapid-system.md`.
- **Restore the selection after a restart**, now that the IDs are stable.
- The `isID` row (now the `idField`'s row, ticked for it) should normally use `ignore`, not `copy`, so the source ID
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

## Conflation: simpler (the rest of the Dec 5 sharpen pass)
Picked and done on Dec 5: see `completed.md`. Left, in the order suggested:
- **Words, not now** (Bryan, Dec 5: agrees, but no churn for now): `matched` / `unmatched` →
  `mapped` / `new` (29 references in modules, 180 in tests), and the path/road sense of "kind" →
  "class" (`sameKind`, `endJoinKind`, `EndJoinKind`).
- **The join logic that's still in `ConflationSystem`** (Dec 5, Bryan thinking it over). The validators
  own joining on accept (the Accept step's `joinEnds` and `joinCrossings`), but two pieces are left,
  both reading the rules in `lib/end_join.ts` since Dec 5:
  - *Joins at a cut* (`cutJoinAt`, the trims, "two joins can't use up the run"). Only the matcher
    knows which way matched next to a cut: the run's end there is beside that way and parallel to
    it, which is what `waysAlongEnd` makes the validator skip (the shared-path case). But it also
    picks a junction on that way within 3 m over a new node, a small copy of `findEndJoin`'s choice.
    Accept applies cut joins whatever `joinEnds` says. Open: should they follow `joinEnds`? Should
    the junction preference move to the accept action (the conflation reporting only the way and
    the point straight across), and what does that do to the trims, which are drawn?
  - *The short-line check* (`endJoinAt`, `segmentBetween`). A short line that matched nothing is
    already mapped if both its ends would join one node (a hub of connectors where OSM has one
    junction, or a segment of a few centimeters) or the two nodes of one segment. It predicts joins
    with `findEndJoin` to decide a status, and only when `joinEnds` is on, so Match depends on an
    Accept setting. Options: a matching rule instead (both ends within `sameDist` of one node or one
    segment of a target that a rule allows; measure with the replay), or ask the accept itself on a
    scratch graph (the accept preview, below).
- **With the accept preview:** the change grid as `lib/ChangeGrid.ts`, and `_conflateLine` split into
  its phases (sample and triage, cuts and ranges, runs with their joins and trims).

## Conflation: matching between frames, what's left (Dec 18)

`resultSoon()` keeps matching out of the frames ("A frame doesn't wait for matching" in
`design/conflation-system.md`). Not done, none of it measured:
- **What's in view first.** Results are computed in the order a pass asks: dataset by dataset,
  points and areas before lines, the padding around the view along with the view.
- **Every tile of OSM data that's merged asks the Rapid layer for a pass** (`_merged` emits
  `conflationchange`), with matching on or not. With no result cached and none waiting, nothing
  could have changed, and the emit could be left out.
- **Hide a feature until its first result,** in place of drawing it. It would show less that goes
  away again, and make fewer Pixi features where most of a dataset is mapped (Overture's roads:
  99% in Seattle). Against it: slow matching then looks like nothing to add.
- **A share of the tick that grows on a slow machine.** A slice gets 4 ms when the tick is used up,
  which is most ticks at a quarter of the M4's speed. It didn't matter in Seattle (the OSM data
  along the roads arrives last), and may where the data is already loaded.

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
- **The code is the small part.** `ConflationSystem` reads a source's geometry and tags in three
  places (`_compute`, `_cellsOf`, `_makePieces`), and for an `OsmWay` they'd come from the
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
- **`msBuildings` are areas**: areas are matched since Dec 3, but only from GeoJSON-backed datasets,
  so `msBuildings` waits for the rest of this.

## Conflation / buffers follow-ups (beyond Step 3)
- **`lineToPoly` is gone** (Nov 22): `geomStrokeOutline()` in `modules/geo/stroke.ts` gives the rings at a distance from a line, for halos and labels. It doesn't clean up where an outline crosses itself, so it isn't a buffer polygon yet; that was step 5 of `design/graphics-system-log.md` section 15 (try Clipper2 first), and conflation's buffers want the same answer.
- **Precise buffer polygons** — only if a consumer needs the actual buffer polygon rather than samples along a line + a distance/overlap predicate. Likely unnecessary given the two-phase query.
