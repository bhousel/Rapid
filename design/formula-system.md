# Formula System Design

`FormulaSystem` (`modules/core/FormulaSystem.ts`, `context.systems.formulas`) owns what Rapid's **formulas** can read: the environment of
each kind of formula, the variables of the schema and the styles, and the functions that Rapid adds. Formulas are written in CEL. They're the rules of a dataset's
Clean, Transform and Match steps, the map's filters, the selectors of map styles, and the questions that code asks about tags ("is this a path?").

> **Status:** Agreed and built, Dec 29 2026. See "Steps".

What's special to each kind is in [`dataset-flow.md`](dataset-flow.md) (Clean), [`transform.md`](transform.md) (Transform, and the
lookup tables), [`conflation-system.md`](conflation-system.md) (Match), [`filter-system.md`](filter-system.md) (filters) and
[`style-system.md`](style-system.md) (style selectors).

## Words

Use these words with these meanings, in code, comments, docs and on the screen. The words for ranges, lines and tiles are in "Words" in
[`transform.md`](transform.md), and conflation's in "Words" in [`conflation-system.md`](conflation-system.md).

| Word | Meaning |
|---|---|
| **Formula** | The text in CEL that a user writes: a rule of the Clean, Transform or Match step, a filter, a style selector's, or a named formula. (Not "condition", "rule definition" or `value`.) |
| **Named formula** | A formula in the schema that code asks for by its `FormulaID`: `path_highway`. (Not "ruleset".) |
| **Expression** | A formula that's been parsed, and can be evaluated (`Expression`) |
| **Environment** | What a formula can read, and the functions it can call. Each kind of formula has one. |
| **Kind** (of formula) | What a formula is for, which says what it can read: `clean`, `transform`, `match` or `tags` (`FormulaKind`). The Formula Editor's help goes by step instead, and calls the last one `filter`. |
| **Part** (of a formula) | One of the tests in a formula that must all be true: its top-level `&&`s |
| **Source field** | A property of a feature, as its data has it. (Not "attribute" or "column".) |
| **Candidate** | A feature on the map that Match compares a source feature with. (Not "target", which for a mapping is the tags it gives.) |

## Why

**The schema had three ways to say the same thing.** All of these ask "do these tags match?":

- a **filter** was a formula
- a **ruleset** was a list of `PropMatcher` conditions to include, and one to exclude (until step 3)
- a **style selector** (`StyleSelector`) was a geometry and a list of `PropMatcher` conditions (until step 4)

`PropMatcher` had its own operators, its own way to read a variable (`var(…)`), and its own schema and tests.
What someone learned by writing a filter didn't help them write a style.

**And an environment was made in seven places,** each with its own way to know when to make it again. Step 1 put them in one.

## Who does what

**If it's about what a formula can say, it belongs to `FormulaSystem`. If it's about what to do with the answer, it doesn't.**

| | Does |
|---|---|
| `Expression` (`lib/`) | The language: parsing, evaluating, errors, colors. It knows no systems, so a worker can use it. |
| **`FormulaSystem`** | What formulas can read now: each kind's environment, the variables, the functions. The named formulas, parsed. It says when they change (`formulachange`). |
| `SchemaSystem`, `StyleSystem` | Load, merge and keep what's in their files, by scope: the variables, and the text of the formulas |
| `RapidSystem` | Loads and keeps the lookup tables, and the datasets with their rules |
| `FilterSystem`, `ConflationSystem`, `RapidDataDictionary`, and `StyleSystem` too | When to evaluate a formula, on what, and what the answer means. Their caches are theirs. |
| The Formula Editor (`ui/formula/`) | Writing and testing a formula. It gets its environment from `FormulaSystem`. |

So these stay where they are: a user's own filters and rules, results that are remembered for a feature, and `MatchFormula`, which
splits a rule by which side it reads.

## Kinds of formula

