# Dataset Flow

How a third-party dataset moves through Rapid, from a file or a service to an edit in OSM. Each box
below belongs to a system with a design doc of its own; this doc is the one picture of all of them,
in the order the data meets them, the way an ETL tool draws a job.

> **Status:** The flow as built (Dec 2026). [Join](#join-is-a-stage-of-its-own) is apart from
> matching since Dec 2: a line joins at its ends and where it crosses, each by a switch. The
> [Dataset Settings screen](#the-settings-screen-follows-the-flow) is a flow chart of these stages
> since Dec 2, with one panel for each. [Clean](#clean) is a stage since Dec 3.

## The flow

```
  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌───────────┐  ┌──────────────────────┐  ┌─────────┐
  │ 1 Source │─▶│ 2 Load   │─▶│ 3 Clean  │─▶│4 Transform│─▶│5 Match ▶ Triage      │─▶│ 6 Join  │
  │ a file,  │  │ parse,   │  │ merge    │  │ source    │  │ is it the same thing │  │ what the│
  │ a URL, a │  │ give IDs,│  │ points,  │  │ fields →  │  │ as something in OSM? │  │ new part│
  │ service  │  │ index    │  │ drop tiny│  │ OSM tags  │  │                      │  │ connects│
  └──────────┘  └──────────┘  └──────────┘  └───────────┘  └──────────────────────┘  │ to      │
                                                                 ▲                  └────┬────┘
                                                                 │ the accepted way is   │
                                                                 │ OSM data now: match   ▼
  ┌──────────┐   ┌──────────────────────────────┐                │ again           ┌─────────┐
  │ 9 Upload │◀──│ 8 Accept                     │────────────────┘                 │ 7 Filter│
  │ changeset│   │ accept (an edit) or ignore;  │◀─────────────────────────────────│ what's  │
  │ + sources│   │ undo puts it back            │                                  │ shown   │
  └──────────┘   └──────────────────────────────┘                                  └─────────┘
```

The stages are named as the Dataset Settings screen names them (Bryan, Dec 2 2026: one simple verb
each). Until then this doc called Transform "Map", Filter "Review" and Accept "Act", and the screen
called Transform "Data Mapping" and Match "Conflation" (which means more than matching). The code
keeps its names: the transforms are a dataset's `dictionary` (`RapidDataDictionary`), and matching
is done by `ConflationSystem`.

| # | Stage | The question it answers | Done by | Set up in |
|---|---|---|---|---|
| 1 | **Source** | Where does the data come from, and who may change its definition? | `RapidSystem` (the catalog), `RapidDataset` | Add Dataset, the catalog, `datasets=` assets; Dataset Settings: Source |
| 2 | **Load** | What are the features, what is each one called, where is it? | `RapidDataset.setupCustomDatasetAsync()` or the dataset's service; `SpatialSystem` holds the result | (nothing to set: the ID field is picked when the dataset is added, see `rapid-system.md`) |
| 3 | **Clean** | Is its shape fit to use? Is it too small to keep? | `geoCleanFeature()`, as `RapidDataset._gotData()` loads each feature | Dataset Settings: Clean |
| 4 | **Transform** | What would this feature's tags be in OSM? | `RapidDataDictionary.applyTransforms()` (where it's heading: [`transform.md`](transform.md)) | Dataset Settings: Transform |
| 5 | **Match → Triage** | Is it the same thing as something that's mapped? All of it, or only stretches? | `ConflationSystem` | Dataset Settings: Match |
| 6 | **Join** | Where does a new piece connect to what's mapped? | `actionRapidAcceptFeature`, with the fixes of two validators: almost junction for its ends, crossing ways for where it crosses. `ConflationSystem` says what a run joins where it was cut from a longer line | Dataset Settings: Accept, a switch for each (`conflation.joinEnds`, `joinCrossings`) |
| 7 | **Filter** | What does the mapper see and select? | `PixiLayerRapid`, `UiRapidInspector` | Dataset Settings: Filter ("Show features that are already mapped") |
| 8 | **Accept** | Add it or skip it? | `UiRapidInspector`: accepting is `actionRapidAcceptFeature`, ignoring is an edit that only says so (`rapid_ignore_feature`). `EditSystem` keeps both in the history, and `RapidSystem` reads what was acted on from there | Dataset Settings: Accept (its two switches apply whether or not the dataset is matched) |
| 9 | **Upload** | What goes to OSM, and what does the changeset say about where it came from? | `UploaderSystem` | |

The details of each stage are in [`rapid-system.md`](rapid-system.md) (1, 2, the acted-on records of
8), [`data-ids.md`](data-ids.md) (the IDs of 2), [`conflation-system.md`](conflation-system.md) (5, 6,
and what 7 draws), [`edit-system.md`](edit-system.md) (8) and
[`uploader-system.md`](uploader-system.md) (9). Clean (3) is below.

## What the picture leaves out

**It's a loop, not a pipeline.** A batch ETL job runs each stage once over all the data. Here stages
5 to 8 run again for a feature whenever the OSM data near it changes: an accepted way is OSM data from
that moment, so its neighbors are matched against it and join it. Undo takes the way out, and they
come back as they were. Nothing after stage 4 is kept with the dataset; it's computed from the
dataset and the graph, and thrown away when either changes.

**Nothing is transformed in place.** Transform doesn't rewrite the loaded features. The transform is
applied when a stage needs the tags: at Match (the rules' source conditions, `sameKeys` and the
preset are all about the transformed tags) and again at Accept (the tags the new way gets).
(Clean is the other way around: it changes the features' shapes as they're loaded, so changing it
loads the data again. See [Clean](#clean).) So changing
the transform changes what matches, without loading the data again. (What that does to features that
were already accepted is an open question in `rapid-system.md`.)

**Match and Join are computed in one pass, and Join is carried out at Accept.** Where a line is
cut depends on what matched, and where the cut joins depends on the way that matched there, so
`ConflationSystem` works both out together and puts the joins on each new piece (`LineRun.startJoin`,
`endJoin`). They become nodes only when the piece is accepted. (Where a piece crosses a way is the
exception: that's found when it's accepted, by the validator that would report the crossing.)

**Not every dataset takes every box.** Match works on features that are `GeoJSONData`, which is
how files and Esri's datasets load. The MapWithAI datasets arrive as OSM entities in a graph of
their own, already matched on a server, and go from Load straight to Filter. Lines, polygons
(buildings) and points (addresses, things of a kind) are matched. Only lines are joined: a polygon
or a point is new or already mapped as a whole.

**Load makes the features a slice at a time** (Dec 4 2026). Measured with a county's building
outlines (a 448 MB GeoJSON file, 440,099 buildings, ID field `OBJECTID`), loaded from the database
at startup, Rapid used to freeze for 8.5 s: 1.2 s to parse the file, 3.7 s to key the features,
0.7 s to split and clean them, 2.7 s to make their data and 1.0 s to index them. Now:
- `featureKey` hashes a feature only when the hash is needed: when there's no ID value, or a
  repeated one. The keys are the same.
- `_gotData` makes each `GeoJSONData` with the part it was given, instead of copying it (`adopt`).
  Most of what making one cost was the copy.
- `_gotData` makes the features as `SchedulerSystem` has time, 4 to 12 ms a tick, and adds each
  slice to the cache, so they appear on the map as they're made. The buildings take 3.1 s, in 178
  slices of about 2,500, and while they stream in no frame takes longer than 74 ms. Only the parse is
  still a long task (0.8 to 1.8 s).
- `setupCustomDatasetAsync` says how far it has got (`onProgress`), and the Add Dataset screen shows
  it as a progress bar. Closing the screen stops the load, and forgets what was loaded and stored.
- A load that's started while another is going stops the other one (`cancelLoad`, which deleting the
  dataset calls too). The stopped load's promise rejects with an `AbortError`.
- At startup there's no spinner: the data streams in.

### Memory (measured Dec 4 2026; built the same day)

(Here a *frame* is a coordinate frame, as in `GeometryPart`: the same shape in another coordinate
system. A part has three: `orig` in WGS84, `world` in Web Mercator at z16, and `local` relative to an
origin near the shape, where the renderer draws. Not the renderer's frames.)

The 448 MB file's 440,096 buildings took 1.13 GB, about 2.6 KB each; 880,192 took 3.8 GB of the tab's
4.4 GB. Measured on 81,713 of them in Chrome (heap after a GC, per building; a building has 7.8
points and 28 properties):

| What a building holds | Bytes |
|---|---|
| A `GeoJSONData`, as it's loaded | 2,179 |
| - its `props.geojson`, the parsed feature | 742 (properties 305, coordinates about 400) |
| - its `Geometry` | 1,237 (4 `Extent`s 444, 2 flat rings 388, the part and its frames about 400) |
| - the data element and its props | about 200 |
| Its item in the spatial cache (the rest of the 2.6 KB) | about 400 |
| More, once it has been drawn (local flat rings, surrounding rectangle, inradius) | +1,424 |
| More, once conflation has looked at it (world flat rings, pole of inaccessibility, area) | +833 |

So a building that has been drawn and matched takes about 4.4 KB, and those caches are never
dropped: panning over the whole county would add about 1 GB. And the coordinates are kept three
times: nested in the GeoJSON, flat in the original frame (both longitude and latitude), and flat
in the world frame.

What could be done, the most first:
1. **Make a part's frames when they're first read.** `GeometryPart.update()` makes the world frame
   (flat rings, extent, origin) and the local frame (and its extent) for every feature as it's
   loaded. The spatial cache only needs the world extent, which is the original extent projected
   (Web Mercator keeps its corners). About 500 bytes a building that's never drawn. It's code that
   OSM ways use too, so `test/unit/lib/graph_model.test.js` covers it.
2. **Drop the caches that can be worked out again, when a feature leaves the view.**
   `AbstractPixiLayer` destroys a feature that has gone unseen for a while; that's when its data's
   derived products (local flat rings, surrounding rectangle, pole of inaccessibility) could go,
   keeping the core data. That bounds the +1.4 KB and +0.8 KB to what's near the view. (They're
   replaced, not changed: a renderer that still holds an array keeps it.)
3. **Keep the longitudes and latitudes once.** Accepting reads `geoms.orig`, not the GeoJSON, so
   `props.geojson` could keep only the properties, with `asGeoJSON()` making the geometry from the
   original frame when it's asked for. About 400 bytes. Vector tiles, Mapillary's and Kartaview's
   sequences and others read `props.geojson` too, so this could start with the datasets' data.
4. **Share repeated property values.** Of the sample's 2.3 million values, 127,000 are different;
   keeping one string for each took the properties from 305 to 216 bytes. A `Map` while loading.

1, 3 and 4 together would take a building as it's loaded from about 2.2 KB to about 1.1 KB, and 2
keeps what drawing and matching add from growing without end.

**Built, 1 and 2** (Dec 4 2026):
- A LineString's or Polygon's part makes only its world extent with it (`GeometryPart.worldExtent`),
  and its world and local frames the first time either is read. `Geometry` builds its extent from
  the parts' `worldExtent`. A building as loaded went from 2,179 to 1,791 bytes; the 440,096
  buildings and their cache items from 1.13 GB to 826 MB.
- `GeometryPart.trim()` (and `Geometry.trim()`) forgets the frames, what came from them, the coverage
  boxes and the original GeoJSON form. `AbstractPixiLayer` destroys a feature that has gone unseen for
  a while; when that was the last of its data's features, `_trimData()` is called, and
  `PixiLayerRapid` trims a dataset's `GeoJSONData` (not MapWithAI's OSM entities, whose geometry
  belongs to their graph). A building that was drawn and matched, then trimmed, is back to 1,806
  bytes (from 3.6 KB). After loading, 4,767 of the buildings had frames (the ones near the view);
  after panning 40 screens east, 860.

**Built, 3 and 4** (Dec 4 2026):
- A `GeoJSONData` can be `compact` (`GeoJSONProps.compact`): once its `Geometry` is made, its
  `props.geojson` keeps the feature with `geometry: null`, and `asGeoJSON()` makes the geometry from
  the parts' original coordinates when it's asked for (the measurement card, for one). A compact copy
  that isn't given new GeoJSON keeps its shape. `RapidDataset` makes its features compact; services'
  data isn't (vector tiles, the photo services' sequences and others read `props.geojson`).
- A load keeps one string for each property value that repeats, up to 100,000 different values of up
  to 64 characters: 0.66 µs a feature (0.3 s of the buildings' load, about as much as loads vary by).
- The 440,096 buildings and their cache items: 525 MB, from 826 MB after 1 and 2, and 1.13 GB before
  (about 1.2 KB a building, from 2.6 KB).

### A GeoJSON file is read as a stream, in a worker (Dec 4 2026)

`Response.json()` can't read a file over about 512 MB (2²⁹ characters): it fails with "Unexpected
end of JSON input". And parsing the 448 MB file was the last long task of a load (0.8 to 1.8 s).

A prototype in Chrome, on the same 448 MB file (and on a 896 MB file of the buildings twice):

| | Main thread | Longest on the main thread | Wall |
|---|---|---|---|
| `Response.json()` on the main thread, as it was | 1.3 s | 1.3 s | 1.3 s |
| A worker parses each feature and posts batches of objects | 1.48 s | 197 ms | 2.9 s |
| A worker posts each batch's text, and the main thread parses it | 0.93 s | 134 ms | 1.4 s |
| A worker transfers each batch's bytes (500 features), and the main thread parses it | 0.97 s | 36 ms | 1.2 s |
| The same, on 896 MB (`Response.json()` fails on it) | 1.9 s | 41 ms | 2.4 s |

The worker walks the file's bytes as they're read (`blob.stream()`), keeping track of depth and
strings, so it never builds one big string. It finds the top-level `"features"` array, and copies
each feature's bytes into a batch, `[f,f,…]`. Posting parsed objects is the slowest: the main thread
rebuilds every object in the message, which cost more than parsing the whole file there (the OSM
loader learned the same, see `packElements.ts`). Bytes are transferred, not copied, and parsing 500
features takes about 1 ms, which fits in a slice.

How it's built (planned, then built the same day):
1. **`GeoJSONStreamSplitter`** (`modules/data/parsers/`): takes the file's bytes a chunk at a time and
   gives back batches of whole features, as the bytes of a JSON array. It doesn't depend on a worker,
   so it's tested directly, with the input cut at every byte: a key, a string or an escape across
   chunks, `"features"` only at the top level, members after the array, a BOM, multi-byte UTF-8. A
   file that isn't a FeatureCollection (a lone Feature or geometry) is kept whole and parsed as now,
   and GPX and KML stay as they are (they need an XML parser, and are usually small).
2. **Worker listeners** next to `RapidDataset` (`RapidDataset.worker.ts`, with a barrel for
   `modules/lib`): open a stream on a `Blob` (from the `DatabaseSystem`; it's passed by reference) or
   a URL (the worker fetches it and reads `response.body`), give back the next batch, and close it.
   Without a worker (tests, a CLI) the same listeners run on the main thread; they still read a
   chunk at a time.
3. **Affinity in `WorkerSystem`**: a stream's state lives in one worker, so every request about it
   must go there. `dispatch()` takes an `affinity` key: the first request with a key picks a worker
   (round-robin, as now), and the rest with that key go to the same one, until it's released. No job
   needed this before: every one so far was a single request. With two workers, two datasets that
   load at once (the county's buildings and its trails) are read side by side.
4. **Pull, not push**: the main thread asks for the next batch while it makes the features of the ones
   before (up to `QUEUE_AHEAD` batches wait, so the worker and the main thread work at the same time).
   If the main thread falls behind, the worker waits, so batches don't pile up in memory. Stopping a
   load closes its stream.
5. **`RapidDataset`** feeds the batches to the slices it already has, in the file's order, so the
   keys are the same as before; `detectIDField` waits for the first 1,000 features. The whole-file
   path (GPX, KML, not a FeatureCollection) becomes one batch through the same code.
6. **Progress** counts the bytes read against the file's size, so the Add Dataset screen's bar
   fills while the file is read ("Loading features: 375,500"), instead of sweeping.

One thing the plan missed: at first each batch got a scheduler task of its own, so the 448 MB file
took 16.7 s at startup (500 features a frame). Now a few batches wait in a queue (`QUEUE_AHEAD`), and
a slice goes on from one into the next.

Measured in Chrome, after it was built:
- Loading the 448 MB file after startup takes 4.7 s, as before, but the first buildings are on the
  map after 20 ms instead of 1.6 s, and the longest frame is 89 ms instead of 1.6 s.
- At startup, the buildings start to show at 2.3 s, and the only long frames left are NSI's steps.
- An 896 MB file (the buildings twice) loads through the Add Dataset screen: 880,192 features in 15.5
  s, with no frame over 124 ms. It took 3.8 GB of the tab's heap.

What it doesn't change: memory (see "Memory" above).
The URL path fetches in the worker directly, so `NetworkSystem` doesn't count or time that request.

## Clean

Built Dec 3 2026 (Bryan: "it kind of belongs on a 'clean' step before transform"). The data that
agencies publish has flaws that no later stage should have to work around. The first one found: an
ODOT sidewalk in Albany (`17173_1`) that heads southwest ends in a segment 8 mm long that points due
east. Conflation looked across that segment's direction at the line's last sample (see "A sample
looks across the segment it's on" in `conflation-system.md`), and accepting the line would have put
the jog in OSM, where the close nodes validator flags two points on a path closer than 10 cm.

Three settings (`RapidDataset.clean`, `CleanSettings` in `modules/geo/clean.ts`):

| Setting | Default | What it does |
|---|---|---|
| `mergeMeters` | 0.1 | A point of a line or a ring closer than this to the point kept before it is merged into it. A line's ends stay where they are (lines of a network meet there; the point before the last end goes instead). A line shorter than this keeps its two ends, and a ring that would have fewer than 3 corners is kept as it is. |
| `minLineMeters` | 0.2 | Lines shorter than this are left out. |
| `minAreaMeters` | 0.04 | Areas smaller than this, in square meters, are left out (400 cm², 20 cm by 20 cm). |

- **Merging is on by default, at the close nodes validator's distance** for paths (`pathDist`).
  In the ODOT sidewalks it changes 961 of 16,451 lines and takes out 1,011 points; in the
  crossings, 23 of 1,283 lines.
- **Leaving out tiny features is on by default** (Bryan, Dec 3 2026: in a demo that day, ODOT's
  sidewalk segments of a few centimeters kept coming up). Lines under 20 cm and areas under 400 cm²
  are flaws in the data, not things to map. The limits stay low, for the same reason that conflation
  keeps stubs (see "Except for stubs" in `conflation-system.md`): some short edges are real, like a
  connector to a curb ramp that carries the ramp's tags. In the ODOT sidewalks 581 of 16,451 lines
  are under 20 cm (394 under 10 cm, 1,441 under 1 m); in the crossings, 4 of 1,283. The numbers may
  change.
- **The defaults are `DEFAULT_CLEAN`**, which every `RapidDataset` starts from, whichever screen
  makes it. A dataset that was saved with its own settings keeps them.
- **It happens as the data loads, after each feature gets its ID** (`featureKey` hashes the raw
  feature when there's no ID field), and a part of a multi-part feature keeps its number when
  another part is left out. So changing the settings doesn't change any ID, and what the user
  accepted or ignored still finds its feature. A line's accepted stretches are fractions of its
  length, which merging changes by millimeters.
- **Changing the settings loads the data again** (`setupCustomDatasetAsync`, from the screen's OK).
- **Leaving features out by a condition** (`leaveOut`, Dec 11 2026): conditions on a feature's
  source fields in CEL, like the Transform step's f(x) (see [`transform.md`](transform.md)). A feature
  that any of them is true for is left out as it loads, after it gets its ID, so the others keep
  theirs. Each condition says how many of the features loaded now it would leave out, and is
  written in the Transform step's rule editor.
- **The features left out are kept, without their shapes** (`RapidDataset.excludedFeatures`,
  `VectorTileService.excludedFeatures`, Dec 19 2026), and the Clean step tries its rules on them
  too. Without them, a saved rule found nothing to exclude in the data it had excluded already:
  `source.Phase != "Existing"` on the Montgomery County trails said 86 of 1,939 until it was
  saved, then 0 of 1,853. A file's are kept by part and piece, as the loaded ones are counted, so
  the total is what loads without the rules. A vector tile service keeps one for each feature of
  its loaded tiles, from the worker, which sends a feature it leaves out with its properties only.
  Environment shows them after the loaded ones.
- **Data that Rapid loads itself is cleaned, and so is an ArcGIS server's** (Dec 23 2026), where
  `EsriService` makes each feature's `GeoJSONData`. When the settings change, it forgets the
  dataset's data and loads it again (`_syncClean`).
- **A vector tile service's only leaves features out.** A
  vector tile service (Overture) can't merge points or measure sizes, since its tiles cut the shapes
  up, but it leaves out features by the conditions in the worker that prepares each tile's features:
  every piece of a feature has all of its properties. When the conditions change, the source starts
  over (`VTSourceOptions.leaveOut`). For Overture's places in downtown Seattle,
  `double(confidence) < 0.7` and `operating_status == "permanently_closed"` leave out 6,760 of 21,679.
- **Cutting lines by stretch** (`cutByStretch`, Dec 11 2026): fields that give values for stretches of a
  line (Overture's `subclass_rules`) cut it into pieces, each named by its stretch, with only its own
  values (see "Step 5" in [`transform.md`](transform.md)). A vector tile source cuts a line once it's
  complete.
- **MapWithAI's data isn't cleaned:** it arrives as OSM ways that share nodes. The step isn't available for it.
- **The user may clean a dataset that they don't manage, but not split its lines** (Bryan, Dec 23
  2026; see "What the user can change" in [`rapid-system.md`](rapid-system.md)). Leaving features out changes
  only what they see. A split makes new IDs, so what they accepted or ignored would be forgotten.
- **Later, maybe:** points that repeat (the same address twice), lines that double back on themselves,
  and rings that cross themselves.

**The screen** (Dec 18 2026, Bryan's design) is three cards side by side, like the Transform step's,
in the order the step does them:
- **Geometry Cleanups:** the three numbers above. For a dataset from tiles they're locked, with a
  note in the card that says why.
- **Exclude Rules:** the conditions (`leaveOut`), in a table like the Transform step's rules: the
  fields each reads, its f(x), and how many of the loaded features it excludes, with links to add
  one or remove them all. The formula editor's test says whether the feature shown is excluded, and
  whether each part of the rule (its top-level `&&`s) holds, in green or red with ✓ and ✗, as the
  Match step's does.
- **Line Splitting:** a switch, "Split lines where their values change along them"
  (`cutByStretch`), for every field that has values for stretches. While it's off, the card says
  which fields of the loaded data have them.

The screen says "exclude", not "leave out" or "filter" (Bryan: the Filter step, after matching, is
the one that filters). The exclude rules keep their setting's name (`leaveOut`), since it's saved.
"Split" on the screen is "cut" in the code (`cleanCutByStretch`); conflation's "cut" is something
else, at a change of status along a line.

**Line Splitting is a switch** (Dec 18 2026), not a list of fields or a table of formulas that say
where to split: it may only matter to Overture's roads, since no other source with values for
stretches of a line is known.

## Join is a stage of its own

Matching and joining ask different questions:

- **Matching is about identity:** is this sidewalk the *same thing* as that way? If so, don't add it.
- **Joining is about the network:** this sidewalk is new. What that's already mapped may it *connect
  to*? A sidewalk is not a crossing, a path or a flight of steps, and it connects to all three.

Until Dec 2 2026 joining had no settings. A line's end joined a target that a *matching* rule would
allow, within that rule's `sameDist`. Of a matching rule's conditions, joining already ignored two
(`samePreset`, `sameAngle`), and a third gave wrong answers for it:

- `sameKeys: ['highway']` means the same `highway` *value*, so a footway never joins a `path`, a
  `cycleway` or `steps` that it ends at.
- A rule that says "a crossing is never the same as a sidewalk" (`sameKeys: ['highway', 'footway']`)
  also stops the crossing joining the sidewalks at its ends.

**Measured before the change** (Albany, Dec 2 2026, the ODOT sidewalks and crossings, 937 lines
where OSM was loaded). Of 1,067 line ends that aren't on an already-mapped stretch:

| Within 3 m of the end | Ends | |
|---|---|---|
| Nothing | 853 | |
| A way with the same `highway` value | 136 | could join |
| Only another path-like way | 8 | 4 `cycleway`, 4 `path` (two OSM ways); never joined |
| Only a road | 69 | 40 `service`, 16 `tertiary`, 7 `residential`, 6 `secondary`; over half of them more than 2 m away |
| Only something else | 1 | a canal |

So "the same key, any value" is the wrong fix: it would join about nine times as many ends to roads
as to paths, mostly sidewalks that stop beside a driveway or run along a street. Joining wants a list of
what the source's network is.

### What joins what

Built Dec 2 2026, as a table of join rules per dataset; the same day the table became two switches,
and what may connect to what stopped being a dataset's to say. The details and the reasons are under
"Joining" and "Accepting and joining" in [`conflation-system.md`](conflation-system.md), and what was
measured in section 12 of [`conflation-system-log.md`](conflation-system-log.md).

```ts
interface ConflationSettings {
  showMatched: boolean;
  rules: ConflationRule[];   // matching: when a source feature is the same thing as a target
  joinEnds: boolean;         // joining: an end of a new line connects to a line of its own network
  joinCrossings: boolean;    // joining: a new line connects to the ways that it crosses
}
```

- **Ends join their own network**, from the highway classes in `osm_rulesets.json5`: a path-like
  line joins path-like lines (`highway` in `var(path_highway_values)`), and a road joins roads (the
  major and minor values), within 3 m. A source that's neither (a stream, a power line, a line with
  no mapping yet) joins nothing. The almost junction validator's fix makes these when the line is
  accepted (since Dec 2; `ConflationSystem` found them before).
- **Crossings are the crossing ways validator's.** Its own fix makes the node where a new line
  crosses a way, for every crossing it can fix, so a join and the validator can't disagree about
  it. This is the join that connects a crossing to the street it crosses, and a sidewalk to the
  driveways along it. Only the poweruser autoconnect used to add it.
- **How far an end reaches is separate from `sameDist`.** They were both 3 m because they were the
  same field. One is how far to the side a way may be and still be the same sidewalk; the other is
  how far a mapper would drag an end to connect it.
- **`sameKeys` means only "the same thing" again.**
- **An end joins what the line arrives at, not what it runs along.** This wasn't in the proposal:
  the first build showed it. With a wider list of what may be joined, a line can lie beside
  something it may join and isn't (around Albany, sidewalks drawn along shared paths that OSM has
  as cycleways), and each piece was tied to it at both ends: 203 joins to ways with another
  `highway` value on 4,614 lines, 160 of them along the way. With the test there are 48, to ways
  the lines arrive at.
- **Where a new piece meets an already-mapped stretch (a cut) needs neither switch:** it joins the
  way that matched there.
- **The validators make the joins** (Bryan, Dec 2): crossing ways where a line crosses, almost
  junction at its ends, with the finder that was the conflation's (see "Joining, what's next" in
  `conflation-system-log.md`, and "Where this is heading" in [`validation-system.md`](validation-system.md)).
- **Later, a point that belongs on a line** (a kerb or a crossing node joins the way it's on) is a
  join too. It has no home yet.

### The settings screen follows the flow

Built Dec 2 2026, from Bryan's mockup: the screen had become one long page (details, conflation
switches, two tables of rules, the data mapping table), in an order that wasn't the flow's.

```
  Dataset Settings   ODOT Sidewalks                                          ✕
  ───────────────────────────────────────────────────────────────────────────
  Data Flow
  ┌────────┐  ┌─────────┐  ┌───────────┐  ┌────────┐  ┌──────────┐  ┌──────────────┐
  │ Source │─▶│ Clean   │─▶│ Transform │─▶│ Match  │─▶│ Filter   │─▶│ Accept       │
  │ a URL  │  │ Merges  │  │ 3 rows    │  │ 1 rule │  │ New only │  │ Ends, cross. │
  └────────┘  └─────────┘  └─────▽─────┘  └────────┘  └──────────┘  └──────────────┘
  ───────────────────────────────────────────────────────────────────────────
  Transform                                    (the chosen step's panel:
  what the step is for, its settings,           only this part scrolls)
  and what each column means
  ───────────────────────────────────────────────────────────────────────────
                    [ OK ]   [ Cancel ]            [ Delete Dataset ]
```

- **A box for each stage that a user sets up**, with an arrow from each to the next
  (`UiRapidDatasetFlow`). Load and Upload have nothing to set per dataset, and Join is set up in
  Accept: to a user it's part of what adding a feature does, though it's computed with the match.
- **Choosing a box shows that step's panel under the chart.** There's one panel at a time, and only
  it scrolls. The boxes are a tab list (arrow keys, Home and End), and the panel a tab panel.
- **Each box says how its step is set up** in a few words ("3 rows", "Off", "New only"), is drawn
  dashed when the step does nothing as it's set up (Match turned off, nothing filtered out), and
  gets a warning mark when something typed into it can't be saved. OK is disabled then; pressing it
  anyway goes to the step that needs fixing, since that panel may not be the one showing.
- **Each panel has room to explain itself**: what the step is for, under a table what its
  columns and choices mean, and under a switch what it does. That was the point of breaking the screen up.
- **The steps know about each other only through the screen.** Filter and Accept say so when Match
  is turned off (there's nothing known to be mapped, and nothing is joined), and Accept when there
  is no Transform (nothing can be accepted).
- **Nothing is saved until OK**, for every step at once. Each step keeps a working copy.
- **No counts in the boxes** (Bryan, Dec 3 2026). An ETL tool shows how many rows left each box,
  and it was an open question whether this chart should. But Match can only judge a feature where
  OSM data is loaded, and the whole map never is: of the 15,868 ODOT sidewalks, 10,461 were
  "unknown" at the time. A count that changes with what's loaded would mislead. (Source, Clean and
  Transform don't depend on it: all 15,868 features take 24 ms to transform, and 0.7 s to match.)

The code is one component for each part: the screen (`UiRapidDatasetSettings`), the chart, a base
class for a step (`UiRapidDatasetStep`) and the six steps (`UiRapidDatasetSource`, `…Clean`, `…Transform`,
`…Match`, `…Filter`, `…Accept`), and Match's table of rules
(`UiRapidRulesTable`). Each of a rule's sides is a geometry and a condition in CEL
(`highway in ["footway", "path", "steps"] && foot != "no"`).

**Six boxes fit in one row, without scrolling** (Dec 3, when Clean was added; Bryan didn't want a
horizontal scroller). The widest words are a box's summary ("Ends, crossings", 89 px), so a box
needs 148 px with its icon. The screen is wider than other modals (`calc(100% - 60px)`, at most
1100 px), the arrows are shorter, and where the chart is narrower than 1050 px the icons step
aside (a container query), which leaves the words room down to a screen about 860 px wide. Below
that a summary is cut short with an ellipsis.

**Where the build differs from the mockup:**
- *Source is the first box.* The mockup kept the dataset's details above the chart, always in view.
  They are about 220 px tall, and with the heading, the chart and the buttons that left 157 px for
  the step's panel in a window 720 px tall (the e2e test's, and close to a 13-inch laptop's): less
  than the panel's minimum, so the whole screen scrolled. As a step, the details cost nothing while
  another step is open, and the flow starts where the data does. The dataset's name is in the
  heading, so it's always in view.
- *Filter has one switch for now*, "show features that are already mapped". Filtering on tags
  (only the sidewalks of a dataset, say) would go here.
- *Accept has two switches*, for a new line's ends and for where it crosses. It had the Joining
  table for a few hours (Bryan had wondered about "checkboxes for which validators to run when
  data is accepted", which is where this is heading: see `validation-system.md`).

**Match shows a feature, the rules, and what they make of it** (Dec 22, a prototype). It was one card
of rules, and a dataset whose rules could match nothing looked like one whose rules worked. Bryan's
own TIGER roads had only a `name`, so the roads rule, which needs a `highway`, applied to none of 512
features, and nothing said so. Now it has three columns, as Transform does:
- *Source Data*: one of the loaded features, its `source` and `tags`, the ones in view first (the map
  is loaded around them). A tag that a rule reads and the feature doesn't have is listed too, as
  "(no tag)".
- *Match Rules*: each rule says how many of the loaded features it can apply to (Applies To), from the
  parts of its formula that don't need a candidate (`ConflationSystem.sourceTester`). If that's none
  for every rule, a note says so, and names the tags that no feature has.
- *Match Preview*: whether the feature is new, mapped, or partly mapped, what it matches, and which parts of
  each rule it passes. It's compared with the map as it is, by the rules as they are on the screen
  (`ConflationSystem.previewFeature`), and nothing is kept.

Match reads the tags from the Transform step as it is on the screen, saved or not. (Before, the rule's
editor read the saved ones.) The Formula Editor's Test Result says the same of a rule before any
candidate's tags are typed in, where it was empty.

## Open questions

- **Should a sidewalk's crossings of roads be on by default?** Bryan, Dec 2: a path that joins a
  road is a per-dataset choice, and for the ODOT data it's off for the sidewalks and on for the
  crossings. For *ends* that's how it is: no default rule joins an end to a road (tried around
  Albany with "an end joins a road within 3 m": 140 sidewalk ends join a road, 103 of them a
  `service` road, and 33 of 402 crossing ends are pulled a median 2.4 m onto a road beside them).
  For *crossings* the default is on for both datasets, because of what the validator says
  otherwise: of 349 accepted lines, 44 sidewalks cross a road with no node (41 a driveway), each
  one a warning. A dataset turns all of its crossing joins off with the Accept step's switch; it
  can't say "crossings of paths only" anymore. (Bryan, Dec 2, on the default: sidewalks should join
  only paths at their ends, and every highway that they cross.)
- **Where a schema of the dataset's own fits.** A dataset that isn't in OSM's vocabulary (Overture
  places) wants Transform to say what kind of thing a feature is, not only its tags. See "What kind
  of thing a feature is" in `conflation-system.md`.
