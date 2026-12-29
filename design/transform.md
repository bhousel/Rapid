# Transform: from source attributes to OSM tags

How a dataset's features get their OSM tags: the Transform stage of the dataset flow
([`dataset-flow.md`](dataset-flow.md), stage 4). A dataset's data mapping (`RapidDataDictionary`) does it, and
the user sets it up in the Transform step of the Dataset Settings screen (`UiRapidDatasetTransform`).

This doc is also about what the mapping is written in. **Formulas** in CEL are used by the Clean, Transform and Match
steps, and by the filters. What's special to the others is in [`dataset-flow.md`](dataset-flow.md) (Clean),
[`conflation-system.md`](conflation-system.md) (Match) and [`filter-system.md`](filter-system.md) (filters).

> **Status:** Built (Dec 2026). What real data needed, how CEL was chosen, what was built in which order and
> what it measured are in [`transform-log.md`](transform-log.md).

## Words

Use these words with these meanings, in code, comments, docs and on the screen. Conflation has more words of its own, in
"Words" in [`conflation-system.md`](conflation-system.md).

| Word | Meaning |
|---|---|
| **Formula** | The text in CEL that a user writes: a rule of the Clean, Transform or Match step, or a filter. (Not "condition", "rule definition" or `value`.) |
| **Expression** | A formula that's been parsed, and can be evaluated (`Expression`) |
| **Environment** | What a formula can read, and the functions it can call. Each kind of formula has one. |
| **Part** (of a formula) | One of the tests in a formula that must all be true: its top-level `&&`s |
| **Source field** | A property of a feature, as its data has it. (Not "attribute" or "column".) |
| **Candidate** | A feature on the map that Match compares a source feature with. (Not "target", which for a mapping is the tags it gives.) |
| **Range** (of a filter) | The levels, layers or dates to show (`FilterSystem`). A name that's only about levels and layers says "level". |
| **Stretch** | Part of a line, from one point along it to another. Clean cuts a line into stretches where its values change. (Conflation's "cut" is something else.) |
| **Piece** | What conflation makes of a line: a stretch that's offered by itself. (Not a tile's share of a feature.) |
| **Fragment** | The part of a feature that one vector tile holds |
| **Assemble** | Put a feature's fragments back together by its stable ID |
| **Merge** | Put polygon fragments together that have no stable ID, by their properties and where they meet |
| **Join** | Connect lines at their ends. (Not "stitch".) |
| **Sample** | A point along a line where conflation looks for candidates. (Not the feature that an editor shows, or some of the data.) |

Some code is older than this list: `VectorTileService` calls fragments "pieces", `cleanCutByStretch` gives a
`CleanPiece`, and the settings screen's code calls the feature it shows a "sample". Change those when you're working on
them anyway.

## Rows

A data mapping is a list of rows (`RapidDataTransform`), `{ order, formula }`. The screen calls them rules. A row's formula
reads source fields and gives a map of tags:

```
{"surface": source.SURFACE}
{"highway": "footway", "footway": "sidewalk"}
lookup(tables.road_types, source.road_type)
source
```

The rows apply in order, and a later row overrides an earlier one:

- **`source` copies every source field**, as it is. A later row takes one away: `{"COST": null}`.
- **A tag given `null` or `""` is taken away**, if an earlier row gave it. Except where the feature doesn't have a field that
  the row reads: `{"name": source.alt_name}` after a row that gave `name` keeps that `name` on features with no `alt_name`.
- **A map gives all its tags or none.** If one of its values fails, the row gives that feature nothing, so
  tags that come from unrelated fields are better in rows of their own.
- **A key needs quotes.** CEL reads `{name: …}` as a map keyed by the value of `name`, so that's an error that says to quote it.
- **Values become tag values:** a number its digits, a boolean `yes` or `no`, a list its values joined by `;`. A map isn't a tag value.
- **A row's tags are known without running it** (`RapidDataDictionary.keysOf`): the quoted keys of the maps it can give, and
  the keys of the tables whose tags it gives.

**Nothing is stored.** The mapping is applied where tags are needed: by conflation, by the Rapid inspector (which shows
`source` and `tags` side by side), and by `actionRapidAcceptFeature`. All 15,868 of ODOT's sidewalks take about 25 ms.

**The tags always say what kind of thing a feature is.** Its preset is the one its tags match, as for any OSM feature. A
source's own category becomes tags through a lookup table. The mapping doesn't say the kind separately.

Mappings saved by Rapid 3.0.0-pre.5 (`copy`, `constant` and `ignore` rows) are read as formulas (`RapidDataDictionary.fromJSON`).

## What a formula reads