| Kind | Reads | Lookup tables | Rapid's functions | Gives |
|---|---|---|---|---|
| `clean` | `source` | yes | no | `true` for a feature to leave out |
| `transform` | `source` | yes | yes | a map of tags |
| `match` | `source`, `tags`, `candidate` | yes | yes | `true` if the two are the same thing |
| `tags` | `tags`, `geometry` | no | yes | `true` for a feature that matches: a named formula, a map filter, or a style selector |

```ts
const environment = formulas.environment('match');
const expr = new Expression(text, environment);
```

- **"Rapid's functions" are those that need the main thread:** `sameKind(tags, candidate)` and `pastFuture(tags)`. An exclude rule doesn't have them, since
  it also runs in a worker, which couldn't call them. So a rule that calls one fails in the Formula Editor too, instead of seeming to work.
  `same()`, `round()` and `lookup()` are part of the language, so every formula has them.
- **A kind doesn't choose among those functions.** A formula of the kind `tags` can't read `candidate`, so `sameKind(tags, candidate)` is already an error there.
- **The environment is the same object until something changes what a parsed formula means** (a variable, or a function). Whoever keeps
  parsed formulas compares it, and parses them again if it's another one. A lookup table that changes needs nothing parsed again, since tables
  are read at each evaluation.

## What a formula reads

Formulas are in [CEL](https://cel.dev) (`@marcbachmann/cel-js`). It can't loop, and it sees only what it's given, so a formula that
someone else wrote is safe to run. (`matches()` is the exception, see "Not done yet" in [`transform.md`](transform.md).) An `Expression` is parsed once and
evaluated for each feature.

**Each kind of formula has an environment, not a class of its own** (`ExpressionEnvironment`).

- **`source`** is the feature's source fields, **`tags`** its tags after Transform, and **`candidate`** the tags of the feature on the map.
  A name by itself is an error that says what to write (`Unknown name SURFACE: write source.SURFACE`).
- **A key that can't be in a path goes in brackets**: `source["addr:street"]`, and CEL's reserved words, `source["in"]`.
- **JSON text in a source field is read as JSON**, so `source.names.primary` works on Overture's data. Tags aren't.
- **Values have the type that the source gave them.** A GeoJSON file's numbers are numbers. Every value from a vector tile is
  text, so a formula that needs a number says so: `double(source.height)`.
- **`vars`** has the variables of the schema and the styles (see "Variables"): `candidate.highway in vars.path_highway_values`.
- **`tables`** has the lookup tables (see "Lookup tables" in [`transform.md`](transform.md)). (Not in filters: tables turn source fields into tags.)
- **Rapid adds functions** to CEL's: `round()`, `lookup()`, `same()`, `sameKind()` and `pastFuture()`.

**A yes or no question** is answered by `Expression.holds()` where features are checked, and by `test()` in the
Formula Editor, which also says why a formula fails and which of its parts hold. Only `true` is a yes, `null` is a plain no, and a formula that fails for a
feature is a no. `MatchFormula` and `TagFormula` check a formula's parts separately, to be fast.

### Missing values

- **A key the feature doesn't have is `null`**: `tags.tunnel == null`, `tags.foot != "no"`.
- **`has(source.WIDTH)` is true only for a value that's there and isn't `null` or `""`.** In plain CEL it's true when the map has the key.
  `Expression` changes cel-js's macro after parsing, and its tests fail if an upgrade changes the macro.
- **`has()` takes a field or a tag, also in brackets:** `has(tags["addr:street"])`, which plain CEL doesn't allow. Anything else is an error when the formula is parsed.
- **A function can't take `null`**, so a field that some features don't have is guarded:
  `{"width": has(source.Width) ? dyn(round(double(source.Width))) : null}`. (`dyn()` because both sides of `? :` must have the same type.)
- **`exists()` and `size()` don't see the missing keys** that a formula names. `"x" in source` does, if the formula also names
  `source.x`, so ask with `has(source.x)`.

## Variables

A formula reads the variables of the schema and the styles from `vars`:

```
tags.highway in vars.path_highway_values
```

- **Every variable is in it, for every formula.** If two have the same name, a style's counts over the schema's, and one in the `osm` scope over
  one in `*`. Those are the only two scopes in use, so formulas don't ask for a scope. (`FormulaSystem.vars` has the values, and
  `FormulaSystem.variables` the `Variable`s.)
