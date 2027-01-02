# Rapid System Design

`RapidSystem` (`modules/core/RapidSystem.ts`) manages Rapid's **datasets**: third party data that a
user can review and add to OpenStreetMap. It keeps the catalog of datasets, tracks which ones the
user has added to the Rapid menu and enabled, and works out which features the user has already
accepted or ignored.

This system is older than the design docs. This doc started in October 2026, when datasets
became a collection that config files can define, and records where it's heading from here.

> **Status:** Config files can define datasets (see [`config-system.md`](config-system.md), and `dataset.schema.json`),
> and the user's custom datasets, with their data mapping and conflation settings, are kept in
> `DatabaseSystem`. External features and pieces of lines have stable IDs (see "Feature IDs").
> Next: export and import of a dataset definition (see
> [`settings-system.md`](settings-system.md), Layered Settings v2, Step 4).

## What it owns

- **The catalog** (`catalog: Map<DatasetID, RapidDataset>`) of every dataset Rapid knows about, and
  their `categories` (free-text keywords used to filter the catalog UI).
- **The menu lists:** `addedDatasetIDs` (on the Rapid menu) and `enabledDatasetIDs` (checked, so
  drawn on the map). `datasets` is the added subset of the catalog.
- **Accepted and ignored features** (`acceptIDs`, `ignoreIDs`). These are recomputed from the edit
  history on every `stablechange`, from the `rapid_accept_feature` and `rapid_ignore_feature`
  annotations, so undo, redo and restoring a session all keep them right. From them it also gathers
  the **acted ranges** of each line (`actedRanges(dataID)`): which stretches the user accepted or
  ignored, so conflation can leave those out (see "Feature IDs" below).
  Backups from before data IDs (Rapid 2.x) record a MapWithAI feature by its bare entity ID
  (`w-123`), with no dataset (an ignore record has no sources either), so a bare ID matches that
  local ID in any MapWithAI dataset (`isAcceptedOrIgnored`). Esri's old IDs came from a counter
  and can't be matched.
