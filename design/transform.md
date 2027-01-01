# Transform: from source attributes to OSM tags

How a dataset's features get their OSM tags: the Transform stage of the dataset flow
([`dataset-flow.md`](dataset-flow.md), stage 4). A dataset's data mapping (`RapidDataDictionary`) does it, and
the user sets it up in the Transform step of the Dataset Settings screen (`UiRapidDatasetTransform`).

A mapping is written in **formulas**, in CEL, as Clean's and Match's rules and the filters are. What a formula can read, and the editor
they're all written in, are in [`formula-system.md`](formula-system.md).

> **Status:** Built (Dec 2026). What real data needed, how CEL was chosen, what was built in which order and
> what it measured are in [`transform-log.md`](transform-log.md).

## Words

Use these words with these meanings, in code, comments, docs and on the screen. The words for formulas are in "Words" in
[`formula-system.md`](formula-system.md), and conflation's in "Words" in [`conflation-system.md`](conflation-system.md).

| Word | Meaning |
|---|---|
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

Mappings saved by Rapid 3.0.0-pre.5 (`copy`, `constant` and `ignore` rows) aren't read. `RapidDataDictionary.fromJSON` leaves out a row
without a formula, and says so in the console.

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
