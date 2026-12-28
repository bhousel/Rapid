# Vector tiles

`VectorTileService` loads vector tile data: Mapbox Vector Tiles (MVT) from a z/x/y server, or a
`.pmtiles` archive. `OvertureService` extends it for Overture's datasets (buildings, places, and
TomTom roads), which it finds through Overture's STAC catalog. Custom data added as a vector tile
URL uses it too.

> **Status:** Started Dec 2026, to make Overture data work with conflation: features that keep the
> same ID across loads, and features cut by tile edges put back together. What it does today and
> what's wrong with it are below; the plan is in [Where it's heading](#where-its-heading).

## What it owns

| Part | File | What it does |
|---|---|---|
| The service | `services/VectorTileService.ts` | A source for each URL template: loads its tiles, keeps their features in `SpatialSystem`, and merges the pieces of a feature that tile edges cut |
| Overture | `services/OvertureService.ts` | Finds the latest release's PMTiles archives, and makes a Rapid dataset of each |
| In the worker | `services/VectorTileService.worker.ts` | Fetches a tile (z/x/y, or from a PMTiles archive), decodes it (`decodeMVT`), and prepares its features (`prepareVTFeatures`) |
| Decoding MVT | `core/NetworkSystem.worker.ts` (`decodeMVT`, `network:fetchAndParseMVT`) | Decodes a tile into GeoJSON for each layer. Mapillary and Panoramax fetch theirs with `network:fetchAndParseMVT` |

## How it works now

**Sources.** Each URL template is a source (`VTSource`). Its ID is the dataset's ID
(`overture-buildings`), or a hash of the template for custom data, and that's also its spatial ID.
Tiles are 512 px, so a tile is one zoom below the map's zoom (map zoom 16 loads z15 tiles). A
PMTiles archive says its zoom range in its header, and the tiler keeps to it: Overture's archives go
up to z14. A z/x/y template says nothing, so its tiles are requested at any zoom.
What the caller knows about a source comes with it (`VTSourceOptions`), from the dataset's
definition: its ID field (`idField`, the property that holds each feature's stable ID, as for file
datasets), and its top zoom (`topZoom`, which a PMTiles header gives when the caller doesn't). The
Overture datasets have `idField: 'id'`. Given a top zoom, a source never asks for tiles past it.

**Loading** (in a worker since Dec 10, step 6). A tile is fetched through `NetworkSystem`, in a
worker: a z/x/y tile with `vectortile:fetchMVT`, or a tile of a PMTiles archive with
`vectortile:fetchPMTile`. PMTiles makes its own range requests and gunzips the tile, and a source's
tasks all go to one worker (the archive's URL is their `affinity`), where its reader keeps the
archive's header (read with `vectortile:fetchPMTilesHeader`) and directories. The worker decodes the
tile and prepares its features (`prepareVTFeatures`), which needs nothing but the tile:
- Every property becomes a string, and the properties are sorted, so they can be hashed: the
  `prophash` decides which pieces may be merged.
- The ID field's value (or the `id` property, for a source without one) is kept as `stableID`.
  The `id` property is left out of the properties.
- A subclass can leave out a layer it has no use for (`_skipLayers`): Overture leaves out TomTom Roads'
  `connector` points.
- A feature that the dataset's Clean leaves out (`leaveOut`, conditions in CEL, see
  [`transform.md`](transform.md)) is left out. A change to the conditions starts the source over.
  (Cutting lines by stretch, the other thing Clean does to tiles, is on the main thread, once a line
  is assembled and complete: see `_assemble`.)
  (This brought CEL into the worker: its bundle went from 225 to 316 kB minified.)
- Multi* features are split into their parts, each with its extent, and a part wholly in the tile's
  buffer is left out.

Back on the main thread, `_processVTResults()` takes the prepared features: for a source with stable
IDs, a part goes to the feature's pieces (below). Otherwise it becomes a `GeoJSONData` with a made-up
local ID (`geojson-12`), and is merged with its neighbors (below).

**One cache, or a cache for each zoom.** A source with an ID field and a known top zoom (the
Overture datasets) loads only that zoom, into one cache named by the source (`overture-buildings`):
its features are whole there and named the same way on every load, which accepting from a dataset
needs (`_hasOneCache`). Any other source keeps a cache for each zoom, `${source.id}.z${zoom}`, because
a tile at a low zoom may hold simplified geometry, or leave small features out, and loading only the
top zoom would cost 4 times the tiles for each zoom below it. `getData()` reads the cache nearest the
map's zoom. For these, a resolver registered under the source's ID looks in every zoom cache, nearest
first, so `spatial.getData('mysource:geojson-12')` finds the datum. The same feature is a different
datum in each zoom cache.

**Assembling features by stable ID** (Dec 10, for a source with an ID field: Overture's is `id`). A tile's
features are clipped to the tile plus a buffer, so a feature that crosses an edge comes as one piece
per tile, overlapping in the buffer. A zoom cache keeps each feature's pieces, by stable ID and then by
tile (`pieces`), and when a tile arrives, each feature it holds is assembled again from all of its
pieces (`_assemble`). The result depends only on which tiles are loaded, not on the order they came in.
- A feature in one piece, in one tile (most of them) is that piece.
- Polygons: the union of the pieces. They're not clipped to their tiles first: pieces that overlap in
  the buffers union more robustly than pieces that only meet at an edge, and the union is the feature,
  as far as the loaded tiles reach.
- Lines: each piece clipped to its own tile (`_clipLine`), then joined end to end where the ends are
  within two of the tile's grid cells (`_joinLines`). Each tile works out where a line crosses its edge
  from its own copy of the line, whose points past the buffer are rounded to that tile's grid, so the
  ends don't match exactly. In Seattle: with no tolerance, 190 roads stayed in pieces, with half a cell
  9, and with one cell none.
- Points: one of each.
- The local ID is the stable ID, or `${stableID}:${part}` for a feature that's in several parts, in
  order of their extents. Parts that a later tile joins are removed (`assembled`).

**Points without an ID** (Dec 22). A dataset from an asset file can be a PMTiles archive (`serviceID:
'vectortile'`, `registerDataset`). NAD+, the first one, holds address points with no ID. A point
is whole in its tile, so the worker gives it a stable ID: a hash of its layer, properties and place
(`VTSourceOptions.keyPoints`). It's the same on every load, until the source changes the point. Lines
and areas without an ID get none, since their pieces differ by tile. The dataset then has one cache,
as Overture's do. (One archive can't be two datasets, or a dataset and custom data: a source is found by its URL.)

**Knowing when a feature is complete** (Dec 10, step 4). Each tile's pieces note the neighbor tiles
across the edges they reach (`reaches`), where the feature may go on. Reaching an edge counts, within
half a cell of the tile's grid, because a source whose tiles have no buffer cuts features exactly at
the edges. A feature is complete when every one of those tiles is loaded: until then its data says
which aren't (`missingTileIDs`, and `isComplete()`). A tile that arrives holding a piece of
the feature assembles it again anyway. One that arrives with none (or empty) can't change its shape,
so the feature's parts are only replaced with data that says what's still missing (`waiting`, by
tile, and `_finishWaiting`). Points are always complete. Conflation treats a feature that isn't
complete as `unknown`, as it does one where OSM data isn't loaded (see "Unknown is not missing" in
[`conflation-system.md`](conflation-system.md)).

**Loading the rest of a feature** (Dec 10). Conflation asks for the tiles a feature it waits for is
missing (`loadMissingTiles`), as it asks `OsmService` for OSM tiles. They go on the source's wanted
list (`wanted`, as `OsmService._wanted`): loaded after the view's own tiles, 4 at a time, nearest the
view first, not aborted when the view moves, tried again a while after a failure, and dropped when
nothing has asked for them in 30 s. A feature in more than 12 tiles (`MAX_FEATURE_TILES`) asks for
none: conflation couldn't ask for the OSM tiles along it either.

**Merging across tile edges**, for a source without stable IDs.
- A polygon that reaches an edge of its tile, or comes near enough that a neighbor's piece could
  overlap it (within `reach`, how far the tiles' pieces have reached past their edges: their buffer),
  is queued (`toMerge`), and indexed by those edges and its `prophash`, with its box (`edges`).
- After each batch of tiles, `_performMerges()` groups each queued piece with the pieces it meets:
  the same `prophash`, at the same edge, from another tile, with boxes that meet (`_mergeGroups`,
  a union-find). Each group is unioned once (`Polyclip.union`), however many pieces it holds.
- The largest piece "survives" and takes the new shape. If the union has several parts, they all
  replace the pieces when the area or the count changed. What replaces the pieces is indexed by the
  edges it's still at, so pieces in tiles that load later find it; it isn't queued again.
- With a scheduler, each group is an idle task of its own, so frames are drawn between them, and a
  pass that's running takes pieces that arrive meanwhile. Without one (tests), the groups are merged
  at once.
- Lines aren't stitched (`_clipLine` and `_joinLines`, which assemble a line with a stable ID, are where to start).

## What's wrong

### Pieces that should merge and don't (measured Dec 10 2026)

Seen with Mapbox Streets around New Providence, NJ: parking lots, mostly where four tiles meet, stay
in pieces, and a reload can leave different ones in pieces. To find out why, the decoded results of 20
z18 tiles there were recorded in the browser and replayed through the service offline, in many orders,
merging after every tile or after all of them. Three causes, each with a test in
`test/unit/services/VectorTileService.test.js` ("known problems"):

1. **An upside-down search box.** For a piece that reaches past the south edge of its tile (world y
   grows to the south), `_checkEdges` sets `search.min[1]` where it means `search.max[1]`. The box is
   upside down, and finds neither the piece itself nor the one across the edge. The merge then happens
   only if the piece across the edge searches later and finds this one, so it depends on the order the
   tiles arrive in: that's the nondeterminism. Replayed in five orders, merging after every tile or
   every third tile, 4 to 29 pairs of overlapping pieces were left, depending on the order.
2. **Parts in the buffer are kept.** The worker leaves out a feature that lies wholly in a tile's
   buffer, but a Multi* feature is split into its parts after that, and the parts aren't checked. A part
   in the buffer is a copy of what the neighbor tile holds. If the neighbor's copy doesn't reach an edge
   of its own tile, it's never queued, and if the neighbor loaded second, nothing searches for the copy:
   both stay, drawn on top of each other. MultiPoints have the same problem.
3. **Each piece is tried once.** A queued piece leaves the queue after one search, whether or not the
   tile across the edge is there. That's fine as long as the piece across the edge is queued in turn and
   finds it, but (2) shows a case where it isn't.

With (1) and (2) fixed, the replay gives the same 19 features in every order tried, merging after every
tile, every third tile, or once.

✅ **Fixed Dec 10** (step 1 below): the search box, parts in the buffer, and the layer in the `prophash`
(next section). In the browser, after a reload there: no pieces of the same feature left overlapping
at tile zooms 18 (120 polygons), 17 (939) and 16 (3,978). The one overlapping pair at z16 is two
buildings in the source data (a shed on a house), inside one tile.

Also found:
- **The `prophash` leaves out the layer**, so a `landuse` and a `landcover` polygon with the same
  properties can be merged into one.
- **Mapbox Streets ends at z16, and Rapid asks for z18.** The server sends overzoomed tiles, with
  nearly a whole tile of buffer: features reach up to 4,080 of a tile's 4,096 units past its edges.
  So every piece overlaps its neighbors widely, and Rapid fetches 16 times the tiles that hold the
  same data. A template doesn't say where a source ends; a TileJSON does (`maxzoom`).

### Overture (measured Dec 9 2026, downtown Seattle, map zoom 16.6)

- **Buildings mostly merge**: 10,882 polygons, with 2 GERS IDs still in pieces.
- **Roads don't**: of 14,358 lines, 380 roads are cut into 772 pieces by tile edges.
- Roads also keep 21,832 points (Overture's connectors, at junctions) that are never drawn.

✅ **Since step 2** (Dec 10, the same place): 13,976 roads, each one segment named by its GERS ID, and
no connectors. 10,882 buildings, all named by GERS ID; the 2 in several parts are buildings that are
MultiPolygons in Overture's data (6 parts). Processing a tile takes about what it did (best of four
runs: buildings 83 ms over 5 tiles, from 57 before plus the merge pass that wasn't counted; roads
93 ms over 6 tiles, from 145, with the connectors gone).
- Every feature from a z14 tile has its GERS ID. Below z14, most features have no properties at all
  (a property is kept only for features at least 16 px across at that zoom). Rapid asks for Overture
  buildings and roads only from map zoom 15 (the Rapid layer asks a service for tiles only from 15), so
  it only ever loads z14 tiles, and every feature it loads has its GERS ID.

### Custom sources: the merge pass (measured Dec 10 2026)

Sources other than Overture vary: tippecanoe and other tools decide what each zoom keeps (features
dropped or simplified), and a source may have an ID property, MVT feature IDs, or neither. That's why
pieces are merged by `prophash`. Mapbox Streets and Mapbox Terrain (contours and hillshade) stand in
for them here, loaded as Custom Map Data in a 1490×1161 view, cache off. "Merge" is the merge pass,
which runs once the tiles in view have arrived, as one long task: the page is frozen while it runs.

| Source, place | Map zoom (tiles) | Tiles | Download | Tiles processed | Merge |
|---|---|---|---|---|---|
| Streets, New Providence | 13 (z12) | 25 | 1.3 MB | 0.26 s | **10.9 s** |
| | 14 (z13) | 30 | 0.8 MB | 0.11 s | 2.0 s |
| | 15 (z14) | 36 | 0.5 MB | 0.06 s | 1.0 s |
| | 16 (z15) | 36 | 0.5 MB | 0.06 s | 0.36 s |
| | 17 to 19 | 30 to 36 | 0.2 to 0.3 MB | 0.03 s or less | 0.02 to 0.17 s |
| Streets, Seattle | 13 (z12) | 30 | 1.0 MB | 0.25 s | **10.2 s** |
| | 14 (z13) | 36 | 0.8 MB | 0.14 s | 1.2 s |
| | 15 to 17 | 30 to 36 | 0.8 to 1.2 MB | 0.26 to 0.40 s | 0.3 to 0.4 s |
| Terrain, Seattle | 13 (z12) | 30 | 0.4 MB | 0.04 s | **13.3 s** |
| | 14 (z13) | 36 | 0.2 MB | 0.01 s | 1.5 s |
| | 15 (z14) | 30 | 0.1 MB | 0.01 s | 1.2 s |
| | 16 (z15) | 36 | 0.1 MB | under 0.01 s | 0.6 s |
| Terrain, Mount Rainier | 13 (z12) | | | | **didn't finish in 55 min** |

- Downloading and processing the tiles is cheap. The merge pass is what costs, and it grows fast as
  the map zooms out, where tiles hold big polygons (water, landuse, hillshade, contours) cut at every
  tile edge.
- Mapbox Streets ends at z16 and Terrain at z15 (their TileJSON), but Rapid asks for z17 and z18
  tiles past that, and Mapbox serves them: the same data again, in smaller pieces. Cheap, but wasted.
- Overture doesn't merge this way (it's assembled by GERS ID, step 2); what costs there is how many
  features and bytes a tile holds (open questions).

**Why Mount Rainier never finishes** (profiled Dec 10 outside the browser, replaying its 36 z12 tiles
through `VectorTileService`): it isn't a loop, it's a snowball. The tiles hold 36k features, and 8,931
pieces touch a tile edge and are queued. Hillshade has a few classes and levels, so thousands of pieces
share a `prophash`, and the pieces of one class join into one polygon that keeps growing (40k
vertices after 30 s). Each merge unions that whole polygon again with the 2 to 9 pieces its search box
finds, at about 0.5 s a union, and puts the result back in the queue. In the first 30 s, 682 merges ran,
the 78 unions of more than 10k vertices took 23 s of it, and 7,519 pieces were still queued. The cost
grows with the number of pieces times the size of the polygon they're joining, so the pass would take
hours. A merged polygon also searches its whole box, not only the tile edges, so it finds pieces of its
class that it doesn't touch. Unioning each `prophash` group in one call instead takes 6.2 s for all 88
groups (the largest 1.3 s): each piece is unioned once. Step 8 does that.

### Stable IDs

The local ID was made up as the data loads, so accepting and ignoring Overture features, `id=` links to
them, and restored selections didn't survive a reload. `isStableDataID()` is false for `geojson-12`, so
those are left out of `id=` and restored selections, but accept and ignore records still keep them.
This is open questions 2 and 3 in [`data-ids.md`](data-ids.md), and the caveat in `API.md`.

Since step 2, Overture data is named by GERS ID, and since step 3 it's kept in one cache named by the
dataset, so `overture-buildings:<GERS ID>` names the same building on every load. Accepting Overture
data was wired up in step 5 (Dec 11): the Rapid inspector, with accept and ignore, and a data mapping
for each dataset.

### Lines that grow

Conflation stores the piece of a line it cuts (`…@0.2-0.6`), and the ranges the user accepted or
ignored, as fractions of the line. When the pieces of a line are stitched as tiles arrive, the line
grows, and the same fractions cover a different stretch (see "matching the datasets that arrive as OSM
entities" in `knowledge/backlog/conflation.md`, where MapWithAI's roads have the same problem).

## Where it's heading

1. ✅ **Fix the merging bugs found above** (Dec 10): the search box, parts in the buffer, and the layer
   in the `prophash`.
2. ✅ **Assemble features by stable ID** (Dec 10): see "Assembling features by stable ID" above.
   Two departures from the plan: polygons aren't clipped to their tiles before the union, and the
   points where a line is cut don't match exactly, so they're joined within two grid cells. The roads'
   connector points are left out.
3. ✅ **One cache for a source with stable IDs** (Dec 10). The stable ID property is the dataset's
   `idField` (Overture's three datasets have `id`), passed to the source with its top zoom
   (`VTSourceOptions`), so a vector tile dataset that a user adds later sets the same two things in
   Dataset Settings. A source with both keeps one cache, named by the dataset, at its top zoom (z14
   for Overture), with no resolver; the Rapid layer's and `OvertureService`'s special cases for
   Overture's zoom caches are gone. A source without them (most custom vector tile URLs) keeps a
   cache for each zoom. Seattle's numbers didn't change (10,882 buildings, 13,976 roads).
4. ✅ **Know when a feature is complete** (Dec 10): when every tile it goes on into is loaded (see
   "Knowing when a feature is complete" above). Conflation waits for a line or an area until it's
   complete, as it waits for OSM tiles, so fractions are only taken on a whole line. In downtown
   Seattle at map zoom 16.6 (6 tiles: the view and the tiler's margin), none of the 1,212 buildings in
   view and 15 of the 2,800 roads were incomplete: light rail, motorways and ferry routes that go on
   past the margin. Zoomed out to 15.2 (20 tiles), 5 of those 15 were complete, and the rest went on
   past the new margin.
5. ✅ **Use the stable IDs** (Dec 11): accepting, ignoring, `id=` links and restored selections survive a reload.
   Settle open question 3 in `data-ids.md`, and drop the caveat in `API.md`. Accepting Overture data
   needs the Rapid inspector (accept and ignore) and a data dictionary for each Overture dataset first
   (see "Stable IDs" above). Decided Dec 10: a vector tile dataset needs an ID field to be accepted
   from (the hash a file dataset falls back on doesn't work for pieces of tiles). Overture's
   properties are nested (names, sources, addresses), not a flat table of attributes, so its
   dictionaries may need a redesign of `RapidDataDictionary` (Bryan, Dec 10: that's fine). Moving
   Overture from `UiOvertureInspector` to the Rapid inspector is part of this step too. The data
   mapping's redesign is in [`transform.md`](transform.md). Accepting a
   feature that isn't complete (step 4) would add only what's loaded, and record the whole feature as
   accepted. Decided Dec 10 (Bryan): the accept waits until the feature is complete.
   Done Dec 11 (step 6 of [`transform.md`](transform.md)): each Overture dataset has a data mapping
   (`OvertureService.getDataDictionaryAsync`), with Rapid's own lookup tables, and its features show in
   the Rapid inspector, with accept and ignore. `UiOvertureInspector` is gone. Accept is disabled while
   a feature is incomplete, and pressing it asks for the rest (`loadMissingTiles`).
6. ✅ **Fetch, decode and prepare in the worker** (Dec 10; planned as "decode PMTiles in the
   worker"). See "Loading" above. Assembling stays on the main thread, and could move to a worker
   later, with the pieces kept there. Measured the same way as below, with the old build and the new
   one, two runs each (the tiles were in the browser's cache both times):

   | | Main thread: `_parseTileBuffer` (old) or receiving the answers (new) | `_processVTResults` | Slowest tile | Tiles in |
   |---|---|---|---|---|
   | Before | 707 ms, with processing | 525 to 678 ms | 40 to 51 ms | 1.24 to 1.47 s |
   | After | 135 ms (`worker.onmessage`) | 285 to 310 ms | 30 to 32 ms | 1.03 to 1.10 s |

   The main thread's time for the tiles went from about 700 ms to about 420 ms (less than the 300
   estimated: assembling and making `GeoJSONData` cost more than the profile said), and the tiles are
   in sooner, since two workers decode at once. The counts didn't change (Seattle at 16.6: 10,882
   buildings, 13,976 roads, the same incomplete ones; Mapbox Streets at 16 and 13: 49,924 and
   66,343 features, as before). The worker bundle grew from 152 kB to 225 kB minified (PMTiles and
   its gzip fallback).
   Measured Dec 10, before it (Overture buildings and roads, downtown Seattle, from a reset, main thread only;
   PMTiles already gunzips with `DecompressionStream`, off the main thread):

   | Map zoom | Tiles | Features | Decoded | Decode (`VectorTile`, `toGeoJSON`) | Process (`_processVTResults`) | Slowest tile |
   |---|---|---|---|---|---|---|
   | 16.6 | 12 | 47k | 21 MB | 95 ms | 318 ms | 104 ms |
   | 15.2 | 40 | 128k | 57 MB | 176 to 228 ms | 489 to 574 ms | 64 ms |

   Decoding is the smaller part: about 5 ms a tile. A worker's answer costs the main thread a
   structured clone to receive: 106 ms for those 40 tiles' features, measured through a
   `MessageChannel`. So moving only the decoding would save about 100 ms in 40 tiles. In a profile,
   about two thirds of processing is preparing each feature, which needs no state (properties to
   strings and sorted, the `prophash`, splitting Multi* features, leaving out parts in the buffer),
   and the rest is assembling (`_assemble`, mostly the unions), making `GeoJSONData`, and indexing.
   Moving the decoding and the preparing to the worker, for both kinds of source (MVT tiles are
   decoded there already), would take the 15.2 load from about 700 ms on the main thread to about
   300, and the slowest tile from 64 ms to about 25. Fetching PMTiles in the worker too (an instance
   for each archive, in the worker that the archive's affinity key picks, so its directory cache
   stays warm) would put those requests under `NetworkSystem`, which they bypass now. Assembling in
   the worker would need the pieces kept there: later, if it's needed.
7. **A stable ID property for each source.** Overture's is `id`, set by the service. For a custom
   source, it's chosen when the source is added (as a dataset's ID field is), after Rapid guesses:
   a property such as `id`, or MVT feature IDs that match across tiles (tippecanoe writes them with
   `--generate-ids` or `--use-attribute-for-id`, and not by default). A source without one is
   merged by `prophash`, as now.
8. ✅ **A merge that doesn't freeze the page** (Dec 10), for sources merged by `prophash`: each group
   of pieces that meet is unioned once, pieces are found by the tile edges they're at rather than by
   searching a box, and each group is an idle task (see "Merging across tile edges" above). In the
   browser, the merge pass now takes:

   | Source, place, map zoom | Before: one long task | After: unions, the longest | Merged by |
   |---|---|---|---|
   | Streets, New Providence, 13 | 10.9 s | 0.96 s, 294 ms | 5.9 s |
   | Streets, Seattle, 13 | 10.2 s | 0.42 s, 123 ms | 3.7 s |
   | Terrain, Seattle, 13 | 13.3 s | 0.90 s, 93 ms | 4.0 s |
   | Terrain, Mount Rainier, 13 | hours | 6.4 s, 1.3 s | 30 s |

   The result is the same as before, or better: replayed outside the browser, Seattle's terrain at
   z12 and New Providence's streets leave no pieces of one kind overlapping, and Seattle's streets at
   z13 leave 16 overlapping pairs, all from one tile (bridges in `structure`, as the source has them;
   before, 13 pairs). A piece that doesn't reach its tile's edge, but is overlapped by a neighbor's
   piece in the buffer, merged before only when a merged result's box search happened to find it; now
   it's found by being near the edge.
   **What's left at Mount Rainier is drawing**: the layer draws each polygon the merge changes, and
   for huge polygons that's slow (in a profile of the run, 8.6 s in `geomAreaBand`'s `inflatePaths`,
   2.8 s in `polylabel`, 2.8 s uploading buffers, and one task of 7.7 s). Moving the merge to the
   worker would take the unions off the main thread, but not the drawing.
9. **Stop at a source's top zoom**, found from its TileJSON or given on the Custom Map Data screen
   (see "A source's top zoom" below). Only the top zoom has whole features, so it's also the only
   zoom to import from.

## Open questions

- **Overture buildings and roads between map zoom 14 and 15.** Rapid loads them only from map zoom
  15, so between 14 and 15 it shows what was loaded at 15 and above. Loading from 14 instead was
  measured on Dec 10 (buildings and roads together, in a 1490×1161 view, cache off, average of two
  runs; "filled" is when the last tile on screen was processed):

  | Place | Map zoom, tiles | Tiles | Features | Download | Filled |
  |---|---|---|---|---|---|
  | Seattle, downtown | 15, z14 (now) | 58 | 118k | 20 MB | 3.0 s |
  | | 14, z14 | 192 | 302k | 47 MB | 6.7 s |
  | | 14, z13 | 67 | 85k | 6 MB | 1.7 s |
  | Bellevue | 15, z14 (now) | 60 | 64k | 10 MB | 2.0 s |
  | | 14, z14 | 191 | 149k | 23 MB | 3.8 s |
  | | 14, z13 | 60 | 93k | 5 MB | 1.9 s |
  | New Providence, NJ | 15, z14 (now) | 72 | 53k | 7 MB | 1.1 s |
  | | 14, z14 | 219 | 152k | 19 MB | 3.2 s |
  | | 14, z13 | 60 | 53k | 3 MB | 1.2 s |

  z14 tiles at map zoom 14 cost 2 to 3 times what loading at 15 costs, and Seattle's added about 1 GB
  to the heap (the heap numbers are rough: features the layer drew stay alive for a while after a
  reset). z13 tiles are cheap, but they have no GERS IDs and leave out small buildings (Seattle: 57k
  buildings against 199k from z14), so they're no use for conflation. Keep loading from 15.
  Looked at again on Dec 28, on the M4 in a 1799×1145 view: Seattle at map zoom 14 took 38 s until all
  98k features were loaded, matched and drawn, and panned at 33 fps. OSM's data loads from 15 too, so
  below that Rapid can't tell what's mapped already.
  More than half the tiles loaded at 15 are the tiler's margin (a ring 512 px wide, off screen):
  28 building tiles in Seattle, 11 of them on screen. Keep the margin: it's what makes the features
  on screen complete (step 4). In Seattle at 16.6, with it, every building in view was complete.
- **How far out loaded data is shown** (Dec 28). The Rapid layer draws a service's datasets from map
  zoom 14, and those that Rapid loads itself, which load whole, from 12 (or from any zoom, if they're
  small: `rapid-system.md`). Until then only Overture's
  buildings and roads had the limit of 14, and the rest showed what was loaded at 15 and above, in
  patches. Overture's buildings and roads without the limit, just under each zoom, after loading at 15:

  | Place | Map zoom | Features drawn | Panning | Longest task |
  |---|---|---|---|---|
  | New Providence, NJ | 14 | 21k | 54 fps | 0.4 s |
  | | 13 | 82k | 19 fps | 0.4 s |
  | Seattle, downtown | 14 | 50k | 38 fps | 0.7 s |
  | | 13 | 143k | 13 fps | 1.6 s |
- **What completing features costs.** Overture's roads have one line rule with no conditions on the
  source (there's no data mapping yet), so every line waits to be complete, ferry routes too. With
  conflation on in downtown Seattle at 16.6, the view's 6 tiles brought 38 more: 36 of them for 9
  ferry routes, the rest for motorways, light rail and trams (about 20 MB decoded). With conditions on
  the source (a data mapping, and a rule for `subtype=road`), a ferry wouldn't wait, and nothing would
  be loaded for it. A line that no rule could say is mapped, and whose ends join nothing, no longer
  waits (a ferry route).
  **Measured again Dec 18**, with the data mappings, when conflation became the default for
  Overture's datasets (`conflated: true`). Downtown Seattle at map zoom 16.6, the default rules,
  each dataset by itself, from a reload (OSM answers from a tape, M4):

  | Dataset | In view | Mapped already | Matching, in all | Most in one frame | Longest task (off, on) | OSM tiles (off, on) | Settled (off, on) |
  |---|---|---|---|---|---|---|---|
  | Buildings | 1,934 | 1,762 (91%) | 0.7 s | 0.15 s | 0.42 s, 0.43 s | 16, 31 | 11 s, 15 s |
  | Places | 10,328 | 255 (2.5%) | 3.5 s | 1.5 s | 0.45 s, 1.9 s | 16, 31 | 12 s, 18 s |
  | Roads | 6,011 pieces | 5,959 (99%) | 5.0 s | 1.1 s | 0.44 s, 1.6 s | 16, 140 | 12 s, 28 s |
  | All three | | | 10.4 to 10.8 s | 3.6 to 4.2 s | 0.6 s, 4.2 to 4.9 s | 16, 138 | 13 to 16 s, 36 to 40 s |

  It's what the datasets needed: nine buildings in ten and nearly every road are in OSM already,
  and aren't offered. What it cost, and what's still open:
  - **A frame did all the matching that was asked of it.** The Rapid layer asked for every feature
    in view in one pass, and a result that waited for OSM data was computed again when a tile
    arrived (76,000 computations for 18,000 features). With all three on, one frame spent about 4 s
    on it. **Fixed the same day:** the layer asks with `conflation.resultSoon()`, which computes a
    few results at once and the rest a slice of a tick at a time ("A frame doesn't wait for
    matching" in [`conflation-system.md`](conflation-system.md)). The same view after:

    | Dataset | Matching, in all | Most in one tick | Longest task | Settled |
    |---|---|---|---|---|
    | Buildings | 0.7 s | 16 ms | 0.45 s | 15 s |
    | Places | 4.1 s | 17 ms | 0.59 s | 19 s |
    | Roads | 3.3 s | 20 ms | 0.50 s | 28 s |
    | All three | 7.8 s | 20 ms | 0.65 s | 33 s |
  - **Roads load the OSM data along each whole road**: 124 more tiles (104 requests) for this view,
    and the road pieces go from 19,214 to 36,848 as the roads are completed.
  - **Places rarely match** (2.5%), and cost the most for each feature: a place is a point, matched
    by address or by kind within 3 m.
- **Old accept and ignore records** (`overture-buildings:geojson-12`) can be dropped rather than
  migrated: they point at the wrong features after a reload anyway.
- **A source's top zoom.** An MVT tile carries no zoom range (only its layers, features and grid size),
  and there's no standard place for a TileJSON beside a z/x/y template: each server has its own
  (Mapbox: `v4/{tileset}.json`; Martin and TileServer GL serve one per source). Ideas: accept a TileJSON
  URL as custom data (it holds the templates, `minzoom` and `maxzoom`, and the layers), work out the
  TileJSON URL for the servers we know (Mapbox), and an optional top zoom on the Custom Map Data screen
  for the rest. With a top zoom, the tiler keeps to it, as it does for a PMTiles header (step 9).
