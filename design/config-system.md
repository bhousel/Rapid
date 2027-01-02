# Config System Design

> **Status:** Built (Jan 2027). How it was built, and ideas for later, are under [What to build](#what-to-build), and what was settled is
> under [Decisions](#decisions). For how to write a config file, see [`API.md`](../API.md#config-files).

Rapid's presets, styles, imagery and datasets come from JSON files that all have the same shape. Four
systems each loaded their own list of those files, with their own copy of the code. One
`ConfigSystem` loads and merges them all instead, so that a city or an embedding app can ship **one file**
with everything in it:

```
https://rapideditor.org/edit#config=https://example.com/my_city.json
```

## One file with everything

```json5
{
  "assetID": "my_city",
  "assetVersion": "2027-01-01",
  "scopes": [{
    "scope": "*",            // for any kind of map data

    "datasets":   { … },
    "tables":     { … }
  }, {
    "scope": "osm",          // for OpenStreetMap data

    "variables":  { … },
    "formulas":   { … },
    "imagery":    { … },
    "styles":     { … },
    "selectors":  { … },
    "fields":     { … },
    "presets":    { … },
    "categories": { … },
    "defaults":   { … },     // see "The three odd ones"
    "deprecated": { … },
    "discarded":  { … }
  }]

  // A scope can have any of the sections. Every section has items by their key, and works the same way:
  //   "key": { … }    adds the item, or replaces all of it
  //   "key": null     removes it ("key" can have wildcards)
}
```

## Words

| Word | Meaning |
|---|---|
| **Config file** | A file in this format (`data/schema/main.schema.json`) |
| **Scope** | Which kind of map data its sections are about: `osm`, or `*` for what all of them share. See [Scopes](#scopes). |
| **Section** | One kind of thing in a scope: `presets`, `styles`, `imagery`, and so on |
| **Item** | One thing in a section, with its key: the preset `amenity/cafe`, the style `motorway` |
| **Input** | The content of one config file, or data in the same format that code passes to `merge()` |
| **Owner** | The system that makes things from a section: `SchemaSystem`, `StyleSystem`, `ImagerySystem`, `RapidSystem` (`datasets`, `tables`), `FormulaSystem` (`variables`, `formulas`) |

## The problem

This is how it was before step 1.

- **One file has to be named up to four times.** A file can already hold everything, but a link needs
  `assets=my_city|https://…&schema=default,my_city&style=default,my_city&imagery=default,my_city&datasets=default,my_city`.
- **The same code, four times.** About 350 of the four systems' 5,600 lines are copies: the lists of asset
  IDs, loading them, and reading the url parameter. Each also has its own loops for replacing and deleting items.
- **Loads that overlap mix their files.** Ask for `a,b`, and then for `a,c` before the first has arrived:
  schema, style and imagery end up with `a,b`, and the second load rejects. Datasets end up with `a,b,c`.
- **A load drops what code merged.** `API.md` tells embedding apps to call `merge()` between `initAsync()` and
  `startAsync()`. If the link has `schema=`, `style=` or `imagery=`, that system loads again right after
  startup, and the app's data is gone. Changing `schema=` while Rapid runs should lose the Name
  Suggestion Index presets too (from reading the code).
- **Leaving out `default` breaks things.** `schema=my_presets` takes away `rapid_config`, with all the named
  formulas and variables that the filters, validators and styles use.
- **`assets=` can't replace a default file,** because the systems register theirs after the link is read.

The bugs were reproduced with mocked assets, not in the running app.

## How it works

### One list, in order

`ConfigSystem` keeps one list of inputs, and merges them in order. **A later input counts over an earlier one.**

| Part of the list | What's in it | Changes when |
|---|---|---|
| 1. Rapid's | The datasets that services provide, Rapid's own files (`id_tagging_schema`, `rapid_config`, `rapid_schema`, `rapid_style`, `editor_layer_index`, `rapid_imagery`, `rapid_datasets`), and the Name Suggestion Index presets | Never, once they're loaded |
| 2. The app's | What an embedding app merges | The app merges it again, or removes it |
| 3. The link's | The files in `config=`, in the order they're listed | `config=` changes |

When `config=` changes while Rapid runs, `ConfigSystem` swaps part 3 and goes through the list again. Parts 1 and 2 are still
there. An example: an app merges its sidewalk presets, and then the user opens a link with `config=B` in place of `config=A`.
Now Rapid has its own files, the app's presets, and B. Before, the app's presets would be gone.

The order is the list's, and not the order that things arrive in. The Name Suggestion Index comes long after startup, and a file from
a link can still replace or remove its presets.

Code says which part of the list its data goes in (`ConfigPart`): `'app'`, or one of two in Rapid's part. What the services provide (`'service'`)
goes below Rapid's own files, since `rapid_datasets` may replace one of their datasets. The Name Suggestion Index (`'builtin'`) goes above them.

An app that switches projects merges the new project's data under the same `assetID`, which replaces the old (before, that
threw). It no longer has to fake a `hashchange`.

### One url parameter

- **`config=` takes the place of `schema=`, `style=`, `imagery=` and `datasets=`** (the one that lists files).
  None of them has shipped, so nothing has to keep working.
- **It takes URLs or asset IDs,** separated by commas. `AssetSystem` already loads a URL in place of an ID, so
  a link doesn't need `assets=` too.
- **It always goes on top of Rapid's own files.** There's no `default` keyword to forget. A file that wants
  none of Rapid's imagery says so: `"imagery": { "*": null }`.
- **An app can turn it off** before `initAsync()`, with `config.allowLink = false`. Taking `config=` out of the url isn't enough by
  itself, since the user can paste another link later.

### One merge rule

**An item is replaced whole, or removed.** Fields of two files are never mixed, so an item always comes from one file,
and it's what you read there. This is what each system's `merge()` did, too.

Merging field by field looked good for small changes, and it's wrong for tags. A preset that changes its `tags` from
`{ crossing: "zebra" }` to `{ "crossing:markings": "zebra" }` would have both. It would match different features than its
file says, with no error.

- **`ConfigSystem` never looks inside an item.** It only needs to know which input has each key last. So
  the rule has no exceptions by section, and one set of tests covers them all.
- **Style tweaks are still short.** A feature's look is made from several small styles (a motorway is `motorway` and `line_wide`), so
  a new color for motorways is this much:
  ```json5
  "motorway": { "casing": { "color": 0x70372f }, "stroke": { "color": 0x0066ff } }
  ```
- **The cost:** to change one field of a preset, a dataset or an imagery source, a file needs a copy of the whole item, and the copy doesn't get
  later improvements to the original. If that gets to be a nuisance, add something that says so in the file (an `extends`, say), and
  not a second merge rule.
- **The user's own changes to a dataset** (its color, its rules) aren't config. They stay as they are now, saved field by field by `RapidSystem`.

Keys are compared exactly, except that `ImagerySystem` ignores case, so `ConfigSystem` has to for `imagery`. A delete can't remove the builtins
("None" imagery, the fallback presets, the walkthrough's dataset), which are never in the config.

### The three odd ones

These didn't work like the other sections, and now they do:

| Section | Before | Now |
|---|---|---|
| `discarded` | Already an object, by tag key. But a file's list replaces the whole list. | Merged by key, and `null` takes one out: `"created_by": null`. |
| `deprecated` | An array of `{ old, replace }`. A file's list replaces the whole list. | An object, with a key made from the `old` tags, in order of their keys: `"amenity=bench\|capacity=*": { "old": …, "replace": … }`. |
| `defaults` | Lists of preset IDs, by geometry. A file's list is *added* to the one there. | The geometry is the key, so `"point": [ … ]` replaces that list, and `null` empties it. |

- **The key for `deprecated` works:** id-tagging-schema has 496 rules, and no two have the same `old` tags. It ships an array, and
  `ConfigSystem` makes the keys when it wraps that bundle in the config format. A `*` in a key also works for deleting:
  `"artwork=*": null` removes that rule, and any for one value of `artwork`.
- **`defaults` is the only one that gets less handy:** to add one preset, a file lists them all (9 to 12 for each geometry).
- None of Rapid's own files has any of the three, so only id-tagging-schema's are affected.

### Scopes

A scope says which kind of map data its sections are about. Presets, styles and formulas are all about tags, and another
database could use the same tags differently. An OpenHistoricalMap scope (`ohm`) would have its own.

**`ConfigSystem` keeps scopes apart.** An item in `osm` never replaces or removes one in `*`, so a file has to use the same scope as
the item that it changes. What an owner does with the scopes
is up to the owner, and they differ: styles use `*` only when a scope has none of its own, imagery puts all the scopes
together (and uses another scope's source over one in `*`), and formulas look in `osm` and then in `*`. Before a second scope is worth adding, that has to become one rule. It isn't
needed for this.

**Datasets and tables are in `*`.** `RapidSystem` only looks there, so `"fbRoads": null` has to be in `*` too. It
warns about one in another scope, since a scope that doesn't say which one it is, is `osm`. That's for now: a dataset whose license
only fits one database could be a reason to have datasets in its scope.

## Who owns what

| System | Owns |
|---|---|
| **`AssetSystem`** | Where each file is, fetching it, trying again, and keeping what it fetched |
| **`ConfigSystem`** (new, `config`) | Which files are wanted, checking them, the list and its order, merging, and saying which sections changed |
| **The owners** | Making presets, styles, sources, datasets and formulas from the items, their builtins, their indexes, and their own change events |
| **`SettingsSystem`** | What the *user* changed: saved, and maybe synced. Stays separate. |
| **`LocalizationSystem`** | Strings. They load by language and resource, with no scopes, so they have little to share with this. |

```ts
config.defaultAssetIDs                   // Rapid's own files; change it before `initAsync()` to leave some out
config.allowLink                         // set it to false before `initAsync()` to ignore `config=`
config.merge(input);                     // adds to the app's part, or replaces the input with the same assetID
config.merge(input, 'builtin');          // adds to Rapid's part, above its files: the Name Suggestion Index
config.merge(input, 'service');          // adds to Rapid's part, below its files: the services' datasets
config.remove(assetID);                  // takes an app's input out again (or `remove(assetID, 'builtin')`)
config.loadedAsync();                    // waits for the files that are wanted now
config.linkErrors;                       // Map of the files in `config=` that can't be used, and why
config.scopeIDs;                         // the scopes that have any items
config.generation;                       // a number that changes with every `configchange`
config.items(scopeID, 'presets');        // Map of key to { id, props, assetID, assetVersion }
config.on('configchange', sections => { … });   // the Set of sections that changed
config.on('linkerrorschange', () => { … });     // there are new `linkErrors`, or none anymore
```

The owners' `merge()`, `requestedAssetIDs`, `loadedAssetIDs` and load functions go. Everyone else keeps listening to
`schemachange`, `stylechange` and the others.

### When something changes

An owner does the same thing at startup, after a load and after a `merge()`: it goes through the items of its
sections, and then rebuilds its indexes once.

**An item is the same object until it changes,** because it's just the one from its file. So an owner keeps the `Preset` or
`RapidDataset` that it made from it. A small change doesn't make the 41,730 Name
Suggestion Index presets again. It also means that **nobody may change an item's `props`**, or the values inside
a `Preset`'s, which are the same objects (`SchemaSystem` changes some icons, on a copy of the item's top level). The same goes for an `ImagerySource`'s, whose coverage is most of the imagery index.

**Each owner decides whether slicing is worth it,** since that's where the time is. Merging 43,000 presets by key takes about 2 ms (made-up presets, on the developer's
Mac), and making `Preset`s from the 41,730 is 0.5 s on a Surface tablet. So any owner can make its new objects a slice at a time, with `utilRunSlicesAsync()`,
and then swap them all in with one task and one event. A newer change cancels the slices.
- **For a big change while Rapid runs,** such as the Name Suggestion Index, slice. `SchemaSystem` does, for more than 500 new items, and its
  `updatedAsync()` waits until they're in.
- **At startup, don't.** The UI is waiting, and idle slices would only make it start later.

### Loading

- **The newest load wins.** Files that arrive for an older one are ignored.
- **Nothing is emptied while files load.** The old config stays in use until they're all there, and then
  there's one `configchange`. So an owner needs no `isLoading` or `gfx.pause()`, and no forced check of `areaGeneration`.
- **A file is JSON or JSON5, whatever its server says.** GitHub's raw files are `text/plain`, and `AssetSystem` gives those as a string,
  so `ConfigSystem` parses them.
- **One bad file doesn't stop the others.** It's logged and skipped. The same data passed to `merge()` throws, and changes nothing.
  `ConfigSystem` can't tell if an item is any good, so the owners also skip one that they can't make anything from, with a warning.
- **Nothing is merged before the first load is done.** An app can call `merge()` before that, and its data goes in with the files, so no
  owner sees the app's presets without Rapid's.

### Startup

`ConfigSystem.initAsync()` waits for `assets` and `urlhash`, reads `config=`, and starts loading everything at once. Each owner
waits for `config.loadedAsync()` in its own `initAsync()`.

- **Waiting for all the files costs little.** The slowest is the imagery index (5.6 MB), and `Context` already doesn't start
  any system until `ImagerySystem` has it. What moves is the merging, which could now start after the last file: about
  0.24 s in all on a Surface tablet. Startup takes as long as before: about 0.8 s on the developer's Mac (with step 2), and 3.5 s on a Surface Pro 4, where `main` took
  3.6 s (Jan 2, 2027: medians of 7 loads each, in turns, production builds). If it ever shows, `loadedAsync()` can take sections: we
  know which ones Rapid's own files have, and only a file from the link can have any.
- **A link's files now load before Rapid starts.** Assets get three tries of 30 s, which is too long to wait for someone else's server.
  So a file from a link gets one try of 10 s (`loadAssetAsync()` takes options for that). Then Rapid starts without it, and
  the status bar says so (`UiApiStatus`, from `linkErrors`). It stays there until it's dismissed, or the link changes, since the
  welcome screen could hide a message that goes away by itself.
- **Other parameters can need the new files:** `background` may name imagery that only the link's file has. `ImagerySystem` doesn't wait for it,
  since that could hold up a change to another imagery for 10 s. It applies what's there, and applies the url again when the imagery
  changes. `RapidSystem` does the same with `dataset_ids`.

## What to build

Each step can land by itself.

1. **`ConfigSystem`,** with the list, the merge rule and `config=`, and its tests. No owner uses it yet. **Done.** An owner's files
   (`defaultAssetIDs`), and registering them with `AssetSystem`, move there with the owner.
2. **Schema, styles and formulas,** together, because they share the variables. **Done.** The schema, styles and formulas that Rapid ends up with are the same as before.
   - `FormulaSystem` reads `variables` and `formulas` from the config, and no longer joins those of two systems and two loads. Its rule
     that a style's variable counts over a schema's became the order of the files. No two of our own have the same name.
   - `ConfigSystem` wraps the id-tagging-schema bundle in the config format as it's loaded.
   - `NsiService` gives its `featureCollection` (the places that its `locationSet`s name) to `LocationSystem` itself, before it merges the
     presets. It isn't in the file format.
   - A change draws every feature again (`dirtyScene()`), and no longer throws the scene away (`gfx.scene.reset()`). `test/e2e/config.test.js` checks
     that a change while Rapid runs gives the same map as starting with it, also where areas become lines.
   - `schema=` and `style=` are gone, and `config=` works for those sections.
3. **Imagery. Done.** Rapid ends up with the same 1,349 sources as before, and picks the same ones in the seven places that were tried.
   - It never goes back to no imagery. What's shown stays, with its offset, as the newest version of the same source. Then the url and the
     settings are applied again, as at startup, so imagery that they name shows up when its file arrives. None of this is saved as the user's choice.
   - If what's shown was removed, it picks imagery as it does at startup. If the user turned the imagery off, it stays off.
   - The locator overlay is turned on when it first appears, and not again after that.
   - A source that's replaced gets its tiles drawn again (`PixiLayerBackgroundTiles` kept them by the source's ID).
   - During the walkthrough, only the sources change.
   - `imagery=` is gone, and so are `ImagerySystem`'s own scopes, which nothing used.
4. **Datasets and tables. Done.** Rapid ends up with the same 210 datasets and 11 tables as before, and starts as fast.
   - The services' datasets go in the config as an input below Rapid's own files, in `*` too, so that a file can replace or remove them like any
     other. Services make `RapidDataset`s, not definitions, and those are the items as they are. The walkthrough's stays out, so that `"*": null`
     doesn't break the walkthrough.
   - **A dataset that's replaced or taken out has its data forgotten** (`RapidDataset.unload()`), since the next one may have the same ID, and so the same
     cache. Its service forgets it too (`removeDataset()`), and conflation matches again. `datasetchange` says which datasets those were.
   - **Datasets that the url or the saved lists name show up when their file arrives,** and none of that is saved as the user's choice.
     Ones that were there before stay on or off, as the user left them. During the walkthrough, only the catalog changes.
   - `managedBy` is the file's `assetID` when a file replaces a service's dataset, also if the service still loads its data. So the settings screen
     says that `my_city` manages it, and when the file is taken out, the service does again.
   - A changed table says so (`tablechange`), unless the user has their own in its place.
   - **A file can turn its dataset on** with `"enabled": true`, since the main use is to start Rapid with a dataset ready to use. How that and the user's
     choices fit together is in [`rapid-system.md`](rapid-system.md#datasets-that-a-config-file-enables-jan-2-2027).
   - `datasets=` is gone.
5. **The url:** take out the old parameters, say on screen when a link's file can't be loaded, and rewrite `API.md`. **Done.**
   `dataset_ids=` stays as it is for now.
   - The old parameters went with steps 2 to 4.
   - The message names the files that failed, and the console says why. To try again, reload the page.

**Cost:**
- 47 test files make one of the four systems and need a `config` in their mock context, and 37 call an owner's `merge()`.
- `ConfigSystem` keeps its inputs, so the raw Name Suggestion Index presets stay in memory. That was 20 MB more, on a heap of 204 MB. So a `Preset`
  shares the values inside the item's `props`, in place of a deep copy, and it's 1.5 MB. An `ImagerySource` does the same since step 3, which saves 8.5 MB.

**Tests:** overlapping loads; the order of the list, with an input that arrives late; `config=` changing, with an app's input still there; merging
the same `assetID` again; replacing, `null` and wildcards, in each section; two scopes with the same key; a bad or slow file among good ones; an
item's object staying the same.

**Later:**
- A `settings` section, and the user's own items as a part between the app's and the link's ([`settings-system.md`](settings-system.md#rollout-v2)).
- Rapid's five files are 80 KB together. The build could join them into one, and save four requests.
- `assets=` stays, for files that aren't config. Registering a default shouldn't replace what it, or an app, has registered.

## Decisions

All by Bryan, Jan 1, 2027:

- **One file with everything** is how we want config to ship. So this is a system, and not the smaller alternative: a
  helper class that each owner has one of. That would fix the loading bugs with fewer changes to the tests, but
  keep four lists, and leave the order and shared variables to be solved in each owner.
- **One `config=` parameter,** and no compatibility with the four it replaces.
- **An item is replaced whole.** Merging field by field was considered, and dropped because of tags. This also answers the open
  question about deep merge in [`settings-system.md`](settings-system.md#open-questions-v2), for the collections in config files.
- **Later counts over earlier, and a link over the embedding app.** An app that doesn't want that can turn it off.
- **Every section works the same way,** with `deprecated`, `discarded` and `defaults` too. So a file's list in `defaults` replaces the one
  there, and isn't added to it.
- **Each owner decides whether to slice.** `ConfigSystem` doesn't.
- **Datasets and tables stay in the `*` scope.**
- **Put off:** whether `dataset_ids=` goes back to being `datasets=`.
