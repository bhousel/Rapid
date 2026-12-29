# Filter System Design

**Status:** Started Nov 2026, as a record to build on. Sections 1 to 4 describe `FilterSystem` as it
is, with measurements. The quick fixes in section 4 are done (Nov 19). Section 6, a filter that
decides the level of detail, is a direction and a list of open questions: nothing is designed or
built. That work comes after the `pixi-8.23` branch lands. Section 7 (Dec 18) evaluates writing
the filters as CEL formulas, so that users can write their own. Its design was decided Dec 26, and
it's built (Dec 27): Rapid's own filters are formulas, and users can change or delete any filter, and
write more, in the Formula Editor. Section 8 (Dec 28) is the range of levels and layers, and
section 9 the range of dates.

`FilterSystem` (`modules/core/FilterSystem.ts`) decides which OSM features are hidden from the map.
The user sees it in two places: the **Filters** pane, with the list of filters (`UiSectionFilters`, "Features"), a
checkbox for each, from "Points" to "Everything Else", and the range of levels (`UiSectionLayerFilters`, "Level and
Layer") and of dates (`UiSectionDateFilters`), and the **"N hidden features"** notice in the footer (`UiFilterStatus`).

## Words used here

- **Filter:** a named category of features with a formula that says whether an entity belongs to
  it, from the entity's tags and geometry type. Rapid has 16 of its own: `points`,
  `traffic_roads`, `service_roads`, `paths`, `buildings`, `building_parts`, `indoor`, `landuse`,
  `boundaries`, `water`, `rail`, `pistes`, `aerialways`, `power`, `past_future`, and `others`
  ("Everything Else", which has no formula). The user can change or delete them, and add their own.
- **Match:** an entity matches every filter whose formula gives true for it, so it can match
  several (a building tagged as a power substation), one, or none. `others` matches a feature only when
  nothing else did.
- **Hidden filter:** one the user turned off. `boundaries` is hidden by default.
- **Hidden entity:** one that matched a hidden filter, whatever else it matched. The answer to "is it
  hidden" is the first of those filters, or `null`.
- **Pass:** one run of a map layer over its data (`design/graphics-system.md`). The OSM layer asks
  about every entity in its cull box on each pass.

## 1. The rules

- **Tags and geometry decide, through formulas.** What each filter matches is a formula in
  `data/osm_rulesets.json5` (`filters`; section 7, "The 16"), or the user's. `points`
  tests the geometry type only, and `others` takes what no other filter matched. Several leave out features with a lifecycle prefix
  (`construction`, `disused:…`), which `past_future` matches unless the feature is a road or path
  in use.
- **A filter that's off hides everything it matches,** whatever else that matches (since Dec 27; before,
  a feature was hidden when *every* filter it matched was off).
- **Only downloaded features can be hidden.** An entity without a `version` (the user just made it)
  is always shown. (Not so for the ranges of levels and dates: sections 8 and 9.)
- **A vertex follows its ways.** It matches none of the 16 filters as they come, and is hidden when every
  one of its parent ways is hidden. A filter that the user wrote can match a vertex, if it's tagged, and then
  that decides (section 7, "Tagged vertices").
