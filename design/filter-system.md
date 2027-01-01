# Filter System Design

> **Status:** Built (Nov and Dec 2026), except section 6, a filter that decides the level of detail, which is a
> direction and a list of open questions. What was measured, and how the filters became formulas, is in
> [`filter-system-log.md`](filter-system-log.md).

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
  `data/rapid_config.json5` (`filter_*`; section 7, "Rapid's own"), or the user's. `points`
  tests the geometry type only, and `others` takes what no other filter matched. Several leave out features with a lifecycle word in their tags
  (`construction`, `disused:…`), which `past_future` matches unless the feature is a road or path
  in use.
- **A filter that's off hides everything it matches,** whatever else that matches.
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
  hears the editor's `stagingchange` and `merge`, and forgets every entity in a staging change's `difference.complete()` (what changed, the
  nodes of changed ways, the members of changed relations, and all their parents), and every
  entity that arrives in a `merge`.
- **The hidden filters changed.** `_hiddenVersion` counts those changes, and a `hidden` answer is
  only used for the version it was worked out for. The matches stay.
- **What the filters match by changed:** a filter's formula, the schema's formulas and variables
  (`FormulaSystem`'s `formulachange`), or what counts as an area (`SchemaSystem.areaGeneration`). It starts a new cache.
- **`resetAsync()`** starts a new cache.

Vertices have no remembered answer: each asks its parent ways, whose answers are remembered. (What a
tagged one matched of the custom filters is remembered, as for anything else.)
Forced-visible entities are checked before the cache, so nothing needs clearing when they change.

**The counts** (for the footer) come from remembering what hides each hidden entity in the scene.
Each is counted once: under the range that hides it, or else the first hidden filter it matched.
Vertices without interesting tags aren't counted. `filterScene()` starts them again on a pass. Most
changes are drawn without a pass (an edit, a deselected feature, a pan, data that arrives), so the
layer asks `filterEntity()` about each entity it draws again, and calls `leaveScene()` for the ones
that were deleted or left the cull box.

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

- **A pass over entities that are already matched** takes 2 to 14 ms in dense views (Staten Island, Seattle, Midtown
  Manhattan; M4), of a frame that takes 80 to 90. Most of it is looking up each vertex's ways, and each entity's geometry type.
- **Matching is paid once for each entity**, as it arrives or is edited: 66 to 117 ms over a whole load, at most 7 ms in one frame.
- **One more filter** costs 1 to 4 ms for everything in view, once.
- **A checkbox costs what a redraw does.** Saving a formula adds about 30 ms, because everything in view is matched again.

The cache is keyed by the entity, not by its `key`: that builds a string on every call, which was half the time of a pass. The layer
also leaves out the vertices that it won't draw before it asks (`OsmNode.vertexKind()`).

Could still be done:

- **Remember a vertex's answer too.** It depends on its parents' answers and on the forced-visible
  set, so it needs a version number that both of those bump.
- **Build `entity.key` once.** Other hot loops that use it pay the same cost.
- **Match again only for the filter that changed.** That saves the 30 ms after saving a formula.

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
- **`SchemaSystem` ranks.** It depends mostly on a feature's tags, so it can be a formula, worked out
  once for each entity.
- **`PixiScene` measures** how much is in view, and only reports it.
- **`FilterSystem` picks the threshold, and tells the user.** It already counts what's hidden. It
  would have to cover Rapid datasets and custom data too.
- **Layers skip what's left out; features don't hide themselves.** Once a feature can decide not to
  draw, it has already been made, which is much of the cost. (Every point below zoom 16 is made and hidden today.)
- **The threshold changes with the zoom, not while the map pans,** or features would come and go between
  a dense place and a sparse one.

Questions to answer first:

- **What ranks a feature?** Its tags (through formulas, as today), its size on screen, its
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

## 7. Filters as formulas

Every filter but "Everything Else" is a formula in CEL (`TagFormula`), the language of the Transform and Match rules
([`formula-system.md`](formula-system.md)). It reads `tags` and `geometry`, and gives `true` for a feature that belongs to the filter:

```
geometry != "vertex" && tags.highway in vars.path_highway_values
tags.natural == "tree"
geometry == "point" && tags.amenity in ["bench", "waste_basket", "bicycle_parking"]
tags["building:levels"] != null && double(tags["building:levels"]) >= 10.0
tags.exists(k, k.startsWith("addr:"))
```

- **`pastFuture(tags)`** is the lifecycle test, a function because it goes through every key and value. Written in CEL, that makes Rapid's own filters take twice as long.
- **There are no lookup tables here:** they turn a dataset's fields into tags. A formula that names one matches nothing.
- **A formula that fails for a feature** (`double("3 m")`) doesn't match it.

### Decided

- **Every filter can be changed or deleted,** the ones that come with Rapid too. "Restore defaults" puts those back as they were,
  and leaves the ones that the user added.
- **Off hides everything it matches, for every filter.** Hiding a feature only when *every* filter it matched is off would make a user's
  filter nearly useless: every tree is a point too. The price is that "show only what this filter matches" doesn't work by turning the
  rest off, unless it's vertices.
- **Formulas see tagged vertices** (crossings, kerbs, bollards), the detail that pedestrian mapping is about. See "Tagged vertices", below.
- **"Everything Else" (`others`) is the only one without a formula:** what no other filter matches, the user's included.
- **They're kept in this browser,** in a store of their own in `DatabaseSystem`, as the lookup tables are. A formula can be
  longer than a synced setting may be.

### How they're kept

- **For one of Rapid's own, the record says only what the user changed.** A `null` name, description or formula is Rapid's, so a
  filter that isn't changed gets a new version's formula, and the user's language. A deleted one leaves a record that says so
  (`isDeleted`), or it would come back at the next start.
- **Whether one of Rapid's own is on stays in the setting** `filters.disabledFilters`, which syncs. For the user's own it's in the
  record. `disable_features=` in a link is about Rapid's own only.
- **An ID is made from the name once** ("Big trees" is `big_trees`), and stays when the filter is renamed. Two tabs that are open at
  once don't know each other's new filters, so one of the same name replaces the other's.

### Rapid's own

They're in `formulas` in `data/rapid_config.json5`, named `filter_*`, so an asset that's merged later can
replace one, or delete it with `null`. `FilterSystem` gets them from `FormulaSystem` (see "Named formulas" in [`formula-system.md`](formula-system.md)). `FilterSystem` keeps their list and order (`BUILTIN_IDS`).

- **`tag=no` counts as not having the tag,** so they say `!(tags.power in [null, "no"])` where a user would write `tags.power != null`.
- **Each says which geometry it's about.** Most start with `geometry != "vertex"`, so a vertex matches none of them.
- **`boundaries` is off by default, so its formula leaves out whatever another filter matches.** Otherwise a park that's a
  protected area would be hidden for everyone.

### Tagged vertices

A vertex with interesting tags (`OsmNode.vertexKind()` is `tagged`) is tried on the filters, with `geometry` as `"vertex"`. The
first of these that applies decides:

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
- **A formula that doesn't ask for the `geometry` matches vertices too:** `tags.surface == null` matches a crossing.
- **In the preset list,** a filter that's off marks the vertex presets that it would hide.

### The gate

Most features have none of the tags that most filters ask about: a building has no `highway`, `power` or `railway`. The gate uses
that, and it makes the formulas about as fast as functions written by hand. It works for a user's formula too:

- A formula is cut into its parts (its top-level `&&`s, `Expression.conjuncts()`).
- A part that reads tags only by name sees nothing of a feature but those keys and its geometry. For a feature that has none of the
  keys, it gives what it gives for a feature with no tags at all. That answer is worked out once for each geometry.
- A part that reads no tags (`geometry != "vertex"`) is the same for every feature of a geometry. It's
  left out where it holds, and where it doesn't, the formula matches nothing of that geometry.
- A part that reads the tags as a whole (`pastFuture(tags)`, `tags.exists(…)`) is always evaluated.
- A part that's an `||` and reads several tags is cut into its sides, and each is checked the same way.

Of the 15.4 parts that Rapid's own formulas have for a feature in Seattle, 2.7 are evaluated.

### In the Filters pane

- **The list** (`UiSectionFilters`) has for each an f(x) button that opens it and an X that deletes it, and links under them to add
  one and to restore the defaults. Deleting and restoring ask first (`UiAreYouSure`).
- **The editor** (`UiFilterFormulaEditor`, see "The Formula Editor" in [`formula-system.md`](formula-system.md)) also has the filter's name and
  description. Its Environment steps through the tagged features in the view, and starts on the selected one, or else the first that the filter
  matches. Test Result counts the features in view that match, hidden or not. It tests a feature's own tags, so it doesn't count a
  plain member that takes its relation's matches.

### Limits

- **`matches()` runs a JavaScript regular expression,** which can take very long on a bad pattern. It
  matters once a formula can come from somewhere else (a link).
- **A formula can't depend on the zoom,** since a feature's matches are remembered. For section 6, the
  formula would say which features, and something beside it (a filter's lowest zoom) when.
- **It can't read an entity's `type`, `user`, `timestamp` or `version`** yet, for "not touched since 2015" or "mine". They could be
  plain values, as `geometry` is (`ExpressionEnvironment.plainValues`).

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

- `test/unit/core/FilterSystem.test.js`: the formulas of Rapid's own, changing, deleting and restoring them, the rules in section 1, the
  cache, the settings, and the ranges. How tags are read for them is in `OsmEntity.test.js`, and dates in `date.test.js`.
- `test/unit/lib/TagFormula.test.js`: the gate gives what the whole formula does.
- `test/dom/ui/sections/`: the list and the editor (`UiSectionFilters`), and the ranges (`UiSectionLayerFilters`, `UiSectionDateFilters`).
- `test/e2e/filters.test.js`: what's drawn on the map, and what survives a reload.
