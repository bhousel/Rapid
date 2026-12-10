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
| Decoding MVT | `core/NetworkSystem.worker.ts` (`network:fetchAndParseMVT`) | Fetches and decodes a z/x/y tile in the worker, and returns GeoJSON for each layer. Shared with Mapillary and Panoramax |

## How it works now

**Sources.** Each URL template is a source (`VTSource`). Its ID is the dataset's ID
(`overture-buildings`), or a hash of the template for custom data, and that's also its spatial ID.
Tiles are 512 px, so a tile is one zoom below the map's zoom (map zoom 16 loads z15 tiles). A
PMTiles archive says its zoom range in its header, and the tiler keeps to it: Overture's archives go
up to z14. A z/x/y template says nothing, so its tiles are requested at any zoom.

**Loading.** MVT tiles are fetched and decoded in the worker. PMTiles does its own fetching (HTTP
range requests from the library), so it bypasses `NetworkSystem` and decodes on the main thread
(`_parseTileBuffer`). Both end in `_processVTResults()`:
- Every property becomes a string, and the properties are sorted, so they can be hashed: the
  `prophash` decides which pieces may be merged.
- The `id` property (Overture's GERS ID) is kept as `props.stableID`, and left out of the properties.
- A subclass can leave out a layer it has no use for (`_keepsLayer`): Overture leaves out TomTom Roads'
  `connector` points.
- Multi* features are split into their parts (`_toSingleFeatures`), and a part wholly in the tile's
  buffer is left out.
- For a source with stable IDs, a part goes to the feature's pieces (below). Otherwise it becomes a
  `GeoJSONData` with a made-up local ID (`geojson-12`), and is merged with its neighbors (below).

**A cache for each zoom.** A tile's features go in `${source.id}.z${zoom}`, because a tile at a low
zoom may hold simplified geometry, or leave small features out. `getData()` reads the cache nearest
the map's zoom. A resolver registered under the source's ID looks in every zoom cache, nearest first,
so `spatial.getData('overture-buildings:geojson-12')` finds the datum. The same feature is a different
datum in each zoom cache.

**Assembling features by stable ID** (Dec 10, for Overture: `_stableIDProperty` is `id`). A tile's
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

**Merging across tile edges**, for a source without stable IDs.
- When a piece reaches an edge of its tile, it's queued (`toMerge`), with a box to search: its
  extent, grown by 1 world unit past each edge it reaches (`_checkEdges`).
- After each batch of tiles, `_performMerges()` takes each queued piece out of the queue once,
  and searches its box for pieces of the same type and `prophash`.
- Polygons are unioned (`Polyclip.union`). The largest piece "survives" and takes the new shape. If
  the union has several parts, they all replace the pieces when the area or the count changed. A
  merged result is queued again.
- Lines aren't stitched: `_stitchLines` is commented out.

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

### Stable IDs

The local ID was made up as the data loads, so accepting and ignoring Overture features, `id=` links to
them, and restored selections didn't survive a reload. `isStableDataID()` is false for `geojson-12`, so
those are left out of `id=` and restored selections, but accept and ignore records still keep them.
This is open questions 2 and 3 in [`data-ids.md`](data-ids.md), and the caveat in `API.md`.

Since step 2, Overture data is named by GERS ID. It's still kept in a cache named for its zoom
(`overture-buildings.z14`), with a resolver to find it: step 3.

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
3. **One cache for a source with stable IDs.** The dataset's ID is its cache (`overture-buildings`),
   the local ID is the stable ID (with `:${part}` for a feature that's truly in several parts, as for
   file datasets), and only the archive's top zoom is loaded (z14 for Overture). The zoom caches, the
   resolver and `holdsData`'s special case go away for these sources. A source with no
   stable IDs (most custom vector tile URLs) keeps a cache for each zoom, and can be shown but not
   accepted.
4. **Know when a feature is complete**: when every tile edge it was cut at borders a loaded tile.
   Conflation waits for a line until it's complete, as it waits for OSM tiles, so fractions are only
   taken on a whole line.
5. **Use the stable IDs**: accepting, ignoring, `id=` links and restored selections survive a reload.
   Settle open questions 2 and 3 in `data-ids.md`, and drop the caveat in `API.md`.
6. **Decode PMTiles in the worker**: fetch with PMTiles as now, and hand the buffer to the worker to
   decode. Measure what decoding costs first.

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
  More than half the tiles loaded at 15 are the tiler's margin (a ring 512 px wide, off screen):
  28 building tiles in Seattle, 11 of them on screen. Step 4 may want the margin, to finish features
  cut at the screen's edge; measure before cutting it.
- **Old accept and ignore records** (`overture-buildings:geojson-12`) can be dropped rather than
  migrated: they point at the wrong features after a reload anyway.
- **A source's top zoom.** An MVT tile carries no zoom range (only its layers, features and grid size),
  and there's no standard place for a TileJSON beside a z/x/y template: each server has its own
  (Mapbox: `v4/{tileset}.json`; Martin and TileServer GL serve one per source). Ideas: accept a TileJSON
  URL as custom data (it holds the templates, `minzoom` and `maxzoom`, and the layers), work out the
  TileJSON URL for the servers we know (Mapbox), and an optional top zoom on the Custom Map Data screen
  for the rest. With a top zoom, the tiler keeps to it, as it does for a PMTiles header.