Formulas are in [CEL](https://cel.dev) (`@marcbachmann/cel-js`). It can't loop, and it sees only what it's given, so a formula that
someone else wrote is safe to run. (`matches()` is the exception, see "Not done yet".) An `Expression` is parsed once and
evaluated for each feature.

**Each kind of formula has an environment, not a class of its own** (`ExpressionEnvironment`). A `FormulaSystem` that owns them all
is next, see [`formula-system.md`](formula-system.md).

| Formula | Reads | Also has | Gives |
|---|---|---|---|
| Exclude rule (Clean) | `source` | | `true` for a feature to leave out |
| Transform rule | `source` | | a map of tags |
| Match rule | `source`, `tags`, `candidate` | `same()`, `sameKind()` | `true` if the two are the same thing |
| Filter | `tags`, `geometry` | `pastFuture()` | `true` for a feature that belongs to it |

- **`source`** is the feature's source fields, **`tags`** its tags after Transform, and **`candidate`** the tags of the feature on the map.
  A name by itself is an error that says what to write (`Unknown name SURFACE: write source.SURFACE`).
- **A key that can't be in a path goes in brackets**: `source["addr:street"]`, and CEL's reserved words, `source["in"]`.
- **JSON text in a source field is read as JSON**, so `source.names.primary` works on Overture's data. Tags aren't.
- **Values have the type that the source gave them.** A GeoJSON file's numbers are numbers. Every value from a vector tile is
  text, so a formula that needs a number says so: `double(source.height)`.
- **`lists`** has the schema's lists of values (`SchemaSystem.lists`): `candidate.highway in lists.path_highway_values`.
- **`tables`** has the lookup tables, below. (Not in filters: tables turn source fields into tags.)
- **Rapid adds `round()` and `lookup()`** to CEL's functions, besides the ones in the table above.

**A yes or no question** is answered by `Expression.holds()` where features are checked, and by `test()` in the
Formula Editor, which also says why a formula fails and which of its parts hold. Only `true` is a yes, and a formula that fails for a
feature is a no. `MatchFormula` and `FilterFormula` check a formula's parts separately, to be fast.

### Missing values

- **A key the feature doesn't have is `null`**: `tags.tunnel == null`, `tags.foot != "no"`.
- **`has(source.WIDTH)` is true only for a value that's there and isn't `null`.** In plain CEL it's true when the map has the key.
  `Expression` changes cel-js's macro after parsing, and its tests fail if an upgrade changes the macro.
- **`has()` takes a path only.** For a key in brackets, write `source["addr:street"] != null`. (`has()` with brackets parses, but fails for every feature.)
- **A function can't take `null`**, so a field that some features don't have is guarded:
  `{"width": has(source.Width) ? dyn(round(double(source.Width))) : null}`. (`dyn()` because both sides of `? :` must have the same type.)
- **`exists()` and `size()` don't see the missing keys** that a formula names. `"x" in source` does, if the formula also names
  `source.x`, so ask with `has(source.x)`.

## Lookup tables

A `RapidLookupTable` gives a group of tags for each value of a field:

```json5
{ id: 'road_types', rows: { 3: { highway: 'footway', footway: 'sidewalk', surface: 'paved' } } }
```

`lookup(tables.road_types, source.road_type)` gives the tags for the feature's value. A third argument gives the tags for a value the
table doesn't have. A value that the table has with no tags (`{}`) isn't missing: it gives none.

- **A value is found by its text**, trimmed: the number `3` finds the row `"3"`. That's why there's a `lookup()`: indexing the map
  (`tables.road_types[…]`) wouldn't find it, and fails for a value that isn't there.
- **`RapidSystem` owns the tables**, beside the datasets. The user's are in the `DatabaseSystem` `tables` store, and Rapid's own come
  from the `rapid_datasets` asset. A user's table takes the place of Rapid's with the same ID, and deleting it brings Rapid's back.
- **Datasets share them.** A changed table changes every dataset that uses it, and those are matched again (`tablechange`). The screen
  says so. A table that another dataset uses can't be deleted from the list.
- **A formula is what says which tables it uses** (`Expression.tables`), so nothing else is kept.
- **Renaming a table renames it in the formulas that use it**, also in the user's other datasets (`RapidSystem.renameTableAsync`). Rapid's own
  tables can't be renamed.
- **The tables are given to each evaluation**, not built into the environment, so a changed table needs nothing parsed again.
- **The settings screen's changed tables come first** (`RapidDataDictionary.tableOverrides`), so it shows what they'd give before
  OK saves them.

Two gaps: Clean's rules on the same screen read the saved tables, not the ones being changed. And data that was cleaned as it loaded isn't
cleaned again when a table changes that its rules use.

## Cutting lines by stretch

Some sources give values for stretches of a line. One Overture segment can say that it's a sidewalk, then a crossing, then a sidewalk
again: three ways in OSM. Transform never changes shapes, so Clean cuts the line first (`CleanSettings.cutByStretch`,
`cleanCutByStretch`). Each stretch is then a feature, and gets its own tags.

- **A field holds values for stretches** if it's a list of `{ value, between: [start, end] }`. A line is cut wherever one starts or
  ends, and each stretch keeps only its own values: `source.subclass_rules[0].value` is the value there.
- **It's a switch, for every such field.** Overture is the only source known to need it. Overture's `sources` isn't cut at: it says where
  the data came from.
- **A stretch is named by where it is on the line**, `<id>@0.105-0.929`, as conflation names its pieces. A line that isn't cut keeps its ID. So changing
  the switch changes IDs, and what the user accepted or ignored is forgotten.
- **None is shorter than half a meter**: cuts closer together than that are one, and none is that close to an end.
- **The fractions are of the whole line**, as the source gave it. A file's lines are cut before the rest of Clean, and a vector tile
  source cuts a line once it's complete (`VectorTileService._assemble`).

Leaving features out is Clean's too (see "Clean" in [`dataset-flow.md`](dataset-flow.md)). So Clean decides which features there are and
their shapes, and Transform only gives them tags.

## Overture's mappings

Each Overture dataset has a data mapping (`MAPPINGS` in `OvertureService`) that looks up Rapid's own tables. They're also the worked
examples of what a mapping can do.

- **Buildings:** `building` from the class, else the subtype, else `yes`, and heights, levels, roof, materials and name.
- **Roads:** `highway` (or `railway`, or a ferry's `route`) from the class, `footway`, `service` or `cycleway` from the subclass, and
  `*_link`, `surface`, `layer`, `width`, `bridge`, `tunnel`, `maxspeed` and name. They're cut by stretch.
- **Places:** tags from the category, and name, brand, phone, website, email, postcode and city. The street address is free text
  with abbreviations, so it's left out. Clean leaves out places with a `confidence` under 0.7, and closed ones.
- **The category table was a first pass** and wasn't reviewed: 199 of 244 categories have tags. The broad ones (`health_care`) have none.
- **They're matched against OSM by default.** Overture's `sources` names the OSM way a feature came from, and that isn't used: Overture lags OSM,
  and OSM's IDs aren't stable. What matching costs is in "What completing features costs" in [`vector-tiles.md`](vector-tiles.md).

## The Transform step

Three columns, left to right as the data goes. With the pointer over a field, a rule or a tag, the others that it's
connected to are marked.

- **Source Fields** (`UiRapidSourceFields`): the fields of the loaded features, as a tree that opens into JSON. Each shows its value in one
  feature (buttons step through them), how many features have it, how many different values there are, and which rules read it.
- **Transform Rules:** each rule's order (arrows move it), the fields it reads, an f(x) button that opens the Formula Editor, and the tags it
  gives. Under them are the lookup tables that the rules use, and the user's own, each opened in `UiRapidLookupTableEditor`. "Add a lookup
  table for" a field makes one of that field's values, the most common first, with the rule that uses it.
- **Tag Preview:** the tags that the rules give that feature, and any rule that fails for it.

Tags are shown and typed as a JSON map, `"highway": "footway",`, since that's what a formula writes. The boxes also read lines
typed as `key=value`.

## The Formula Editor

Every formula is written in the same editor, `AbstractUiFormulaEditor` (`modules/ui/formula/`), with a subclass for each kind:
`UiExcludeFormulaEditor`, `UiTransformFormulaEditor`, `UiMatchFormulaEditor` and `UiFilterFormulaEditor`. A subclass says what the
names are and what each holds, how a formula is read, and what it gives.

- **Environment**, on the left, lists the names that the formula can use, as a browser's developer tools show objects. A click on one puts it in
  the formula. It shows everything there is, so that someone curious can learn what's possible by trying it.
- **The formula**, on the right, in colors (`Expression.tokens`: a clear textarea over a `<pre>` with the same text).
- **Test Result**, under it: what the formula gives the feature shown, and how many of the features it holds for. It's tried on every loaded feature, a slice
  of a tick at a time, since the first 1,000 can say 0 where the whole dataset has 86.
- **Formula Help**, along the bottom (`UiFormulaHelp`): what this kind of formula can use, by topic. `data/formula_help.json5` says what's
  listed, and for which steps. CEL's own functions are described in cel.dev's words, in 21 languages:
  `bun run cel-docs` reads its reference into `data/cel/`. Run it again when cel-js is upgraded. The docs are CC BY 4.0, so
  the panel credits them. What Rapid adds is described in `core.yaml`, and marked with a "*".

## When a mapping changes

A changed mapping leaves accepted features alone. A feature that was accepted is an OSM edit now, with the tags it got then, and
the user may have changed it since. What the user accepted or ignored is remembered by data ID, and a mapping doesn't change any. What changes is
worked out again: the tags of the other features, and so what they match.

The Transform step warns when there are accepted features that aren't uploaded yet ("You've already accepted 3 features from this
dataset").

## Not done yet

- **A limit on `matches()`.** JavaScript runs its regular expressions, and a bad pattern can take very long. It matters once a formula
  can come from someone else.
- Field names offered as a formula is typed, and friendlier names on top of CEL's (`if()`, `and`).
- `length` and `area` in Clean's rules. (The numbers for sizes cover the common case.)
- Copying a lookup table, filling one from a spreadsheet, and taking a dataset's tables along when it's exported (export isn't built).
- Cutting a line in several parts by stretch (a Multi* feature, which is rare), and a row's own `between`.
- For Overture: access and oneway, street addresses, and a review of the category table.
