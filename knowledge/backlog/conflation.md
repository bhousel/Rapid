# Backlog: Third-party data and conflation

Rapid datasets, the Dataset Settings screen, matching against OSM, and joining what's accepted. Design: `design/conflation-system.md`, `design/dataset-flow.md`, `design/rapid-system.md`. Items planned but not yet started.

## Rapid dataset UI: live tuning instead of nested modals
- `UiRapidDatasetToggle` → `UiRapidDatasetSettings` (→ colorpicker, etc.) is a stack of modals, a holdover from
  earlier designs. The modals cover the map, so a user can't tweak conflation parameters and watch the result
  on the map at the same time.
- Explore: a separate, non-modal panel for conflation tuning (sidebar or docked pane, live counts of
  "Already mapped" / "New" in view), or rethink the modals-on-modals design overall.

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
