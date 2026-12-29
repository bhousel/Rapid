# FilterSystem: the log

How `FilterSystem` got to where it is, from November 2026: what it cost and what made it faster, and
how its filters became CEL formulas, with the measurements. How it works now is in
[`filter-system.md`](filter-system.md).

This file is a record, and isn't kept up to date. What it says about the code was true on the date
it gives, and "today" means the day it was written. The sections were moved here from the design doc on
Dec 28 2026, so a section number or name in them, and "above" and "below", can mean the design doc's.

**Add to it** when you measure or try something: a dated section at the end, with what you did,
the numbers, and what they say. Then change `filter-system.md` to say what's true now.

| Section | What it is |
|---|---|
| 1 | What a pass cost, and the quick fixes (Nov 19) |
| 2 | Could the filters be formulas? (Dec 18) |
| 3 | The formulas, as built (Dec 27 and 28) |

## 1. What a pass cost, and the quick fixes (Nov 19)

Measured Nov 19 at Staten Island (z16.5, `points`, `indoor`, `landuse` and `boundaries` hidden,
M4). The cull box holds 84,641 entities: 65,695 vertices, 14,928 areas, 1,837 lines, 2,098 points
and 83 relations. 22,527 of them are hidden, and the layer shows about 18,500 features.

**Before:** `filterScene()` took 24.4 ms, 19.6 of it on the vertices, and was about half of the
OSM layer's pass at every place measured. Two things made it slow:

