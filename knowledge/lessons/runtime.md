# Lessons: Runtime

Storage, geometry helpers, `SpatialSystem`, and other runtime gotchas.

- **`SpatialSystem.replaceItems` must populate `cache.items` Map, not just rbush** — The Map and rbush are both needed: rbush for spatial queries, Map for `getItem`/`hasItem`/`removeItem` (which checks the Map first). Forgetting the Map insert means `removeItems` becomes a no-op (segments never removed from rbush → cross-test accumulation), and `getItem`/`hasItem` always return falsy. Confirmed: the flat-cache refactor introduced this bug.
- **A read-time cost moved to write-time can be a net regression — check the write frequency first.**
  `DatabaseSystem.usageByStoreAsync` was "optimized" from a per-call `getAll + JSON.stringify` scan to
  write-time stats counters. But the counter update called `estimateBytes(record)` → `JSON.stringify`
  on *every* `put`, and the dominant writer (`EditSystem` debounced backup + 20s heartbeat) re-`put`s
  the whole session backup constantly — re-introducing exactly the full-history serialization Phase 1
  removed from the hot path. Moving work off a *rare* read (storage UI open) onto a *constant* write
  is backwards. Before caching/precomputing at write time, confirm writes aren't hotter than reads.
- **Incremental counters drift on overwrite.** The same stats counters did `count++`/`bytes +=` on
  every `put`, treating overwrites as inserts. Rapid's main write pattern is re-`put`ting the *same*
  session id, so counts/bytes grew without bound (1 real record reported as ~65 after a minute). If
  you must track counts, either diff against a known key set or just call IndexedDB's native
  `count(store)` on demand (cheap, exact, no drift) — don't hand-roll an insert-only counter.
- **Prefer native cheap primitives over hand-maintained caches.** `navigator.storage.estimate()`
  (total usage/quota) and `IDBObjectStore.count()` (record count, no data loaded) are both cheap and
  always accurate. Reach for them before building a `_stats`/manifest side-table. File sizes for a
  management UI come free from the already-stored `FileRecord.size`.
- **`geomSamplesAlong` vs `geomLineSegments` — two different samplers** — Both put points evenly along a whole line, but they aren't interchangeable. `geomLineSegments(coords, spacing)` emits points exactly `spacing` apart along the path, carrying the leftover across vertices, and leaves a remainder at the end: right for markers, and for rope labels, whose `scaleX` math assumes exactly that spacing between points (they take the same steps from `RopePath`, which can start anywhere on the line). `geomSamplesAlong(coords, dist, step)` divides the line's length evenly into `ceil(length / step)` intervals, so the points are at most `step` apart and both ends get one: right for conflation, which must test the whole line. (Rope labels once used `geomCoverageBoxes`, the sampler before it, and text on roads of many short segments squished.)
- **`SpatialSystem` needs a secondary feature→box index when one item spans many boxes** — `PixiLayerLabels` keeps `_featureBoxes: Map<FeatureID, Set<BoxID>>` alongside the spatial caches. `SpatialSystem` is domain-agnostic and only provides bbox→item lookup; it has no way to answer "which boxes belong to this feature?" without scanning the whole cache. When a single logical entity is covered by N boxes (rope labels, avoid boxes), you need this secondary index locally.
- **`SpatialSystem` cache names collide across long sessions** — `clearCache('labels')` wipes everything in that spatialID. Don't share a single spatialID between the label layer and anything else; keep cache names scoped to the layer that owns them.
- **`replaceMovedVertex` angle test needs original, not current, positions** — When a moved way connects to an unmoved way at multiple shared endpoints (e.g. a U-shaped driveway joining a road at both its endpoints), the "prev/next" neighbours on the unmoved way may themselves be moving. Reading their *current* (post-move) positions for the ~180° straight-line check tilts the apparent angle and triggers spurious shape-preserving vertex insertions. Always use pre-move (`_cache.startLocal`) positions for the angle test; use current positions for the path-length comparison that determines insertion order.
- **d3-polygon centroid is numerically unstable for small features at large coordinates** — The shoelace formula accumulates x*y cross-products (~1e13), subtracts pairs (~1e7 difference), and accumulates centroid terms (~1e14 magnitude). For z16 world coordinates and small geometry, this causes catastrophic cancellation and produces centroids far outside the geometry bounds. Fix: translate points to center them near origin before calling d3-polygon functions, then translate results back. `GeometryPart` (`modules/lib/`) computes its products in local space for this reason.
- **TaginfoService `_clean()` strips `debounce` from params** — When migrating `doRequest = params.debounce ? debouncedVersion : directVersion`, capture `shouldDebounce` BEFORE calling `_clean()`. The same pattern applies to OsmWikibaseService.
- **`scheduler?.debounce()` silently drops calls** — Optional chaining on the scheduler means the debounced function never fires if scheduler is absent. Fix: `if (shouldDebounce && scheduler) { scheduler.debounce(...) } else { request() }`. Only matters for service request paths; UI render deferrals are safe to no-op.
- **A closure per lazy value, per object, is not lazy about memory** — `GeometryPart` wrapped each derived product in a memoizing closure and an accessor defined on the instance: thirteen of them, 2.3 KB for every part, to avoid computing things most parts never need. Getters on a class with a field per product cost a pointer each.
- **cel-js's AST positions leave out brackets at a node's ends.** `node.start` and `node.end` of
  `!(a == b)` stop before its `)`, and of `(a) || (b)` start after its `(`, so cutting a formula's
  text at a node's range gave parts that didn't parse (`Expression.conjuncts()`, fixed Dec 18 with
  `withBrackets`). To check code that cuts source text by AST range, parse each piece again and
  compare the serialized ASTs, over many shapes of formula (37 here).
