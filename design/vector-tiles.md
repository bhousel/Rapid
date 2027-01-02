# Vector tiles

`VectorTileService` loads vector tile data: Mapbox Vector Tiles (MVT) from a z/x/y server, or a
`.pmtiles` archive. `OvertureService` extends it for Overture's datasets (buildings, places, and
TomTom roads), which it finds through Overture's STAC catalog. Custom data added as a vector tile
URL uses it too.

> **Status:** Built (Dec 2026) for Overture: features keep the same ID across loads, and the ones that tile edges cut are put
> back together. What's left is for other sources, under [Where it's heading](#where-its-heading). What was wrong before,
> what was built in which order and what it measured are in [`vector-tiles-log.md`](vector-tiles-log.md).

In this doc a **fragment** is the part of a feature that one tile holds, and a fragment can have several **parts** (a Multi*
feature, or a line that leaves the tile and comes back). To **assemble** is to put a feature's fragments together by its stable ID, to
**merge** is to do that for polygons with no ID, and to **join** is to connect lines at their ends ("Words" in
[`transform.md`](transform.md)). The code still calls a fragment a "piece" (`VTPieces`, `cache.pieces`).

## What it owns

| Part | File | What it does |
|---|---|---|
| The service | `services/VectorTileService.ts` | A source for each URL template: loads its tiles, keeps their features in `SpatialSystem`, and puts together the features that tile edges cut |
| Overture | `services/OvertureService.ts` | Finds the latest release's PMTiles archives (or the one before it, if that can't be read), and makes a Rapid dataset of each |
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

