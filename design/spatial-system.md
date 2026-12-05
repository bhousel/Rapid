# Spatial System Design

This document describes the design for consolidating all of Rapid's spatial indexing under `SpatialSystem`, removing the legacy `Tree` class, and generalizing the spatial cache so it can store and answer questions about arbitrary kinds of pre-computed geographic data.

## Problem

Rapid has grown a lot over the years. `Tree` was originally the spatial index **only for OSM data**. As Rapid added many other non-OSM sources of map data (Rapid/MapWithAI features, Microsoft buildings, Mapillary and other photo services, custom data layers, etc.), each of those services grew its own ad-hoc spatial index, usually a bare `RBush` scattered around the service code.

We consolidated those under `SpatialSystem` (`modules/core/SpatialSystem.ts`), which now owns the task of maintaining spatial caches for the rest of the codebase. Today `Tree` (`modules/lib/Tree.ts`) is only used for OSM data, the single remaining instance is owned by `EditSystem`, and internally it already defers to `SpatialSystem` for most of what it does. The OSM-aware bookkeeping that still lives in `Tree` is the last thing standing between us and deleting it.

Current pain points:
- **`Tree` still owns OSM-specific sync logic** — it tracks "which graph is current" and diffs the current graph against the previously-indexed graph to figure out what to add/update/remove. This duplicates the `Difference` that `EditSystem` already computes in `_emitChanges()`, so we diff the same edits twice.
- **Lazy sync against arbitrary graphs is expensive and subtly wrong** — `Tree.intersects()` / `waySegments()` call `_setCurrentGraph(graph)` with whatever graph the caller passes. The validators pass the graph they happen to be validating, which means a single validation pass can thrash the index back and forth between graphs. The current validator code even carries comments worrying that it may be indexing against the wrong graph.
- **`waySegments` is gone** — `Tree` used to index individual way segments (for fast "where do these lines cross" tests in the `crossing_ways` and `almost_junction` validators). That code is currently commented out and returns `[]`, so those validators are degraded.
- **`SpatialCache` is too rigid** — it hardcodes exactly two indexes (`tiles` + `tileRBush`, `data` + `dataRBush`) and a parallel set of duplicated methods for each (`addData`/`addTiles`, `getData`/`getTile`, `hasDataAtBox`/`hasTileAtBox`, …). Every new kind of indexed thing (segments, buffers, …) would mean another hardcoded index and another copy of the whole method family.
- **`SpatialCache.graph` is stored but unused** — a leftover that hints at OSM-specific state leaking into the generic cache.

## Goals

1. **`SpatialSystem` is the single source of truth for all loaded and cached geo data**, to the extent possible. It knows where data has been fetched, what overlaps what, and spatially indexes whatever we need to answer those questions efficiently.
2. **Delete `Tree`.** Move the OSM-specific "current graph" sync into `EditSystem`, driven off the `Difference` it already computes.
3. **Generalize the spatial cache** so a cache can hold an open-ended set of named indexes (data, tiles, segments, buffers, …) without duplicating the method surface for each.
4. **Keep `SpatialSystem` domain-agnostic.** It is a spatial-index-and-query engine. It must not learn what a "segment" or "buffer" or "OSM entity" *means* — that knowledge stays with the calling code (`EditSystem`, `GeometryPart`, the data classes).
5. **Support richer, pre-computed geometry.** `GeometryPart` should compute derived geometry (e.g. buffers around shapes) at `setData` time so the data is ready to index the moment `spatial.replaceData`/`replaceData` is called.
6. **Enable cross-layer conflation and open-ended spatial queries** — the kinds of questions the validators ask, plus the proof-of-concept in `PixiLayerDebug` (does this Microsoft building overlap an existing OSM building?).

## Non-Goals (for now)

- A general-purpose geo-database query language. We are generalizing *storage and indexing*, not building an arbitrary query engine.
- Precise-geometry indexing beyond bounding boxes. `RBush` indexes bboxes; precise containment/overlap remains a two-phase concern (see "Buffers and precise queries").
- Removing the `osm` cache's relationship to OSM topology. Topology stays in `EditSystem`/`Graph`; `SpatialSystem` only indexes positions.

