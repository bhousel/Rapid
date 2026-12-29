# Formula System Design

`FormulaSystem` (`modules/core/FormulaSystem.ts`, `context.systems.formulas`) owns what Rapid's **formulas** can read: the environment of
each kind of formula, the schema's lists, and the functions that Rapid adds. Formulas are written in CEL. They're the rules of a dataset's
Clean, Transform and Match steps, and the map's filters.

> **Status:** Agreed Dec 29 2026. Step 1 is built: the system, its environments, and `formulachange`. What `vars`, named formulas and style
> selectors say below isn't built yet. See "Steps".

What's special to each kind is in [`dataset-flow.md`](dataset-flow.md) (Clean), [`transform.md`](transform.md) (Transform, and the
lookup tables), [`conflation-system.md`](conflation-system.md) (Match) and [`filter-system.md`](filter-system.md) (filters).

## Words

Use these words with these meanings, in code, comments, docs and on the screen. The words for ranges, lines and tiles are in "Words" in
[`transform.md`](transform.md), and conflation's in "Words" in [`conflation-system.md`](conflation-system.md).

| Word | Meaning |
|---|---|
| **Formula** | The text in CEL that a user writes: a rule of the Clean, Transform or Match step, or a filter. (Not "condition", "rule definition" or `value`.) |
| **Expression** | A formula that's been parsed, and can be evaluated (`Expression`) |
| **Environment** | What a formula can read, and the functions it can call. Each kind of formula has one. |
| **Kind** (of formula) | What a formula is for, which says what it can read: `clean`, `transform`, `match` or `filter` (`FormulaKind`). The Formula Editor's help calls it a step. |
| **Part** (of a formula) | One of the tests in a formula that must all be true: its top-level `&&`s |
| **Source field** | A property of a feature, as its data has it. (Not "attribute" or "column".) |
| **Candidate** | A feature on the map that Match compares a source feature with. (Not "target", which for a mapping is the tags it gives.) |

## Why

**The schema has three ways to say the same thing.** All of these ask "do these tags match?":

- a **filter** is a formula
- a **ruleset** (`Ruleset`) is a list of `PropMatcher` conditions to include, and one to exclude
- a **style selector** (`StyleSelector`) is a geometry and a list of `PropMatcher` conditions

The second and third have their own operators, their own way to read a variable (`var(…)`), and their own schemas and tests.
What someone learns by writing a filter doesn't help them write a style.

**And an environment was made in seven places,** each with its own way to know when to make it again. Step 1 put them in one.

## Who does what

**If it's about what a formula can say, it belongs to `FormulaSystem`. If it's about what to do with the answer, it doesn't.**

| | Does |
|---|---|
| `Expression` (`lib/`) | The language: parsing, evaluating, errors, colors. It knows no systems, so a worker can use it. |
| **`FormulaSystem`** | What formulas can read now: each kind's environment, the lists, the functions. Later, the named formulas, parsed. It says when they change (`formulachange`). |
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
| `filter` | `tags`, `geometry` | no | yes | `true` for a feature that belongs to it |

Named formulas and style selectors (steps 3 and 4) will read what a filter does.

```ts
const environment = formulas.environment('match');
const expr = new Expression(text, environment);
```

- **"Rapid's functions" are those that need the main thread:** `sameKind(tags, candidate)` and `pastFuture(tags)`. An exclude rule doesn't have them, since
  it also runs in a worker, which couldn't call them. So a rule that calls one fails in the Formula Editor too, instead of seeming to work.
  `same()`, `round()` and `lookup()` are part of the language, so every formula has them.
- **A kind doesn't choose among those functions.** A filter can't read `candidate`, so `sameKind(tags, candidate)` is already an error there.
- **The environment is the same object until something changes what a parsed formula means** (the lists, or a function). Whoever keeps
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
- **`lists`** has the schema's lists of values (`FormulaSystem.lists`): `candidate.highway in lists.path_highway_values`.
- **`tables`** has the lookup tables (see "Lookup tables" in [`transform.md`](transform.md)). (Not in filters: tables turn source fields into tags.)
- **Rapid adds functions** to CEL's: `round()`, `lookup()`, `same()`, `sameKind()` and `pastFuture()`.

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

## Decided

- **It reads the lists and the tables when it's asked, and waits for no system at startup.** `RapidSystem` uses it and also gives it the
  tables, so waiting would go in a circle.
- **Transform gives its own tables.** The settings screen tries formulas on tables that aren't saved yet
  (`RapidDataDictionary.tableOverrides`), so a dictionary takes the environment and puts its tables in it: `{ ...environment, tables }`.
- **`sameKind()` stays in `ConflationSystem`,** which registers it (`registerFunction`). It needs the presets that Match attaches to each side.
- **`pastFuture()` is `FormulaSystem`'s own** (`isPastFuture`), since it's about tags and not about filters. So Match rules can ask it too.
- **`SchemaSystem` doesn't own this,** though the variables are its. Formulas read the lookup tables too, and the schema shouldn't know about datasets.