- **A `var(…)` in a style reads the same ones,** so a style can use a variable of the schema.
- **Code reads them there too,** when it needs a list itself (`formulas.variables.get('crossing_sync_keys')?.asSet()`), not from the schema's scopes, so it sees what a
  formula does. Read one when it's needed, not in a constructor: the schema hasn't loaded then.
- **A variable can hold anything that JSON can:** a boolean, an object, a list of objects. A map of speeds is read as
  `vars.speeds[tags.highway]`. Three things to know:
  - A `null` in place of the whole variable deletes it, as it does for everything in these files. Inside an object it's a value.
  - JSON has no dates, so a date is text in ISO 8601. CEL's `timestamp()` wants all of it, with a time and a zone: `timestamp(vars.since)` reads
    `"2026-12-29T00:00:00Z"`, and a tag like `check_date=2025-06-01` needs `timestamp(tags.check_date + "T00:00:00Z")`. Dates written
    the same way also compare as text: `tags.check_date < "2026-01-01"`.
  - A key that an object doesn't have is an error, and the formula fails for that feature. So ask first: `tags.highway in vars.speeds && …`.
- **A variable that isn't there is an error when the formula is parsed** (`There is no variable "path_values"`), so a misspelled name doesn't
  look like a formula that matches nothing. Until the schema has loaded that's every variable, and formulas are parsed again then.
- **A variable of the wrong type fails when it's evaluated:** `tags.highway in vars.some_number`. Giving CEL each variable's type doesn't change
  that, because `Expression` parses without checking types.
- **The editor shows each variable in Environment,** and opens what one holds as a tree, as it does for `source`. All of today's variables are lists, in
  the schema.

`var(…)` stays for the properties of a style (`color: 'var(road_casing_color)'`), which aren't formulas.

## Named formulas

The schema has formulas of its own, in a block `formulas` keyed by `FormulaID`. Rapid's are in `data/rapid_config.json5`, with its variables:

```json5
formulas: {
  surface_paved: 'tags.surface in ["paved", "asphalt", "concrete"] || (!has(tags.surface) && tags.tracktype == "grade1")',
  path_highway:  'tags.highway in vars.path_highway_values',
  filter_paths:  'geometry != "vertex" && tags.highway in vars.path_highway_values'
}
```

Code asks one by its name:

```ts
formulas.get('path_highway')?.matches(way.tags);          // about the tags
formulas.get('filter_paths')?.matches(way.tags, 'line');  // and the geometry
formulas.get('uninteresting')?.matchesKey('source');      // about a key by itself
```

- **A question that's asked in more than one place has a name:** `road_highway`, `path_highway`, `crossing_way`, `building`, `entrance`. The validators, the styles, joining and turn
  restrictions ask those instead of testing the tags by hand. A match rule can't (its formula compares two features), so the ready-made rules read the lists in `vars`.
- **`SchemaSystem` keeps the text, by scope (`scope.formulas`), and `FormulaSystem.get()` parses it** the first time it's asked for. The parsed one is
  a `TagFormula`, and it's the same object until the schema's formulas or the variables change. One in the `osm` scope counts over one in `*`.
  What counts as an area depends on two of them, so they have to change together with the presets (`SchemaSystem.areaGeneration`).
- **A long formula is a list of its lines.** `null` deletes one, with wildcards.
- **`TagFormula` checks a formula's parts separately,** so that most features are ruled out quickly (see "The gate" in
  [`filter-system.md`](filter-system.md)). The map filters are `TagFormula`s too, Rapid's own and the user's, and so are the style selectors.
- **It remembers what a part that reads one tag gave** for each value of that tag (up to 1,000 values): see "What it costs". A part that's an `||` of
  several tags (`oneway_forward` is one of 12) is checked and remembered side by side (`Expression.disjuncts()`).