## Key Decisions

### 1. OSM sync moves into `EditSystem` (point 1 & 4)

The "which graph is current / diff-and-sync" logic in `Tree` is genuinely OSM-specific and should **not** migrate into `SpatialSystem` — that would couple the generic spatial engine to OSM topology.

`EditSystem` is the right home:
- It already owns the only `Tree`, the graph chain, and the history.
- It **already computes the `Difference`** in `_emitChanges()`. Driving spatial updates off that same Difference removes the double-diff that `Tree._setCurrentGraph()` performs today.
- The OSM-specific helpers `Tree` needs (`_includeParents` walking `parentWays`/`parentRels`, segment generation, the rebase/visible/deleted bookkeeping) all naturally belong next to the graph.

The unused `SpatialCache.graph` field is **removed**. `EditSystem` is the source of truth for OSM topology; duplicating ownership invites drift. The only reason `Tree.intersects` does `graph.entity(hit.boxID)` instead of returning `hit.contents` is to fetch the current-version entity rather than a possibly-stale cached one — if sync keeps `contents` fresh (replacing the cached entity object whenever its geometry changes, which it must do anyway), callers can just use `contents`.

### 2. Multiple named OSM caches instead of one mutable "current graph" (point 1, refined)

> **Superseded in November 2026** by step 9 of [`graph-geometry.md`](./graph-geometry.md) ("Spatial
> indexes for any graph"): `editor_base` is the one full index, and `editor_stable` / `editor_staging`
> are small local indexes of what those graphs changed. `EditSystem.entitiesInBox(box, graph)` and
> `segmentsInBox(box, graph)` answer for any graph of the lineage, and `spatialIDForGraph` is gone.
> The rest of this section is kept as the record of the earlier design. Its update-timing invariant
> still holds: each index is updated before the event for its graph fires.

Rather than a single OSM index that lazily re-syncs to whatever graph a caller passes, `EditSystem` maintains **separate, explicitly-named caches** in `SpatialSystem`:

- `editor_base` — the unedited downloaded data (the base graph).
- `editor_staging` — the work-in-progress edit. Useful for live feedback while the user is drawing.
- `editor_stable` — the latest committed edit. The data validators should base their findings on.

Because `SpatialSystem` is decoupled from everything else, there is no reason we can't have it both ways. Each cache reflects exactly one graph and is kept in sync by `EditSystem` as that graph changes — no per-query graph thrashing.

**Convention:** unless a caller has a specific reason otherwise, the OSM spatial cache reflects **staging**. Validators should explicitly target **stable**.

This dissolves a class of subtle bugs in the old validator code, where correctness depended either on luck (the caller happening to pass the right graph) or on `Tree._setCurrentGraph` doing a *ton* of work to shuffle the index around as `intersects()` was called with many different graphs in a single pass.

**Update timing — the critical invariant:** It is `EditSystem`'s job to rematerialize/update the relevant cache **immediately before** it emits the corresponding event, so that any listener can rely on the associated spatial cache being current when it handles the event:
- before `merge` → update `editor_base` (new downloaded data streams in)
- before `stablechange` → update `editor_stable` (only changes when the user commits an edit)
- before `stagingchange` → update `editor_staging` (only changes as the user performs work-in-progress edits)

All three caches are maintained. Note the differing update cadences: `editor_base` updates continuously as data streams in, while `editor_stable` and `editor_staging` only update when the user actually edits.

### 3. Generalize `SpatialCache` to named indexes (point 2 & 3)

Loosen the rigid cache so it holds an open-ended map of named indexes, each pairing a box map with an `RBush`. This also resolves the tension where we've duplicated the entire method family for `data` vs `tiles` and don't want to duplicate it again for every new attachment.

Sketch (final names/shape TBD in implementation):

```ts
interface SpatialCache {
  id: string;                          // 'data', 'tiles', 'segments', 'buffers'
  boxes: Map<BoxID, SpatialItem>;
  rbush: RBush<SpatialItem>;
}
```

`SpatialItem.contents` becomes generic (`unknown` / a type param) plus a `kind` discriminator so callers can tell what they got back. The existing `addData`/`addTiles`/`getVisibleItems`/etc. become thin wrappers over a generic index API (`index('data')`, `index('tiles')`), so this is a **non-breaking refactor first** — public behavior is unchanged, the internals just stop being hardcoded.

**Hard rule:** `SpatialSystem` / `SpatialCache` must not have specialized knowledge of the things they store. A segment, a buffer, an OSM entity, a photo — all are just "something with a bbox and some `contents`" to the index. The meaning lives in the calling code.

### 4. Way segments (point 2)

`waySegments` returns segment boxes, and a segment is not an `AbstractData`. With named indexes this becomes a **`segments` index inside the OSM cache** (not a separate `spatialID`), because segments share the OSM data's lifecycle — when a way's geometry changes, its segments must be regenerated in the same sync pass that updates the way.

Segment generation (way → `[{ wayID, nodes: [a, b], extent }, …]`) is OSM domain logic and belongs in the OSM sync code / `OsmWay`, not in `SpatialSystem`. `SpatialSystem` just indexes the resulting boxes and answers `getDataAtBox`-style queries against the `segments` index.

Consumers to update: `crossing_ways.ts` and `almost_junction.ts` (currently call `tree.waySegments(...)`), and `close_nodes.ts` / `ValidationSystem.ts` (currently call `editor.tree.intersects(...)`).

### 5. Buffers, coverage, and precise queries (point 2 & 3)

The driving use case is **conflation**: take arbitrary data from an external source (POIs as points, sidewalks as lines, buildings as polygons) and determine the extent to which it already exists in the OSM basemap. Examples:
- **Points (Overture Places):** buffer each point by a user-configurable radius, filter out the ones that already exist in OSM.
- **Lines (sidewalks):** a sidewalk may *partially* exist in OSM — show the existing part and suggest extending it from the third-party data.
- **Polygons (buildings):** filter out buildings already mapped in OSM.

(There is hacky proof-of-concept code in `PixiLayerDebug` already doing the building case; Step 3 makes it real.)

**Minkowski sum vs. offset curves vs. coverage boxes.** A mathematically exact buffer is the Minkowski sum of the geometry with a disk. We don't need exactness — we need *speed*. Neither Turf nor JTS actually compute a Minkowski convolution: `@turf/buffer` wraps `jsts`, and JTS `BufferOp` is an offset-curve + noding + polygonization pipeline (the same family as `PIXI.buildLine`, which Rapid once repurposed in `lineToPoly` for halos; `geomStrokeOutline` does that now). For conflation we go simpler still: **cover the geometry in boxes** (a quantization), the same trick the rope-label placement uses (`geomLineSegments`).

**Buffer representation is per geometry type** — don't force everything into box-fills:

| Type | Buffer representation | Phase-2 predicate |
|------|----------------------|-------------------|
| **Point** | one box, half-size `r` | `vecLength` ≤ `r` |
| **LineString** | string of boxes sampled every ~`r` along the line | point/segment distance |
| **Polygon** | the grown extent box (not a box-fill) | `geomPolygonIntersectsPolygon` / `geomPolygonContainsPolygon` |

For lines this gives **partial matching for free** — each box is a spatial unit, so "which parts already exist in OSM" is a per-box answer (the "extend it here" suggestion). For polygons, quantizing a 2D region into boxes is wasteful; a single grown extent box for phase 1 + a real polygon-overlap test in phase 2 is cheaper and more accurate.

**The buffer doubles as the query.** Because the OSM basemap is already indexed, the primary loop is "iterate third-party features, query OSM." The third-party feature's coverage boxes *are* the RBush query boxes — so we must *compute* buffers per third-party feature, but only need to *index* them for the **reverse query** ("which OSM features overlap third-party data," e.g. to style or flag them). We do foresee needing the reverse direction, so a `buffers` index is in scope — but build the compute + forward-query path first.

**Radius is a recompute parameter, not baked into `setData`.** The user sets a conflation radius (e.g. 3 m), tweaks it (2.5 m), and we recompute. So:
- `setData()` computes the radius-independent core projection (cheap).
- A separate `computeCoverage(radius)` produces the coverage boxes / buffer for a given `r`, cached on the part and re-callable when the user adjusts the radius.
- *Since Dec 5 2026 there are no coverage boxes.* Conflation only ever used a line's boxes as positions along it, and made its own query box at each one; areas and points make one query box each. A line is sampled with `geomSamplesAlong` when it's matched, and nothing is cached on the part (see "Stage 1" in [`conflation-system.md`](./conflation-system.md)).

**Two-phase query** (RBush indexes bboxes only):
1. **bbox prefilter** via `RBush` (cheap, what we have today),
2. **precise refine** — test candidates with an exact predicate (distance / polygon overlap).

`SpatialSystem` owns generic phase-1 (`getItemsAtBox`, plus a `getItemsAtBoxes(boxes[])` that dedups hits) and a generic refine that takes a **caller-supplied predicate** — it never learns what "match" means. The match semantics (thresholds, "already mapped" logic, partial-line suggestions) live in a dedicated **Conflation** module, which is where the `PixiLayerDebug` demo graduates to.

**Phase-2 primitives already exist** in `@rapid-sdk/math` (dependency-free): `geomPointInPolygon`, `geomPolygonContainsPolygon`, `geomPolygonIntersectsPolygon`, `geomLineIntersection`, `geomPathIntersections`, plus `vecProject`/`vecLength` for point-to-segment distance. Since we control `rapid-sdk`, any new helper (e.g. `geomSamplesAlong`) can start life in `modules/geo` and migrate into the math library later if it proves generally useful. **We almost certainly never need `jsts`.**

**Memory & laziness.** Rapid's whole purpose is working with huge amounts of map data in the browser, so caching cost matters. Today `GeometryPart.update()` eagerly computes hull/centroid/poi/area/winding/surround **and** the flattened arrays for *every* geometry — even ones never rendered or conflated. Step 3a moves these derived products behind **lazy memoized getters** so they're computed on first access only. This is a behavior-preserving refactor (callers still read `.world.hull`) that directly shrinks the footprint for large datasets, and sets up `coverage` to be just one more lazy product.

## Sequencing

- **Step 0 (this doc):** Capture the decisions and goals. ✅ Done.
- **Step 1:** Generalize `SpatialCache` to named indexes + generic `contents`, with back-compat wrappers. Pure refactor, no behavior change, fully testable. ✅ Done.
- **Step 2:** Delete `Tree`. Move diff/sync into `EditSystem` (driven off the `Difference` it already computes), updating each cache immediately before emitting `merge`/`stablechange`/`stagingchange`. Establish the `editor_base`/`editor_staging`/`editor_stable` caches. Add the `segments` index and repoint the validators (`crossing_ways`, `almost_junction`, `close_nodes`, `ValidationSystem`). Lock in "validators read stable, general code reads staging." ✅ Done.
  - **Follow-up:** The `crossing_ways` / `almost_junction` unit test suites (`test/unit/validators/*.test.js`) are still `describe.todo` and use a `Rapid.Tree`-based mock harness. They need converting to a real `EditSystem` (populate via `editor.merge`, query via `editor.waySegments`) and re-enabling. The spatial mechanism they depend on is covered by new `EditSystem` `waySegments` tests in the meantime.
- **Step 3:** Coverage/buffers + two-phase querying for conflation. Broken into:
  - **3a — Lazy `GeometryPart`:** move derived products (`hull`, `centroid`, `poi`, `area`, `winding`, `surround`, `flat`) behind lazy memoized getters. Memory win, no behavior change, fully testable. Sets up `coverage` as one more lazy product. ✅ Done.
  - **3b — Coverage helper:** a pure `geomCoverageBoxes(coords, r, step)` in `modules/geo` + `GeometryPart.computeCoverage(r)` (radius is a recompute parameter, in meters, converted with `geoMetersToWorld`). Coverage representation is per type (point → one box, line → boxes along the line, polygon → grown extent box). Unit-test coverage for each type. ✅ Done. `computeCoverage` is an explicit method with a cache for the most recent radius, not a lazy getter, because it takes a parameter. *Removed Dec 5 2026* for `geomSamplesAlong`: only the positions along a line were ever used.
  - **3c — Query plumbing:** ✅ Done. `SpatialSystem.getItemsAtBoxes(spatialID, boxes)` (phase-1 prefilter over many boxes, deduped by `boxID`). Phase-2, the precise refine, is a plain filter in the *calling* code using existing `geom*` / `vec*` primitives. (A `refineItems(candidates, predicate)` wrapper existed briefly, and was removed in `38ff948b9` because it added nothing over `Array.filter`.) The `buffers` index is a normal flat spatialID. After implementing 3c we simplified storage further: `SpatialSystem` is now flat (`Map<spatialID, RBush>`), and legacy `(spatialID, indexID)` overloads were removed. Callers use flat IDs like `editor_staging-segments` directly.
  - **3d — Conflation module:** replace the `PixiLayerDebug` hack with a real per-type conflation pass (POI dedup, building filter, partial-sidewalk suggestion). Owns the match semantics. Designed in [`conflation-system.md`](./conflation-system.md) as a `ConflationSystem`.
- **Step 4:** Build richer cross-layer conflation/styling queries on top (incl. reverse "which OSM features overlap third-party data").
- **Finding data by ID** (October 2026, from [`data-ids.md`](./data-ids.md)): ✅ Done.
  - All data lives in a cache. A cache that holds data has the same ID as the start of that data's data IDs (its `spatialID`), so `getData(dataID)` splits `${spatialID}:${localID}` and looks in that cache.
  - Spatial IDs whose data needs another lookup register a resolver with `registerResolver()`: `osm` (bare IDs, the staging graph, registered by `EditSystem`) and each vector tile source (its zoom caches).
  - An item without a valid box (e.g. a relation whose members aren't loaded) is kept in `items` but left out of the RBush, so it can be found by ID and replaces any older version. Before, `replaceData()` skipped it and left the older version, with its old box, in the cache.
- **Spatial indexes for any graph** (November 2026, step 9 of [`graph-geometry.md`](./graph-geometry.md)): ✅ Done.
  - `editor_base` (and `editor_base-segments`) is the only full OSM index. `editor_stable` and `editor_staging` (and their segments) are local indexes: the boxes of what each graph has its own version or shape of ("local" as in `graph.isLocal()`). Each reflects a snapshot of its graph (`new Graph(graph)`, O(1)), and syncs by the structural diff from the last snapshot (`graph.diffShapeIDs`), on every emit and merge.
  - `EditSystem.entitiesInBox(box, graph)` / `segmentsInBox(box, graph)` take the base hits the local index's snapshot doesn't have its own of, plus the local index's hits, corrected by the diff between that snapshot and the graph searched (tested directly). `intersects` and `waySegments` call them; `stableEditsIn(extent)` searches stable's local index alone.
  - `editor_base-tiles` (December 2026) holds the tiles of downloaded OSM data whose entities have all been merged into the base graph: `EditSystem.mergeAsync(entities, tile)` writes a tile when the last slice of it is merged, and `EditSystem.isDataMergedAt(coords)` answers from it. This is the first use of a tiles cache for goal 1 ("it knows where data has been fetched"): a tile's request settles before its data is here (see "A settled request isn't loaded data" in [`network-system.md`](./network-system.md)). Its `datachange` is how `ConflationSystem` hears that a tile is all there.
  - `replaceItems` keeps the last of items with the same id in one call. Before, both were inserted in the RBush, and searches returned the item twice (seen with relations both in a tile and containing what arrived).
- **Saying what changed** (November 2026, for the map's layers): ✅ Done.
  - Every write is noted for its cache: the boxes where items were added or replaced (a box around each write's new items, and one around the items it replaced, where they were), the IDs of items replaced or removed, and whether the cache was cleared. A cache's notes are reported in a `datachange` event (`Map<SpatialID, SpatialChange>`), once the task that wrote them is done (a microtask), so a service that writes a tile item by item makes one report. Past 16 boxes a cache reports one around them all.
  - Every write is noted, whoever reads the cache: a note is a box extended per item and an ID per replacement or removal, next to what indexing the item costs anyway.
  - The map's layers draw from these (`PixiScene` passes each change to the layers that draw from the cache, `AbstractPixiLayer.spatialChanged`), so a service that writes its data here doesn't ask the renderer for a redraw. Before, each service called `gfx.deferredRedraw(layerID)` after a load, which was a pass of that layer, and a service had to know which layer draws its data. See "Asking for a frame" in [`graphics-system.md`](./graphics-system.md).
  - The OSM layer doesn't use them: it hears from `EditSystem` (`merge` says what a tile reshaped, which a cache can't), and its local indexes are written on every edit, which `stagingchange` says more about.

### Step 2 implementation notes

(These notes describe step 2 as it landed. Since graph-geometry step 9, the local indexes and `entitiesInBox` above replace `spatialIDForGraph` and the three full caches.)

- `EditSystem` exposes `intersects(extent, graph?)`, `waySegments(extent, graph)`, and `spatialIDForGraph(graph)`. The first two replace the old `Tree.intersects` / `Tree.waySegments`; callers were repointed.
- `spatialIDForGraph` maps a graph to `editor_base` / `editor_stable` / `editor_staging` by identity (defaulting to staging). `intersects`/`waySegments` resolve hits through the *passed* graph, so a slight cache/graph mismatch degrades gracefully (missing entities are filtered out) rather than throwing.
- Segments are stored in the `segments` index in **world coordinates**. `EditSystem._segmentItems` projects each way's node `loc`s to world space; `waySegments` projects the WGS84 query extent to a world box before searching. Per-way segment box ids are tracked in `EditSystem._osmSegmentIDs` so they can be removed even when a way's segment count changes.
- New base data (from `merge` and `fromJSONAsync`) is pushed into **all three** caches via `_mergeIntoCache`, because the shared base cache means a `Difference` between two derived graphs won't surface unedited base entities.

## Boundary Summary

- **`SpatialSystem`** — owns *where* things are and answers spatial questions. Generic bbox indexing (named indexes via `replaceItems`/`removeItems`/`getItemsAtBox`/`getItemsAtBoxes`) + two-phase precise refine driven by a caller-supplied predicate. Finds any datum by its data ID (`getData`), through the cache with its spatial ID or a registered resolver. Says what changed in each cache (`datachange`). No knowledge of OSM, segments, buffers, photos, or "match" semantics as concepts.
- **`EditSystem`** — owns OSM topology/history. Keeps the OSM indexes in step with the graphs, generates segments, owns the `editor_base` index and the `editor_stable`/`editor_staging` local indexes, and exposes the OSM spatial queries for any graph.
- **`GeometryPart`** — owns derived geometry (hull, centroid, poi, surround), computed lazily on first access (Step 3a).
- **`modules/geo`** — pure geometry helpers (e.g. `geomSamplesAlong`, phase-2 predicates). May start here and migrate into `@rapid-sdk/math` later if generally useful.
- **`Conflation` module** — owns the conflation *meaning*: thresholds, "already mapped" logic, per-type matching, partial-line suggestions. Wires samples along a line + `SpatialSystem` queries together. The `PixiLayerDebug` proof-of-concept graduates here.
- **Data classes (`OsmWay`, etc.)** — own domain meaning (what a segment is, what counts as an interesting tag).