- **A plain member follows its relation** (iD#2548, iD#2887). A way that matched nothing better
  than `others` takes the matches of its parent relation when it belongs to one multipolygon and
  nothing else, or only to boundary relations. That's how the untagged inner ring of a hidden wood
  is hidden too. Relations other than multipolygons (which are areas) and boundaries match nothing.
- **Forced visible.** `forceVisible(entityIDs)` names entities to show whatever the filters say
  (and the members of those that are relations, one level down). Select, move and rotate modes use
  it for the selection, and the KeepRight and Osmose panes for the features of the open issue.
- **Hidden features can't be edited by accident.** `hasHiddenConnections()` says whether an entity
  touches something hidden. Dragging a node and continuing a line refuse when it does, and the
  lasso skips hidden nodes.
- **Where the hidden filters come from:** the setting `filters.disabledFilters` (synced between
  the user's browsers), or `disable_features=` in the URL, which wins for the session without being
  saved (`API.md`).

Only OSM data is filtered. Rapid datasets, custom data and the other layers don't ask.

## 2. Who asks

| Caller | Asks | When |
|---|---|---|
| `PixiLayerOsm.render()` | `filterScene(entities, graph)`: the entities that aren't hidden. It also counts the hidden ones per filter. | Every pass, for everything in the cull box |
| `PixiLayerOsm`, without a pass | `filterEntity()` and `leaveScene()`: the same for one entity, keeping the counts | For what changed, arrived, or left the cull box |
| `UiFilterStatus` | `getStats()`: those counts | When it renders |
| `DragNodeMode`, `ContinueOperation`, `Context.hasHiddenConnections()` | `hasHiddenConnections()` | Before an edit |
| `LassoBehavior` | `isHidden()` | For each node in the lasso |
| `SelectMode`, `MoveMode`, `RotateMode`, `UiKeepRightDetails`, `UiOsmoseDetails` | `forceVisible()` | Entering and leaving |
| `UiPresetList` | `isHiddenPreset()`: would a feature with this preset be hidden | Listing presets |
| `UiSectionFilters` | `toggle()`, `enableAll()`, `disableAll()`, `isEnabled()` | The checkboxes |
| `UiSectionFilters` | `saveFilterAsync()`, `deleteFilterAsync()`, `restoreDefaultsAsync()`, and `canMatch()` for the features to test one on | Changing the filters |

A change to the hidden filters emits `filterchange` and requests a redraw of the OSM layer. Its pass
shows and hides features, and leaves the ones that stay as they were drawn: nothing is marked dirty.
The virtual pins on areas go by the Points filter, and the pass decides on them each time too.

## 3. What it remembers

`_cache` is a `WeakMap` from an entity to what's known about it:

- `parents`: its parent ways (a vertex) or parent relations (anything else).
- `matches`: the set of filters it matched.
- `hidden`: the answer to "is it hidden", for one set of hidden filters (`hiddenVersion`).

An edited entity is a new object, so it starts with no record, and a record goes away with its
entity. What makes a record stale, and what clears it:

- **The entity's relatives changed** (a way joined a relation, a node joined a way). The system
  hears the editor's `stagingchange` and `merge` itself (since Nov 24; `MapSystem` used to do
  it), and forgets every entity in a staging change's `difference.complete()` (what changed, the
  nodes of changed ways, the members of changed relations, and all their parents), and every
  entity that arrives in a `merge`.
- **The hidden filters changed.** `_hiddenVersion` counts those changes, and a `hidden` answer is
  only used for the version it was worked out for. The matches stay.
- **What the filters match by changed:** a custom filter's formula, or the schema's rulesets and lists
  (`schemachange`, since Dec 27). It starts a new cache.
- **`resetAsync()`** starts a new cache.

Vertices have no remembered answer: each asks its parent ways, whose answers are remembered. (What a
tagged one matched of the custom filters is remembered, as for anything else.)
Forced-visible entities are checked before the cache, so nothing needs clearing when they change.

**The counts** (for the footer) come from remembering what hides each hidden entity in the scene.
Each is counted once: under the range that hides it, or else the first hidden filter it matched.
Vertices without interesting tags aren't counted. `filterScene()` starts them again on a pass. Most
changes are drawn without a pass (an edit, a deselected feature, a pan, data that arrives), so the
layer asks `filterEntity()` about each entity it draws again, and calls `leaveScene()` for the ones
that were deleted or left the cull box. (Until Dec 28, only a pass counted, and a point that an
edit hid wasn't in the footer.)

**Known gaps:**

- **The cache isn't per graph.** `parents` is whatever the first graph asked about returned. Every
  caller passes the staging graph today.
- **The counts are for one scene.** They describe the OSM layer's cull box (the view plus 256 px),
  and a second caller of `filterScene()` would replace them.
- **The count per filter isn't the same on every load.** With `traffic_roads` and `paths` both
  hidden, three loads of one view at Staten Island hid the same entities and gave two different
  sets of counts. Probably a tagged vertex shared by a hidden road and a hidden path: it's counted
  under its first parent way's filter, and the parents come in the order the data arrived. (Not
  traced further.)

## 4. What it costs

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

## 5. What's wrong with it as a design

Beyond the gaps in section 3:

- **It answers "show or don't", per broad category.** A scene is either drawn with every building,
  fence and footway in it, or the user hides a whole category by hand. Nothing depends on the zoom
  or on how full the view is.
- **The places that are slow to draw are the places that are too full to edit.** The difficult
  places in `design/graphics-system.md` (Užice, Staten Island, Golmud) are worst cases on purpose,
  and a view with 60,000 features in it is unusable however fast it's drawn.