- **A question with a few answers is several formulas and one method.** `OsmWay.onewayDirection()` asks the three `oneway_` formulas and gives 'forward', 'backward',
  'both' or `null`. Everything that depends on which way a line runs asks it, not the `oneway` tag: the arrows, lanes, turn restrictions and `impossible_oneway`.
- **It doesn't keep a caller's tags.** `Expression.evaluate` remembers a copy of the values with `null` for each missing key, for as long as the
  object it was given lives. For an entity's own `tags` that's as long as the entity, so `TagFormula` gives it a copy.
- **The filters' names start with `filter_`.** Their formulas have exceptions that only make sense for hiding things: `filter_boundaries` leaves out whatever
  another filter matches. A plain `water` would look like a definition of water. A filter's `FilterID` is without it (`paths`), since users' own filters have one too.
- **`uninteresting` is asked about one key at a time** (`matchesKey`), and matches patterns of keys, which is slow in CEL. The answer for each key is
  remembered: 154,800 questions were about 482 keys. So that formula can't go by a tag's value.
- **`connected_highway` can't ask `pastFuture()`,** because `pastFuture()` asks it.
- **One that can't be read matches nothing,** and says why in the console, once.
- **A variable of a style counts here too, but doesn't say that what's an area changed.** The two formulas about areas don't read any. (`lifecycle_words` matters too: `disused:building=yes`
  is an area. So that one should stay with the schema.)

**Not planned: a formula that asks another one** ("is this `surface_paved`?"). It would need an answer for formulas that ask each other in a
circle, and it reads the tags as a whole, so the gate can't skip it. A shared list in `vars` does most of the job.

## Decided

- **It reads the variables and the tables when it's asked, and waits for no system at startup.** `RapidSystem` uses it and also gives it the
  tables, so waiting would go in a circle.
- **Transform gives its own tables.** The settings screen tries formulas on tables that aren't saved yet
  (`RapidDataDictionary.tableOverrides`), so a dictionary takes the environment and puts its tables in it: `{ ...environment, tables }`.
- **`sameKind()` stays in `ConflationSystem`,** which registers it (`registerFunction`). It needs the presets that Match attaches to each side.
- **`pastFuture()` is `FormulaSystem`'s own** (`isPastFuture`), since it's about tags and not about filters. So Match rules can ask it too.
- **`SchemaSystem` doesn't own this,** though the variables are its. Formulas read the lookup tables too, and the schema shouldn't know about datasets.

## When the schema or a style changes

The schema and the styles can be replaced while Rapid runs (`merge()`, or `schema=` and `style=` in the link), and their variables and formulas with them.

- **`FormulaSystem` listens to `schemachange` and `stylechange`, and emits `formulachange`** only if the variables or the schema's formulas are different. Name
  Suggestion Index's presets also cause a `schemachange`, and that made every filter's formula be parsed again and every match be forgotten,
  for nothing.
- **Who keeps answers listens to `formulachange`:** `FilterSystem` (what each feature matches). It also forgets them when what counts as an area
  changes, since a filter can read the `geometry`. `ConflationSystem` forgets its results at every `schemachange` too, because it uses the
  presets. `StyleSystem` resolves its `var()`s again and forgets its selectors' parsed formulas, if the variables aren't the ones it used last.
- **Who only parses doesn't have to listen.** It asks for the environment each time, and that's always up to date, so it doesn't matter which
  system hears an event first.
- **While the schema or the styles are loading, their old variables stay** (`isLoading`). A load empties the schema and then merges file by file, and in between,
  every formula that names a variable would fail. `SchemaSystem.areaGeneration` waits for the same reason. After the schema loads, `formulachange` is always
  emitted: what was answered while the schema was empty may be wrong, even if the variables are the same as before.