- **The cache was keyed by `entity.key`**, which builds a string (`${id}v${v}`) on every call.
  Looking up 84,641 entities in a `Map` by `key` takes 12.5 ms; in a `WeakMap` by the object, 1.5.
  (The old cache also kept a record until `clearEntity()` or a reset, so records of old versions
  of edited entities stayed, each holding on to the entity's parents.)
- **Nothing remembered the answer.** Each vertex asked each parent way (1.74 on average), and each
  of those copied the way's set of matches into an array to test it.

**Quick fixes (Nov 19):** the cache is a `WeakMap` keyed by the entity, and a feature's answer is
remembered with its matches. The results are the same: for eight sets of hidden filters over the
95,000 entities around that view, the old and new code show exactly the same entities, and
remembered answers equal answers worked out from an empty cache.

| ms | `filterScene()` step, before → after | OSM pass, before → after |
|---|---|---|
| Seattle | 7.7 → 2.2 | 16.3 → 8.2 |
| Staten Island | 30.0 → 9.8 | 54.8 → 32.3 |
| Užice | 106 → 39.4 | 211 → 144 |

(Medians of redraw frames from `bun run measure --fresh`, in two sessions. In one session at
Staten Island, old build then new: the frame's APP phase 57.1 → 34.5 ms, and a pan frame that does
the pass 100 → 72 ms.)

**What's left of it** (Staten Island, 8.4 ms for `filterScene()` on its own):

- 5.8 ms is the vertices: 1.2 looking up each one's parents, 1.7 asking each parent way for its
  geometry type (needed only to work out a way's answer the first time), 2.2 looking up the
  parents' answers, and the rest the checks before them (`version`, forced visible).
- 2.0 ms is `entity.geometry(graph)` for every entity.

**Options that don't need the rethink:**

- **Don't ask about vertices the layer won't draw.** Done (Nov 19; "The vertices that aren't
  drawn" in `graphics-system.md`). The layer draws a vertex when it's "interesting"
  (tagged, an endpoint or an intersection) at effective zoom 16 and up, or when it belongs to a
  selected or hovered way. All 65,695 went through `filterScene()`, then `classify` (4.2 ms),
  then the `vertices` step (5.4 ms), which tested each one. Now the layer leaves out the ones it
  won't draw before it calls `filterScene()` (`OsmNode.vertexKind()`), and asks about the related
  ones by themselves. It still passes every tagged vertex, whatever the zoom, so the counts are
  what they were. The filter step went from 9.2 to 2.6 ms here, and from 48 to 15 in Užice.
- **Remember a vertex's answer too.** It depends on its parents' answers and on the forced-visible
  set, so it needs a version number that both of those bump.
- **Build `entity.key` once.** Other hot loops that use it pay the same cost.

The old cache also hid a mistake in a test. Entities made in tests all have `v` 0, so two tests that
used the same entity ID shared a record: "hides … member ways on a hidden multipolygon relation" passed
only when the matching tests ran before it. It now tags the relation, the way multipolygons are
tagged, and passes on its own.

## 2. Could the filters be formulas? (Dec 18)

**Status:** evaluated and measured Dec 18, decided Dec 26 ("Decided", below), and built Dec 27: all four
steps of "A way to build it". Where the text up to there says "today's matchers", it means the
functions and rulesets that the 16 were before.

Bryan's idea (Dec 18): write the filters in CEL, the language of the Transform and Match formulas
(`Expression`, `design/transform.md`). Then a user can write a filter of their own in the Formula
Editor. Custom filters have been wanted for a very long time.

**It's feasible, and speed isn't what stands in the way:**

- An entity is matched once, the first time something asks about it, and the answer is kept
  (section 3). So a formula's cost is paid as data arrives or is edited, not on every pass. A
  pass over entities that are already matched costs the same whatever the filters are written in.
- The 16 filters as formulas, evaluated one after another, take twice as long to match a feature
  as today's matchers: 3.0 µs against 1.5. Loading downtown Seattle at z16 spends 155 ms on
  matching instead of 93, spread over about 40 frames.
- With a gate that skips the parts of a formula that can't apply to a feature ("The gate", below),
  they take the same time as today's matchers for a feature, and within about 10% over a load.
- One more formula, a user's, costs 0.2 to 0.7 µs for each feature: 6 to 20 ms for everything in
  that view of Seattle, once.

What stood in the way was the design: how a custom filter hides (today's rule would make it nearly
useless), what to do about vertices, and where the filters are kept.

For the measurements, the 16 formulas were written from today's rulesets by `PropMatcher.toCEL`,
which conflation uses to read the rules written before formulas. For every feature measured (82,000,
in the five views below), they match exactly the filters that today's matchers do.

### What it costs

Measured Dec 18 in the debug Chrome (151, M4), with OSM data from a tape, `boundaries` hidden (the
default). A snippet takes the entities that the OSM layer hands to `filterScene()` on a pass,
and matches each feature (everything but the vertices and the relations that match nothing)
against the 16 filters, on fresh copies of its tags, so nothing is remembered between runs.
Medians of 9 runs.

**To match one feature against the 16 filters** (µs):

| View | Features | Today's matchers | Formulas | Formulas, gated |
|---|---|---|---|---|
| Seattle, z17.5 | 4,615 | 1.47 | 2.93 | 1.52 |
| Seattle, z16 | 28,438 | 1.48 | 3.08 | 1.56 |
| Midtown Manhattan, z16.5 | 18,940 | 1.75 | 3.36 | 1.65 |
| Staten Island Mall, z16.5 | 18,787 | 1.40 | 3.04 | 1.25 |
| Washington DC, z16.5 | 16,067 | 1.49 | 2.98 | 1.49 |

Other ways to evaluate them, at Seattle z16:

- Through `Expression.evaluate()` as it is: 5.4 µs. It works out the absent keys again for each
  formula, and it keeps a copy of each feature's tags with the nulls filled in for as long as
  the feature lives: 8.9 MB for these 28,438 features, about 310 bytes each.
- The 16 as one formula that gives a list: 3.0 µs. No gain, so the time goes to the formulas'
  parts and not to calling them.
- With the processor slowed 4 times (Chrome's CPU throttling), every number is 4 times as large:
  5.8, 12.1 and 6.3 µs.

**A whole `filterScene()` with nothing remembered,** as after a reset, or after a filter's formula
changes (ms; a pass over entities that are already matched takes the same in every column):

| View | Entities | Today's matchers | Formulas | Formulas, gated | Already matched |
|---|---|---|---|---|---|
| Seattle, z16 | 46,669 | 74 | 121 | 72 | 8 to 9 |
| Midtown Manhattan | 26,746 | 46 | 84 | 47 | 3.7 |
| Staten Island Mall | 22,010 | 33 | 69 | 34 | 1.7 |
| Washington DC | 25,730 | 35 | 64 | 38 | 4 |
| Seattle, z16, processor slowed 4 times | 46,669 | 268 | 467 | 282 | 32 |

**Over a whole load,** which is where the cost is really paid. The page is reloaded at the view
and every first match of an entity is timed until the load is done (6 loads each, medians):

| View | Entities matched | Today's matchers | Formulas | Formulas, gated | The most in one frame |
|---|---|---|---|---|---|
| Seattle, z16 | 32,900 | 93 | 155 | 99 | 6.8, 9.1, 5.9 |
| Midtown Manhattan | 22,900 | 73 | 121 | 81 | 6.3, 7.4, 5.8 |
| Staten Island Mall | 20,100 | 48 | 88 | 45 | 3.7, 5.5, 2.5 |
| Washington DC | 19,400 | 62 | 101 | 64 | 6.2, 9.3, 5.5 |

(ms. The matching is spread over 35 to 42 frames of a load that takes 11 to 17 s, whichever way
the filters are written. An entity costs more here than in the first table, 2.4 to 3.2 µs with
today's matchers, because a first match also looks up its parents and its geometry.)

Data that arrives is sorted and drawn in chunks that fit a frame's time (`ARRIVED_CHUNK_MS` in
`PixiLayerOsm`), so slower matching means a load that takes a little longer, not longer frames.

**One more formula** (ns for each feature, with its own copy of the tags; the matches are of the
28,438 features of Seattle z16):

| Formula | ns, five views | Matches |
|---|---|---|
| `tags.natural == "tree"` | 140 to 230 | 2,183 |
| `geometry == "point" && tags.amenity in […]` | 130 to 310 | 1,805 |
| the roads with no `surface` | 310 to 490 | 754 |
| `double(tags["building:levels"]) >= 10.0`, guarded | 170 to 320 | 139 |
| `tags.name.lowerAscii().matches(…)`, guarded | 160 to 500 | 14 |
| `tags.exists(k, k.startsWith("addr:"))` | 290 to 720 | 6,708 |

So a user's filter costs 6 to 20 ms for the 28,438 features of that view, once. Counting what a
formula matches in the view, as it's typed in the editor, costs the same.

### What's in the way

- **Today's rule for hiding would make a custom filter nearly useless.** A feature is hidden when
  every filter it matched is hidden. Every point matches `points`, and every building `buildings`,
  so a custom filter that's turned off hides none of them by itself. At Seattle z16, all 2,183
  trees are points, and all 139 buildings of 10 levels or more match `buildings`. Of the 72
  fences, 69 match only `others`, and those are the only ones of the three that it could hide.
  The rule did the right thing in the other direction: with everything else off, a custom
  filter that's on shows only what it matches. (Decided: see "Decided".)
- **Vertices match nothing.** A vertex follows its ways, so a formula can't hide or show
  crossings, kerbs or bollards that are nodes of a way: the detail that pedestrian mapping is
  about. Letting formulas ask about tagged vertices (`geometry == "vertex"`) is possible, since
  the layer already passes every tagged vertex, but the rule in section 1 would need an exception.
  (Built Dec 27: "Tagged vertices".)
- **`Expression` read only maps, and `geometry` is a string.** Fixed Dec 26: it can read plain values
  too (`ExpressionEnvironment.plainValues`). Later ones could be the entity's `type`, `user`,
  `timestamp` and `version`, for "not touched since 2015" or "mine".
- **`Expression.evaluate()` keeps a copy of the tags** for each feature (above), for as long as the
  tags it's given live. A filter gives it one copy of the feature's tags, for all the formulas, and
  lets it go. That keeps nothing, and with the gate takes no longer than filling in the nulls by hand
  (0.6 µs a feature for both, for 14 formulas on made-up tags, in Node).
- **A `null` for a missing tag counted as a tag.** `tags["building:levels"] == null &&
  tags.exists(k, k.startsWith("building:"))` was true for `building=yes`. Fixed Dec 26: `exists()`,
  `size()` and `pastFuture()` don't see the nulls. (`"x" in tags` still does, in a formula that
  also names `tags.x`: `has(tags.x)` is the way to ask.)
- **`Expression.conjuncts()` cut some parts wrong**, which the gate found. Fixed Dec 18.
- **A formula can fail for a feature** (`double("3 m")`). It then doesn't match. The editor should
  say how many features in the view it failed for.
- **A changed formula forgets every match** (a new cache, and one pass at the "nothing remembered"
  cost above). So does a change to the schema's lists, which nothing handles today (section 3).
- **`matches()` runs a JavaScript regular expression,** which can take very long on a bad pattern.
  CEL itself can't loop. It matters once a formula can come from somewhere else (a link).
- **A formula that depends on the zoom can't be remembered for an entity.** For section 6, the
  formula would say which features, and something beside it (a filter's lowest zoom) when.
- **Where they're kept.** A setting over 255 characters doesn't sync (`design/settings-system.md`),
  and a formula can be longer. Lookup tables are kept in `DatabaseSystem`, in this browser only.
  `disable_features=` in a link names filters by ID, and a custom filter's ID means nothing in
  another browser. (Decided: a store in `DatabaseSystem`.)

### A way to build it

1. **`Expression`** (done Dec 26): `geometry`, `pastFuture(tags)`, `conjuncts()` fixed, and no key
   that a feature doesn't have found by `tags.exists(…)`.
2. **`FilterSystem`** (done Dec 27): filters that are a formula, beside the 16; the gate; the rule for
   a custom filter that's off; forgetting the matches when a formula or the schema changes; counts for
   them in `getStats()`; and the store they're kept in.
3. **The UI** (done Dec 27, "Built so far"): the custom filters in the list of filters, each with an f(x) that opens the
   Formula Editor (a third subclass of `AbstractUiFormulaEditor`: `tags` and `geometry` of a feature
   in the view, stepping through them as Match steps through samples). The editor already counts
   the features a formula hits, and those it fails for (`FormulaCounter`).
4. **The 16** (done Dec 27, "The 16"): moved into data as formulas, and then made editable like the user's own
   ("Decided").

## 3. The formulas, as built (Dec 27 and 28)

### Decided

Bryan, Dec 26:

- **A custom filter that's off hides everything it matches,** whatever else the feature matched. One
  that's on counts as a match like any other, so with the rest off it shows what it matches.
- **Formulas see tagged vertices** (crossings, kerbs, bollards), the detail that pedestrian mapping is
  about. Left out at first, and added Dec 27: "Tagged vertices", below.
- **Custom filters are kept in a store of their own in `DatabaseSystem`,** as the lookup tables are,
  so in this browser only. Whether each is on is kept with it, not in the synced
  `filters.disabledFilters`.

Bryan, Dec 27, once the 16 were formulas:

- **Every filter can be changed or deleted,** the ones that come with Rapid too. "Restore defaults" puts
  those back as they were, and leaves the ones that the user added.
- **They're all in the `DatabaseSystem` store,** which gets the ones that come with Rapid if they aren't there.
- **A filter needs a name, and its ID is made from it.**
- **"Everything Else" (`others`) is the only one without a formula:** what no other filter matches.
- **Off hides everything it matches, for every filter.** The 16 had another rule (hidden when *every* filter
  it matched is off), and in one list where they're all editable, nobody could tell why they'd differ.

What that last one costs:

- Turning off Points hides every point, whichever other filters are on. "Show only what this
  filter matches" doesn't work by turning the rest off, unless it's vertices. It would need something of its own.
- `boundaries` is off by default, so its formula leaves out whatever another filter matches. (Otherwise a
  park that's a protected area would be hidden for everyone.) With that, nothing is hidden by default that
  wasn't before: no differences for the 82,944 tagged features and geometries of four places. Of 240,000 random
  ones, the only ones were boundaries with `parking=multi-storey`.

### The 16

Built Dec 27. Rapid's own filters are formulas too, in `filters` in `data/osm_rulesets.json5`:

- **`SchemaSystem` holds them** (`scope.filters`), as it does the rulesets, so an asset that's merged
  later can replace a formula, or delete one with `null`. `FilterSystem` keeps the list of the 16 and their order,
  and reads the formulas again when the schema changes. A filter without a formula, or with one that
  can't be parsed (logged to the console), matches nothing.
- **They match what they did.** Compared with the matchers they replaced, on 900,000 combinations of
  tags and geometry made at random (with `no`, `""` and lifecycle values among them), and 91,061 from
  54,881 features in Boston, DeKalb, Boise and Hazard: no differences.
- **The list of the 16 is in `FilterSystem`** (`BUILTIN_IDS`), with `others`, which has no formula in the data.
- **`tag=no` counts as not having the tag,** as it did in the rulesets, so they say
  `!(tags.power in [null, "no"])` where a user would write `tags.power != null`.
- **Each says which geometry it's about.** Most start with `geometry != "vertex"`, so a vertex matches
  none of them. This changed one thing: in the preset list, a vertex preset is no longer
  marked as filtered by one of the 16 (a power tower on a line, with Power off). The map never hid such a
  vertex by its own tags.
- **The `filter_*` rulesets are gone,** since nothing else used them. The road and path ones
  (`major_vehicular`, …) stay for the styles, validators and conflation; the formulas read the same lists.
- **Speed is about the same:** 98 ms against 91 to match those 91,061 against the 16 (Bun, M4, medians of
  12 runs), and in the browser ("Measured again, as built", below).

### Measured again, in the browser

Dec 27, in headless Chrome with a profile of its own (M4, 1500 × 900), with OSM data from tapes. The build
before the 16 became formulas (`1b8a203a0`) against the one where every filter can be edited (`9b2820d4b`), in turns.
In ms, before and after:

| | Boston, z16.5 | Seattle, z16 | Midtown Manhattan, z16.5 |
|---|---|---|---|
| Entities in view (features that filters are tried on) | 26,948 (6,267) | 44,838 (19,433) | 37,559 (13,779) |
| Matching over a whole load (median of 3) | 54, 66 | 66, 74 | 102, 117 |
| The most of it in one frame (median of 3) | 4.0, 5.3 | 5.6, 4.4 | 5.3, 6.7 |
| `filterScene()` with nothing remembered (mean of 2 loads) | 20, 21 | 46, 49 | 41, 38 |
| The same with 6 filters of the user's own | 30, 29 | 69, 72 | 57, 54 |
| `filterScene()` with nothing remembered, processor slowed 4 times | 123, 116 | 264, 266 | 227, 217 |

- **The formulas cost 7 to 15 ms more over a load, and no more than before in a pass.** A pass over
  entities that are already matched is the same (6 to 14 ms, both builds).
- **A filter of the user's own costs 1 to 4 ms for everything in view, once.**
- **Saving a formula matches everything in the view again,** which adds 30 to 65 ms to what any change to the filters
  costs.
- **Any change to the filters, even a checkbox, held up a frame for 210 to 355 ms,** in both builds. It wasn't the
  matching: `MapSystem` marked the whole OSM layer dirty on `filterchange`, so everything in view was
  styled and drawn again. Fixed Dec 28, below.

The longest frame after a change, in ms, before and after that fix (Dec 28, same setup, median of 5 or 8):

| | Boston, z16.5 | Seattle, z16 | Midtown Manhattan, z16.5 |
|---|---|---|---|
| Power | 236, 75 | 362, 88 | 348, 94 |
| Points | 219, 81 | 339, 89 | 194, 83 |
| Buildings | 219, 77 | 346, 84 | 175, 81 |
| Saving a formula | 249, 103 | 377, 119 | 207, 127 |
| (A redraw with nothing changed) | 78, 77 | 92, 91 | 87, 81 |

- **A checkbox now costs what a redraw does,** and the map is done after 85 to 135 ms, where it took 330 to 700.
- **What's drawn is the same** as after marking everything dirty: 21 changes in a row at Seattle z16 and at z18.5,
  comparing every feature (style, label, place), and the pixels without labels after 13 of them. Labels
  keep the places they have where they can, so a few differ from placing all of them again.
- What's left is the pass itself. Matching again only for the filter that changed would save about 30 ms after a save.