- **Level-of-detail rules already exist, scattered through the renderer:** nothing below zoom 12
  (`MINZOOM` in most layers), a Rapid dataset from a service from 14 (`PixiLayerRapid`), points from
  effective zoom 16 (`PixiFeaturePoint.minZoom`, which a layer can set), vertices and line markers from effective zoom 16 (`PixiLayerOsm`,
  `PixiFeatureLine`), no vertices or midpoints for a selected feature smaller than 25 px, no label
  along a line smaller than 40 px or around an area smaller than 600 px (`PixiLayerLabels`), a
  virtual pin on an area only when its preset is "interesting enough". Each is a constant in the
  code that uses it.
- **The filters are fixed in the constructor**, though the rules they test are data. Each match
  looks its ruleset up again (`schema.getScope('osm').rulesets.get(…)`).
- **It asks about everything on every pass**, when the answer for an entity only changes with its
  tags, its relatives or the user's choices.

## 6. Where it's heading: level of detail

Bryan's direction (Nov 19): the filter should get smarter about leaving details out at low zooms
and letting them appear at higher ones, instead of only sorting features into broad categories that
are either in or out. Once the scene holds what a mapper can use at that zoom, most of the
rendering problems at the difficult places go away at the source.

**The user has to know that something was left out** (Bryan, Nov 19). In Užice someone mapped
every bollard and tree, and a mapper who arrives there shouldn't have to wait for all of them to
be drawn. But if they're left out silently, the next mapper adds the trees again. So whatever
classifies features by importance also has to say, on the map or beside it, that there's more
detail here than is shown, and what kind. This system should own that.

### Who would do what (discussed Dec 28 2026, not designed further)

A zoom limit stands in for how much there is to draw. A brand's gas stations are too far apart to find
at zoom 16, and every building of a city is too much at 13. The idea (Bryan): the scene knows how
cluttered it is, that sets a threshold, and what's less important than the threshold isn't drawn.
- **Importance is a number: the lowest zoom at which a feature is shown.** `PixiFeaturePoint.minZoom`
  is that number for points, and today a layer sets it: 0 for the points of a small Rapid dataset
  (`RapidDataset.isSmall`), 16 for the rest. Something smarter can work it out later.
- **`SchemaSystem` ranks.** It depends mostly on a feature's tags, so it can be a ruleset, worked out
  once for each entity.
- **`PixiScene` measures** how much is in view, and only reports it.
- **`FilterSystem` picks the threshold, and tells the user.** It already counts what's hidden. It
  would have to cover Rapid datasets and custom data too.
- **Layers skip what's left out; features don't hide themselves.** Once a feature can decide not to
  draw, it has already been made, which is much of the cost. (Every point below zoom 16 is made and hidden today.)
- **The threshold changes with the zoom, not while the map pans,** or features would come and go between
  a dense place and a sparse one.

Questions to answer first:

- **What ranks a feature?** Its tags (through rulesets, as today), its size on screen, its
  preset, how much else is near it, or a mix. Buildings in a dense city and solar panels in a
  field are both "many small areas", and a mapper wants them at different zooms.
- **Hidden by the user and left out for now are different things.** A hidden feature is protected
  from edits (`hasHiddenConnections()`) and counted in the footer. What should a feature left out
  for the zoom be: selectable from the sidebar, protected, counted, drawn simplified or faint?
- **Who decides?** This system, `StyleSystem` (which already matches tags to a style), or the
  layer. The rules in section 5 would move to wherever that is.
- **Pop-in.** A zoom change restyles everything in the cull box already. Features appearing with
  the zoom add to that frame; the frame stats (`RenderFrame`) can say how much.
- **A budget, or thresholds?** (See also above, Dec 28.) Fixed zoom thresholds are predictable. A budget (so many features
  per map tile, the most important first) adapts to the place, and changes what's drawn as the
  user pans.
- **Other data.** Rapid datasets and custom data aren't filtered at all today. A small dataset is
  shown at any zoom, and a big one from a fixed zoom (`rapid-system.md`).
- **Vertices** are 78% of the entities in Staten Island's cull box, and about 1 in 20 of them is
  drawn (about 3,500 of 65,695). Whatever the design, they should be reached through the ways that
  are drawn, not gathered and tested one by one.

## 7. Filters as formulas (CEL)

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

### Built so far

- **`FilterFormula`** (`modules/lib/FilterFormula.ts`) is a filter's formula, parsed, with the gate.
- **`FilterSystem` treats them all alike.** `saveFilterAsync()` makes or changes one, `deleteFilterAsync()` deletes
  it, `restoreDefaultsAsync()` puts the 16 back, `getFilter()` gives what the user sees of one, and `displayName()` is what
  the UI calls it. They're listed in this order: the 16, the user's as they were added, and `others`.