**Workers get the variables with each task,** and need no listener for changes. Only Clean's exclude rules run in a worker
(`VectorTileService.worker`). They read `source`, `vars` and `tables`, so they never need the named formulas. The variables are 1 KB, and copying
them takes 4 µs. A task has all that it needs, so it doesn't matter if a worker has just started, and a schema that changes reaches the next
tile by itself. The worker makes its environment with `Expression.environment()`, and keeps it until the message says something else.

`FormulaSystem.workerData()` makes that part of the message, so there's one place to change. **Sending the formulas to every worker once,** through a listener of
its own, is the better way when there's more to send or more kinds of task that need it: validators in a worker, for example.
`WorkerSystem` would have to learn to send to all its workers, and to each new one before its first task.

**Data that's already loaded isn't cleaned again** when a variable changes, as for a lookup table that changes (see "Lookup tables" in
[`transform.md`](transform.md)). An exclude rule that reads a variable is right for the next tile, and for the others after a reload.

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

## Style selectors

A selector of a map style says which features match with a formula:

```json5
"highway-footway": { styleIDs: ["footway", "line_narrow"], formula: 'geometry == "line" && tags.highway == "footway"' }
```

- **`StyleSystem` needs `FormulaSystem`** (it's a required dependency). A `StyleSelector` parses its formula the first time it's asked for, and
  `StyleSystem` has it forget that when the style or the variables change.
- **The cache key of a match** has the keys that the selectors read, from `Expression.reads` (`StyleSystem._getMatchKeys`). If a
  selector reads the tags as a whole, the key has every tag, and features share fewer matches. None of Rapid's do.
- **"Has a value" is `!(tags.barrier in [null, "no"])`.** 10 of the 104 conditions are like that.
- **How selectors that go by a lifecycle tag** (`railway=abandoned`) give way to the others is in "Lifecycle tags" in [`style-system.md`](style-system.md).

## What it costs

Measured Dec 29 on an M4, with the OSM data around Albany, Oregon: the tags of 34,717 ways and tagged nodes. **Each formula gave the answer of the
ruleset it came from every time,** for those and for 73,000 made-up sets of tags (every value that a rule names, on every key).

| Per feature | As a ruleset | As a formula |
|---|---|---|
| `path_highway` | 27 ns | 14 ns |
| `connected_highway` | 26 ns | 14 ns |
| `surface_paved` | 28 ns | 18 ns |
| `connected_waterway` | 15 ns | 11 ns |
| `areakeys_force_true` | 72 ns | 33 ns |
| `oneway_forward` | 164 ns | 56 ns |
| `uninteresting`, all of a feature's tags | 568 ns | 45 ns |
| All 15 filters, for a line | 966 ns | 616 ns (they were formulas already) |

**The validators ask the same few questions a lot,** so `TagFormula` remembers what a part that reads one tag gave for each value of it. Loading downtown
Seattle asks `connected_highway` 318,000 times about 8,700 features, and Staten Island 649,000 times about 41,000. Before it remembered, each of those
ran the formula, and loading Seattle took about 130 ms more of the main thread than with rulesets.

**It remembers each side of an `||` too,** since a part that names several tags is usually a list of tests of one tag each. For a road, `oneway_forward` went from 1,700 ns
to 160 ns, and all the style selectors together from 1.9 µs to 1.2 µs for one set of tags (in Bun). The answers are the same as the whole formula's, for every formula and
selector and 46,455 different sets of tags.

**Style selectors cost up to half again as much as they did, which adds little,** because a style is matched once for each different set of the tags that
matter (`StyleSystem`'s cache). All 103, for one set of tags, in Chrome on an M4 (measured
before the answers were remembered; in Bun they cost 5% more than `match` since):

| | As `match` | As formulas |
|---|---|---|
| The selectors, for one set of tags | 3.4 µs | 4.9 µs |
| The same, with the processor slowed 6 times | 19 µs | 29 µs |

Loading downtown Seattle has 8,900 features and 841 matches, so that's 1.2 ms more in the whole load, and 8.4 ms with the processor slowed 6 times. Parsing all of them takes 1.4 ms. They gave the same answers as before for 46,388 different sets of tags from Albany, Seattle, Manhattan and
Boston, and for 29,592 made-up ones, with every geometry.

**Loading a busy place costs what it did before formulas, on a fast computer and a slow one.** Script time on the main thread while a place loads from a tape,
in Chrome, `main` against this branch (production builds, served side by side and loaded in turns; medians of 2 to 4 loads each). The Surface is a Surface Pro 4
(Core m3, 4 GB):

| | With rulesets | With formulas |
|---|---|---|
| M4: Seattle | 1,763 ms | 1,742 ms |
| M4: Seattle, with the processor slowed 6 times | 11.6 s | 11.4 s |
| M4: Staten Island | 3,709 ms | 3,742 ms |
| Surface: Seattle | 5.6 s | 5.6 s |
| Surface: Staten Island | 18.6 s | 18.8 s |
| Surface: starting Rapid, until it's quiet | 8.4 s | 8.6 s |

The same build varies by 3% to 5% from one load to the next, so these are ties. **Frames cost the same too,** on both: on the Surface at Seattle a frame where nothing
changed takes 28 ms with rulesets and 26 ms with formulas, a pan 6.4 and 6.5 ms, the first frame after a zoom 45 and 43 ms, and a glide draws 44 and 47 frames a
second. Turning the buildings filter off and on costs the same.

**Where the time goes** (a CPU profile of the Staten Island load on the M4): asking formulas is about 90 ms of the load's script time, 60 in `TagFormula` and 30 in
`FormulaSystem.get()`, which is asked about a million times. Most of it is reading the tags themselves. Rulesets and `PropMatcher` took about 70 ms, and the tests that
validators wrote by hand, which formulas replaced, about 40 more. That's 5% of a load, which takes less than half the script time it did (Dec 29: see `completed.md`).

**The loops that ask are plain ones.** `TagFormula.matches()` and `FormulaSystem.get()` make nothing on the way: no `for…of`, no callback, no object to hold a result.
Chrome doesn't always optimize those away in code this hot, and what's left over is garbage for every one of a few million calls. Asking `oneway_forward`
300,000 times took 34 ms with indexed loops and 55 ms with `for…of` (the lint rule `prefer-for-of` is switched off for those two loops).

## Steps

Each one can be merged by itself.

1. **`FormulaSystem`, with the environments and `formulachange`.** Built Dec 29.
2. **`vars` instead of `lists`.** Built Dec 29.
3. **`formulas` instead of `rulesets` and `filters`,** in `rapid_config.json5` (it was `osm_rulesets.json5`). `Ruleset` went. Built Dec 29.
4. **Formulas in style selectors.** `PropMatcher` went, and `matcher.schema.json` with it. Built Dec 29.

**Old files aren't read.** A schema file with `rulesets` or `filters`, `schema=osm_rulesets` in a link, and a style file with `match` just
stop working. So do the conflation rules and the data mapping rows that Rapid 3.0.0-pre.5 saved, which are skipped with a warning in the console. `API.md` says what to write.

## Later

- **Scopes.** It isn't clear how they'll be used, or whether. If OpenHistoricalMap's data needs variables and formulas of its own, a formula will have to
  know which scope it's for.
- **Lookup tables as variables.** A table is an object of objects, so it can be a variable: `lookup(vars.road_types, source.road_type)` works as it is
  (tried Dec 29). `tables` stays for now, because a table has more around it: the user makes and changes one in the settings
  screen, it's kept in `DatabaseSystem`, renaming it changes the formulas that use it, and changing it matches again only the datasets that use
  it. If users could make variables of their own, a table would be a variable with a better editor, and then `tables` could go.
- **One file for everything a user sets up.** The files all have the same shape, so one can already hold variables, formulas, styles, datasets and
  lookup tables (`tables`, beside `datasets`). But each system loads its own list of files (`schema=`, `style=`, `datasets=`), so a link has to
  name the file once for each. And only whoever hosts Rapid can add a file (`AssetSystem.registerAsset`): a user would need a way to drop one in, or
  to give its URL.