- **The lookup tables** (`tables: Map<TableID, RapidLookupTable>`) that data mappings use
  (`lookup(tables.road_types, source.road_type)`, see [`transform.md`](transform.md)), which formulas
  read as `tableRows` (see [`formula-system.md`](formula-system.md)). Rapid's own come from
  config files (a `tables` block beside `datasets`: Overture's categories are in `rapid_datasets`).
  The user makes theirs in the Transform step, and they're kept in the `DatabaseSystem` `tables`
  store; one with the ID of Rapid's own takes its place (`isUserTable`), and deleting it brings
  Rapid's back. A table belongs to no one dataset: any mapping can use it. `saveTableAsync` and
  `deleteTableAsync` emit `tablechange`, and conflation matches the datasets that use the table
  again. `renameTableAsync` saves one of the user's tables under a new ID, deletes the old one, and
  renames it in the rules of the user's datasets that look up in it.
- A few odds and ends: the task boundary (`setTaskExtentByGpxData`), and whether the user has had
  power-user mode on this session.

Events: `datasetchange` (datasets added, removed, enabled, or the catalog changed, with the IDs of the ones that
were replaced or taken out of the catalog), `loadchange`
(a dataset's data started or stopped failing to load, with its ID), `tablechange`
(a lookup table saved, deleted or replaced, with its ID) and `taskchanged`.

## Where datasets come from

The catalog is built in layers, each able to replace or delete what the earlier layers defined:

| Layer | Defined by | Data loaded by | User can change | Saved in |
|---|---|---|---|---|
| 1. Services | `MapWithAIService`, `EsriService`, `OvertureService` (`getAvailableDatasets()`) | The service | Color, `clean` (but not line splitting), `conflated`, the conflation rules | `DatabaseSystem` `datasets` store (`changes`) |
| 2. Config files | `rapid_datasets` (public domain datasets), `config=`, or `ConfigSystem.merge()` | The service if `serviceID` is set, otherwise Rapid, from `sourceUrl` | Color, `clean` (but not line splitting), `conflated`, the conflation rules | `DatabaseSystem` `datasets` store (`changes`) |
| 3. The user | `UiRapidAddDataset` (a dropped file, or the URL of a file or an ArcGIS server) | Rapid, from `sourceUrl` or `sourceFileID`, or `EsriService` for a server | Everything but where it comes from; can delete | `DatabaseSystem` `datasets` store |

`ConfigSystem` merges layers 1 and 2 (see [`config-system.md`](config-system.md)). `RapidSystem` gives it the services'
datasets, and makes the catalog from the `datasets` it has in the `'*'` scope, with the user's on top, if no
file uses the same datasetID. For the format, see API.md, "Rapid Datasets". Only the walkthrough's dataset, which is
`hidden`, isn't in the config, so that no file can take it away.

### Two independent flags: `custom` and `serviceID`

- **`custom`: who owns the definition.** `true` only for datasets the user added themselves. They can
  edit or delete those. What they can change of the others is below.
- **`serviceID`: who loads the data.** If set, that service loads it. If not, Rapid loads the file
  itself (`RapidDataset.setupCustomDatasetAsync()`, despite the name) into the dataset's spatial cache,
  a slice at a time (see "Load makes the features a slice at a time" in `dataset-flow.md`), and
  `PixiLayerRapid` draws it from there.

These are independent. Datasets from config files are `custom: false`, with or without a `serviceID`.
A custom dataset can have a `serviceID` too: the user's own ArcGIS server (below). Another OSM-like API
to conflate against could be next ("Custom datasets backed by a service" in the backlog).

### What the user can change (Dec 23 2026)

`RapidDataset.managedBy` says what defines a dataset, if it isn't the user: its `assetID` if a config file
does, or else its `serviceID`, for the ones that a service lists (`getAvailableDatasets`). It's `null` for
the user's own, whatever loads them. The settings screen names it ("managed by Esri", or "by Rapid" for
Rapid's own file), and locks these for a managed dataset (Bryan's design):

| Step | Locked |
|---|---|
| Source | Everything but the color |
| Clean | Line Splitting |
| Transform | Everything |
| Match, Filter, Accept | Nothing |

So the user can leave out what they don't want to see, and say how the data is matched and joined, but
not change its fields or what they become.

What a service can't do is another matter: MapWithAI's data isn't cleaned at all, and shapes from
vector tiles aren't (`canLeaveOut` and `canCleanShapes` on the services say so).

### The user's own ArcGIS server (Dec 22 2026)

The user enters the URL of any public `…/FeatureServer` or `…/MapServer` on the Add Dataset screen,
and checks which of its layers to add. `EsriService` loads them by tile, as it loads the ArcGIS group's
datasets. The first one tried was the Census Bureau's TIGERweb.

- **The layers make one dataset**, with one data mapping and one set of match rules (`sourceLayers`).
  All of TIGER's roads are three layers (primary, secondary, local) with the same fields. For layers
  that have nothing to do with each other, the user adds the server twice.
- **The server and its layers don't change** once the dataset is added, like a file's URL. The Source
  step shows them.
- **The ID field** is one of the usual names, if every layer has it and a sample of the features have
  values that are all different. Otherwise it's the server's own row number (`objectIdField`, or the
  field of type `esriFieldTypeOID`, since a MapServer's layers don't name theirs). For a file,
  `OBJECTID` is the first choice. Here it's the last, because a server may number its rows again when
  the data is published again. TIGER's roads have an `OID` of the Census Bureau's own.
- **Only public servers.** A login would mean keeping a token in the browser, unencrypted. A query in
  the URL is dropped, and a token with it.
- **Layers for zoomed-out maps are marked.** Six of TIGERweb's ten layers are the same roads for
  smaller scales. A layer's `maxScale` tells: past 1:18,056 (about zoom 15) it's no use for editing.
- **What a MapServer needs that a hosted FeatureServer doesn't:** `inSR=4326`, or it finds nothing in
  the box. The ArcGIS group's datasets give the same answer with or without it.
- **A server isn't asked for tiles where it has nothing** (Jan 1 2027). TIGERweb has the roads of the United
  States, and it was asked for them in Serbia too. No dataset or server says where its data is in a way that
  settles it, so there are two checks (`EsriService._isWorthLoading`), for each layer:
  - **The box that the layer says it has** rules out the tiles outside of it. For 195 layers in the ArcGIS
    group, none of these boxes was too small, but 143 were far too big. One in a projection that Rapid
    doesn't know is ignored.
  - **Once a tile has nothing, the server is asked about its partition**, the tile at zoom 6 (5.6° wide) that
    holds it: is there even one feature there? If not, no more tiles are loaded in that partition, until the
    data is cleared. An error, or no answer in 10 s, rules nothing out.
  - **The tiles don't wait for that answer.** Asking first was tried, and it held up real data: a large box
    can take a server much longer than a tile (over 6 s and 0.2 s, for the buildings of Chester County, PA).
    Of 168 such questions where there is data, 25 took more than a second. This way, they aren't asked there
    unless a tile is empty.
- **Errors come with a status of 200** and an `error` in the body. The screen says what's wrong (a
  login, an old server without GeoJSON, no layers, no answer). While the map is in use, a server that
  fails is asked again later, not on every frame (see [When data can't be loaded](#when-data-cant-be-loaded-jan-1-2027)).
- **Asking about the whole dataset can be slow.** TIGERweb took 36 s to give the first 1,000 of the US
  local roads, and gave no extent in 60 s. By row number (`OBJECTID<=1000`) the sample took 0.3 s. The
  extent gets 3 s, and then it's the one that the layer says it has, which can be far too big (a
  county's buildings in Utah say they reach from the Pacific to Germany).
- **A sample is loaded first, wherever it is** (`loadSampleAsync`): the first 500 features, from all of
  the layers together, become part of the dataset before its settings open, so there's something to
  set up Transform and Match with. The rest loads by tiles, near the map. Moving the map to the data
  didn't work for TIGER: its extent reaches around the world (Guam, the Aleutians), so every place
  looks like it's in the data, and its center is in Algeria. "Load some data" does the same for any
  Esri dataset, and the map stays where it is.
- **The description and thumbnail are filled in.** The description is the server's own, as plain text
  (or the layer's, if one of several was chosen). The thumbnail is one of Rapid's, by what the
  features are; files get one the same way. A server may have its own (`/info/thumbnail`), but
  TIGERweb's is a blank map with the names of states on it.

`RapidSystem` hands each dataset on the menu to its service (`registerDataset`), so a config file can
define a dataset on a server the same way.

**Tried at Winona, Mississippi:** 351 TIGER roads load. With the roads rule at 10 m, about 190 of them
are already mapped, about 120 look new, and the rest run out of view.

`assetID` records which config file defined a dataset, if any.

### Datasets that a config file enables (Jan 2 2027)

A city's config file, or an app, can start Rapid with its dataset ready to use (`"enabled": true` in the definition,
`RapidDataset.enabledByDefault`). It's added to the menu and checked, next to the datasets that the user saved.

- **It isn't saved.** When the config file is gone, so is the dataset.
- **Until the user changes it.** When they check, uncheck, add or remove it, its ID goes in the setting `rapid.chosenDatasetIDs`, and from then on the
  saved lists say how it is. Those lists only have what's on, so without this Rapid couldn't tell "turned off" from "never seen".
- **`dataset_ids=` counts over it,** as it does over the saved lists: the link says exactly which datasets to show.
- **It works the same while Rapid runs,** when a file with it is loaded or merged.

### The datasets that Rapid ships (Dec 22 2026)

`data/rapid_datasets.json5` defines well-known datasets, so that users don't have to set them up
(Bryan's idea). The first four are of the United States:

| Dataset | Data loaded by | Its tags come from |
|---|---|---|
| TIGER Roads | `EsriService`, the Census Bureau's TIGERweb | `MTFCC`, and the parts of the name, by tables |
| NHD Streams and Canals, NHD Lakes and Wetlands | `EsriService`, the US Geological Survey | `FCODE`, by the table on the OSM wiki |
| NAD+ Addresses | `VectorTileService`, one PMTiles archive | They're OSM tags already |

- **They're Rapid's, not the service's.** The settings screen says "managed by Rapid"
  (see "What the user can change").
- **TIGER's names are written in full by code, not by abbreviation.** Every part of a name has a code
  (`SUFTYP`), and the Census Bureau lists what each stands for. So `Ave` is Avenida or Avenue, and `St`
  is never Saint, with no guessing. A type that has no abbreviation isn't in the table: the formula takes it as it is.
- **NHD is two datasets**, since a dataset has one ID field and one mapping, and the fields of its
  layers are written differently (`fcode`, `FCODE`).
- **NAD+ has no IDs**, so its points are named by a hash of their contents ("Points without an ID"
  in `vector-tiles.md`).
- **NHD streams match within 20 m.** Of 98 streams that could be tested in four places (West
  Virginia, Corvallis, the Catskills, Houma), 14 matched at 10 m, 26 at 20 m, and 29 at 30 m.
- **NHD was retired in 2023**, and the OSM wiki says not to import it. Its description says to check it
  against imagery. Its successor (3DHP) is on the same server, with other fields.

## Lifecycle

- **`initAsync`:** waits for the config files (`config.loadedAsync()`), and reads the user's custom datasets and tables
  from `DatabaseSystem` (`_readDatasetRecordsAsync()`, `_readTablesAsync()`). The records are kept in
  memory, so the rest of startup stays synchronous. Then it makes the tables and the first catalog.
- **`startAsync`:** starts the services, and merges their datasets into the config, below everything else. Then:
  1. `_makeCatalog()`: the config's datasets, in order.
  2. `_setupDatasetLists()`: the added and enabled lists, from `dataset_ids=`, or from settings and the datasets that the config enables.
  3. `_loadDatasetSettings()`: applies the saved colors, and creates the user's custom datasets.
  4. `_datasetsChanged()`: tidies the lists, starts any loading that's needed, and emits
     `datasetchange`.
- **`configchange`:** makes the tables and the catalog again, if they're what changed, and applies the settings. A dataset
  that's new in the catalog is shown if the url or the saved lists name it. None of this is saved as the user's choice.
- **`hashchange`:** `dataset_ids=` is applied to what's in the catalog. If `config=` changed too, `configchange` does the rest later.

`_makeCatalog()` doesn't read the user's custom datasets. It carries them over from the catalog
it's replacing; `_loadDatasetSettings()` is what creates them the first time. A dataset keeps its instance, and the data it
has loaded, until its item in the config changes. Then its data is forgotten (`RapidDataset.unload()`), because the one that takes its place
has the same ID, and would show it.

## When data can't be loaded (Jan 1 2027)

On this day Overture's server refused all of its releases, and Rapid showed nothing where the data should be. Now a
load that fails is tried again, and the Rapid menu says so under the dataset's name. `DatasetLoads` keeps
track of what failed for one dataset. Whatever loads the data has one for each dataset: the service
(`getLoads(datasetID)`), or the `RapidDataset` for data that Rapid loads itself. `RapidDataset.loadProblem`
is what the menu shows.

- **It doesn't load anything itself.** The Rapid layer asks for each dataset's data on every frame, and
  the loader asks `DatasetLoads.begin()` before each load. When a retry is due, `DatasetLoads` asks for a frame. So
  a dataset that's turned off isn't tried, and neither is one while the map is zoomed out too far.
- **The waits** are 5 s, then twice as long each time, up to 2 minutes. Each tile has its own. Tiles that are
  out of view are forgotten, so the menu says what's wrong with the data in view.
- **There's no limit to the retries,** since an outage can last all day and a request for a tile is small. A file from a URL is
  the exception: it's all of the data each time, and the file itself may be what's wrong. After 5 retries
  the menu says that the data couldn't be loaded.
- **A request that ran out of time counts as failed,** and one that was cancelled doesn't.
- **A PMTiles archive needs a new reader** to try again: the library's keeps a header or directory that it
  couldn't read as a failure for good (`forgetIfFailed` in `VectorTileService.worker.ts`).
- **Overture falls back to the release before,** if the latest can't be read or has no archive for a theme. On Jan 1
  both were refused, so only the message helped. It doesn't fall back if the catalog is fine and the
  archive it names can't be read.

## URL parameters

- `config=`: config files, which can have datasets (read by `ConfigSystem`).
- `dataset_ids=`: datasetIDs to enable. If present, it takes the place of the saved lists (and what the config enables), until the user changes
  which ones are enabled. Then Rapid takes it out of the url. An ID that isn't in the catalog is ignored, until a config file brings it.
- `poweruser=true`: remembered for the session (`hadPoweruser()`). The poweruser features apply only
  while it's there (see "Poweruser features" under Decisions).

## Feature IDs

Accepted and ignored IDs are saved in the edit history, which is saved with the edit session. So each
external feature must get the same ID every time its data loads, or a restored session would show
features the user already dealt with. The same IDs are used everywhere: in the spatial cache, the
selection, the edit history, and conflation.

These are data IDs (see [`data-ids.md`](data-ids.md)): the dataset's ID is the spatial ID, so the
feature's `id` is just the part after the first colon, and its `dataID` is the whole thing.

- **A feature from a file:** `${datasetID}:${key}`, or `${datasetID}:${key}:${part}` for the parts of
  a multi-part feature, which is split into single parts. Set in `RapidDataset._gotData`, with
  `featureKey` (in `modules/data/dataID.ts`).
  - `key` is the value of the dataset's ID field (`RapidDataset.idField`), if the feature has one. The
    assumption is that it holds a stable ID from the data's publisher. Its `:` and `,` are replaced
    with `_`, so it can't look like a part number or split a URL's `id=`.
  - The ID field is picked when the dataset is added (`detectIDField`, Dec 4 2026): the first of the
    usual names (`OBJECTID`, `OID`, `FID`, `GlobalID`, `GUID`, `id`, `_id`, without case) that each
    of the first 1,000 features has, with a value of its own. Only those names: another field that
    happens to differ on every feature (a name, an address) may change when the data is updated. The
    whole file isn't checked first (that took 0.3 s for 440,099 buildings); a value that repeats
    further on is handled like any repeated value (below).
  - Otherwise `key` is a hash of the feature's geometry and properties (`utilHash53` of
    `utilStableStringify`, so the order of keys doesn't matter). It's the same each time the same
    feature loads, in any order, and changes only if the feature itself changes.
  - A repeated ID value gets the hash added (`7.k3j9x`); a repeat of that, or an exact duplicate
    feature, gets a counter (`.1`, `.2`).
- **An Esri feature:** `${datasetID}:${layer}-${objectid}`, since object IDs are only unique within a
  layer. A dataset on the user's own server has the value of its ID field in place of the object ID,
  and a feature with several parts is split and numbered, as a file's is. Esri data is kept as GeoJSON and converted to OSM when accepted, like a file's.
- **A MapWithAI feature:** `${datasetID}:${entityID}`, with the server's entity IDs (`fbRoads:w-123`).
- **A piece of a line:** `${datasetID}.pieces:${key}@${start}-${end}` (`pieceID` in
  `ConflationSystem`), where `start` and `end` are the stretch it covers as fractions of the line's
  length, rounded to about 10 cm along the line (4 decimals up to 1 km, more for a longer line, so a
  range always survives the round trip). This follows the linear referencing that Overture uses
  (`between: [start, end]`). Pieces are the runs that conflation cuts a line into (a partly mapped
  line, or a whole line trimmed to its joins, `@0-1`), and the user can accept or ignore each one. A
  line with no length has no pieces. They're kept in their own `SpatialSystem` cache, which
  conflation empties and fills again after each edit.
- **Acted ranges.** `actedRanges(dataID)` reads the ranges back out of the accepted and ignored IDs
  (`parsePieceID`; a whole feature's ID covers `[0, 1]`) and merges them. Conflation leaves these
  stretches out of a line's runs, matched runs included. Without this, an accepted piece came back
  as "already mapped" when `showMatched` was on, since it now matches the way it was accepted as.
  "Already mapped" should mean it was in OSM, not that the user just added it.

What can still change an ID:
- **A piece's ID changes when its run's ends move**, for example when the user accepts the run next to
  it and the line is matched again. The acted ranges carry over, so the user doesn't see it.
- **Without an ID field, a feature's ID changes if the feature changes** in the data. It shows up
  again as new, which is probably right.

### Decided: the ID field doesn't change (Dec 4 2026)

The ID field used to be the data mapping's `isID` row, which the user could change in Dataset
Settings. Changing it loaded the data again with new IDs, and what they had accepted or ignored was
still in the edit history (and in a saved session) under the old ones: ignored features came back,
and accepted ones were left to conflation to find. Rewriting the history's IDs was considered and
rejected: a saved session from before the change would still have the old ones, and so would the
decisions that should outlive a session (below).

So the ID field is the dataset's own (`idField` in its definition), picked when it's added, and it
doesn't change. The Source step shows it, and the Transform step's ID? column only shows which row it
is. To key a dataset another way, the user adds it again. Picking it while
adding also means the data loads once: before, the first load hashed every feature, and choosing the
ID field in Dataset Settings loaded it all again.

### Later: accept and ignore that outlive the edit session

Today, accepted and ignored IDs live only in the edit history. After the user uploads their changes,
the history is cleared, so features they ignored come back in the next session. (Accepted ones are
in OSM by then, so conflation hides them, but they come back too where conflation is off.) That has
always been accepted, but with stable feature IDs and `DatabaseSystem`, Rapid could remember them.

How it should feel:
- **Within a session, nothing changes.** Ignoring a feature is an edit in the history, and `RapidSystem`
  remembers its ID. Undoing the ignore draws the feature again, and `RapidSystem` forgets the ID.
  The history stays the source of truth while the user is editing (see
  [`edit-system.md`](edit-system.md)).
- **When the session ends, the decisions are kept.** On a successful upload (and maybe when the user
  discards their edits but wants to keep their decisions), the accepted and ignored IDs from the kept
  history are added to a per-dataset record in `DatabaseSystem`. Features in that record stay hidden
  in later sessions.

Things to decide when this is built:
- Where the record lives: a field on the dataset's record in the `datasets` store, or a store of its own
  (a dataset can have many thousands of IDs).
- How the user gets a feature back later: a "show ignored features" switch, or "forget my decisions"
  in the dataset settings.
- IDs that stop matching: a feature without an ID field gets a new ID if its data changes, so an old
  decision just stops applying.

## Decisions

- **Datasets are a collection, not settings.** A dataset with its data mapping and conflation rules is
  an item in the `datasets` collection of a document, and config files already handle documents
  (layers, `null` deletes, embedding apps supplying their own). This replaced saving the full
  definition as dozens of flat settings keys, which all synced to the OSM account. See the vocabulary
  in [`settings-system.md`](settings-system.md) (documents hold settings, collections and state).
- **`addedDatasetIDs` / `enabledDatasetIDs` are state.** They still live in `SettingsSystem` until
  settings v2 moves state out.
- **A config file can replace or delete a service's dataset.** That's what an embedding app needs to
  hide datasets that don't apply to its users, the same way it can delete imagery today.
- **A dataset that Rapid loads itself loads its data only where the map shows it** (Dec 4 2026,
  Bryan: the Rapid menu had datasets in Lansdale, PA and in Albany, OR, and only the ones near the map
  are worked with). It loads once it's enabled, the map is zoomed in far enough to show its data (z12,
  `PixiLayerRapid`'s `MINZOOM`, unless it's small: see below), and the view reaches its `extent` (`RapidDataset.loadIfInView`, which
  the layer calls on every frame, the way it asks a service for tiles). Once loaded, its data stays.
  This replaced loading every custom dataset at startup, and a config file's datasets once added.
  - **Where a dataset is:** a load learns its extent, and a custom dataset saves it with its
    definition (`toJSON` writes `extent`), so the next session knows before loading it. A config file
    can give one in the definition. A dataset whose extent isn't known yet loads wherever the map is,
    once. Esri's datasets have their ArcGIS item's extent, and MapWithAI's and Overture's cover the
    world; services load by tile anyway.
  - **Measured at Lansdale:** the county's buildings and trails load, and Albany's ODOT sidewalks and
    crossings don't (they load when the map moves there). Reloaded at z10, nothing loads until the map
    zooms in.
  - **A small dataset shows at any zoom** (Dec 28 2026). Bryan loaded the 16,624 Chevron stations in the US
    from All the Places, and couldn't find them: at the zooms where Rapid showed points (16 and up)
    there's rarely one in view. A dataset that Rapid loads itself, with up to 20,000 features
    (`RapidDataset.isSmall`), now has no lowest zoom, for its points either (`PixiFeaturePoint.minZoom`).
    A load learns the `featureCount`, which is saved with the definition like the extent, so the next
    session loads it while the map is still zoomed out. Until the count is known, z12 applies.
    All of them in view, at zoom 4.3, pan at 60 fps on the M4 (the longest frame after a move was 0.2 s),
    also with matching on.
  - **It goes by the dataset's total,** not by what's in view, so that features don't come and go as
    the map pans. A service's dataset is never small: Rapid has only the tiles that were in view. It
    shows from z14 (the numbers are in `vector-tiles-log.md`, section 7).
  - **OSM's data loads from z15,** so further out nothing is matched: what's already mapped shows too,
    and can be accepted without seeing what's there.
  - A load from a URL that failed is tried again 5 times, and one of a file the user dropped isn't
    (see [When data can't be loaded](#when-data-cant-be-loaded-jan-1-2027)). Changing a dataset's
    settings loads it again only if it was loaded (or loading).
- **A user dataset whose datasetID an asset also uses** is hidden while that asset is loaded, but
  its saved definition is kept, since the asset may not be loaded next time.
- **What the user saved about a dataset is one record** in the `DatabaseSystem` `datasets` store,
  `{ id, updatedAt, dataset?, changes? }`, written by `saveDatasetSettings()`:
  - `dataset`: the whole definition of a custom dataset the user added, from `RapidDataset.toJSON()`
    (the asset file shape plus `id`, in plain JSON types, including the data mapping and the
    conflation settings).
  - `changes`: the user's changes to a dataset from a service or a config file: its color,
    `conflated`, and `conflation` (the whole rules object). `_loadDatasetSettings()` applies them
    over the definition. A record whose dataset isn't in the catalog right now is kept.
  - A record can have both, when the user's own dataset shares a datasetID with an asset's dataset.

  This is the "user's changes to collection items" from settings v2, decided field by field (a
  changed field replaces the definition's). Without `DatabaseSystem` (a CLI, some tests), these last
  for the session only. Deleting a custom dataset goes through `deleteCustomDatasetAsync()`, which
  also deletes its stored file.
- **No migration from the old `rapid.custom.*` or `rapid.dataset.*` settings.** That storage never
  shipped, so the user sets those datasets up again; `fromJSON` only takes plain JSON types.
- **The conflation rules of every dataset can be changed**, including datasets from services, whose
  server-side conflation is buggy and being shut down. `conflated` is the on/off switch: the user
  can switch it off to see the raw data, then on again to see the result of the rules.
- **Poweruser features apply only while poweruser mode is on** (Dec 1 2026). The user's choice for
  each feature is a `poweruser.*` setting (`allowLargeEdits`, `tagnosticRoadCombine`, …), set in
  `UiRapidPowerUserFeatures`. Code that has such a feature asks
  `isPoweruserFeatureEnabled(featureFlag)`, which is the setting and `poweruser=true` together. It
  doesn't read the setting.
  - Before, the settings themselves were meant to be absent while poweruser mode was off: the modal
    moved them to `poweruser.was.*` and back when the URL changed. Since August 2026 it only did
    that while it was open, so it never did, and every feature a user had once turned on stayed on
    without `poweruser=true`. (Found when autoconnect, since retired, was changing ways accepted
    in a tab that wasn't in poweruser mode.)
  - Moving them can't work now that they sync to the user's OSM account: a browser with poweruser
    mode off would remove them, the removal would sync, and the user's other browsers would lose
    them while in poweruser mode. So the settings stay put, as the user's choices, and
    `poweruser.was.*` is retired.

## Next

1. **Export and import a dataset definition** as a config file, so a team can
   share a dataset with its data mapping and conflation rules. (Settings v2, Step 4.)
2. **Restore the selection after a restart.** With stable IDs, Rapid could come back up with the same
   external feature (or piece of a line) selected.
3. **Accept and ignore that outlive the edit session** (see "Feature IDs" above).
4. **Custom datasets backed by a service:** ArcGIS servers are done; what's left is in the backlog.

## Known rough edges

- `RapidSystem` declares several members with field initializers, unlike the codebase convention
  (initialize in the constructor). The new members follow the convention.
- The file-loading code in `RapidDataset` (`setupCustomDatasetAsync` and helpers) is copied from
  `PixiLayerCustomData` and `VectorTileService`, and says so. It only handles single files
  (`.geojson`, `.json`, `.gpx`, `.kml`), not vector tile URLs.
- The task boundary and power-user tracking don't really belong to datasets.