- **They're in the `DatabaseSystem` `filters` store** (schema v5). For one of the 16, the record says only what
  the user changed: a `null` name, description or formula is Rapid's own. So a filter that isn't changed
  gets a new version's formula, and the user's language. Saving what it was already is `null` again.
- **A deleted one of the 16 leaves a record that says so** (`isDeleted`), or it would be added again at the next start.
- **Whether one of the 16 is on stays in the setting** `filters.disabledFilters`, which syncs. For the user's
  own it's in the record. `disable_features=` in a link is about the 16 only: a link leaves the user's own
  filters as they are. "Restore defaults" turns them all on but `boundaries`.
- **An ID is made from the name once** ("Big trees" is `big_trees`), and stays when the filter is renamed. It avoids
  the user's others, and all of the 16, deleted or not. Two tabs that are open at once don't know each
  other's new filters, so one of the same name replaces the other's.
- **"Everything Else" is relative to every filter,** so a filter for fences takes them out of it. A plain member
  that a user's filter matches doesn't take its relation's matches. With Points deleted, it has the points too.
- **There are no lookup tables in a filter's formula:** one that names a table matches nothing. They
  turn a dataset's fields into tags, so the Formula Editor leaves `tables` and `lookup()` out here.
- **The list in the Filters pane** (`UiSectionFilters`) has for each an f(x) button that opens it and an X that
  deletes it, and links under them to add one and to restore the defaults. Deleting and restoring ask first
  (`UiAreYouSure`). A new filter is on, so nothing changes on the map until it's turned off.
- **They're written in the Formula Editor** (`UiFilterFormulaEditor`, a subclass of
  `AbstractUiFormulaEditor`), which has the filter's name and description too, and a button to delete it, which
  asks first. The description is its tooltip in the
  list (or the formula, with none). OK needs a name, and a formula that can be parsed.
- **Environment shows the `tags` and `geometry` of a feature in the view,** and its buttons step through
  the features that have tags. It starts on the selected feature, else on the first that the filter
  matches. A click on a tag puts it in the formula, and the tags that the formula reads are marked.
- **Test Result says whether that feature matches,** part by part, and how many of the features in the
  view do ("Matches 3 of 126 features in view"), hidden or not. It tries the features that filters
  are tried on (`FilterSystem.canMatch()`), as they were when the editor opened. It tests a feature's
  own tags, so it doesn't count a plain member that takes its relation's matches.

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

### Tagged vertices

Decided and built Dec 27. A vertex with interesting tags (`OsmNode.vertexKind()` is `tagged`) is tried
on the filters, with `geometry` as `"vertex"`. The 16 match none as they come, so it's about the user's. The first of these that applies decides:

1. One that's forced visible (selected), or that the user just made, is shown.
2. If a filter that's off matches it, it's hidden.
3. If a filter that's on matches it, it's shown, even if its ways are hidden. With the rest off,
   a filter for crossings shows the crossings alone, to declutter a place.
4. Otherwise it follows its ways, as an untagged one always does.

What follows from that:

- **A hidden vertex shows while its line is selected, hovered or being drawn**
  (`PixiLayerOsm._isHiddenVertex()`), as the untagged ones do. Otherwise the line would seem to have no
  node there, and someone could add a second one. It still has to have a way that's shown
  (`FilterSystem.isHiddenWithWays()`).
- **Hiding a vertex doesn't stop anyone from editing its way:** `hasHiddenConnections()` still asks about
  ways only. A vertex that's shown without its way can't be dragged.
- **A formula that doesn't ask for the `geometry` matches vertices too:** `tags.surface == null` matches
  a crossing. The 16 say `geometry != "vertex"` for that reason.
- **In the editor,** tagged vertices are among the features to step through and to count, and in the
  preset list a filter that's off marks a vertex preset as filtered.

### What a formula looks like

A filter's formula reads two names, `tags` and `geometry`, and gives `true` for a feature that
belongs to the filter:

```
paths       geometry != "vertex" && tags.highway in lists.path_highway_values
buildings   geometry != "vertex"
            && (!(tags.building in [null, "", "no"])
              || tags.parking in ["multi-storey", "sheds", "carports", "garage_boxes"])
            && !pastFuture(tags)
landuse     geometry == "area" && (…) && !pastFuture(tags)
```

