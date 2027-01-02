This file documents efforts toward establishing a public API for Rapid.

## URL parameters

Rapid supports many URL parameters, listed below.
When constructing a URL to Rapid the parameters should appear in the
[fragment](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment)
part of the URL. For example: `https://rapideditor.org/edit#<param1>=<val1>&<param2>=<val2>…`

By convention Rapid expects these parameters to look like:
- simple strings, for example  `thing=true`
- comma-delimited lists, for example: `thing=one,two,three`
- comma-delimited k|v pairs, for example:  `thing=foo|bar,fizz|buzz`
(other list delimiters, such as '/' or ';', are generally accepted)

Note that values are first passed through
[`decodeURIComponent()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/decodeURIComponent).
URL-encoding is therefore optional but can be used to encode URL-unsafe characters.
- `thing=%23one%2C%23two`   (same as `#one,#two`)
- `thing=val%7Chttp%3A%2F%2Fexample.com`  (same as `val|http://example.com`)

Rapid remembers the user's choices (layers, filters, imagery, datasets) in its settings.
A URL parameter overrides those settings for that session only, without replacing them:
a link can show different layers, and the user's own layers are back the next time they
start Rapid without it.  (The choices the user makes while using the link are still saved.
Some things are only ever for the session: `poweruser=true`, the photo filters, the MapRoulette
challenges, and the 3D map.)

The URL is mostly for starting Rapid a certain way.  Rapid only writes `map`, `id`, `photo` and
`detection` into it as you go.  The other parameters stay in the URL as the link had them, until what
you see no longer matches them (you change the layers, the imagery, the filters, …): then Rapid takes
them out.  Taking one out of the URL yourself leaves things as they are.  (`locale` and `rtl` override
what Rapid picks automatically, so taking one of those out goes back to that.)

### Initial only (these params take effect at init time)
* __`assets`__ - Where to load Rapid's own files from, as `assetID|url` pairs separated by commas.
  Each file takes the place of Rapid's file with that assetID.  (To add presets, styles, imagery or datasets, or
  change some of them, use [`config=`](#customization) instead.)<br/>
  _Example:_ `assets=editor_layer_index|https://example.com/imagery.json`<br/>
* __`comment`__ - Prefills the changeset comment. Pass a URL-encoded string.<br/>
  _Example:_ `comment=CAR%20crisis%2C%20refugee%20areas%20in%20Cameroon`
* __`hashtags`__ - Prefills the changeset hashtags.  Pass a URL-encoded list of event
  hashtags separated by commas, semicolons, or spaces.  Leading '#' symbols are
  optional and will be added automatically. (Note that hashtag-like strings are
  automatically detected in the `comment`).<br/>
  _Example:_ `hashtags=%23hotosm-task-592,%23MissingMaps`
* __`presets`__ - A comma-separated list of preset IDs. These will be the only presets the user may select.<br/>
  _Example:_ `presets=building,highway/residential,highway/unclassified`
* __`quality=low`__ - Draw the map without antialiasing, at one canvas pixel per CSS pixel (blurrier on
  a high-DPI screen, but less work for the GPU). For testing on weak hardware.<br/>
  _Example:_ `quality=low`
* __`renderer`__ - Force the renderer to use one of: `canvas`, `webgpu`, `webgl1`, or `webgl2` (the default).
  Note that the 'canvas' and 'webgpu' options are considered experimental.<br/>
  _Example:_ `renderer=webgpu`
* __`source`__ - Prefills the changeset source. Pass a URL-encoded string.<br/>
  _Example:_ `source=Bing%3BMapillary`
* __`validationDisable`__ - The issues identified by these types/subtypes will be disabled
  (i.e. Issues will not be shown at all). Each parameter value should contain a URL-encoded,
  comma-separated list of type/subtype match rules.  An asterisk `*` may be used as a wildcard.<br/>
  _Example:_ `validationDisable=crossing_ways/highway*,crossing_ways/tunnel*`
* __`validationWarning`__ - The issues identified by these types/subtypes will be treated as warnings
  (i.e. Issues will be surfaced to the user but not block changeset upload). Each parameter value
  should contain a URL-encoded, comma-separated list of type/subtype match rules.  An asterisk `*`
  may be used as a wildcard.<br/>
  _Example:_ `validationWarning=crossing_ways/highway*,crossing_ways/tunnel*`
* __`validationError`__ - The issues identified by these types/subtypes will be treated as errors
  (i.e. Issues will be surfaced to the user but will block changeset upload). Each parameter value
  should contain a URL-encoded, comma-separated list of type/subtype match rules.  An asterisk `*`
  may be used as a wildcard.<br/>
  _Example:_ `validationError=crossing_ways/highway*,crossing_ways/tunnel*`
* __`walkthrough=true`__ - Enter the walkthrough automatically upon startup.


### Responsive (you can change these anytime and Rapid will respond to the change)

#### Selecting Features
* __`id`__ - A comma-separated list of what's selected.  An OSM node, way or relation is the character
  'n', 'w', or 'r', followed by its OSM ID.  Other data is `<source>:<id>`, e.g. a Rapid dataset's
  feature (`fbRoads:<id>`) or a note (`osm-notes:<id>`).  The layers that draw what's selected are turned on (and a
  Rapid dataset's feature turns on its dataset).  OSM entities and notes that aren't loaded yet are
  downloaded, and the map moves to show what's selected if it isn't in view.  Other data is selected
  when it loads, so it must be in view (with `map`).<br/>
  _Example:_ `id=n1207480649`<br/>
  _Example:_ `id=w123,fbRoads:abc,osm-notes:2`<br/>
  Here are some of the sources.  The easiest way to get a feature's ID is to select it in Rapid and
  copy `id=` from the URL.

  | Source | `id=` | Selects |
  |--------|-------|---------|
  | OpenStreetMap | `n<id>`, `w<id>`, `r<id>` | A node, way, or relation |
  | `osm-notes` | `osm-notes:<noteID>` | An OSM note |
  | `maproulette` | `maproulette:<taskID>` | A MapRoulette task |
  | `keepright` | `keepright:<errorID>` | A KeepRight issue |
  | `osmose` | `osmose:<uuid>` | An Osmose issue |
  | `geoscribble` | `geoscribble:<id>` | A GeoScribble drawing |
  | `custom-<hash>` | `custom-<hash>:<id>` | A feature in the custom data from `data=` (the hash is of its URL or WKT) |

  Each Rapid dataset is a source too, named by its datasetID (the same ID that `dataset_ids=` takes),
  and selecting one of its features turns the dataset on.  Some of them:

  | Dataset | `id=` |
  |---------|-------|
  | Facebook Roads | `fbRoads:<id>` |
  | Microsoft Buildings | `msBuildings:<id>` |
  | Overture Places | `overture-places:<id>` |
  | Overture Buildings | `overture-buildings:<id>` |
  | TomTom Roads (from Overture) | `overture-tomtom-roads:<id>` |
  | United States Addresses (Esri, from the USDOT National Address Database) | `e75b56f13b404d7d8b47ef8be1c619ec:<layer>-<objectID>` |
  | New Zealand Buildings (Esri, from LINZ) | `ef9136b079e24bbfb432be9bbdd246ff:<layer>-<objectID>` |

  An Esri dataset's ID is its item ID on ArcGIS Online
  (see [ArcGIS for OpenStreetMap](https://www.esriurl.com/ArcGIS4OSM)).
  An Overture feature's `<id>` is its GERS ID. A piece of a road that Rapid cut where its values
  change along it has the stretch it covers after it, as fractions of the road's length:
  `overture-tomtom-roads:<id>@0.105-0.929`.
  Photos aren't selected with `id=`; use `photo=` and `detection=`.

#### Map and Rendering
* __`background`__ - The value of the `id` property of the source in Rapid's imagery list,
  or a custom tile URL. A custom URL is specified in the format `custom:<url>`, where the URL can
  contain the standard tile URL placeholders `{x}`, `{y}` and `{z}`/`{zoom}`, `{ty}` for flipped
  TMS-style Y coordinates, and `{switch:a,b,c}` for DNS multiplexing.<br/>
  _Example:_ `background=custom:https://{switch:a,b,c}.tile.openstreetmap.org/{zoom}/{x}/{y}.png`
* __`disable_features`__ - Disables features that match the given filterID, whatever else they match.<br/>
  _Example:_ `disable_features=water,service_roads,points,paths,boundaries`<br/>
  _Available filterIDs:_
  `points`, `traffic_roads`, `service_roads`, `paths`, `buildings`, `building_parts`,
  `indoor`, `landuse`, `boundaries`, `water`, `rail`, `pistes`, `aerialways`, `power`,
  `past_future`, `others`
* __`layers`__ - A comma-separated list of the data layers to show.  The data layers not in the list are
  hidden (an empty list hides them all).  Without it, Rapid shows the layers the user last chose.<br/>
  _Example:_ `layers=osm,osm-notes,mapillary`<br/>
  _Available layerIDs:_
  `osm`, `osm-notes`, `rapid`, `maproulette`, `keepright`, `osmose`, `geoscribble`,
  `mapillary`, `mapillary-detections`, `mapillary-signs`, `kartaview`, `panoramax`, `fotoshi`,
  `streetside` (Microsoft Bing)
* __`map`__ - A slash-separated `zoom/latitude/longitude/bearing`.  Bearing is optional and can be
   specified in degrees.  (The map bearing is the compass direction that is "up").<br/>
  _Example:_ `map=18.00/47.62051/-122.34930`, `map=18.00/39.95239/-75.16361/9.5`
* __`map3d=true`__ - Shows the 3D map viewer.
* __`offset`__ - Background imagery alignment offset in meters, formatted as `east,north`.<br/>
  _Example:_ `offset=-10,5`
* __`overlays`__ - A comma-separated list of imagery sourceIDs to display as overlays

#### Photo Layers
* __`detection`__ - The layerID and detectionID of the detection to show.<br/>
  _Example:_ `detection=mapillary-signs|481941836449560`<br/>
  _Available prefixes:_ `mapillary-detections`, `mapillary-signs`
* __`photo`__ - The layerID and photoID of the photo to show.<br/>
  _Example:_ `photo=mapillary|1157313301398079`<br/>
  _Available prefixes:_ `streetside`, `mapillary`, `kartaview`, `panoramax`, `fotoshi`
* __`photo_dates`__ - The range of capture dates by which to filter street-level photos.
  Dates are given in YYYY-MM-DD format and separated by `|`. One-sided ranges are supported.<br/>
  _Example:_ `photo_dates=2019-01-01|2020-12-31`<br/>
  _Example:_ `photo_dates=2019-01-01|`, `photo_dates=|2020-12-31`
* __`photo_username`__ - The Mapillary or KartaView username by which to filter street-level photos.
  Multiple comma-separated usernames are supported.<br/>
  _Example:_ `photo_username=quincylvania`, `photo_username=quincylvania,chrisbeddow`

#### Other Layers
* __`data`__ - (or legacy name __`gpx`__) A custom data URL for loading a gpx track, vector data source,
  or URL-encoded [WKT](https://en.wikipedia.org/wiki/Well-known_text_representation_of_geometry)
  POLYGON or MULTIPOLYGON text string to render as custom data.  It stays in the URL until the
  custom data layer is turned off or other custom data is loaded, so a link can also select a
  feature in it with `id=`.<br/>
  _Example:_ `data=https://tasks.hotosm.org/project/592/task/16.gpx`<br/>
  _Example:_ `data=POLYGON((-10%2010,%20-10%20-10,%2010%20-10,%2010%2010,%20-10%2010))`
* __`dataset_ids`__ - A comma-separated list of datasetIDs to enable.
  They take the place of the ones that the user saved, and the ones that a config file enables.
  (Before October 2026 this parameter was called `datasets`.)<br/>
  _Example:_ `dataset_ids=fbRoads,msBuildings,e75b56f13b404d7d8b47ef8be1c619ec`
* __`maproulette`__ - A comma-separated list of MapRoulette challenge IDs.  Only the tasks of
  these challenges are shown, and the MapRoulette layer is turned on.<br/>
  _Example:_ `maproulette=14763,23456`

#### Legacy parameters
Older links may still use these.  Rapid reads them, but doesn't keep them in the URL.
* __`gpx`__ - The old name of `data`.  The URL keeps it as `data`.
* __`maproulette=true`__ - Turned on the MapRoulette layer.  Now: `layers=…,maproulette`.
* __`note`__ - `note=true` turned on the notes layer, and `note=<noteID>` selected a note.
  Now: `layers=…,osm-notes` and `id=osm-notes:<noteID>`.
* __`photo_overlay`__ - Turned on the photo layers it listed.  Now: `layers=`.

#### Localization
Rapid will choose a default locale based on the values suggested by your web browser
(see [Navigator.languages](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/languages)),
but you can override it here.
* __`locale`__ - A code specifying the localization to use, affecting the language, layout,
  and keyboard shortcuts. Multiple codes may be specified in order of preference.<br/>
  _Example:_ `locale=ja`, `locale=pt-BR`, `locale=nl,fr,de`

#### Customization
* __`config`__ - A comma-separated list of [config files](#config-files) to load, by their URLs.
  One file can add, replace or remove presets, styles, imagery, datasets, variables and formulas.<br/>
  _Example:_ `config=https://example.com/my_city.json`<br/>
  _Example:_ `config=https://example.com/my_city.json,https://example.com/my_project.json`
  * The files are applied in the order that they're listed, on top of Rapid's own files and an embedding app's data.
  * A file's server has to allow requests from other sites (CORS).  GitHub's raw files work.
  * Rapid waits for the files when it starts, up to 10 seconds.  It skips a file that can't be loaded or isn't
    a config file, and says so on the screen.  The browser's console says why.
  * A URL can't have a `,`, `;` or `|` in it.
  * An embedding app can turn this parameter off, with `config.allowLink = false`.

#### Advanced
* __`download_osc=true`__ - Set to `true` to enable the "download" button.
* __`poweruser=true`__ - Set to `true` to enable poweruser features.
* __`rtl=true`__ - Set to `true` for right-to-left rendering
  (useful for testing, normally RTL is controlled by the `locale` parameter).


## Customization

Rapid is designed to be highly customizable.
This requires certain parts of the Rapid code to be replaced at runtime by custom code or data.

Rapid uses a highly modular architecture.  Core components called `Systems` each have
different areas of responsibility.  When Rapid starts up, the available systems are constructed,
initialized, and started in a multi-phase process that you can hook into.

### Startup Lifecycle

The startup process is split into three phases:

1. **`prepareAsync()`** — Constructs all systems, modes, behaviors, and services.
   After this resolves, all components exist on `context.systems`, `context.modes`, etc.
   and can be configured (e.g. register assets, set properties on systems).  This is the best time to
   add your own presets, styles, imagery and datasets, with `merge()` on the `config` system.

2. **`initAsync()`** — Initializes all systems and services (loads the config files, sets up
   event listeners, establishes dependency graphs).  Implicitly calls `prepareAsync()` first.
   After this resolves, the presets, styles, imagery and datasets are there, so you can look at them and change them.

3. **`startAsync()`** — Starts all auto-start systems and services (begins network fetches,
   rendering, event dispatching).  Implicitly calls `initAsync()` first.
   After this resolves, Rapid is fully running.

Each method is idempotent — calling it multiple times returns the same promise.
Each method implicitly calls the previous phase, so you only need to call the methods
for phases where you want to insert customization hooks.

**Simple usage** — If you don't need to customize anything between phases,
you can just call `runAsync()`:

```javascript
const context = new Rapid.Context();
window.rapidContext = context;
context.runAsync()
  .then(() => console.log('Rapid is running'));
```

**Customizing between phases** — Hook into the pipeline with `.then()`:

```javascript
const context = new Rapid.Context();
window.rapidContext = context;

context.prepareAsync()
  .then(() => {
    // All systems are constructed — configure them before init
    const assets = context.systems.assets;
    const config = context.systems.config;
    assets.registerAsset('my_city', { preferred: 'https://example.com/my_city.json' });
    config.defaultAssetIDs.add('my_city');   // load this config file with Rapid's own, after them
    config.merge(myCustomData);              // or add data that you already have
    config.allowLink = false;                // ignore `config=` in the url
  })
  .then(() => context.initAsync())
  .then(() => {
    // All systems are initialized, and the config files are loaded — look at what's there, before start
    const schema = context.systems.schema;
    console.log(schema.matchTags({ amenity: 'cafe' }, 'point').id);
  })
  .then(() => context.startAsync())
  .then(() => console.log('Rapid is running with customizations'));
```


### Config Files

Rapid's presets, styles, imagery and datasets come from **config files**, which all have the same format.
The `ConfigSystem` loads and merges them.  One file can have everything that a city or a project needs, and
there are three ways to use yours:
* A link, with the `config=` URL parameter: `config=https://example.com/my_city.json`
* An app that embeds Rapid can merge data in the same format: `config.merge(myCity)`
* Or it can load a file along with Rapid's own (see `defaultAssetIDs` in the example above)

This file adds a dataset and turns it on, adds the city's aerial photos, changes how motorways look, and
removes the more detailed presets for trees:

```javascript
{
  assetID: 'my_city',            // Required: unique identifier for this file
  assetVersion: '2027-01-01',    // Optional: version string
  scopes: [{
    scope: '*',                  // for any kind of map data
    datasets: {
      "my_sidewalks": {
        label: 'City Sidewalks',
        sourceUrl: 'https://example.com/data/sidewalks.geojson',
        idField: 'OBJECTID',
        enabled: true,
        dictionary: {
          transforms: [{ order: 0, formula: '{"highway": "footway", "footway": "sidewalk"}' }]
        }
      }
    }
  }, {
    scope: 'osm',                // for OpenStreetMap data
    imagery: {
      "my_aerial": {
        id: 'my_aerial',
        name: 'City Aerial Photos',
        type: 'tms',
        template: 'https://example.com/tiles/{z}/{x}/{y}.png'
      }
    },
    styles: {
      "motorway": { casing: { color: 0x70372f }, stroke: { color: 0x0066ff } }
    },
    presets: {
      "natural/tree/*": null
    }
  }]
}
```

A file can be JSON, or [JSON5](https://json5.org/) (with comments, as in these examples).

#### Scopes

A **scope** says which kind of map data its sections are about: `'osm'` for OpenStreetMap data, or `'*'`
for any kind.  It's `'osm'` if you leave it out.  Scopes are kept apart: to replace or remove an item,
use the same scope that it's in.

#### Sections

A scope can have any of these **sections**.  Each is an object of items by their ID.

| Section | What it has | Scope |
|---------|-------------|-------|
| `datasets` | [Datasets](#rapid-datasets) that the user can add data from | only `'*'` |
| `tables` | [Lookup tables](#dataset-data-format) for the datasets' dictionaries | only `'*'` |
| `variables` | [Named values](#variables-and-var-references) for styles and formulas | any |
| `formulas` | Named [formulas](#schema-data-format) about a feature's tags | any |
| `imagery` | [Background imagery](#background-imagery) and overlays | any |
| `styles`, `selectors` | [How things look](#map-styling), and which features get which styles | any |
| `fields`, `presets`, `categories`, `defaults`, `deprecated`, `discarded` | The [tagging schema](#tagging-schema-aka-presets) | any |

#### ConfigSystem

`context.systems.config` has:
* `merge(input)` — Adds data to the config.  Merging the same `assetID` again replaces what it had before, for
  example when your app switches to another project.  It throws if the data isn't in the format above, and then
  nothing changes.
* `remove(assetID)` — Takes that data out again.  What it replaced or removed is back.
* `loadedAsync()` — Returns a promise that resolves when the files that are wanted now have been loaded and merged
* `items(scopeID, section)` — Returns what's in a section now, as a `Map` of each item's ID to
  `{ id, props, assetID, assetVersion }`.  Don't change the `props`.
* `defaultAssetIDs` — The `Set` of files that Rapid always loads.  Change it before `initAsync()`.
* `allowLink` — Set it to `false` before `initAsync()` to ignore the `config=` URL parameter
* `linkErrors` — The files in `config=` that can't be used, as a `Map` of each URL to its error
* The event `configchange` — Something changed.  Receives a `Set` of the sections that did.
* The event `linkerrorschange` — There are new `linkErrors`, or none anymore

You can call `merge()` and `remove()` at any time after `prepareAsync()`, also while Rapid is running.  The map and
the UI follow.  Replacing a dataset makes Rapid load its data again.

See [`design/config-system.md`](design/config-system.md) for how it works, and why.


### Merge Semantics

Everything in a config file follows the same merge rules:
* **Replace** — New items replace existing items that have the same ID.  The whole item is replaced:
  the properties of the two are never mixed.
* **Delete** — Setting a value to `null` deletes that item.
* **Wildcard delete** — `*` and `?` wildcards are allowed in the ID when deleting.
  For example, `"crossing*": null` deletes all IDs that start with `crossing`.
* **Ordering** — Items are processed in the order they appear in the input.

The `ConfigSystem` applies its inputs in this order, whenever they arrive, and later ones count over earlier ones:
1. Rapid's own: the datasets provided by services, then its files, then the presets made from the name-suggestion-index
2. What your code merges with `ConfigSystem.merge()`
3. The files in the `config=` URL parameter


### Variables and `var()` References

Config files can have **variables** — named values that can be used
elsewhere: with `var()` in styles, and as `vars` in formulas, which style selectors have too.
Any file can use the variables of any other:

```javascript
{
  assetID: 'my_config',
  scopes: [{
    scope: 'osm',
    variables: {
      major_road_color: 0xcf2081,
      paved_surfaces: ["asphalt", "concrete", "paved", "chipseal"]
    }
  }]
}
```

Once defined, `var(major_road_color)` as the value of a style's property resolves to `0xcf2081`.

A formula (in CEL) reads every variable by its name from `vars`:
`tags.surface in vars.paved_surfaces`.  Naming a variable that doesn't exist is an error.

Variable values can be any JSON type: string, number, boolean, array, or object.  A formula can
read inside an object, for example `vars.default_speeds.residential`, or
`vars.default_speeds[tags.highway]`.

If two variables have the same name, one in the `osm` scope is used over one in `*`, and then
the one in the later file.

Setting a variable to `null` deletes it (with wildcard support):
```javascript
variables: { "paved*": null }   // deletes all variables starting with "paved"
```


### Background Imagery

Rapid's background imagery is managed by the `ImagerySystem`.

At init time, Rapid loads its own imagery (`editor_layer_index` and `rapid_imagery`).
You can add to it, replace sources or remove them with a file in the `config=` URL parameter,
or by calling `ConfigSystem.merge(…)`.  This removes all of Rapid's own imagery:
```javascript
imagery: { "*": null }
```

Note that the "None" and "Custom" options always appear in the imagery list.

#### Imagery data format

```javascript
{
  assetID: 'my_imagery',        // required asset identifier
  assetVersion: '2026-01-01',   // optional asset version

  scopes: [{
    scope: 'osm',

    // Imagery definitions appear in an `imagery` block
    imagery: {
      "my_source": {            // add or replace an imagery source (its key is the `id`)
        id: 'my_source',
        name: 'My Satellite Imagery',
        type: 'tms',
        template: 'https://{switch:a,b,c}.tiles.example.com/{z}/{x}/{y}.png'
      },
      "old_source": null       // delete an existing imagery source
    }
  }]
}
```

#### Imagery source properties

Required:
* `id` — Unique identifier for this source, the same as its key (also used as a URL parameter, where it ignores case)
* `name` — Display name for the source
* `type` — Source type: `'wms'`, `'tms'`, or `'bing'`
* `template` — URL template with replacement tokens:
  * `{z}`, `{x}`, `{y}` — standard Z/X/Y tile scheme
  * `{-y}` or `{ty}` — flipped (TMS-style) Y coordinate
  * `{u}` — quadtile scheme
  * `{switch:a,b,c}` — DNS multiplexing

Optional:
* `description` — Longer description, displayed in a popup in the imagery list
* `overlay` — If `true`, rendered as a transparent overlay above base imagery (default `false`)
* `zoomExtent` — Allowable min and max zoom levels (default `[0, 22]`)
* `feature` — A GeoJSON Feature with a `Polygon` or `MultiPolygon` within which imagery is valid.
  If omitted, imagery is assumed valid worldwide.
* `terms_url` — URL to link to when displaying the imagery terms
* `terms_html` — HTML content for the imagery terms
* `terms_text` — Text content for the imagery terms
* `best` — If `true`, considered "better than Bing" and may be chosen by default.
  Displays with a star in the imagery list. (default `false`)


### Tagging Schema (aka "Presets")

Rapid's tagging schema is managed by the `SchemaSystem`.

At init time, Rapid loads its own schema (`id_tagging_schema`, `rapid_config`, and `rapid_schema`).  You can customize them with files in the `config=` URL parameter, or by
calling `ConfigSystem.merge(…)`.

#### Schema data format

```javascript
{
  assetID: 'my_schema',

  scopes: [{
    scope: 'osm',

    // Variables: Named values of any type, for 'var()' and for formulas (`vars`)
    variables: {
      lifecycle_words: ["abandoned", "construction", "disused", "planned", "proposed"]
    },

    // Fields: Controls shown in the user interface when editing a feature.
    fields: {
      "my_field": {         // add or update a Field
        key: "my_tag",
        type: "combo",
        label: "My Tag"
      },
      "old_field*": null    // delete all Fields matching 'old_field*'
    },

    // Presets: Feature types with associated tags and fields
    presets: {
      "amenity/custom_shop": {      // add or update a Preset
        name: "Custom Shop",
        tags: { amenity: "custom_shop" },
        geometry: ["point", "area"],
        fields: ["name", "opening_hours"],
        icon: "maki-shop"
      }
    },

    // Categories: Groups of Presets - appear in the user interface as an expandable folder.
    categories: {
      "category-custom": {       // add or update a Category
        name: "Custom Features",
        members: ["amenity/custom_shop"]
      }
    },

    // Formulas: Yes or no questions about a feature's `tags` and `geometry`, in CEL (see design/formula-system.md).
    // These are used extensively for styling and validation.
    // The ones named `filter_*` are what each of Rapid's own map filters matches.
    // (The user can change those, and add filters of their own, in the Filters pane.)
    formulas: {
      my_paved: 'tags.surface in vars.paved_surfaces',     // add or replace a formula. It can read the `variables`
      filter_paths: [                                      // a long one can be a list of its lines
        'geometry != "vertex"',
        '&& tags.highway in vars.path_highway_values'
      ],
      filter_pistes: null                                  // a filter without a formula matches nothing
    },

    // Defaults: PresetIDs/CategoryIDs that are shown by default for each geometry type.
    // (A list replaces the one that was there.)
    defaults: {
      area: ["category-custom", "amenity/custom_shop"],
      point: ["amenity/custom_shop"]
    },

    // Deprecations: If detected, users will be prompted to replace old tags with new tags.
    // The key is the old tags, sorted by their keys and joined with '|'.
    deprecated: {
      "amenity=gym": {             // add or replace a rule
        old: { "amenity": "gym" },
        replace: { "leisure": "fitness_centre" }
      },
      "amenity=bench|capacity=*": null    // delete a rule
    },

    // Discards:  Keys silently removed (stripped on upload)
    discarded: {
      "odbl": true,
      "odbl:note": true,
      "created_by": null           // keep this one after all
    }
  }]
}
```


### Map Styling

Rapid's map styling is managed by the `StyleSystem`.

At init time, Rapid loads its own styles (`rapid_style`).  You can customize the
styles with files in the `config=` URL parameter, or by calling `ConfigSystem.merge(…)`.

#### Style data format

```javascript
{
  assetID: 'my_styles',
  scopes: [{
    scope: 'osm',

    // Variables: Named values of any type, for 'var()' and for formulas (`vars`).
    variables: {
      road_casing_color: 0x444444
    },

    // Styles: Named visual property sets.  Styles control how things look.
    styles: {
      "my_red_highway": {
        fill:   { color: 0xff0000, opacity: 0.3 },
        casing: { width: 10, color: 'var(road_casing_color)' },  // can reference a var()
        stroke: { width: 8, color: 0xff0000, dash: [8, 8] }
      },
      "forest": {
        fill: { pattern: "forest" }
      }
    },

    // Selectors:  Which features the Styles apply to.
    // ALL matching selectors are applied, in order of increasing `weight` (default 1, the highest wins).
    // Multiple styleIDs within a selector are merged in order (later overrides earlier).
    selectors: {
      "highway-motorway": {
        styleIDs: ["my_red_highway"],
        formula: 'tags.highway == "motorway"'
      },
      "landuse-forest": {
        styleIDs: ["green", "forest"],
        formula: 'tags.landuse == "forest"'
      }
    }
  }]
}
```

The `'*'` common scope holds the built-in `DEFAULTS` style (fallback when no selector
matches) and the `LIFECYCLE` style (applied to features with lifecycle-prefixed tags
like `disused:railway`).  These styles can be overridden.

#### Style properties

Each style can include `fill`, `casing`, and `stroke` property groups:
* `width` — line width in pixels (for fills, the width of the outline)
* `color` — color as hex number, e.g. `0xcf2081`
* `opacity` — opacity: 0 = transparent, 1 = opaque
* `cap` — line cap: `'butt'`, `'round'`, or `'square'`
* `join` — line join: `'bevel'`, `'miter'`, or `'round'`
* `dash` — dash pattern array, e.g. `[8, 4]`
* `pattern` — (fill only) pattern ID for fill patterns

Any of these can be a `var()` reference, but not a single item of a `dash` array.

#### Selector matching

Each selector has a `formula`, in [CEL](https://cel.dev), that gives `true` for a feature that matches.
It reads the feature's `tags` and `geometry` (`point`, `vertex`, `line`, `area`, `relation`), and
the variables (`vars`).  A long one can be a list of its lines:

| Formula | Matches |
|---------|---------|
| `tags.highway == "motorway"` | a value |
| `tags.natural in ["bay", "water"]` | one of several values |
| `tags.surface in vars.paved_surfaces` | one of the values in a variable |
| `!(tags.building in [null, "no"])` | any value but `no` (a tag that isn't there is `null`) |
| `geometry == "line" && tags["crossing:markings"] != null` | lines that have the tag |
| `true` | every feature |

A selector whose formula is missing or can't be read matches nothing, and the console says why.
See `design/formula-system.md` for what else a formula can say.


### Rapid Datasets

Rapid's datasets (third party data that the user can review and add to OpenStreetMap)
are managed by the `RapidSystem`.

The catalog of datasets is built in layers:
1. The datasets provided by services (MapWithAI, Esri, Overture).
2. The datasets defined in config files: Rapid's own, then the ones that your code merges, then the link's.
   These can add datasets, or replace or delete the ones from services.
3. The custom datasets that the user added themselves.

At init time, Rapid loads its own datasets (`data/rapid_datasets.json5`: public domain
datasets like TIGER Roads, and Rapid's own lookup tables).
You can add to them or change them with a file in the `config=` URL parameter, or by calling
`ConfigSystem.merge(…)`.

To start Rapid with a dataset ready to use, give it `enabled: true`.  It's then on the Rapid menu and
turned on, along with the datasets that the user saved.  If the user turns it off or removes it, Rapid remembers that.
Or choose the datasets in a link, with the `dataset_ids=` URL parameter: then only those are shown.

A dataset without a `serviceID` is loaded by Rapid from its `sourceUrl`, once the user adds it
to the Rapid menu.  The user can change its color, which features are left out, and how it's matched
and accepted, but not its source or its `dictionary`.

#### Dataset data format

```javascript
{
  assetID: 'my_datasets',
  assetVersion: '2026-10-20',

  scopes: [{
    scope: '*',

    // Dataset definitions appear in a `datasets` block, keyed by datasetID
    datasets: {
      "my_sidewalks": {          // add or update a dataset
        label: 'City Sidewalks',
        description: 'Sidewalks and crossings published by the city',
        categories: ['footways'],
        color: '#ff8c00',
        sourceUrl: 'https://example.com/data/sidewalks.geojson',
        licenseUrl: 'https://example.com/license',
        dataUsed: ['City Open Data'],
        enabled: true,             // start with it on the Rapid menu, turned on

        idField: 'OBJECTID',       // the source field that identifies features

        // How the source fields become OSM tags: rows of formulas in CEL (see design/transform.md).
        // Each gives a map of tags.
        dictionary: {
          transforms: [
            { order: 0, formula: '{"highway": "footway", "footway": source.TYPE == "SW" ? "sidewalk" : "crossing"}' },
            { order: 1, formula: 'lookup(tables.my_surfaces, source.SURFACE)' }   // the tags from a table
          ]
        },

        // Cleaning the features as they load: leave some out, cut lines by stretch (and more)
        clean: {
          leaveOut: ['source.STATUS == "retired"']
        },

        // Matching against OSM: features that are already mapped are hidden
        conflated: true,           // the on/off switch; the user can turn it off to see the raw data
        conflation: {
          showMatched: false,
          rules: [{
            source: { geometry: 'line' },
            candidate: { geometry: 'line' },
            formula: 'same(tags.highway, candidate.highway)',   // on the tags of both, in CEL
            sameDist: 3,
            sameAngle: 30
          }],
          // Whether a new line is connected to what's there. Left out: both are on.
          joinEnds: true,            // an end that stops within 3 m of a line of its own network joins it (a path joins paths, a road joins roads)
          joinCrossings: true        // where the line crosses another, the two share a node (the fix of the crossing ways validator)
        }
      },
      "fbRoads": null            // delete a dataset (wildcards are allowed)
    },

    // Lookup tables appear in a `tables` block, keyed by tableID: the tags that each value gives.
    // A row of a dataset's dictionary uses one with `lookup(tables.my_surfaces, source.SURFACE)`. A table the
    // user made with the same ID takes the place of one from a config file.
    tables: {
      "my_surfaces": {
        rows: {
          "PCC": { surface: 'concrete' },
          "AC":  { surface: 'asphalt' }
        }
      }
    }
  }]
}
```

#### Dataset properties

These are still changing along with the conflation work.  The full list, with descriptions,
is in `data/schema/dataset.schema.json`.

* `label`, `description` — Display name and description
  (or `labelStringID`, `descriptionStringID` to localize them)
* `serviceID` — The service that provides the data.  Omit it for data that Rapid loads itself.
* `sourceUrl` — URL for the data: a file (currently `.geojson`, `.json`, `.gpx`, or `.kml`), or with
  `serviceID: 'esri'`, a public ArcGIS server (`…/FeatureServer` or `…/MapServer`), or with
  `serviceID: 'vectortile'`, a `.pmtiles` archive of vector tiles
* `idField` — The source field that identifies features.  Without one, a file's features and the
  points of vector tiles are identified by their contents.  Lines and areas of vector tiles need one:
  they come in pieces.
* `sourceLayers` — Which of the server's layers to load, as `[{ id: 8, name: 'Local Roads' }]`
  (all of them, if it's left out)
* `categories` — Keywords for filtering the catalog (e.g. `buildings`, `footways`, `featured`, `preview`)
* `color` — Display color, as a CSS hex color
* `dataUsed` — Source attribution, added to the changeset
* `extent` — Bounding extent, as `[[minLon, minLat], [maxLon, maxLat]]`
* `itemUrl`, `licenseUrl`, `thumbnailUrl` — Links for more information, the license, and a thumbnail
* `beta`, `featured`, `hidden` — Catalog flags
* `enabled` — Whether Rapid starts with the dataset on the Rapid menu and turned on, until the user changes that
* `conflated` — Whether to match the data against OSM using the `conflation` rules (the user can
  turn this off to see the raw data)
* `dictionary` — How the source fields become OSM tags: rows of formulas in CEL
  (see `design/transform.md`)
* `clean` — How the features are cleaned as they load: points merged, small ones and those an
  exclude rule (`leaveOut`) is true for left out, lines cut by stretch
* `conflation` — Settings for matching the data against OSM (see `design/conflation-system.md`)


### JSON Schemas

Config files may be validated against
[JSON Schema](http://json-schema.org/draft-07/schema#) definitions located
in the `data/schema/` directory.  The schemas are organized into a "main"
config file schema and component schemas for each kind of item:

| Schema file | Description |
|-------------|-------------|
| `main.schema.json` | A config file: `assetID`, `assetVersion`, `scopes[]` |
| `dataset.schema.json` | Rapid dataset definitions, with their data dictionary and conflation settings |
| `imagery.schema.json` | Imagery source definitions |
| `style.schema.json` | Style declarations (`fill`, `casing`, `stroke`, `marker`, `icon`, `label`, etc.) |
| `selector.schema.json` | Selectors: a formula about tags, and the styles for the features that match |
| `variable.schema.json` | Variable values (string, number, or arrays thereof) |
| `formula.schema.json` | Formulas (CEL) about a feature's tags |
| `field.schema.json` | Editor field definitions (compatible with id-tagging-schema) |
| `preset.schema.json` | Preset (feature type) definitions |
| `category.schema.json` | Preset category groupings |
| `defaults.schema.json` | Default preset/category lists per geometry type |
| `deprecated.schema.json` | Tag deprecation rules (`old` → `replace`) |
| `discarded.schema.json` | Tags to silently discard on upload |

The schemas use `$ref` to reference each other — for example, `main.schema.json` references
`imagery.schema.json` for each imagery entry, and `selector.schema.json` references
`formula.schema.json` for its formula.

To validate all of Rapid's own files against the schemas:
```bash
bun run check:json
```

#### Compatibility

Several schemas are designed to be compatible with data produced by external projects.
Our definitions may deviate slightly (e.g. additional optional properties), but they
accept the same data formats:

* **`imagery.schema.json`** — tracks the
  [editor-layer-index](https://github.com/osmlab/editor-layer-index) project,
  which is the source for default imagery definitions.
* **`field.schema.json`**, **`preset.schema.json`**, **`category.schema.json`**,
  **`defaults.schema.json`**, **`discarded.schema.json`** —
  compatible with data produced by
  [schema-builder](https://github.com/ideditor/schema-builder),
  the build tool behind the
  [id-tagging-schema](https://github.com/openstreetmap/id-tagging-schema) project.
  (Its deprecations are an array, and an object here.  Rapid converts them as it loads the project's own file.)