**Loading.** A tile is fetched through `NetworkSystem`, in a worker: a z/x/y tile with `vectortile:fetchMVT`, or a tile of a
PMTiles archive with `vectortile:fetchPMTile`. PMTiles makes its own range requests and gunzips the tile, and a source's
tasks all go to one worker (the archive's URL is their `affinity`), where its reader keeps the
archive's header (read with `vectortile:fetchPMTilesHeader`) and directories. The worker decodes the
tile and prepares its features (`prepareVTFeatures`), which needs nothing but the tile:
- Every property becomes a string, and the properties are sorted, so they can be hashed: the
  `prophash`, with the layer, decides which fragments may be merged.
- The ID field's value (or the `id` property, for a source without one) is kept as `stableID`.
  The `id` property is left out of the properties.
- A subclass can leave out a layer it has no use for (`_skipLayers`): Overture leaves out TomTom Roads'
  `connector` points.
- A feature that the dataset's exclude rules match (`leaveOut`, see "Clean" in [`dataset-flow.md`](dataset-flow.md)) is left out. A
  change to the rules starts the source over. (Cutting lines by stretch is on the main thread, once a line is complete: see `_assemble`.)
- Multi* features are split into their parts, each with its extent, and a part wholly in the tile's
  buffer is left out.

Back on the main thread, `_processVTResults()` takes the prepared features: for a source with stable
IDs, a part goes to the feature's fragments (below). Otherwise it becomes a `GeoJSONData` with a made-up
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

**Assembling features by stable ID** (for a source with an ID field: Overture's is `id`). A tile's
features are clipped to the tile plus a buffer, so a feature that crosses an edge comes as one fragment
per tile, overlapping in the buffer. The cache keeps each feature's fragments, by stable ID and then by
tile, and when a tile arrives, each feature it holds is assembled again from all of them
(`_assemble`). The result depends only on which tiles are loaded, not on the order they came in.
- Most features are in one fragment, with one part, and that's the feature.
- Polygons: the union of the fragments. They're not clipped to their tiles first: fragments that overlap in
  the buffers union more robustly than ones that only meet at an edge.
- Lines: each fragment clipped to its own tile (`_clipLine`), then joined end to end where the ends are
  within two of the tile's grid cells (`_joinLines`). Each tile rounds the line's points to its own grid, so the
  ends don't match exactly. (In Seattle, no tolerance left 190 roads apart, and one cell none.)
- Points: one of each.
- The local ID is the stable ID, or `${stableID}:${part}` for a feature that's in several parts, in
  order of their extents. Parts that a later tile joins are removed (`assembled`).

**Points without an ID.** A dataset from a config file can be a PMTiles archive (`serviceID:
'vectortile'`, `registerDataset`). NAD+, the first one, holds address points with no ID. A point
is whole in its tile, so the worker gives it a stable ID: a hash of its layer, properties and place
(`VTSourceOptions.keyPoints`). It's the same on every load, until the source changes the point. Lines
and areas without an ID get none, since their fragments differ by tile. The dataset then has one cache,
as Overture's do. (One archive can't be two datasets, or a dataset and custom data: a source is found by its URL.)

**Knowing when a feature is complete.** Each fragment notes the neighbor tiles
across the edges it reaches (`reaches`), where the feature may go on. Reaching an edge counts, within
half a cell of the tile's grid, because a source whose tiles have no buffer cuts features exactly at
the edges. A feature is complete when every one of those tiles is loaded: until then its data says
which aren't (`missingTileIDs`, and `isComplete()`). A tile that arrives without a fragment of
the feature can't change its shape, so then the feature's parts are only replaced with data that says what's
still missing (`waiting`, by tile, and `_finishWaiting`). Points are always complete.

What waits for a complete feature:
- **Conflation** treats one that isn't complete as `unknown`, as it does one where OSM data isn't loaded (see "Unknown is
  not missing" in [`conflation-system.md`](conflation-system.md)), so fractions are only taken of a whole line.
- **Accept** is disabled in the Rapid inspector, and pressing it asks for the rest of the feature. Accepting only what's loaded would record
  the whole feature as accepted.

**Loading the rest of a feature.** Conflation asks for the tiles a feature it waits for is
missing (`loadMissingTiles`), as it asks `OsmService` for OSM tiles. They go on the source's wanted
list (`wanted`, as `OsmService._wanted`): loaded after the view's own tiles, 4 at a time, nearest the
view first, not aborted when the view moves, tried again a while after a failure, and dropped when
nothing has asked for them in 30 s. A feature in more than 12 tiles (`MAX_FEATURE_TILES`) asks for
none: conflation couldn't ask for the OSM tiles along it either.

**Merging across tile edges**, for a source without stable IDs.
- A polygon that reaches an edge of its tile, or comes near enough that a neighbor's fragment could
  overlap it (within `reach`, how far the tiles' fragments have reached past their edges: their buffer),
  is queued (`toMerge`), and indexed by those edges and its `prophash`, with its box (`edges`).
- After each batch of tiles, `_performMerges()` groups each queued polygon with the ones it meets:
  the same `prophash`, at the same edge, from another tile, with boxes that meet (`_mergeGroups`,
  a union-find). Each group is unioned once (`Polyclip.union`), however many it holds. (Unioning them one after another
  took hours for hillshade, which has thousands with one `prophash`.)
- The largest one "survives" and takes the new shape. If the union has several parts, they all
  replace the fragments when the area or the count changed. What replaces them is indexed by the
  edges it's still at, so fragments in tiles that load later find it; it isn't queued again.
- With a scheduler, each group is an idle task of its own, so frames are drawn between them, and a
  pass that's running takes fragments that arrive meanwhile. Without one (tests), the groups are merged
  at once.
- What's left to improve at the worst places (contours and hillshade around Mount Rainier) is mostly drawing: the layer draws every polygon that
  the merge changes, and for huge polygons that's slow.
- Lines aren't joined. `_clipLine` and `_joinLines`, which assemble a line with a stable ID, are where to start.

**What's loaded, and what's shown.** A dataset's tiles are loaded from map zoom 15, as OSM's data is, so below that Rapid can't tell what's mapped
already. The Rapid layer shows what's loaded from map zoom 14 for a service's dataset, from 12 for a file's, and at any zoom for a small one
(see [`rapid-system.md`](rapid-system.md)). Two reasons not to load Overture earlier:
- z14 tiles at map zoom 14 cost 2 to 3 times what they do at 15, and Seattle took 38 s to settle.
- z13 tiles are cheap, but have no GERS IDs and leave out small buildings. (Below z14, a feature keeps its properties only if it's at least 16 px across.)

More than half of the tiles loaded are the tiler's margin, off screen. Keep it: it's what makes the features on screen complete.

## What completing features costs

Every line and area that conflation asks about waits for its tiles, and for the OSM data along it. Downtown Seattle at map zoom 16.6,
each dataset by itself (Dec 18, M4, OSM from a tape):

| Dataset | In view | Mapped already | Matching, in all | OSM tiles (without, with) | Settled (without, with) |
|---|---|---|---|---|---|
| Buildings | 1,934 | 91% | 0.7 s | 16, 31 | 11 s, 15 s |
| Places | 10,328 | 2.5% | 4.1 s | 16, 31 | 12 s, 19 s |
| Roads | 6,011 | 99% | 3.3 s | 16, 140 | 12 s, 28 s |
| All three | | | 7.8 s | 16, 138 | 13 to 16 s, 33 s |

- **It's what the datasets needed:** nine buildings in ten and nearly every road are in OSM already, and aren't offered.
- **A frame doesn't wait for it** ("A frame doesn't wait for matching" in [`conflation-system.md`](conflation-system.md)): at most 20 ms in one tick.
- **Roads load the OSM data along each whole road**, 124 more tiles for this view. That's still open.
- **Places rarely match**, and cost the most for each feature: a place is a point, matched by address or by kind within 3 m.
- **A line that no rule could say is mapped, and whose ends join nothing, doesn't wait** (a ferry route).

## Where it's heading

These are for sources other than Overture. The step numbers are the plan's; the others are done
([the log](vector-tiles-log.md)).

- **A stable ID property for each source** (step 7). Overture's is `id`, set by the service. For a custom
  source, it's chosen when the source is added (as a dataset's ID field is), after Rapid guesses:
  a property such as `id`, or MVT feature IDs that match across tiles (tippecanoe writes them with
  `--generate-ids` or `--use-attribute-for-id`, and not by default). A source without one is
  merged by `prophash`, as now. A dataset of lines or areas needs an ID to be accepted from: the hash that a file's features fall back
  on doesn't work for fragments.
- **Stop at a source's top zoom** (step 9), found from its TileJSON or given on the Custom Map Data screen
  (see "A source's top zoom", below). Only the top zoom has whole features, so it's also the only
  zoom to import from. Past it, servers send the same data again in smaller tiles: Mapbox Streets ends at z16, and Rapid asks for z18,
  16 times the tiles.
- **Join the lines of a source without stable IDs.** A test that fails for now describes it (`it.failing` in
  `VectorTileService.test.js`). A line that's joined as tiles arrive grows, and fractions of it then cover a different
  stretch, so nothing that keeps fractions (accepted and ignored stretches) can use it until it's complete.
- **Assemble in a worker**, if it's needed. The fragments would be kept there.

## Open questions

- **Old accept and ignore records** (`overture-buildings:geojson-12`) can be dropped rather than
  migrated: they point at the wrong features after a reload anyway.
- **A source's top zoom.** An MVT tile carries no zoom range (only its layers, features and grid size),
  and there's no standard place for a TileJSON beside a z/x/y template: each server has its own
  (Mapbox: `v4/{tileset}.json`; Martin and TileServer GL serve one per source). Ideas: accept a TileJSON
  URL as custom data (it holds the templates, `minzoom` and `maxzoom`, and the layers), work out the
  TileJSON URL for the servers we know (Mapbox), and an optional top zoom on the Custom Map Data screen
  for the rest. With a top zoom, the tiler keeps to it, as it does for a PMTiles header (step 9).