The kind of filter a user might write (the ones measured below):

```
tags.natural == "tree"
geometry == "point" && tags.amenity in ["bench", "waste_basket", "bicycle_parking"]
(tags.highway in lists.major_highway_values || tags.highway in lists.minor_highway_values) && tags.surface == null
tags.building != null && tags["building:levels"] != null && double(tags["building:levels"]) >= 10.0
tags.name != null && tags.name.lowerAscii().matches("starbucks|dunkin")
tags.exists(k, k.startsWith("addr:"))
```

- **A tag the feature doesn't have is `null`**, and the schema's lists are in the map `lists`, as in
  every formula.
- **The lifecycle test is a function,** `pastFuture(tags)`. It goes
  through every key and value (`_isPastFuture`). CEL can say that with `tags.exists(k, …)`, but
  it's slow: the 16 filters take 7 µs a feature that way, against 3. Rapid already adds functions
  to CEL from JS (`same()`, `lookup()`).
- **Only the match function became a formula.** The rest of section 1 stayed as it was then: `others`
  matches last, an untagged vertex follows its ways, a plain member follows its relation, forced visible,
  and the cache.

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

### Measured again, as built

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

### The gate

Most features have none of the tags that most filters ask about: a building has no `highway`,
`power` or `railway`. The gate uses that, and it works for any formula, a user's too:

- A formula is cut into the parts that must all hold (its top-level `&&`s, `Expression.conjuncts()`).
- A part that reads tags only by name (`tags.highway`, `tags["building:part"]`) sees nothing of a
  feature but those keys and its geometry. For a feature that has none of the keys, it gives what
  it gives for a feature with no tags at all. That answer is worked out once for each geometry.
- A part that reads no tags (`geometry != "vertex"`) is the same for every feature of a geometry. It's
  left out where it holds, and where it doesn't, the formula matches nothing of that geometry.
- So before a part is evaluated, the feature's tags are checked for the part's keys. If none is
  there, the answer is the one worked out already. A part that reads the tags as a whole
  (`pastFuture(tags)`, `tags.exists(…)`) is always evaluated.

Of the 15.4 parts that the 16 formulas have for a feature of Seattle z16, 2.7 are evaluated.
The results are the same as without the gate, for every feature measured.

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

## 8. Levels and layers