## When the schema or a style changes

The schema and the styles can be replaced while Rapid runs (`merge()`, or `schema=` and `style=` in the link), and their variables and formulas with them.

- **`FormulaSystem` listens to `schemachange`, and emits `formulachange`** only if the lists or the filters' formulas are different. Name
  Suggestion Index's presets also cause a `schemachange`, and that made every filter's formula be parsed again and every match be forgotten,
  for nothing. (From step 2 it listens to `stylechange` too, for the styles' variables.)
- **Who keeps answers listens to `formulachange`:** `FilterSystem` (what each feature matches). It also forgets them when what counts as an area
  changes, since a filter can read the `geometry`. `ConflationSystem` forgets its results at every `schemachange`, because it uses the presets,
  and that covers this. From step 2, when a style can change the variables, it and `StyleSystem` listen to `formulachange` as well.
- **Who only parses doesn't have to listen.** It asks for the environment each time, and that's always up to date, so it doesn't matter which
  system hears an event first.
- **While the schema is loading, the old lists stay** (`SchemaSystem.isLoading`). A load empties the schema and then merges file by file, and in between,
  every formula that names a variable would fail. `SchemaSystem.areaGeneration` waits for the same reason. After a load, `formulachange` is always
  emitted: what was answered while the schema was empty may be wrong, even if the lists are the same as before.

**Workers get the lists with each task,** and need no listener for changes. Only Clean's exclude rules run in a worker
(`VectorTileService.worker`). They read `source`, the lists and `tables`, so they never need the named formulas. The lists are 1 KB, and copying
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

## `vars` instead of `lists`

A formula reads the schema's variables as `lists`: `tags.highway in lists.path_highway_values`. `FormulaSystem.lists` leaves out a variable that isn't
a list, and turns every item into text. It becomes `vars`, with every variable as it is:

```
tags.highway in vars.path_highway_values
```

- **Every variable is in it, for every formula:** the schema's and the styles'. A `var(…)` in a style reads the same ones, so a
  style can use a variable of the schema. If both have one of the same name, the style's counts.
- **Variables in the `osm` scope go over those in `*`,** as presets do. Today only `osm`'s are read. Those are the only two scopes in use, so formulas
  don't ask for a scope.
- **A variable can hold anything that JSON can:** a boolean, an object, a list of objects. A map of speeds can be read as
  `vars.speeds[tags.highway]`. All of it works in a formula, and in a message to a worker (tried Dec 29). Only `VariableValue` and
  `variable.schema.json` limit it today, to text, numbers and lists of those, and `Variable` itself never checked. Three things to know:
  - A `null` in place of the whole variable deletes it, as it does for everything in these files. Inside an object it's a value.
  - JSON has no dates, so a date is text in ISO 8601. CEL's `timestamp()` wants all of it, with a time and a zone: `timestamp(vars.since)` reads
    `"2026-12-29T00:00:00Z"`, and a tag like `check_date=2025-06-01` needs `timestamp(tags.check_date + "T00:00:00Z")`. Dates written
    the same way also compare as text: `tags.check_date < "2026-01-01"`.
  - A key that an object doesn't have is an error, and the formula fails for that feature. So ask first: `tags.highway in vars.speeds && …`.
- **The editor shows a variable as a tree** in Environment, as it shows `source`, since it can be more than a list.
- **All of today's variables are lists, in the schema,** so nothing new shows up until one that isn't is added.
- **A name that isn't there should be an error when the formula is parsed.** Today `lists.nope` parses, and then fails for each
  feature, so a misspelled name looks like a formula that matches nothing. `Expression` can check it, as it checks other names.
- **A variable of the wrong type fails when it's evaluated:** `tags.highway in vars.some_number`. Giving CEL each variable's type doesn't change
  that, because `Expression` parses without checking types. So `vars` is a plain map.
- **Formulas saved with `lists` aren't read.** No release had them.

`var(…)` stays for the properties of a style (`color: 'var(road_casing_color)'`), which aren't formulas.

## Named formulas instead of rulesets and filters

`rulesets` and `filters` become one block, `formulas`, keyed by `FormulaID` (which takes the place of `RulesetID`). `osm_rulesets.json5`
becomes **`rapid_config.json5`**, beside Rapid's other files, with the variables and the formulas:

```json5
formulas: {
  surface_paved: 'tags.surface in ["paved", "asphalt", "concrete"] || tags.tracktype == "grade1"',
  path_highway:  'tags.highway in vars.path_highway_values',
  filter_paths:  'geometry != "vertex" && tags.highway in vars.path_highway_values'
}
```

- **`formulas.get('path_highway')?.matches(…)`** takes the place of `schema.getScope('osm').rulesets.get('path_highway')?.match(tags)`.
- **`FilterFormula` becomes `TagFormula`,** for any formula about `tags` and `geometry`. It has the gate that makes this fast (see "The gate" in
  [`filter-system.md`](filter-system.md)).
- **The filters' names start with `filter_`.** Their formulas have exceptions that only make sense for hiding things: `boundaries` leaves out whatever
  another filter matches. A plain `water` would look like a definition of water. `FilterID` stays, since users' own filters have one too.
- **`uninteresting` is asked about one key at a time,** and matches patterns of keys, which is slow in CEL. Remembering the answer for each key
  makes up for it: 154,800 questions were about 482 keys.
- **A caller's tags aren't kept.** `Expression.evaluate` remembers a copy of the values with `null` for each missing key, for as long as the
  object it was given lives. For an entity's own `tags` that's as long as the entity, so `TagFormula` gives it a copy.
- **`lifecycle` and `surface_semipaved` go.** No code uses those rulesets.
- **`SchemaSystem` still loads the file.** What counts as an area depends on two of its formulas, and that has to change together with the presets.

**Not planned: a formula that asks another one** ("is this `surface_paved`?"). It would need an answer for formulas that ask each other in a
circle, and it reads the tags as a whole, so the gate can't skip it. A shared list in `vars` does most of the job.

## Style selectors

A selector's `match` becomes a formula:

```json5
// before
"highway-footway": { styleIDs: ["footway", "line_narrow"], match: { geometry: "line", tags: [{ key: "highway", value: "footway" }] } }
// after
"highway-footway": { styleIDs: ["footway", "line_narrow"], formula: 'geometry == "line" && tags.highway == "footway"' }
```

- **The cache key of a match** needs the keys that the selectors read (`StyleSystem._getMatchKeys`). `Expression.reads` has them. A
  selector that reads the tags as a whole would need every tag in the key; none of today's do.
- **"Has a value" gets longer.** `{ key: "barrier" }` also means "and not `no`", so it's `!(tags.barrier in [null, "no"])`. 10 of the 104
  conditions are like that.
- **The style that a lifecycle tag belongs to is found wrong today,** and this is the place to fix it. `styleMatch` takes the first key of
  `matchingSelectors[0]` as the most specific, but the list starts with the *lowest* weight. A line with `railway=abandoned` and
  `boundary=administrative` is drawn as a railway in use.

Then `Ruleset` and `PropMatcher` can go. What's left of `PropMatcher` is its converter to CEL (`conditionsToCEL`, about 110 lines), which reads the
conflation rules of Rapid 3.0.0-pre.5. It moves to a file of its own.

## What it costs

Measured Dec 29 on an M4, with the OSM data around Albany, Oregon: the tags of 42,230 ways and tagged nodes, for each of the 17 rulesets, written
in CEL by `PropMatcher.toCEL`. For the selectors, 3,000 different sets of tags. **They gave the same answer every time.**

| | Today | CEL, with the gate | CEL alone |
|---|---|---|---|
| `path_highway` | 18 ns | 56 ns | 151 ns |
| `connected_highway` | 19 ns | 88 ns | 292 ns |
| `surface_paved` | 42 ns | 54 ns | 216 ns |
| `areakeys_force_true` | 72 ns | 198 ns | 495 ns |
| `oneway_forward` | 146 ns | 320 ns | 866 ns |
| `uninteresting`, all of a feature's tags | 260 ns | 2,969 ns | 2,982 ns |
| All 103 style selectors, one feature | 1.7 µs | 3.1 µs | |

The slowest, `uninteresting`, is the one that will be remembered by key. A style is matched once for each different set of tags
(`StyleSystem`'s cache). Steps 3 and 4 still need measuring in the app, on a dense place and on a slow computer (`bun run measure`).

## Steps

Each one can be merged by itself.

1. **`FormulaSystem`, with the environments and `formulachange`.** Built Dec 29.
2. **`vars` instead of `lists`,** with the variables of the schema and the styles, holding any JSON, in the formulas that come with
   Rapid, the editor and its help, and the worker's message. Bryan's saved datasets and filters are converted by hand.
3. **`formulas` instead of `rulesets` and `filters`,** with `FormulaID` and `TagFormula`, in `rapid_config.json5`. `Ruleset` goes.
4. **Formulas in style selectors.** `PropMatcher` goes, and `matcher.schema.json` with it.

Steps 3 and 4 remove about 970 lines of code (`PropMatcher`, `Ruleset`) and 1,200 of their tests, less what's added.

**Old files aren't read.** 3.0 isn't released, so a schema file with `rulesets`, a style file with `match`, and `schema=osm_rulesets` in a link just
stop working. `API.md` and the changelog say what to write.

Docs to bring up to date with each step, besides this one:

| Step | Docs |
|---|---|
| 2 | "Variables" in `API.md` and `modules/core/README.md`, every example with `lists.`, `core.yaml`'s Formula Help |
| 3 | `API.md` ("Tagging Schema", "JSON Schemas"), `data/README.md`, `AGENTS.md` (where domain lists go), `modules/core/README.md` and `modules/lib/README.md`, "Rulesets & Variables" in `knowledge/decisions/data.md`, `knowledge/lessons/testing.md` (how tests load the file) |
| 4 | `style-system.md`, `API.md` ("Map Styling"), `modules/lib/README.md` |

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