Built Dec 28. Where there's a lot above or below other things (a mall, a station, a downtown with tunnels), the user
picks a range to show, and what's outside it is hidden, whatever the filters say. People have long asked iD for it
(iD#2746, iD#4780, iD#6225, iD#12006).

OSM has two tags for this. `level` is a floor of a building, and `layer` says what's drawn over what. In both, 0 is
the ground, also when the tag is missing. In the data for Boston, Seattle and Midtown Manhattan (Dec 28):

- They agree on which side of the ground a feature is, and not on the number. Of the 697 features with both in
  Manhattan, 693 have the same sign, but 268 (38%) have a `layer` that isn't among their levels.
- What's underground often has only one of them. In Seattle, 185 of the 189 features with a negative `layer` have no `level`.
- `level` often isn't one whole number: lists and ranges (`0;1`, `-1-3`), and fractions (19% in Manhattan).

### Decided

- **One range for both, or one for each** (`levelMode`, a setting). A choice at the top of the section, not a "lock" that
  moves two ranges in step: with the numbers above, that would hide the wrong things.
  - *Together* (the default): a feature has one height (`OsmEntity.heightRanges()`): its `level`, else the floors it has
    if it's a building, else its `layer`. So level 1 hides the streets.
  - *Separately*: a feature has to be in both ranges. One without a `level` goes by its `layer` only.
- **A feature is shown if any of its levels is in the range**, if only in part. `repeat_on` counts as levels too.
- **Without a `layer`, only tags that say so put a feature above or below the ground** (`layerRanges()`): a tunnel or
  `location=underground` is at -1, a bridge at 1. `OsmEntity.layer()` isn't for this. It's the order to draw in, with
  rivers and covered ways at -1 and power lines at 10.
- **A building shows on every floor it has** (`buildingFloors()`), to see where you are. One that doesn't say how many
  floors it has shows on every floor from the ground up. Below ground, a building only shows if it says it has floors there
  (`building:levels:underground`, `min_level`), or most of a city would be in the way of its tunnels.
- **A vertex follows its ways**, unless it has a `level` or `layer` of its own (an elevator).
- **New features follow the range too**, by their own tags. One with neither tag always shows, or it would be gone
  as soon as it isn't selected.
- **A new feature starts on the level that's shown** (`newFeatureTags()`), if that's one level and not the ground: a point
  added on level 2 has `level=2`. (Not one added on a line or a wall: that's a vertex, which follows its way.) With one range for both it's always a `level`. With two, it's whichever is set.
  It still opens the list of presets, and `missing_tag` doesn't count these tags as saying what a feature is.
- **The buttons go to the next level there is something on:** whole numbers, and the fractions in the view. From "any",
  the first press is 0.
- **The footer says which range is shown,** also when it hides nothing, since it's easy to forget. It has up to 3 chips
  (`UiFilterStatus`): how many features are hidden, the levels, and the dates.
- **The range isn't saved.** It's for the place being edited, and the map would look empty the next day.

### What it costs

The longest frame after a change, in headless Chrome (M4, 1500 × 900): 53 to 98 ms at Seattle z16 and Midtown Manhattan
z16.5, where a redraw with no change is about 60. After each of 33 changes, what was shown was the same as after drawing
everything again. (As for any filter, nothing is styled again.)

## 9. Dates

Built Dec 28, beside the range of levels, and it works the same way. OSM maps what exists now, so it's of little use there.
OpenHistoricalMap (OHM) maps everything that ever existed, in the same place, and can't be edited without it. Rapid
can't edit OHM yet, but this is designed for it, going by what OHM's fork of iD does and what its users reported:

- **A feature is shown if it existed at some time in the range,** from `start_date` to `end_date` (`OsmEntity.dateRange()`).
  Touching counts. Without an `end_date` it still exists, and without a `start_date` it was always there.
  So what has no dates always shows, as in OHM.
- **Dates are read as people write them** (`utilDateRange()`): ISO dates, years BCE, OSM's approximate dates
  (`~1855`, `1860s`, `C18`, `before 1855`), and the EDTF that's used (`18XX`, `1970~/1999~`). Failing that, a value with one
  year in it is that year (`July 2023`). All the 1,070 dates in Seattle and Midtown Manhattan can be read.
  What can't be read counts as missing, so it never hides anything.
- **An approximate date is the longest time that it can mean.** A house from `C18` shows for 1710.
- **A plain date wins over `start_date:edtf`,** which is only used without one.
- **Days are compared as numbers (YYYYMMDD).** OHM's fork compares the months whatever the year, and so hides a way
  of 1867-03-25 to 1960-12-31 for the year 1939 (OHM#703, traced by reading the code).
- **New features are hidden too, by their own dates.** OHM's fork never hides them, which its users complain about
  (OHM#1062). They don't get dates by themselves: a range to look at isn't when something was built.
- **The untagged ways of a boundary go with it,** as those of a multipolygon do: shown if any of their relations is.
- **The fields take what a `start_date` does,** so `1860s` in both shows that decade. What isn't a date is put back.
- **Not saved,** as for levels.

A change costs what it does for levels: 48 to 69 ms for the longest frame at Seattle z16 and Midtown Manhattan z16.5 (the first
one reads the dates: 133 and 168).

### Next, for OHM

- The range in the URL (OHM has `daterange=1885,1886`), for links to a time and place.
- `crossing_ways`, `almost_junction` and `close_nodes` leaving out features that never existed at the same time.
- Fields for dates, and dates in the labels.

## 10. Tests

`test/unit/core/FilterSystem.test.js` covers the formulas of the 16, changing, deleting and restoring them, the rules
in section 1, the cache, the settings, the custom filters and the ranges of levels and dates (how tags are read is in `OsmEntity.test.js`, and dates in `date.test.js`). `test/unit/lib/FilterFormula.test.js` checks that the gate gives what
the whole formula does. `test/dom/ui/sections/UiSectionFilters.test.js` covers the list and the
editor, `UiSectionLayerFilters.test.js` and `UiSectionDateFilters.test.js` the ranges, and `test/e2e/filters.test.js` checks that a custom filter hides features on the map and
survives a reload, that a user can write one, change it and delete it, that one of the 16 can be changed, deleted and restored, that a
hidden vertex shows while its line is hovered, that a new point starts on the level that's shown, that the footer counts a point that an edit hides, and that a range of dates hides what didn't exist then. Entities made in tests all have `v` 0, so with the old cache two tests that used the
same entity ID shared a record: "hides … member ways on a hidden multipolygon relation" passed
only when the matching tests ran before it. It now tags the relation, the way multipolygons are
tagged, and passes on its own.
