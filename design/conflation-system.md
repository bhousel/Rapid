# Conflation System Design

This document proposes a `ConflationSystem` for Rapid. It compares features from a third-party dataset
against the OSM data loaded in the editor, measures how well they match, and helps the user decide
what to do with each one: add it or skip it.

Conflation runs entirely in the browser, on top of [`SpatialSystem`](./spatial-system.md). This is
Step 3d of the spatial design, which said the match semantics would live in a dedicated module. This
doc is that module's design.

> **Status:** In progress. Steps 1–5 are done: `ConflationSystem` matches LineStrings from
> GeoJSON-backed datasets, with measures, triage, runs and join points; `PixiLayerRapid`
> draws the results; and the missing part of a line can be accepted and joined to what exists.
> Step 6 (the Conflation Settings UI) has a first version (see [Rollout Plan](#rollout-plan)).
> Since Dec 2 2026 joining is apart from matching: the validators join an accepted line, at its
> ends (almost junction) and where it crosses (crossing ways), and this system only says what a
> run joins where it was cut (see [Joining](#joining) and "Joining, what's next").
> It builds on `SpatialSystem` box queries and the `editor_*` caches with their `segments` index.
> Since Dec 5 2026 there is no score (see [Scoring](#scoring)).

## Match → Score → Triage → Act

"Conflation" is jargon, and people use it for different things. This doc breaks it into four plain
stages, and uses these names everywhere instead:

| Stage | Question | Output |
|---|---|---|
| **1. Match** | Which existing features could each new feature be the same as? | For a line, what matched at each sample. For a point or an area, its **candidates**, with their distance (and for an area, how much of it each covers) |
| **2. Score** | How confident are we that a pair is the same thing? | *Not in Rapid* (since Dec 5 2026): triage goes by each rule's limits. A score from an external tool would come in here (see [Inputs](#inputs)) |
| **3. Triage** | Hide it or offer it? | A **status**: `matched` or `unmatched` (plus *partial* geometry for lines) |
| **4. Act** | What does the user do about it? | Accept new data (maybe part of a line, joined to what exists), skip duplicates, and later merge attributes |

We call stage 3 *triage* rather than *filter*, because it does more than hide things. It sorts each
feature, or each stretch of a line, into already mapped or new.

These four are the middle of a longer flow, from a dataset's file or service to an uploaded edit.
[`dataset-flow.md`](dataset-flow.md) draws all of it.

**Words in the UI.** "Conflation" appears in exactly one place: the **Conflation Settings** heading
in `UiRapidDatasetSettings`. The text right under the heading defines the word using the four stages
(see [Settings UI](#settings-ui-uirapiddatasetsettings)). Every other user-facing string uses the stage
words, and the statuses appear as **Already mapped** and **New**. In code, "conflation"
is fine (`ConflationSystem`, `ds.conflation`), since it matches the existing spatial design.

Stages 1 and 2 can also run outside Rapid, for example as server-side matching over whole datasets.
Rapid's job is mainly stages 3 and 4, with a person in the loop. But Rapid also has to be able to run
stages 1 and 2 itself, because:
- data can arrive **raw**, with nothing matched yet;
- any external result describes OSM **as it was** when the tool ran, while Rapid knows the **current**
  graph, including the user's own edits. Re-matching against the live graph is what makes accepted
  data disappear from the "missing" set, and makes undo bring it back.

So Rapid computes the **same measures as the external tools, with the same names and meanings.** A
"3 m buffer" or "30° angle variance" should mean the same thing everywhere. Rapid can also take
precomputed scores as input (see [Inputs](#inputs)).

## Words

Each of these words means one thing, in the code, its comments, the tests and this doc. Please use
them that way. A line goes through them in this order:

```text
source line → samples → a status for each → runs, with a cut between two → joins at the cuts, and trims → a piece for each run
```

| Word | Meaning |
|---|---|
| **source / target** | The dataset's feature / an OSM feature it's compared with (`ConflationTarget`: a way, a multipolygon, or a node with tags of its own). |
| **rule** | One row of a dataset's settings, saying when a source and a target are the same thing (`ConflationRule`). Its two **sides** are the conditions on each (`ConflationSide`). |
| **same** | A rule says the source and a target are one thing: all of its conditions hold (`sameDist`, `sameAngle`, `sameKeys`, `samePreset`, `minOverlap`). |
| **sample** | A point along a source line where it's tested (`SampleMatch`, `ConflationResult.samples`). A **query box** is only the box searched in the spatial index. |
| **status** | What triage says about a sample or a feature: `matched` (already mapped), `unmatched` (new), or `unknown` (OSM isn't loaded there). The UI says Already mapped and New. |
| **run** | A longest stretch of a line whose samples share a status (`LineRun`). |
| **cut** | Where one run ends and the next begins. Only that. |
| **join** | Where an accepted line connects to an existing way (`JoinPoint`). At a cut, the matcher knows it (`startJoin`, `endJoin`). At the line's own ends and where it crosses a way, the validators find it when the line is accepted. The UI says "connect". |
| **trim** | What a join takes off the end of a run, so that it ends where it joins (`trimmedStart`, `trimmedEnd`, `trimPoint`). |
| **piece** | The data element made for a run, which is drawn, selected, accepted and ignored on its own (`ConflationPieceProps`, `pieceID`, the `.pieces` cache). |
| **span** | What's left of a range once the acted ranges are taken out (`subtractRanges`). |
| **sliver** | A stretch too short to be a run, absorbed into the run beside it (`absorbSlivers`, `SampleMatch.absorbed`). |
| **acted** | Accepted or ignored by the user (`RapidSystem.actedRanges`, `SampleMatch.acted`). |
| **kind** | What the presets say a feature is (`samePreset`, `_sourceKind`, `_isSameKind`). The almost junction validator's `sameKind` option and `endJoinKind` in `lib/end_join.ts` still use the word for the highway class (path or road) that an end may join: not settled yet. |

## Guiding use case

> *Accept the part of the sidewalk that is missing, and join it to the part of the sidewalk that exists.*

A transportation agency publishes sidewalk and crossing data (OSW-style: `highway=footway` +
`footway=sidewalk|crossing`). Some of it is already in OSM, some partly, some not at all. The user
should see only what's missing. Accepting a
missing piece should create an OSM way that connects to the existing network at its ends, not one
that lies beside it or on top of it.

**Real-world patterns,** from comparing agency sidewalk and crossing data with OSM in a small-city
street grid:
- The agency's sidewalks run about **1–2 m** off the OSM sidewalks, a systematic offset between
  surveys. A buffer under about 2.5 m misses true matches, so the default is **3 m**.
- **Partial lines happen all the time.** One block-long sidewalk can run alongside an existing OSM
  sidewalk for part of its length, then continue where OSM has nothing.
- **Perpendicular features are everywhere:** crossings meet sidewalks, and sidewalks cross other
  sidewalks at corners. Without an angle test, every corner would look like a match.
- Crossings have to **join the sidewalks at their ends**, whether those sidewalks are already in OSM
  or were accepted a moment ago.

## Problem

- Every visible feature in a Rapid dataset is drawn, whether or not OSM already has it. For datasets
  that mostly overlap OSM, the user has to sort out duplicates by eye.
- `RapidDataset.conflated` is a boolean saved in settings and shown as a checkbox in
  `UiRapidDatasetSettings`, but nothing reads it. It was originally a flag for server-conflated data.
- The only conflation logic so far is a prototype in `PixiLayerDebug` (a Microsoft-buildings check).
- Accepting a feature is all-or-nothing: `actionRapidAcceptFeature` copies the whole geometry and
  joins only through the optional autoconnect step.

## Goals

1. **Measures that match the external tools:** buffer distance, angle variance, percent overlap,
   intersection, and tag criteria, all configurable for each dataset.
2. **Triage.** Matches are hidden, and the rest is offered as new data. (An earlier goal had a third
   outcome, "needs review", with a review queue; it was dropped after the first demo, see Resolved
   Decisions.)
3. **Partial line matching.** Matching is decided for each sample, so the matched and unmatched
   stretches of a line are known separately.
4. **Joining on accept.** The ends of any accepted line connect to the existing network: to the
   matched way where a partial run begins, and to nearby pedestrian ways at the other ends.
5. **Any input:** raw data, data with matches already removed, or data with scores already attached.
6. **Keep the measures for each match.** Which OSM entities matched, and how well. Reviewing needs
   this, and so will a later "merge into existing feature" workflow.
7. **Stay fast** on city-sized datasets. Compute lazily, and cache the results.

## Non-Goals (initial scope)

- Merging tags or geometry from new data into existing OSM features (Goal 6 keeps the data for it).
- Moving the work to a worker. Start on the main thread, measure, then decide.
- The reverse query, "which OSM features overlap third-party data" (Spatial Step 4).
- Exact buffer polygons. Coverage boxes plus a precise refine step are enough
  (see [spatial-system.md §5](./spatial-system.md)).
- Multi-part features. `actionRapidAcceptFeature` only handles `parts[0]` today, and conflation
  will do the same at first.
- Converting schemas. Data reaches OSM tagging through the existing data dictionary. Conflation
  compares **after** that mapping (see [Rules](#rules)).

## Design

### Ownership and lifecycle

`ConflationSystem` is a core system (`modules/core/ConflationSystem.ts`, id `conflation`).
- **Required dependencies:** `editor` (the OSM caches and events), `rapid` (the dataset catalog and
  rules), `spatial` (queries).
- **Optional dependencies:** `scheduler`, to spread recomputation across idle time. Without it, the
  system recomputes synchronously, on demand.

It is a system and not a free module because its results are runtime state. They have to be thrown
away when the OSM data changes, when the rules change, or on `resetAsync()`.

`SpatialSystem` keeps its hard rule: it knows nothing about conflation. `ConflationSystem` passes it
query boxes and refine predicates.

### What it compares against

OSM data comes from the **stable** graph's spatial index, through `editor.segmentsInBox(box, stable)`
for lines (and `entitiesInBox` for points and areas). Since graph-geometry step 9 that's the base index
plus stable's local index of what the user changed. Stable changes only when the user finishes an edit, so
conflation won't churn while the user is dragging a node. Accepting a feature is a finished edit, so
it shows up in stable right away.

**Unknown is not missing.** If OSM data isn't in the editor yet where a feature lies
(`EditSystem.isDataMergedAt`, asked once for all of a line's samples), the feature's status is `unknown`. It is drawn the way it is drawn
today, and recomputed when the data arrives. We must never hide a feature, or show it as missing,
because of a gap in what we've downloaded. "In the editor" is later than "downloaded": a tile's
request completes, then its data is parsed, then merged a slice at a time over several frames
(`EditSystem.mergeAsync`). Until Dec 1 2026 a line counted as loaded from the first of those, was
matched against a tile with little or none of its data there, came out new, and was matched again
as each slice arrived (and shown as new meanwhile). Now the editor records a tile in the
`editor_base-tiles` spatial cache when the last slice of it is merged, and that's what's asked.
(For a day it was a set of "tiles still merging" in `OsmService`, fed by a promise that the
tile's callback returned. Recording what's done, where the data goes, needs neither.)
What the user already accepted or ignored of a line still drops out, though: what's left is drawn as
`unknown` runs, each with its own data, so Add doesn't create the accepted stretches again (bug hunt 2,
item 6; most likely right after a session is restored, before the tiles load).

### Target features

The matcher should compare against *features*, not raw OSM ways. OSM spreads one feature across
several entities. The usual case is a multipolygon: its outer and inner ways are untagged closed ways
that report `geometry() === 'line'`, while the tags (`building=retail`) sit on the relation. Taken at
face value, a sidewalk along a building drawn this way "matches a line" with no tags.

`OsmWay.asFeature(graph)` answers "what is this way, really?" It returns `{ entity, geometry, tags }`:
the way itself if it has interesting tags, otherwise the parent multipolygon it belongs to (geometry
`'area'`, the relation's tags). The matcher checks geometry and tags against that feature and records
candidates under the feature's ID. So a building made of two closed outers is one candidate, the
building relation, which is also what a later merge step needs.

Other parts of Rapid answer the same question on their own today (styling, filtering, several
validators), each slightly differently; moving them to `asFeature` is tracked separately. Longer
term, the matcher should see generic `{ kind, tags, coords }` features from an index built for that
purpose, with OSM as one adapter. That would also allow matching one dataset against another.

### Rules

Each dataset gets a `conflation` settings object. The dataset's `conflated` boolean is the on/off
switch: the user (or a service) sets up the rules, then the user can switch it off to see the raw
data, and back on to see the result of the rules.

```ts
interface ConflationSettings {
  showMatched: boolean;           // draw matched features in a muted style (off by default)
  rules: ConflationRule[];        // when a source feature is the same thing as a target
  joinEnds: boolean;              // an end of a new line connects to a line of its own kind (see "Joining")
  joinCrossings: boolean;         // a new line connects to the ways that it crosses (see "Joining")
}

// A ConflationRule defines the conditions under which a source feature (from the dataset)
// and a target feature (from OSM) are considered the same thing.
interface ConflationRule {
  source: { geometry: 'point' | 'line' | 'area'; props?: PropMatcherProps[] };
  target: { geometry: 'point' | 'line' | 'area'; props?: PropMatcherProps[] };
  sameKeys?: string[];   // property keys whose values must be present and equal on both sides (a list `a;b` agrees with any item)
  samePreset?: boolean;  // "same": both are the same kind of thing, as the presets say (see below)
  sameDist: number;      // "same": target within this many meters of the source (0 = touching or inside)
  sameAngle?: number;    // "same", lines only: heading difference in degrees (default 30)
  minOverlap?: number;   // "same", areas only: the targets cover this share of the source, 0–1 (default 0)
}
```

The words **source** and **target** match the data dictionary's terms: the source is the dataset's
feature, the target is the feature already in the basemap (OSM today). Keeping the rule in these terms,
rather than OSM's, leaves room to match one dataset against another later.

**How the fields combine:**
1. **Within a rule, every condition must hold (AND)** for "same": geometry and props on each side,
   `sameKeys`, `samePreset`, and the distance and angle limits.
2. **Across rules, any one rule saying "same" is enough (OR).** Rules are alternative definitions of
   "the same thing". A dataset with sidewalks and crossings can have a rule for each, and one rule can
   say that the source's `living_street` counts as the target's `path`.
3. **Every source feature is tested**, if some rule covers its geometry. Failing a rule's
   `source.props` means that rule can't say "same" for it; it doesn't mean "no result". A feature no
   rule could call "same" comes out New. Only a feature whose geometry no rule covers gets no result.
4. **Source props are checked after the data mapping.** The data mapping translates source attributes
   into the target's vocabulary, the same way it does when a feature is accepted. Vocabulary fixes can
   go there, or in a second rule. A dataset without a mapping uses its raw properties.
5. **Distances are measured from the source to the target.** Lines are sampled along their length, so
   this measures how much of the source is already mapped. For an area target, the distance is to its
   edge, and 0 if the source is inside. So `sameDist: 0` means "touching or inside".
6. **Geometry has to agree with `target.geometry`.** OSM represents both lines and areas as ways; the
   target's geometry comes from `OsmWay.asFeature`, so a building edge (even an untagged multipolygon
   outer) is an area, and a `line` target never matches it. `point` targets match OSM points and vertices
   that have tags of their own (not the bare nodes of ways).

**What rules can express**, from least to most specific (columns show what differs from a plain
line-to-line rule with `sameDist: 3, sameAngle: 30`):

| Request | `source` | `target` | `sameKeys` | Distances |
|---|---|---|---|---|
| A nearby line counts, regardless of tagging | `{ geometry: 'line' }` | `{ geometry: 'line' }` | | |
| Both have `highway`, any value | `props: [{ key: 'highway' }]` | `props: [{ key: 'highway' }]` | | |
| Both have the same `highway` value | | | `['highway']` | |
| Both are footways | `props: [{ key: 'highway', value: 'footway' }]` | same as source | | |
| Same `highway`, but never match private OSM ways | | `props: [{ key: 'access', op: '!=', value: 'private' }]` | `['highway']` | |
| A crossing never matches a sidewalk | | | `['highway', 'footway']` | |
| Both are the same kind of thing, whatever that is | | | `samePreset: true` | |
| Source `living_street` counts as target `path` or `footway` | `props: [{ key: 'highway', value: 'living_street' }]` | `props: [{ key: 'highway', op: 'in', value: ['path', 'footway'] }]` | | (a second rule) |
| An address counts if OSM has it on an area within 50 m (its building) | `{ geometry: 'point' }` | `{ geometry: 'area' }` | `['addr:housenumber', 'addr:street']` | `sameDist: 50` |
| A POI counts if it's within 25 m of the same kind of POI | `{ geometry: 'point' }` | `{ geometry: 'point' }` | `['amenity']` | `sameDist: 25` |

Points, lines and areas are all matched.

`minOverlap` is percent overlap, from the external tools' list: for areas, the share of the source
that the targets cover (see [Areas](#areas-buildings)). **Room to grow** without changing this shape:
fuzzy `sameKeys` entries such as `{ key: 'name', similarity: 0.8 }` for POI names.

`target.props` is also how a user answers questions like "does a road tagged `sidewalk=both` count as a
sidewalk?" That kind of match can't be joined to, because there is no sidewalk geometry to connect to
(see Open Questions).

**Defaults** (`conflationDefaults()`): a line rule, source and target both lines, with no property
conditions on either side: `sameKeys: ['highway']`, `samePreset: true`, `sameDist` 3, `sameAngle` 30.
And a rule for buildings: `building` on both sides (`props: [{ key: 'building' }]`), `sameDist` 0,
`minOverlap` 0.5. And four rules for points (see [Points](#points)): an address, by
`sameKeys: ['addr:housenumber', 'addr:street']` within 50 m of an OSM node or area that has it; and
the same kind of thing (`samePreset`), within 3 m of an OSM node or inside an OSM area. Settings
saved before the buildings and point rules existed keep the rules they had. Conflation starts disabled, so existing behavior doesn't change
until the user turns it on. A new line joins what's there by default (see "Joining" below).
`conflationSettings(partial)` fills in whatever settings leave out with the defaults: a dataset's
definition can leave any of it out, and settings saved before a setting existed have none for it.

### Joining

Being the same thing and being connected are two questions (see
["Join is a stage of its own"](dataset-flow.md#join-is-a-stage-of-its-own) in `dataset-flow.md`). A
dataset answers the second with two switches, and what may connect to what isn't its to say
(Dec 2 2026):

```ts
interface ConflationSettings {
  // ...
  joinEnds: boolean;        // an end of a new line connects to a line of its own kind that it stops at
  joinCrossings: boolean;   // a new line connects to the ways that it crosses
}
```

Both are on by default: accepting a line shouldn't leave a warning that a join could have settled.

- **Ends** (`joinEnds`): made when the line is accepted, by the fix of the almost junction
  validator (`actionRapidAcceptFeature`'s `joinEnds`), which finds what an end joins with
  `findEndJoin` (`lib/end_join.ts`). Until Dec 2 2026 `ConflationSystem` found them with the
  match and put them on the run, which was drawn trimmed to them; it still asks the same
  function one thing (whether a short line is a node or a segment that's already there).
  The rest of this list is what `ConflationSystem` goes by for that, and what the validator goes
  by with `sameKind`. Since Dec 5 2026 both read it from `lib/end_join.ts`, so they can't disagree:
  the reach (`END_JOIN_METERS`), which ways an end may join (`mayJoinEnd`), what's too short to have
  a direction (`STUB_METERS`) and what's at an end (`END_AT_METERS`). Before, each had its own copy,
  and the conflation's left out the level test below.
  - *An end joins a line of its own kind, within 3 m* (`endJoinKind`, `END_JOIN_METERS`, and
    `sameKind` in the validator). A line that's walked on joins lines that are walked on (`highway`
    in `var(path_highway_values)`: a sidewalk joins a path, a cycleway, steps), and a road joins
    roads (`var(major_highway_values, minor_highway_values)`). **Not the other kind:** a sidewalk's end
    doesn't join a road. Around Albany, most sidewalk ends near a road are beside a driveway or along
    a street, not at one (the table in `dataset-flow.md`).
  - *A line that's in neither* (a stream, a power line, a line with no data mapping yet) joins
    nothing: when Rapid doesn't know, it leaves the line alone.
  - *The kinds are `osm_rulesets.json5`'s*: `path_highway` is a path, and the rest of
    `connected_highway` a road. **Without a schema there are no kinds**, and no end joins anything.
  - *Only on the same level*: a bridge only joins a bridge, a tunnel only a tunnel, and the two have
    the same `layer` and `level` (`mayJoinEnd`).
  - *The reach isn't `sameDist`.* One is how far to the side a way may be and still be the same
    sidewalk; the other is how far a mapper would drag an end to connect it. Results depend on the
    OSM data within the larger of the two.
  - How an end chooses what to join within reach (a node before a new one, what it arrives at and
    not what it runs along) is under ["What the end of a line joins"](#what-the-end-of-a-line-joins).
- **Crossings** (`joinCrossings`): made when the line is accepted, by the fix of the crossing ways
  validator, for every crossing that it can fix without asking (see
  ["Where a line crosses"](#where-a-line-crosses) below). The validator alone says whether two ways
  connect there, and how. `ConflationSystem` has no part in it.
- **Neither is needed at a cut.** Where a new stretch meets a stretch that's already mapped, it
  joins the way that matched there, with both switches off too. `joinEnds` does decide which of
  that way's nodes count as junctions there (see `cutJoinAt`).

**There was a table of join rules for a few hours** (Dec 2 2026): `joins: JoinRule[]`, each with a
source and a target side like a matching rule, where it connects (`at: 'end' | 'crossing'`) and a
`joinDist`, and a Joining table on the settings screen. It was removed the same day (Bryan: if the
joining can be simpler, that's worth doing; the validators already know what may connect), after
measuring what it bought (the table under "Joining, what's next"):
- *The crossing rows filtered nothing.* With the validator's fix unfiltered, the accept chain was
  the same line for line.
- *The only end rules that worked were the defaults.* The one other rule tried, "a sidewalk's end
  joins a road", pulled 33 of 402 crossing ends a median 2.4 m onto a road beside them.
- *Two places that say what may connect will drift apart*, and the user sees the difference as
  warnings on what they just accepted.

So the defaults became constants. (Settings saved with a `joins` table, which never reached `main`,
keep it unread.) What a dataset can no longer do: narrow what its lines connect to, or
give a line that isn't a highway (a stream) ends that join. If that's needed, the place for it is
probably the validator that makes the join, not a table here (see "Joining, what's next").


**Persistence** (Step 6): the settings store only holds string leaves, so `toJSON()`/`fromJSON()`
need to encode the rules. Custom datasets will save `conflation` with everything else. Service-provided
datasets save a subset that the user can customize, which gains `conflation` and loses `conflated`.
The old `conflated` value is dropped when settings load. It never had any effect, so there is
nothing to migrate.

### What kind of thing a feature is (`samePreset`)

`sameKeys` compares tags one key at a time, and someone has to know which keys say what a feature
*is*. The presets already know that. So a rule can ask for the same **kind** of thing, where a
feature's kind is the preset that its tags match:

1. **The source's kind** is the preset it would match if it were accepted: the data mapping turns
   its attributes into tags (as for `source.props` and `sameKeys`), and `SchemaSystem.matchTags`
   finds the preset. It's worked out once per feature (`_sourceKind`).
2. **The target's kind** is the preset that the OSM feature matches (`SchemaSystem.match`, which is
   remembered on the entity).
3. **Two presets are the same kind** (`Preset.isSameKindAs`) if they're the same preset, if one is a
   form of the other, or if both are forms of the same preset. A more specific preset's ID continues
   the ID of the one it's a form of: `highway/footway/sidewalk` is a form of `highway/footway`. So a
   sidewalk, a crossing and a plain footway are all the same kind (footways), and a path, a cycleway
   or a street is another kind.
4. **A generic preset is no kind** (`Preset.isGeneric`): the fallback presets (`line`, `area`), and a
   preset that only needs a key to be present (`highway=*`, which catches the values that no other
   preset knows). A feature that only a generic preset matches is the same kind as nothing, so a
   source without a data mapping matches nothing under `samePreset`. And two presets that only share
   a generic one aren't the same kind: a footway and a path share `highway`, a cafe and a restaurant
   share `amenity`.

**It's about being the same thing, not about joining.** What a line end joins is up to the join
rules (above): a line may end at something that it isn't. (One case looks like an exception: a line
beside a single segment of a way, with its ends joined to that segment's two nodes, is already
mapped whatever the way's kind, as long as its tags pass a rule's target conditions and `sameKeys`.
That's the rule against a second way between the same two nodes, under "When a short line adds nothing".)

**Without a schema** (tests, a build without one) there are no kinds to compare, and `samePreset`
isn't applied. Presets change when the schema does, so every `schemachange` flushes the results.

**Why a sidewalk and a crossing are the same kind** (measured Dec 1 2026, Albany, 2,370 lines). The
first version was stricter: the same preset, or one a form of the other, so that a sidewalk was a
footway but not a crossing. With it 128 lines changed (75 sidewalks, 53 crossings), and 935 m more
was offered as new. Of the stretches that stopped matching, 172 run along an OSM way of the other
kind for most of that way's length. A sidewalk line carries on across a driveway, an alley or a
side street, where OSM has the same path as a `crossing=unmarked` way of 4 to 20 m (Queen Avenue
in front of Memorial Middle School: ODOT `sdot_Pedestrian_Sidewalks_4881_1` passes three of them).
Or a crossing line lies along an OSM sidewalk that carries on across the street. The two datasets
agree about where the path is, and not about where a sidewalk stops being a sidewalk. Accepting
those stretches would draw a second way along each one. (Another 179 were one or two samples at a
line's end, the hooks below; most were short enough to be absorbed, so nothing changed for them.)
What the strict test fixed was small: accept chain, same 349 lines, whole 325 → 328 and eaten
7 → 4 on the walk, 324 → 325 and 6 → 5 shuffled. With forms of the same preset counted as the same
kind, no line in Albany changes, and the accept chain is what it was. So today `samePreset` does
for these footways what `sameKeys: ['highway']` did, without anyone having to name the key. The
hooks are an Open Question.

**Where this is heading: a dataset with a schema of its own.** `_sourceKind` is the one place
that says what a source feature is in the target's terms, and there are two ways to answer it:

- **Today:** data mapping → target tags → the target schema's preset. It needs nothing but the
  mapping, which accepting needs anyway.
- **Later:** the dataset names a schema scope of its own (the "Schema" field of the Bring Your Own
  Data proposal). The feature is matched to a preset there, by its own attributes, and that preset
  lists the target presets it stands for. The list is what `samePreset` compares, so it can say
  what the ID rule above can't: a vague source kind that covers several target kinds, or a schema
  whose IDs aren't a hierarchy. It also gives the tags on accept (a source preset with its target
  presets is a row of the lookup table the data mapping doesn't have yet), and a name and an icon
  for the feature before it's accepted.

`SchemaSystem` scopes already do the matching part. Tried in the browser (Dec 1 2026): three presets
merged into an `overture` scope, and `matchTags({ basic_category: 'coffee_shop' }, 'point',
undefined, 'overture')` returns its coffee shop, with the `osm` scope untouched.

**Overture Places as the test of the design** (looked at Dec 1 2026: 2,116 places around Albany,
release 2026-11-18). What's there: `basic_category` (158 values here, on 2,042 places) and `@name`
are plain strings, so kind and name can be matched as they are. `taxonomy`, `names`, `brand`,
`addresses`, `websites` and `phones` are JSON inside strings, and need flattening (a data mapping
function, or when the tile is read). What it would take, hardest first:
1. ~~Points aren't matched at all yet.~~ They are (Dec 3 2026), but the kind rules need a kind,
   and the address rules would call a place mapped when OSM has its address (see Open Questions).
2. The same kind isn't enough for places: two cafes next door need their names compared (not
   exactly: `sameKeys` is exact), and the best of several candidates picked. Rules are yes or no for
   each sample today.
3. A crosswalk from Overture's categories to OSM presets. It's data, and it loses things: the most
   common categories here (`financial_service`, `real_estate_service`, `home_service`) have no one
   OSM tag. [overture2osm](https://github.com/cbeddow/overture2osm) is an older one; Overture's
   categories have changed since.
4. Filters on `confidence` and `operating_status` (22 of these places are permanently closed), which
   `source.props` can nearly do (it needs a numeric comparison).

### Stage 1: candidates and measures

Each source line is sampled with `geomSamplesAlong(coords, dist, spacing)`, where the spacing is the
smallest `sameDist` among the line rules (at least 1 m). Each sample's query box
reaches out to the largest `sameDist`, so every rule's targets are found.

**Samples are evenly spaced along the whole line**, at most `spacing` apart and
including both ends, however many vertices the line has. (An earlier version sampled each segment
separately, with a sample at every vertex, so curves drawn with many short segments were sampled two
or three times as densely as straight stretches, and counted for more in the measures.) Each sample's
direction is that of the segment it's on (both segments', on a vertex): see "A sample looks across
the segment it's on" below.
The query has two phases: a quick bounding-box search over the RBush index (`SpatialSystem`), then
a precise test in `ConflationSystem` (a plain filter), using `vec*` and `geom*` helpers from
`@rapid-sdk/math`. Each segment's distance and angle are computed once, then checked against every
rule whose source conditions the feature passes, and the target's geometry, props, `sameKeys` and
kind (`samePreset`) are checked per rule (cached per target feature).

| Third-party | Phase 1: query boxes vs. | Phase 2: kept per box or feature |
|---|---|---|
| **Point** | `entitiesInBox`, a box of the largest `sameDist` around the point | each OSM node with tags of its own, line and area that a rule allows (tags first), within `sameDist`: the distance to the node (`vecLength`), to the line, or to the area's edge, and 0 inside the area (`geomPointInPolygon`, holes left out) |
| **LineString** | `segments` index, **one query per sample** | for each OSM way, the closest segment that crosses the perpendicular to the line through the sample (the distance along that perpendicular, see "beside the line" below) and that segment's heading difference from the segment of the line that the sample is on. Opposite directions count as the same heading. |
| **Polygon** | `entitiesInBox`, the polygon's extent grown by `sameDist` | each OSM area that a rule allows (tags first, then within `sameDist`), with how much of the polygon it covers (`geomAreaOverlap`, by Clipper2), and how much they all cover together |

For a point or an area, each candidate (an OSM feature that a rule allows, within its `sameDist`)
has these **measures**:

| Measure | Polygons | Points |
|---|---|---|
| `distance` (m) | 0 if they overlap or touch, otherwise the gap between their edges (`geomEdgeDistance`) | distance to the node or line, or to the area's edge (0 inside it) |
| `overlap` (0–1) | share of the new area that this OSM area covers | n/a |

(Until Dec 5 2026 a candidate also had `angle`, `intersects` and `tags`, which nothing read, and a score.)

A line has no candidates (since Dec 5 2026): each sample records what matched there
(`SampleMatch.entityIDs`, `wayIDs`), and that's all the runs and their joins need. The candidates
that lines had, with a mean distance, angle and share of the line for each OSM way, were read by
nothing but tests.

**The angle test matters for sidewalks.** At a corner, the crossing sidewalk lies within `sameDist` of
every sidewalk that meets it. Without the angle test, the end of every sidewalk would look matched.

**A target is the same where it's beside the line, not anywhere near it** (Dec 1 2026). The distance
to a target is measured across the line: along the perpendicular through the sample, to where the
target crosses it (`distanceBeside`). A target that doesn't cross that perpendicular within
`sameDist` isn't there, however close its nearest point is.

It used to be the distance to the target's nearest point, in any direction: a circle of `sameDist`
around each sample. A circle also reaches ahead of the line's end and behind its start, so a way
that a line was about to meet, heading the same way, counted as the line itself, and the last
`sameDist` of the line as already mapped. Found at Marion Street in Albany: ODOT sidewalk `12021_1`
ends 1.5 m short of a corner in the middle of an OSM footway that goes straight on from there. Its
last sample matched, and the line was cut 1.45 m before its end, where a 3 m circle first touched
the corner. ("A way doesn't reach past its own end", below, had fixed this for a way's first and
last node. This is the general rule.) With the same join, to the corner node, the line is now new
to its end, with no cut. Where a line really is partly mapped, the cut is now beside where the OSM
way begins or ends, next to the join, not up to `sameDist` back along the line.

- "The line" at a sample is the segment it's on (see "A sample looks across the segment it's on",
  below). On a vertex it looks across both segments.
- A stub has no heading to look across, so it still looks all around.
- A target at an angle to the line is a little further off this way than its nearest point is
  (by 1 / cos of the angle: 15% at 30°).
- More short tails are offered: a line that runs on a few meters past the end of what's mapped
  was sometimes hidden only because a circle still reached back to it (`10636_1`, 3.3 m).
- It costs the same: the work is the index query around each sample, which both need.

Measured on the lines around central Albany (ODOT sidewalks and crossings): 9 of 427 change, each
gaining 0.3 to 5.8 m that's new. Two lose their cut altogether, on six the cut moves 0.3 to 1.5 m
toward where the OSM way ends. And by accepting 349 lines one after another (`bun run accept-chain`,
the same lines in the same order before and after):

| | Whole | Part eaten | Vanished, 1 m and up | Vanished, under 1 m | Lines that touch share a node |
|---|---|---|---|---|---|
| walking the network, before | 318 | 12 | 4 | 15 | 267 of 272 |
| after | 325 | 7 | 2 | 15 | 272 of 276 |
| shuffled, before | 317 | 12 | 9 | 11 | 258 of 265 |
| after | 324 | 7 | 7 | 11 | 262 of 270 |

No accept adds nothing or a loop, and no line leaves a hole, before or after. (More pairs are
counted after because more lines are accepted at all.)

**Except for stubs.** A source line under 1 m long (`STUB_METERS`, or a rule's `sameDist` if that's
smaller) is judged by distance only for that rule (and its other conditions, like `sameKeys`, still
apply), and that distance is to the target's nearest point, in any direction. Its heading is
unreliable: a 1 cm line has a meaningless one. It used to be any line under
`sameDist` (3 m), but a 2 m connector has a heading, and judged by distance alone it vanished as soon
as the sidewalk it meets at a right angle was accepted. Network datasets like OSW split lines into an edge at every
junction, curb ramp and crossing node, so stubs are common: in the agency sidewalk data we tested,
about 9% of the lines are under 1 m and 2% under 10 cm. Stubs are never thrown away by length, since
some short edges are real (a curb-ramp connector carrying tactile-paving information); one with
nothing allowed nearby still comes out New.

**A sample looks across the segment it's on, and where the line is bendy the angle counts for
less** (Dec 1 2026). The line's direction at a sample is the direction of the segment the sample is
on: what's drawn there. The sample looks to each side, perpendicular to that segment, and a target
it finds is compared with that segment's direction. On a vertex (within 10 cm) it's both segments:
the debug layer draws an X there. A segment of 10 cm or less doesn't count while there's another
(Dec 3 2026): its direction is noise. An ODOT sidewalk in Albany (`17173_1`) heading southwest ends
in an 8 mm segment due east, and its last sample looked north and south across that.

One segment can say little about where the line is going: at a corner, in a curve drawn with a few
long segments, or on a 38 cm segment at a right angle where the line begins. A target that follows
the same bend can't be within `sameAngle` of it. So where the line is **bendy**, a target may be
`BENDY_ANGLE_FACTOR` (2) times `sameAngle` off: 60° for the default. Bendy means that the directions
of two of the line's segments differ by more than `sameAngle`, among the segments within half a
sample spacing either side of the sample (`bendAt`). The distance, across the line, is what's left
to tell a target apart there, and it's a strict test: a way that crosses the line, or meets it
head-on, doesn't cross the perpendicular within `sameDist` at all.

This replaced a direction measured over a window (`geomHeadingAlong`: from 1.5 m behind the sample
to 1.5 m ahead), which smoothed out odd segments, with three patches on it: at a sharp turn the
in-between direction matched nothing, so the line's own segments stood in; at a line's end the
window was shifted inward, so a line ending in a short hook looked across a diagonal from its tip
and failed (ODOT `7350_1`, `9455_1`: yellow ends); and a turn inside that shifted window had to be
found separately. A sample could pass only because its averaged direction happened to fit, and the
debug view drew lines across the map at angles that weren't the line's. (Bryan: look straight
across, always, and expect the angle to be unreliable where the line bends, as label placement
skips the parts of a line that are too bendy.)

Measured on 2,370 lines around Albany (27,315 samples), and by accepting 349 lines one after another:

| | Line ends with a hook that match (of 219) | Samples that don't match, but are absorbed | Accept chain: whole, walking / shuffled |
|---|---|---|---|
| direction over a window, as it was | 113 | 325 | 325 / 323 |
| ..with the turn in a shifted window found | 146 | 295 | 326 / 325 |
| own segment, one limit everywhere | 130 | 336 | 326 / 325 |
| own segment, no angle test where bendy | 182 | 264 | 325 / 322 |
| **own segment, twice the angle where bendy** | 179 | 269 | 325 / 324 |

- *One limit everywhere* gave 3 mapped lines a new piece of 3.4 to 3.9 m: `11995_1` begins with a
  38 cm segment at a right angle to the rest; `4634_1` begins with 3.3 m at 32° to the 69 m that
  follow, where the OSM sidewalk curves into the same corner; `2495_1` is a gentle curve of six
  segments beside an OSM footway drawn as two, 32° off at one sample.
- *No angle test where bendy* matched hooked ends to crossings that arrive at the same corner: 3 more
  lines lost 0.5 to 2.3 m in the shuffled chain. (An older measurement, with distances in any
  direction: judging end samples by distance alone made about 150 new lines come out partly mapped.)
- *Twice the angle* keeps most of that. Against the window, as patched (17 lines differ): three
  false new pieces of 3.5 m on mapped lines are gone, and three short lines (1.2 to 4.8 m) in corner
  hubs are already mapped. `2495_1` has its 3.8 m piece (32° is over the limit, and that curve is
  too gentle to be bendy). And two sidewalks with a hooked end now match a *crossing* there:
  `5995_1`'s first 2.9 m run 2 m beside a crossing, 26° off it, so its new run begins at the corner
  and joins the crossing, where it used to join the sidewalk's corner vertex; `5618_1` loses 1 to
  2 m to a crossing accepted before it, in the chain. Both are the "other dataset" question below
  (a sidewalk and a crossing have the same `highway`), which the window had hidden by chance.

**An end is where a line meets other ways, and the angle test has to hold there**, at a T or a
corner: a line's last sample mustn't match the way it runs into. Looking across the line takes care
of most of that (a way met head-on isn't beside the line), and the limit, wider or not, of the rest.

**A way doesn't reach past its own end.** `sameDist` is a tolerance to the *side* of a way. The
distance to a way used to be to its nearest point, its end included, so every way reached `sameDist`
past its end in all directions. But a network is made of pieces that begin where another ends: so
the first 3 m of whatever follows a way were "already mapped" by it, and since a stretch under 3 m
that's left over is absorbed, a short piece was all of it. Now a way counts for a sample only where
the sample is beside it (`isPastEndOf`): not where the way's nearest point is its first or last node
and the sample is further past that node than it is off to the side.
- A sample as far to the side as past the end still counts, so a line offset from a way joins its end
  on a diagonal, not with a jog to the side. That also shares out the outside of a corner where two
  ways meet: every point there is beside one of them. And where another way goes straight on from
  the end node, the sample is beside that way instead.
- A line that begins or ends right on the way's end node (within 10 cm) only touches it: its end
  sample doesn't count. A sample in the middle of a line that lands on such a node does: the line
  runs along the way (an OSM sidewalk split in two, with a line lying on it).
- "On the node" is compared within a millimeter: world coordinates are large enough that a point on
  a node projects a hair off it.

Found by accepting the pieces of an ODOT sidewalk around a cul-de-sac in Albany one after another
(Nov 30 2026): each piece just accepted is an OSM way that ends where the next piece begins. A first
version of the rule applied only at dead ends, to leave corners alone; then a piece vanished after
its neighbor was snapped onto a junction. The corner case never needed the exception.

Since samples look across the line (above, Dec 1 2026), most of what's past a way's end isn't found
in the first place. The rule stays for what still is: a line that meets the end of a way at a slant
crosses the way's last segment there, and a line that begins on a way's end node touches it. (With
the "further past than to the side" part turned off, the accept chain's numbers were the same on
two sets of 350 lines, so that part may be removable. The "only touches" part is needed.)

**Measured by accepting lines one after another** (Nov 30 2026: the 350 new lines nearest that
cul-de-sac, sidewalks and crossings, each accepted as the inspector does, walking along the network).
What earlier accepts had done to each line by the time its turn came:

| | Arrive whole | Part eaten | Vanished | Vanished, of those under 3 m |
|---|---|---|---|---|
| before | 147 of 347 (42%) | 125 | 75 | 36 of 52 |
| a way doesn't reach past its end | 324 of 349 (93%) | 9 | 16 | 10 of 52 |
| and stubs are under 1 m, not under `sameDist` | 331 of 350 (95%) | 10 | 9 | 3 of 53 |

That table counts a line as whole if all of it was still offered. Accepting it is another matter:
13 of those 331 made nothing at all (both ends joined the same node), and others left nodes in the
same place that weren't shared. So the test now also accepts each line and looks at the ways. With
what's under "Accepting and joining" and the measured absorbing (Nov 30 2026, same 350 lines):

| | Whole, and accepting adds a way | Accepting adds nothing | Part eaten | Vanished, 1 m and up | Vanished, under 1 m | Lines that touch share a node |
|---|---|---|---|---|---|---|
| before | 318 | 13 | 10 | 7 | 2 | 246 of 268 (92%) |
| after | 318 | 0 | 12 | 4 | 15 | 267 of 272 (98%) |

The 15 under a meter are mostly the dataset's segments of a few centimeters where lines meet, now
"already mapped" at the node that's there (before, most were offered, and accepting them added
nothing). In both builds every line that left no way is bridged: the lines at its two ends are
connected to each other within a few meters, so no accepted sidewalk has a hole in it.

What's left is in Open Questions ("Accepting line after line: what's left").

Distances are converted from meters to world units with `geoMetersToWorld` at the feature's latitude,
the same conversion for every distance in a feature's matching.

### Areas (buildings)

`_conflateArea` matches a source polygon as a whole: it's already mapped or it's new, with no runs.
The OSM entities in the polygon's extent (grown by the largest `sameDist`) are resolved to their
features (`OsmWay.asFeature`, so a multipolygon building is one target, its relation, with its
holes). A rule says "already mapped" when the targets that it allows, together, cover at least
`minOverlap` of the source. Each candidate carries the share of the source that it covers alone.

**Why the share of the source, and not of the smaller area.** The first version divided by the
smaller of the two, the usual measure. On 1,943 City of Bellevue buildings (Esri, six places around
the city, Dec 3 2026) it called 55 buildings mapped where one area was under half the size of the
other. In 42 of them the dataset's building is a piece of OSM's (a porch, a shed or a tower drawn on
its own): already mapped, rightly. In the other 13, OSM has a small building inside the dataset's
big one (a 105 m² shed in a 2,282 m² building, a 141 m² roof in a 3,651 m² one), and the big
building isn't in OSM at all. Measuring the share of the source covers both: a piece of an OSM
building is covered, and a building around a shed isn't. It's also what lines measure (how much of
the new feature is mapped), and it lets several OSM buildings that split one of the dataset's add up.

**The threshold.** With the share of the source, the same buildings fall into two groups. 414 have
no OSM building touching them. Of the 1,529 that do, 1,394 are covered by 80% or more, and only 37
by less than half. A threshold anywhere from 0.3 to 0.6 calls 1,479 to 1,498 of them mapped, so
`minOverlap` 0.5 ("most of it") isn't sensitive. The ones in between are mostly OSM's buildings
from Microsoft's footprints, which are smaller than Esri's or a little off. Matching them takes
under 0.1 ms a building.

**Same kind.** The default rule asks for `building` on both sides, not `samePreset`: most buildings
are `building=yes`, which is no kind (see "Kinds for areas and points" in Open Questions). A building
part (`building:part`) is a thing of its own and doesn't match a building, and an area that isn't a
building (a school's grounds) doesn't match at all.

**What makes a result stale.** An area depends on everything inside it, not only what's near its
edge, so its result follows every cell of the change grid in its extent (see `_cellsOf`).

### Points

`_conflatePoint` matches a source point as a whole, like an area. A rule says "already mapped" when
an OSM feature that it allows is within `sameDist` of the point. The targets are the OSM nodes that
have tags of their own (the bare nodes of ways are no targets), and the features that ways and
multipolygons stand for (`OsmWay.asFeature`). The distance is to a node, to a line, or to an area's
edge, and 0 inside an area. The candidates are those within some allowing rule's `sameDist`, nearest
first. The point is `unknown` until OSM data
is merged at it and at the corners of the box that its rules look in: an address's building may
be over a tile's edge.

**What the point datasets are.** Of the catalog's datasets of points, 33 are addresses, one is
trees (Esri Community Trees), one is survey markers, and Overture Places is the last one. So the
default rules are for addresses first.

**Addresses.** A dataset's address is mapped if OSM has the same `addr:housenumber` and
`addr:street` within 50 m, on a node or on an area. The same number on the same street is that
address, so the distance only has to be big enough. Measured Dec 3 2026 on 2,191 addresses in Boston,
Clark County WA, Indianapolis, Johns Creek GA and Sioux Falls SD. OSM had 1,483 of them within 100 m:
- 72% on the building the point is in (distance 0). The others are on a node or a building a few
  meters off: the dataset's point is at the door, on the lot, or in a garage. 98.6% are within
  20 m, and all but 2 within 50 m.
- Where OSM had the same number on another street, the two were 23 to 104 m apart, and always another
  address (a corner building). So the street is compared too.
- Street names were spelled the same on both sides everywhere measured. No normalizing yet.
- In Boston, many buildings have a list of numbers (`9;11;13;15;17`). So a `sameKeys` value that's a
  list agrees with any of its items, for every key. Ranges (`717-719`) aren't read: in some places
  `12-34` is one house number.
- A dataset's address with a unit (`addr:unit`; 89% of Boston's) is mapped if OSM has the building's
  address. OSM rarely maps units.
- With these rules, 533 of Boston's 790 addresses in view are mapped, 742 of Clark County's 774,
  214 of Indianapolis's 308. Johns Creek and Sioux Falls have almost none in OSM. Matching takes under
  0.15 ms a point.

**Things of a kind** (a tree, a bench). The point is mapped if OSM has the same kind of thing
(`samePreset`) within 3 m, or it's an area of that kind and the point is inside it. Trees are hard to
measure, as trees stand a few meters apart: around Montpellier, 139 of 331 community trees sit exactly on an
OSM tree (they were imported), and the next nearest are spread from 1 m to 30 m, which is the spacing
of trees. 3 m keeps neighbors apart. An address only is no kind (its preset, `addr:*=*`, is generic),
so these rules never match an address to the neighbor's.

**What makes a result stale.** A point depends on what's near it, and on the areas it's in. A
closed way's change is noted over its whole box (`_noteChange`), if that's no more than `MAX_CELLS`,
so a building that gets an address far from its edges makes the points in it stale. A bigger area
(a park, a campus) is noted along its edge only.

### Scoring

> **No score, since Dec 5 2026.** There was one, provisional until it was aligned with the external
> matching tools' formula: the share of a line's samples that matched, an area's most coverage, 1 or
> 0 for a point, and a score for each candidate. It decided nothing (triage goes by each rule's
> limits, below), and only the debug layer's percentage for an area read it, which is `covered`
> now. So it went, with the candidates' `angle`, `intersects` and `tags`, which nothing read. If an
> external tool's score is wanted, it comes in as an input (see [Inputs](#inputs)).

**"Same".** Each sample is triaged across all rules:

| Sample status | Condition (some rule whose other conditions hold, for the closest segment of a target) |
|---|---|
| `matched` | distance ≤ `sameDist` **and** heading difference ≤ `sameAngle` |
| `unmatched` | otherwise |

There used to be a "near" band too (`nearDist`, `nearAngle`), for samples a little beyond "same" that
needed review. It was removed after the first demo; see Resolved Decisions.

Points and areas are triaged the same way, by limits: a point is matched if a target is within
`sameDist`, and an area if the targets within `sameDist` cover at least `minOverlap` of it together
(`ConflationResult.covered`).

*Why not a threshold on a combined score?* An earlier draft used `overlap × (1 − distance/sameDist)`
with "matched above 0.8" and "review above 0.3". With agency sidewalks running 1–2 m off OSM and a
3 m buffer, true matches scored about 0.5 and would all have gone to review. A sidewalk that is half
mapped would also have gone to review, instead of showing its missing half as new. Limits per sample
avoid both problems and are easy to explain: "within 3 m and 30° is already mapped."

### Stage 3: triage status

| Status | UI label | Feature condition | Shown as |
|---|---|---|---|
| `matched` | Already mapped | every sample is matched | hidden (muted if `showMatched` is on) |
| `unmatched` | New | otherwise: some samples are unmatched | shown as today (partial lines as their runs), offered for accept |
| `unknown` | — | OSM data isn't loaded at one of the samples | shown as today (less what the user acted on), and not cached |

**Partial lines are about geometry, not confidence.** Consecutive samples with the same status form
**runs**. A line with matched runs and unmatched runs is **partial**: its status is `unmatched` (there is
new data to offer), its unmatched runs are offered as new, and its matched runs are treated like an
already-mapped feature.

**Short runs are absorbed.** A run that isn't matched, is shorter than the sample spacing, and sits next to a
matched run is treated as matched. These are almost always misalignment at the ends of a match,
such as a new sidewalk that overshoots the OSM one by a meter or two. And a gap that short is closed
by the join of whatever continues from there.

The run is measured between its boundaries (found to 10 cm, see below), not between its samples.
Until Nov 30 2026 it was the distance between the first and last sample that didn't match, so one
sample counted as 0 m and two as their spacing, whatever they stood for: a 20 cm tail and 4.7 m of
sidewalk past the end of an OSM way were both absorbed. Around Albany (1,840 lines, before any
accept), the stretches left over at the ends of matches come in two groups with nothing in between:
23 under 2 m, which stay absorbed, and 7 of 3 to 5 m, which are now offered. Tried first, and
dropped: absorbing a stretch only into a matched one several times its length. A ratio counted in
samples un-hides the 20 cm tails of short lines before it shows a 4.7 m stretch beside a long match.

### Match records

```ts
type ConflationStatus = 'unknown' | 'unmatched' | 'matched';

interface ConflationResult {
  dataID: DataID;
  status: ConflationStatus;
  covered?: number;                   // Polygon only: how much of it the OSM areas cover, 0–1
  partial: boolean;                   // LineString: some runs matched, some not
  candidates: ConflationCandidate[];  // points and areas: sorted best first (a line has none)
  samples?: SampleMatch[];            // LineString only: one entry per sample, in order
  runs?: LineRun[];                   // LineString only: every run, in order along the line
}

interface ConflationCandidate {
  entityID: EntityID;                 // the OSM feature: a node, a way, or e.g. a multipolygon relation
  distance: number;                   // meters
  overlap?: number;                   // Polygon only: how much of the new area it covers, 0–1
  coord?: Vec2;                       // for the debug layer's line to it
}

interface SampleMatch {
  coord: Vec2;                        // where the sample is, world coordinates
  status: ConflationStatus;           // matched or unmatched
  entityIDs: EntityID[];              // OSM features that matched this sample, closest first
  wayIDs: EntityID[];                 // for each feature, the way whose segment matched (what a run can join)
}

interface LineRun {
  status: ConflationStatus;           // matched or unmatched
  range: [number, number];            // the stretch it covers, as fractions of the line's length
  coords: Vec2[];                     // WGS84 sub-line of the original geometry
  startJoin?: JoinPoint;              // set when this end meets a matched run, or an allowed target line
  endJoin?: JoinPoint;
  datum?: GeoJSONData<ConflationPieceProps>;   // every run, unless it is the source line itself (the whole
                                             // line, with no joins to trim it to): just this stretch, to
                                             // draw, select, accept and ignore on its own
}

interface ConflationPieceProps extends GeoJSONProps {   // plus id, datasetID, serviceID, geojson
  sourceID: DataID;                   // the source feature this run is part of
  startJoin?: JoinPoint;
  endJoin?: JoinPoint;
}

interface JoinPoint {
  wayID: EntityID;                    // the OSM way to connect to
  coord: Vec2;                        // the endpoint projected onto that way, world coordinates
  nodeID?: EntityID;                  // an existing node within tolerance, if any (reuse it)
  edge?: [EntityID, EntityID];        // otherwise, the segment that `coord` is on (add a node there)
}
```

A run's data element has the data ID `pieceID(dataID, range)`, like `test.pieces:k1@0.4-1`: the
line's id and the stretch the run covers, following the linear referencing that Overture uses. It's
the same each time it's computed from the same data, so accepting or ignoring it is remembered across
restarts. The pieces go in a `${datasetID}.pieces` `SpatialSystem` cache as they're computed, so
`spatial.getData()` finds them like any other data; `invalidate()` empties it along with the results.
See "Feature IDs" in [`rapid-system.md`](rapid-system.md) for how the line's own id is made.

**What the user acted on is left out.** `RapidSystem.actedRanges(dataID)` lists the stretches of the
line that the user accepted or ignored. They are cut out of every run, matched ones included, so a
stretch the user accepted doesn't come back as "already mapped" when it matches the new way. A run
that was cut doesn't join anything where it was cut, and a sliver left over that is shorter than the
sample spacing is dropped. So is any run shorter than `BOUNDARY_METERS` (unless it's the whole line):
its piece ID would round to a range of no length. A run next to a dropped sliver takes it into its
range, so acting on the run covers it too. A line acted on in full has no runs at all. The result's
status is triaged from the runs that are left.

**Cutting runs out of a line.** A run is cut from the original geometry, not rebuilt from samples.
Each sample is a `LinePosition`, with the segment `index` and parameter `t` it's at, so the start and
end of a run map to exact positions on the source line.

**Run boundaries are refined.** Samples are about one sample spacing apart, so where two neighboring samples
differ in status, the point where the status changes is found by testing points in between, halving the
gap until it is under 10 cm (`BOUNDARY_METERS`; about 5 extra tests at 3 m spacing). Neighboring runs
meet exactly at that boundary, with no gap. Where one side is matched, the boundary is its last (or
first) matched point, so a run that isn't matched reaches exactly to where the mapped stretch ends.
That end is then projected onto the OSM way that matched there (the closest one whose feature is a
line; a run never joins the edge of an area). The projection is the `JoinPoint`.
If an existing node of that way is within 1 m of it, the run joins at that node and no new node is
added. In practice, a run joins an existing node where the OSM way ends, and joins mid-segment
where the new line leaves an OSM way and comes back to it.

**Runs are trimmed to their joins.** After its joins are found, each end of a run is cut near its
`JoinPoint`: walking in from that end, where the run stops getting closer to the join. (Not the
point nearest the join anywhere on the run: a detour that leaves a node and comes back to it passes
the node twice, and was once cut down to a stub on its way out.) Without this, the run could reach
past where it connects: the extension into the matched stretch, or a join that snapped to a node up
to 1 m back, leaves extra
geometry beyond the connection. Found on real data at a street corner: the new sidewalk's run went
~2 m around the corner past the corner node it joined, which would have added a hook on accept.
In the straight, partly mapped case the trim changes almost nothing. Trimming only ever shortens a
run, and never cuts it down to nothing.

### Inputs

Conflation has to work no matter what the dataset already went through:
- **Raw data:** Rapid computes everything.
- **Data with matches already removed:** Rapid computes anyway. Most features come out `unmatched`,
  and re-matching still catches anything mapped in OSM since the data was prepared, including the
  user's own accepts.
- **Data with scores already attached:** a feature property (configured for each dataset, for
  example `match_score` and `match_osm_id`) could supply the score and candidate (Rapid has no
  score of its own since Dec 5 2026). Rapid uses it as long
  as the referenced OSM entity is unchanged in the current graph, and otherwise falls back to its own
  measures. This is a later phase. The input format should come from the external tools' output.

### Caching and invalidation

- Results are cached by `(datasetID, dataID)`, with the datum each was computed for: a new version of a
  feature (a new object with the same ID) is computed again. Coverage is cached on each `GeometryPart`
  (one slot per sample spacing). Compiled property matchers are cached per rule side, and dropped by
  `invalidate()`, so a rule edited in place is picked up.
- **`stablechange` and `merge`** from `EditSystem` make the results near the change stale, and no
  others (Dec 1 2026; before, they flushed everything, which was the main cost: see "What matching
  costs" below). How:
  - **Changes are noted on a grid** (`_cellChanges`): cells of 16 world units, about 27 m at 45°.
    Each cell remembers the count of the last change in it (`_changeCount` goes up by one for each
    edit, and each arrival that brings something).
  - **A change is noted all along each way it touches**, cell by cell (`_noteChange`): the way as it
    is now and as it was before. Along all of it, because what looks at any part of a way may
    depend on the rest (where it ends, whether it's closed). For an edit, the ways come from the
    `Difference`: what changed, the ways through a node that moved (with their nodes where they
    were), the members of a multipolygon that changed. For arriving data, the ways that arrived.
  - **A result remembers the cells it depends on** (`CachedResult.cells`): the ones its line passes
    through or within reach of, where reach is the largest `sameDist` of its dataset's rules and a
    meter more. And the change count when it was computed.
  - **It's stale if one of its cells changed since**, which is checked when it's next asked for
    (`_isStale`). Nothing is visited when a change happens, so a change costs the same however many
    results are cached.
  - **What the user accepted or ignored of a line** is part of its result too, and an ignore
    changes no OSM data. So a result also remembers the line's acted ranges, and is stale when they
    differ from `RapidSystem.actedRanges` now.
  - **A way that arrives again makes nothing stale.** A tile brings every entity on it, and a
    street that runs through four tiles arrives four times. Each way's shape is remembered as a
    number (`_arrived`), and a way that arrives with the shape it had is passed over.
  - **Where it falls back to flushing everything:** a change to more than 2,000 entities (a restored
    session, a long undo). And a line that passes through more than 256 cells (several km) is stale
    after any change, rather than listing them.
  - **An `unknown` result is kept until another tile is merged** (`EditSystem.mergedTileCount`
    is other than it was). It doesn't look at the OSM data, so no change to that makes it stale:
    it's waiting for the data to be there, and any tile may be the one. `ConflationSystem` emits
    `conflationchange` when a tile is recorded (the spatial system's `datachange` for
    `editor_base-tiles`), also for a tile that brought nothing: the lines on it are new now.
  - **A line's pieces** (`LineRun.datum`, in the dataset's `.pieces` cache) are replaced when its
    result is computed again, and the ones it no longer has are removed then.
  - **Checked against the old way** in the unit tests (a seeded run of random edits, arrivals,
    undos and ignores: after each, every line's result must equal one computed from scratch), and
    in the browser on Albany: 59 accepts, ignores and undos and 137 arrivals, 1.5 million
    comparisons, no difference but the order-of-loading tie noted under "What matching costs".
- **What kind of thing a source feature is** (`_kinds`, for `samePreset`) is kept when an edit or
  arriving data makes results stale: it depends on the feature, the data mapping and the schema,
  not on OSM data. `invalidate()` drops it (a rule or mapping change, a schema change).
- **A rule change** flushes that dataset's results, and its pieces (cached under the spatial ID of its
  data, `spatialID`, which is usually its ID).
- **A schema change** (`schemachange`) flushes everything: whether an OSM way is a line to match or
  an area's edge depends on the schema, and so does the preset that each feature matches
  (`samePreset`).
- **Compute lazily:** `getResult(ds, datum)` computes when first asked. The drawing code asks only for
  visible features. If `scheduler` is present, features just outside the viewport can be computed in
  idle time.
- The system emits **`conflationchange`** when results are flushed or may have become stale, so the
  drawing code can ask again.

### What matching costs

Profiled Dec 1 2026 on an M4 MacBook (Chrome's CPU profiler, 100 µs samples), Albany, the two ODOT
datasets, the default rule with `samePreset`. The times in the first two tables are with the
profiler on, which adds to them (a pass that takes 96 ms without it takes about 120 ms with it).
The third table compares it with a Microsoft Surface (Intel HD Graphics 515, 4 cores), without the profiler.

**The cost is how often everything is matched again, more than the matching.** `stablechange` and
`merge` flush every result, and the next draw matches every line in view again:

| | lines in view | matched again in | of that frame |
|---|---|---|---|
| any finished edit, zoom 16.6 | 1,553 | 83 ms (170 ms before the changes below) | about 85% |
| any finished edit, zoom 18 | 140 | 15 ms (24 ms) | about 75% |
| any finished edit, zoom 19.5 | 3 | 2 ms | |

- "Any edit" means any: an accept, an ignore, a moved node, an undo. Drawing the Rapid layer again
  afterwards is the small part (the rest of the frame is about 15 ms at zoom 16.6).
- **Arriving OSM data does the same, a tile at a time.** Panning once to a part of town that wasn't
  loaded, at zoom 16.5, fired `merge` 35 to 50 times in 4 seconds, and each of the 800 to 1,200
  lines in view was matched about 6 times.
- A line where OSM data isn't loaded (`unknown`) isn't cached, so it's looked at again on every
  pass. That's cheap now (it stops at the first sample that isn't loaded), and at zoom 14 there are
  14,500 of them in view.

So the results near a change are now the only ones worked out again (see "Caching and
invalidation"). The same measurements after that, without the profiler:

| | M4 before | M4 after | Surface before | Surface after |
|---|---|---|---|---|
| an edit that changes no OSM data, zoom 16.6: matching | 107 ms | 3 ms | 283 ms | 4 ms |
| the same, longest task | 128 ms | under 50 ms | 320 ms | under 50 ms |
| the same, zoom 18: matching | 33 ms | 0.3 ms | 54 ms | 0.9 ms |
| accepting a line, zoom 16.6: cached results worked out again | about 2,300 | 8 | about 1,100 | 5 |
| the same: matching | 107 ms | 7 ms | 283 ms | 10 ms |
| panning to a part of town that isn't loaded, zoom 16.5: times each line is matched | 3.0 | 1.01 | 5.5 | 1.01 |
| the same: matching | 405 ms | 132 ms | 1,567 ms | 405 ms |
| the same: longest task | 252 ms | 174 ms | 949 ms | 270 ms |

- The few milliseconds left after an edit that changes nothing are the checks themselves: is this
  result stale, for each of a few thousand lines.
- A pass costs more the more OSM data is loaded: 52 ms for the 1,553 lines right after a reload,
  64 ms for the same lines once three more views' worth of data was in the index (the search for
  each sample is in a bigger tree).
- The first pass after a tile arrives still matches every line on it at once (the longest tasks
  above, shared with validation and drawing). Spreading that over frames, or doing it in idle time,
  is the next thing to try if it shows.
- "Before" for an accept is the same as for any edit: everything the layer draws.

**Inside one pass** (zoom 16.6, 1,553 lines, 18,500 samples). Without the profiler a pass went
from 96 ms to 56 ms, and at zoom 18 (140 lines) from 10 ms to 6 ms, with the same results for all
2,370 lines. Where it goes, with the profiler:

| where | before | after | what changed |
|---|---|---|---|
| the source's kind (`matchTags`, mostly finding the presets for a place) | 27 ms | 0 | worked out when a target first needs it, and kept per feature across flushes. Before, every line paid it on every pass, lines with no OSM data loaded included |
| the segment query, one per sample (`segmentsInBox`, RBush) | 28 ms | 19 ms | |
| the rest of the test at each sample (`hitsAt`, `isPastEndOf`) | 40 ms | 21 ms | targets that no rule allows (the street beside a sidewalk) are skipped before any geometry, and a way's coordinates are gathered once per line, not once per sample |
| is OSM data loaded here, one tile lookup per sample (`_isLoaded`) | 8 ms | 7 ms | |
| everything else (boundaries, runs, joins, pieces) | 17 ms | 11 ms | |

What's left is mostly the index: a third of a pass is the RBush search for each sample. Asking
once for a line's whole extent and testing its samples against that answer would replace thousands
of searches with one, where a line is short next to its neighborhood. Not tried.

**On weak hardware** (Dec 1 2026, after the changes above, no profiler). The Surface's window is
smaller, so it has fewer lines in view at the same zoom. An edit matches the lines the layer draws,
which is the view and a margin around it: about twice the lines in view.

| after any edit | M4: lines matched | M4: matching | M4: longest task | Surface: lines matched | Surface: matching | Surface: longest task |
|---|---|---|---|---|---|---|
| zoom 16.6 | 2,919 | 107 ms | 128 ms | 1,951 | 283 ms | 320 ms |
| zoom 18 | 282 | 33 ms | under 50 ms | 162 | 54 ms | 66 ms |
| zoom 19.5 | 16 | 4 ms | under 50 ms | 6 | 11 ms | under 50 ms |

- **The Surface is 4 to 5 times slower at the same work** (17 µs a sample against 3 µs in a plain
  pass), and its time goes to the same places: a third to the index search, on both machines. So
  nothing here is special to weak hardware; there's less room.
- **At the zooms where lines are accepted (19 and up) an edit costs nothing to speak of on either.**
  At zoom 18 it's a few dropped frames on the Surface. At zoom 16 to 17 every edit stops the Surface
  for a third of a second.
- **Panning to a part of town that isn't loaded**, zoom 16.5, on the Surface: 68 `merge` events in
  7 seconds, 4,995 lines matched for 431 in view, 0.3 s of matching (1.3 s and 9,653 on another
  pan), in long tasks of up to half a second that it shares with validation.

**Seen on the way:** which of two ways is named at a shared node (a hub connector's way, or the
way of a join on a junction node) depends on the order the data loaded in. The results mean the
same; 80 to 90 of 2,370 lines differ this way between two loads of one build. And while OSM data
arrives, validation (`cacheIssues`) costs about as much as conflation did.

### API sketch

```ts
class ConflationSystem extends AbstractSystem {
  // results
  getResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined;
  isEnabled(ds: RapidDataset): boolean;

  // invalidation
  invalidate(datasetID?: DatasetID): void;          // flush one dataset, or all

  // events: 'conflationchange'
}
```

`getResult` returns `undefined` when conflation is off for the dataset, so callers fall back to
today's behavior.

### Drawing (`PixiLayerRapid`)

When conflation is on for a dataset:
- `matched` features are skipped, or drawn if `showMatched` is on. (A muted style for them, 35%
  opacity and no casing, is turned off for now, so they look like any other feature.)
- `unmatched` and `unknown` features are drawn as they are today.
- A line is drawn as its `runs` unless its one run is the source line itself: one Pixi feature per
  run, with IDs like `rapid-${datasetID}-${dataID}-run${i}`. That covers partly mapped lines, lines
  trimmed to their joins, and lines the user acted on part of; a line with no runs left isn't drawn.
  Each run is styled by its own status, and bound to its own data (`LineRun.datum`), so it can be
  selected, accepted and ignored on its own. That includes an already-mapped run (when `showMatched`
  is on): until November 3, 2026 it was bound to the whole line, so Add put in the whole line on top of
  what was mapped and accepted, and Ignore hid the line's new stretches too.
- With `showMatched` on, what a run's joins trim off its ends is drawn too, styled like an
  already-mapped stretch and bound to the run's data (see "What a join at a cut trims off"). So every part of
  a line can be seen then, whatever was accepted around it.
- Already-mapped areas and points are hidden the same way (each is matched as a whole).

The layer remembers, for each Pixi feature, which result (or run) it was last drawn from, and rebuilds
the feature when that changes. It redraws on `conflationchange`. The `isAcceptedOrIgnored` filter
still applies to features accepted or ignored as a whole, or in pieces that cover all of it (so a line
accepted as trimmed doesn't come back with conflation off); other pieces are left out by conflation itself.

Styles are constants in `PixiLayerRapid` for now, like the rest of the Rapid layer's styles. Moving
them into style data is in the backlog, with the other external-data styling ideas.

### Accepting and joining

Accepting a feature is `actionRapidAcceptFeature(datum, joins)`, which `UiRapidInspector` runs when
the user clicks **Add This Feature**. For a line it does four things, in this order:

1. **Builds a way** from what's selected: a run's own data (`LineRun.datum`), or the source line
   itself, or a copy of a dataset's OSM way (MapWithAI).
2. **Joins it where it was cut** from a longer line: the joins that `ConflationSystem` found there,
   which the piece carries in its props (`startJoin`, `endJoin`). Only the matcher knows which way
   matched next to a cut.
3. **Joins its ends** to what they stop at, with the almost junction validator's fix, if the
   dataset's `joinEnds` is on. Then the same fix runs for the ways around the new one, for the ends
   of theirs that stop at it.
4. **Joins it where it crosses a way**, with the crossing ways validator's fix, if the dataset's
   `joinCrossings` is on (see ["Where a line crosses"](#where-a-line-crosses)).

Steps 3 and 4 apply whether or not the dataset is matched against the map: only step 2 needs
matching. The ends are joined before the crossings, since an end that was put on a way doesn't
cross it.

How it got here, briefly: until Dec 2 2026 `ConflationSystem` found what the ends of a line join,
put those joins on its runs, and drew a run trimmed to them; and the poweruser autoconnect ran the
two validators' fixes for the datasets that weren't matched. Now the almost junction validator
finds what an end joins with the function that the conflation used (`findEndJoin` in
`lib/end_join.ts`), for every dataset and for mappers' own lines in the Issues pane too, and
autoconnect is gone. The steps are under "Joining, what's next" in Open Questions.

#### Selecting a run

Each run carries its own `GeoJSONData` (`LineRun.datum`): the run's geometry, the source's
properties, and its joins at cuts. Only a run that is the source line itself has none (the whole
line, with no joins). `PixiLayerRapid` binds the run's Pixi feature to that data, so clicking it
selects just that stretch, the Rapid inspector shows it like any other feature, and **Add This
Feature** adds just that stretch. The selection and inspector code didn't need to change.

#### Where a run was cut

Where a new run meets an already-mapped stretch, it joins the way that matched there, whatever
the dataset's switches say: at the point straight across, or at a node of that way within 1 m of
that point (`joinPointOnWay`). The join (`JoinPoint`) is on the run, and accepting applies it
(`applyJoin`):
- If `nodeID` is set, the new way uses that existing node as its endpoint (the end node it would
  have created is dropped).
- Otherwise, the end node moves to `coord` and is inserted into the OSM way's segment (`edge`),
  using `actionAddMidpoint`. If that segment no longer exists, for example because the run's other
  end was just inserted into the same segment, the segment that `coord` lies on now is used
  instead: the closest one within 0.5 m, since a way that doubles back can have more than one that close.
- A join that no longer fits the graph (the way was deleted, or `coord` isn't on it anymore, even on
  a segment that still exists but moved) is skipped, and the line is still accepted. A join to a
  node that moved more than 0.5 m is treated like one to a node that's gone: it falls back to the
  segment at `coord`, if there still is one.
- If both ends would join the same node, only the first does: the way would otherwise be closed into
  a loop. And where a short run between two mapped stretches has both its joins within 10 cm of each
  other on the line, the end farther from what it joins gives up its join.

**A junction of the matched way comes before a new node** (`cutJoinAt`, Dec 1 2026). If the point
straight across would make a new node, and a junction of the matched way is within reach of the
cut, the run joins the junction.
- *A junction* here is a node that another way the run could join shares (another footway). Not
  the node where a crossing meets the street it crosses: that's a node of two ways too, and joining
  a sidewalk to it would connect the sidewalk to the street.
- *Not behind the cut*: more than 90° off the way the run is heading there (into the mapped
  stretch). A junction back along the run itself would fold a short run onto its own far end
  (ODOT `893_1`, before this was ruled out).
- Of several, the one the run is heading for (`joinCost`, as at a line's end).

This is what the hooked ends needed. A sidewalk line that turns a corner runs beside the first
meters of the crossing there, and those meters are already mapped, as the crossing: rightly, since
it's the same stretch of pavement (the kerb ramp), which OSM gives to the crossing and the dataset
to the sidewalk. What was wrong was where the rest joined: straight across from the cut, at a new
node on the crossing 1.1 m from the junction where the crossing meets the mapped sidewalk (ODOT
`sdot_Pedestrian_Sidewalks_5995_1`, Hill Street). Now it joins that junction. Measured over 8,633
lines around Albany (571 joins of new runs, about 190 of them at cuts): 7 joins moved from a new
node to a junction 1.1 to 2.4 m away, and nothing else changed.

**What a join at a cut trims off** (Dec 1 2026). A run is trimmed to end where it joins, so the
stretch past that point isn't added. It's still in the run's range, so acting on the run settles
it, and the run carries it (`LineRun.trimmedStart`, `trimmedEnd`, when it's 10 cm or more):
`PixiLayerRapid` draws it like an already-mapped stretch when `showMatched` is on, and its samples
in the debug view are yellow, not red (`SampleMatch.absorbed`). Before, that stretch was drawn
nowhere, and which part of a short line could be seen changed with each accept nearby. (Making it a
run of its own was considered: accepting the new run would leave it behind, to be matched again
later, and a long one could come back as new.)

*A trim isn't a cut* (Dec 2 2026). The debug view's cut marker is only for a line that's cut in two
(the match changes there, or the user acted on a stretch). A trim has the join's marker at that
spot, and the selection's halo and the hover glow end at the join. The trimmed stretch still
selects the run when it's clicked. (For a day the debug view marked a trim as a cut, and Bryan read
it as a line cut in two where nothing about the match changes: ODOT `3341_1`.)

#### What the end of a line joins

An end of a line that isn't at a cut joins a line of its own kind (see ["Joining"](#joining))
within 3 m of it, at any angle, unless the dataset's `joinEnds` is off. It's the almost junction
validator's fix that makes the join, with `{ sameKind: true }`, and `findEndJoin` that chooses what
to join. This is how an accepted crossing connects to the sidewalks at its ends, including
sidewalks accepted a moment ago. The same rules apply to a way that a mapper draws: the Issues
pane's "connect" fix is the same code.

What may be joined:
- *A line of the same kind.* Until Dec 2 2026 it was the matching rules that said what an end may
  join (their target conditions and `sameKeys`, within `sameDist`): that kept a sidewalk from
  joining a stream it ended beside (found on real data), and also from joining a path, a cycleway
  or steps, and a rule with `sameKeys` of `['highway', 'footway']` kept a crossing from joining the
  sidewalks at its ends.
- *On the same level*: the validator leaves bridges, tunnels and other layers alone.
- *Not a way that the line runs along* (`waysAlongEnd`, Dec 2 2026). A line may end at something
  that it isn't, and a line can also run beside something like that. Around Albany the sidewalk
  dataset has lines drawn along shared paths that OSM has as `highway=cycleway` with
  `foot=designated`. No rule says such a sidewalk is the cycleway, so it's new, and every piece of
  it has both ends within reach of the cycleway. So an end doesn't join a way that's beside it,
  within reach, and heading the same way (within 30°; a piece under 1 m has no direction, and is
  judged by distance only). A way that the line arrives at across its direction, or goes on from
  the end of, is joined: including a way whose own end is within 1 m of the line's end, which is
  where the two meet. It holds for a way of the same kind too: the sidewalk across the verge isn't
  something to join. Measured on 4,614 lines around Albany, without the test the two kinds of line
  made 203 joins to ways with another `highway` value, 160 of them at under 30° to the way, and 75
  lines were joined at both ends to the cycleway they lie along. With it there are 48 (44 to a
  `cycleway`, 4 to a `path`), and 3 lines with both ends. (Whether those sidewalks *are* the shared
  paths is a matching question, for the dataset's rules. Bryan, Dec 2: they should match. A second
  row in the dataset's rules table does it: source `highway=footway`, target
  `highway=var(path_highway_values) & foot!=no`, 3 m and 30°, no same tags or kind. Saved to the
  ODOT sidewalks on Dec 3 (it came up in a demo that day). Measured on the 2,907 sidewalk lines
  around `3341_1`, 2,285 of them with OSM loaded: 53 lines change, 45 to already mapped, 6 to
  mapped in part, and 2 from in part to already mapped. `highway=cycleway,path & foot=designated,yes`,
  as first tried, changes 47: it misses 5 lines beside a `cycleway` or a `path` with no `foot` tag,
  which may be walked on. The list also takes in steps: 1 sidewalk (`3318_1`) is mapped in part
  beside steps. It isn't a default: whether a sidewalk beside a shared path is that path is the
  dataset's call.)

**An existing node comes first, and the best one is the one the end is heading for** (Dec 1 2026).
Of the nodes within reach, the end joins the nearest, where a node counts as further away the more
it's off the direction the line leaves in: straight ahead it's the distance itself, straight to the
side twice that, straight behind three times (`joinCost`). Three kinds of place, then:
- *A junction* (a node of two or more OSM ways), or *the end of a way within 1 m*: where ways meet.
  If that's the best node, the end joins it, even when another way is closer. A sidewalk that ends
  near where a crossing meets a sidewalk connects there, not with a new node on the crossing beside
  it (Albany, Nov 30 2026: the crossing was 1 m from the end, the junction 2.8 m). And a line that
  ends where another line ends continues it, not the junction 2 m further on.
- *Any other node* is only a vertex of one way. If it's the best node, the end joins it when it's
  about as near as the point straight across on the closest way (within 1 m, by the same measure).
  Otherwise the end joins a junction in reach, if there is one, or else that point straight across.
  Without this rule, 5 of 110 joins around Albany moved an end sideways to a vertex when the end
  was already on the way: by 2.5 m for an end that was 1 cm from it (`3318_1`).
- *The point straight across*, when there's no node worth it: a new node on the closest way.

Until Dec 1 the nearest junction won outright. ODOT sidewalk `6011_1` showed what's wrong with that:
it arrives heading west and ends 1.2 m short of the corner vertex of an OSM sidewalk, which turns
there to the kerb, 2.6 m from the line's end and 41° off its heading. The kerb is a junction (two
crossings start there), so the line joined it, on a diagonal past the corner. Now it joins the
corner vertex. (Bryan: pick the best existing node by closeness and heading, and make a new one
only if there's none.)

**What goes past the join is trimmed.** Where a line goes a little past what its end joins, the
fix drops the nodes of the way in the stretch that's past it, if nothing else uses them and they say
nothing (otherwise it's no almost junction, and a mapper's call). Before the validator did this,
the stretch before a moved end could still cross the way it joined, and the crossing fix then
merged nodes badly: loops, and ways that shared a segment.

**One end per spot** (Dec 2 2026, from ODOT `7860_1`: 2.3 m, running 0.4 m past the end of an OSM
sidewalk, beside its first step; its far end was joined there, and the way turned around).
- The two ends of a way don't both connect at one spot (the same node, or two points of one way
  closer together than an end reaches): only the nearer end does.
- An end doesn't connect to a spot that the way's other end is nearer to, whether or not that end
  connects.
- A connection that would lay the end's own segment along a segment that's there already, or fold
  a way of two or three nodes onto itself, isn't made, and isn't reported as an almost junction.

**What's left to the user.** An end that stops short of a road (a sidewalk at a driveway) isn't
joined on accept, because of `sameKind`: the Issues pane reports it, and offers to connect it or to
mark it as an end. Both can be right. After the 349 lines of the accept chain, 9 almost junctions
are left. (That's why the Issues pane shows ends that the accept didn't join: the validator that runs
all the time doesn't take `sameKind`, so it reports a path's end that stops short of a road too.)

**Accepting what's already mapped is allowed** (Bryan, Dec 3 2026). With "show already mapped" on,
an already-mapped line or run can be selected and accepted, and that adds a duplicate. Rapid lets
the user make that call, as it allows other mistakes while editing: they may delete the original way
afterwards and want both to look at while they work, and sometimes there really are two (a paved path
and a dirt one beside it). An end of an accepted duplicate joins nothing it runs along (see "Not a
way that the line runs along"), so it connects only where it reaches a junction or a line that's
already joined there.

*Considered, not done: ends that only join what's ahead of them* (Nov 30 2026). It reads well (an
end shouldn't reach back along its own line). But against OSM data the target is behind the end as
often as not, and rightly: where OSM has a corner as one node and the dataset has a small hub of
connectors a meter or two away, a line arriving at the hub runs over or beside the OSM junction just
before it ends, and joining there (and trimming the last meter) is what connects it. Around Albany,
21 of 76 end joins were to something more than 1 m away and behind the end. In accept chains it made
no difference either way. (iD's almost junction looked only straight ahead; the validator doesn't
anymore.)

#### When a short line adds nothing

What's in reach of a line's two ends also says whether the line is new at all, and that has to be
known before anyone accepts it. So `ConflationSystem` asks `findEndJoin` about the ends of a line
that matched nothing, with the same rule for what it may join (`mayJoinEnd`), and doesn't keep the answer as
a join: it only decides whether the line is already mapped.
- *A line whose two ends would join one node, with nothing of the line between them* (under 10 cm):
  - *The line passes the node, with neither end within 1 m of it*: a 4.7 m connector that passes
    0.65 m from a corner's junction, 1.9 m and 2.8 m from its ends (ODOT `6000_1`). Where OSM has a
    corner as one node, this dataset draws it out as a small hub of connectors. The connector **is
    that node, already mapped** (Dec 1 2026; for a day it was accepted as a spur with a dog-leg in it).
  - *All of the line is within 1 m of the node*: this dataset has segments of a few centimeters
    where lines meet. Also that node, already mapped: accepting one would add a second node in the
    same place. (Bryan, Dec 2, not decided: maybe these should just be thrown out as bad input.)
  - *One end is at the node and the other isn't*: the line leaves from the node, so it's new.
- *A line whose ends would join the two nodes of one segment of a way, within reach of it all along*
  (`segmentBetween`, Dec 1 2026): it stands for the stretch between them, and accepted, it would be a
  second way between two nodes that are already connected (ODOT `12262_1`, 3.3 m beside 2.6 m of OSM
  sidewalk, at 40° to it). With both ends at their nodes, or neither, the line **is that segment,
  already mapped**; otherwise it's new. A line that goes somewhere else between the same two nodes is new.
- A longer line that leaves a node's reach and comes back to it is a loop, and new.

The debug view draws the circles at both ends of such a line, since what they found is why it's
already mapped (`ConflationResult.joinSearches`).

*Not done, and why: counting a sibling kind only where the two cover most of each other* (Dec 1
2026). That was the idea for the hooked ends (a hook is beside 3 m of an 18 m crossing, and is 4% of
its own line). Measured on 8,633 lines, there are 989 pairs of a line and a way of a sibling kind
that is the only thing matched somewhere along it. For 878 the rest of the line is mapped too, so
nothing shows. Of the 36 where the rest is new, 33 are a straight overlap, not a hook: the dataset's
sidewalk ends a meter or two into what OSM has as a crossing or a parking aisle, on the same line.
Those cover little of either, and they *are* already mapped. A coverage rule would add them again
as a second way along the first. The hooks are 3 of the 8,633 (`5995_1`, `11065_1`, `11069_1`),
and the junction rule at a cut (above) is what they needed.

#### Where a line crosses

Built Dec 2 2026. Accepting a line also connects it to the ways that it crosses, if its dataset's
`joinCrossings` is on (`actionRapidAcceptFeature`'s `joinCrossings`, after the ends are joined: an
end that was put on a way doesn't cross it), matched against the map or not.

**The validator makes the join, and nothing else says what may connect.** `joinCrossings` runs the
crossing ways validator on the new way and applies its fix to every crossing that it can fix
without asking (`actionAutofix`). So what's connected, where, and with what tags is what the
validator would have asked the user for:
- two highways on different layers, or one on a bridge, aren't a crossing to it, and aren't joined;
- where a path crosses a street the node is a `highway=crossing`, and where it crosses a service
  road it's a plain node;
- a node within 0.75 m is reused, not doubled, unless reusing it would make two ways share a
  segment (two ways that leave one junction and cross just after it): then fewer nodes are reused,
  or none, and the connection is a new node;
- it isn't only highways: a line that crosses a railway gets the level crossing that the
  validator's fix makes.

For its first hours a dataset's join rules picked which of those to make (`at: 'crossing'`, and
`ConflationSystem.joinsAtCrossing` as the filter). The default rule was "any highway with any
highway", and filtered nothing: with the fix unfiltered, the accept chain below came out the same
line for line. A second say in "may these connect" could only drift from the validator's, so it's
gone (see ["Joining"](#joining)).

**The dataset's switch is the only say, matched or not.** The poweruser autoconnect used to run
the same fix after this one, whatever the dataset said. It was retired on Dec 2 2026, and the
switches apply to every dataset now, whether it's matched against the map or not.

**It makes the order of accepts matter less.** At the junction of ODOT `3341_1` (a sidewalk that
goes 0.43 m past the cycleway it ends at), accepting `3341_1` first trims it onto the cycleway, and the two sidewalks then join its end. Accepting the sidewalks first, the
end of `3341_1` joins their end node instead, 0.43 m short of the cycleway that it then crosses
with no node: a crossing ways warning, and the three new ways an island (a disconnected way
warning each). With the crossing join, the validator's fix reuses the end node (it's within
0.75 m) and moves it onto the cycleway: the same junction either way.

**Four things in the validator's fix had to change**, each found by accepting the crossings
dataset around Albany (all of them Rapid's, and the first three happened with the poweruser
autoconnect before):
- *A path mapped as a crossing gets a crossing node on a service road too.* The autofix left
  that node untagged (a path over a driveway isn't much of a crossing), and
  `ambiguous_crossing_tags` then reported it as a node that "looks like it may be a crossing":
  10 of the 349 lines.
- *A reused crossing node keeps its tags.* The fix synced the way's crossing tags onto the node
  it connected. An ODOT crossing says nothing about the crossing (`footway=crossing` only), so
  syncing from it deleted `crossing=marked` from the OSM node: 24 of 27 reused nodes. Now the tags
  go from whichever of the two says something to the one that doesn't, and when both do, neither is
  overwritten (`ambiguous_crossing_tags` reports a difference).
- *A crossing mapped as a node of the street, with no path through it, is reused from up to 3 m.*
  OSM often has a crossing as a node only. The line crosses the street a meter or two from it, and
  the fix made a second crossing node beside the first: 11 of 64 new crossing nodes (9 of them
  within 1.7 m, the others at 3.6 and 6.1 m). The node slides along the street to where the line
  crosses. A node that a path already goes through isn't moved.
- *Reusing nodes mustn't make two ways share a segment* (Dec 2 2026). The fix reuses a node of
  each way within 0.75 m of the crossing and merges them. Two ways that leave one junction and
  cross just after it then both ran from the junction to the merged node, and so did a way of a few
  centimeters (seen in the accept chain while the validator's end joins were being built: 2 of 349
  accepts). Now the fix tries the merge on a copy of the graph first, and if two ways would share a
  segment it reuses one node, or none.

**Measured** on the 349 lines of the accept chain, as a user with no poweruser mode. The issues are
what the Issues pane lists under "My Edits" afterwards (`accept-chain` counts them now):

| Issues after accepting 349 lines (walk / shuffled) | No crossing joins | With them |
|---|---|---|
| crossing ways, highway × highway | 71 / 75 | 1 / 0 |
| disconnected way | 57 / 60 | 33 / 33 |
| almost junction | 16 / 20 | 16 / 16 |
| close nodes | 16 / 15 | 16 / 15 |
| curb nodes missing | 32 / 32 | 32 / 32 |
| crossing ways, building × highway | 5 / 5 | 5 / 5 |
| all | 197 / 207 | 103 / 101 |

The 71 were 26 crossings over a street or a driveway, 44 sidewalks over one (41 a driveway, 3 a
residential street), and one pair of new lines. What the chain makes is unchanged (331 / 2 / 1
whole, eaten, vanished on the walk; 328 / 2 / 8 shuffled; nothing added, gone, doubled or apart).

What's left isn't for a crossing join to settle:
- *almost junction* (16): 14 are a sidewalk whose end points at a road within 5 m (12 a driveway,
  2 a residential street). The default rules leave an end alone there, and the validator asks.
  See "Joining, what's next" for what the almost-junction fix would make of them.
- *disconnected way* (33): groups of accepted lines that touch nothing mapped yet. The chain stops
  at 349 of the 2,384 new lines around it, so its edge is always an island.
- *close nodes* (16): two vertices a few centimeters apart in the source line. All 15 lines have
  the issue when accepted alone.
- *curb nodes* (32) and *buildings* (5): the crossings have no curbs, and five lines pass through
  a building as OSM has it.
- *the one crossing left* is a crossing whose end sits exactly on a vertex of a sidewalk that's
  accepted after it. The sidewalk's end joins nothing there (it's the middle of the sidewalk), and
  the validator only finds the touch from the crossing's side. Open.

#### Not shown before accepting

Neither what an end joins nor where a line gets a crossing node is shown before the line is
accepted: both are found by the validators on the way that the accept makes. (Until Dec 2 2026 an
end's join was on the run, which was drawn trimmed to it, with a dot in the debug view.) A dry run
of the accept on a scratch graph would show both, and the warnings an accept would leave, for about
0.1 ms a line: deferred, with its design in `knowledge/backlog/conflation.md`.

#### Plumbing and bookkeeping

**Plumbing.** A run's data carries its joins in its props (`startJoin`, `endJoin`), only for its
ends that are cuts (a source line has none), and `actionRapidAcceptFeature(datum)` reads them there.
(Until Dec 5 the inspector asked `ConflationSystem.getJoins` for them and passed them in.) Without
`ConflationSystem` there are no pieces, so features are accepted the same way, with no joins at cuts.

**Bookkeeping.** The run's id goes into `acceptIDs` (as with any accepted feature); the source
feature's own id goes in only when it is accepted whole. `RapidSystem` turns these into acted ranges,
and conflation leaves those stretches out of the line, so the run disappears right away. After a run
is accepted, the new OSM way is also in stable's index, so the rest of the line is matched against it,
and the run next to it joins it. Undo needs nothing special: undoing removes the way and the
annotation, `stablechange` fires, and the run reappears. **Ignore** works on a run's data the same way.

Since the acted range hides the accepted run, it stays hidden even if the accepted way doesn't satisfy
any rule's target conditions or `sameKeys`. But then the rest of the line won't join it, and the run
next to it is drawn as new right up to it. The `UiRapidDatasetSettings` page should warn when a
dataset's mapped tags don't satisfy its own rules.

Acted ranges only apply while conflation is on for the dataset. With it off, a line the user accepted
part of is drawn whole again.

### Settings UI (`UiRapidDatasetSettings`)

Since Dec 2 2026 the Dataset Settings screen is a flow chart of the dataset's stages, with a panel
for each (see ["The settings screen follows the flow"](dataset-flow.md#the-settings-screen-follows-the-flow)
in `dataset-flow.md`). The word "conflation" is gone from the UI: it means more than matching, and
the steps have a verb each. What this system's settings are, and where they are on the screen:

- **Match** (`UiRapidDatasetMatch`): the "Match this dataset against the map" switch
  (`ds.conflated`), and the table of rules, one row per rule: source → target geometry, "Same Tags"
  (`sameKeys`), a "Same Kind" checkbox (`samePreset`), and the "same" distance and angle. "Add Rule"
  and "Restore Defaults" below it. Invalid fields are outlined, the step's box in the chart is
  marked, and OK stays disabled until they're fixed.
- **Filter** (`UiRapidDatasetFilter`): "Show features that are already mapped" (`showMatched`).
- **Accept** (`UiRapidDatasetAccept`): two switches, "Connect the ends of a new line" (`joinEnds`)
  and "Connect a new line where it crosses another" (`joinCrossings`), each with what it does
  under it, and then what happens whatever they say (a cut joins the way that matched; an end
  short of a road is left for the Almost Junction issue). It had a Joining table for its first
  hours (see ["Joining"](#joining)).
- Under each side's geometry, in the Match table (`UiRapidRulesTable`), its property conditions as one line of text:
  `highway=footway,path & foot!=no & !tunnel` (`PropMatcher.conditionsToText` writes it and
  `conditionsFromText` reads it; a condition that the short form can't say is written as JSON, so
  nothing is lost). Conditions that the user didn't touch are kept exactly as they were.
- Each panel says what its step is for, and under a table what its columns mean.
- still to do: a live count of features in each status in the current view, so users can tune
  parameters and see the effect right away (the modal covers the map, see the backlog item about
  live tuning). The boxes of the flow chart are where the counts would go.

**Every dataset's rules can be changed, including datasets from services.** The services used to
send data that was already conflated on their servers; that's buggy, and it's being shut down, so
matching in the browser has to work for their datasets too. A custom dataset saves its rules with its
definition; for a dataset from a service or an asset file, the user's changes (color, `conflated`, and
`conflation`) are saved as a `changes` record in the `DatabaseSystem` `datasets` store (see
[`rapid-system.md`](rapid-system.md)).

Clicking OK invalidates the dataset's results, and they're recomputed on the next draw.

Later kinds of matching, beyond what's matched now (Steps 8 and later):
- **area → line:** a source polygon (for example a sidewalk drawn as an area) is reduced to its
  centerline, and that line is matched against target lines.

## Debug overlay (replaces the prototype)

`PixiLayerDebug`'s Microsoft-buildings check is gone; the area matcher (Step 8) replaces it. The
debug layer now shows how conflation sees each enabled dataset that has conflation on:
- across each sample, a line colored by status (green matched, red unmatched, gray unknown,
  and yellow for a sample that didn't match but isn't offered as new: absorbed into a matched run, or
  in a stretch that a join trims off, `SampleMatch.absorbed`), as far as it looks for OSM features to each side (the
  largest `sameDist`, the result's `queryRadius`, so with one rule it's exactly the test). Its
  direction comes from `SampleMatch.headings`: straight across the segment the sample is on, across
  both segments for a sample on a vertex, and a circle for a stub, which looks all around. There's no
  dot at the sample itself (Dec 3 2026): the sample is where its line crosses the source line, and a dot
  there covered the line;
- a translucent blue circle at each end of a line that looked for something to join
  (`ConflationResult.joinSearches`), as far as it looked, and a larger blue dot at every join it found.
  A cut has the circle too, where it found a junction to join and so doesn't join straight across;
- a magenta square at every cut, where the line is divided into runs (a change of status, or a
  stretch the user acted on; never at the line's own ends, and not where a join trims the end of a
  run: the join's marker is there, see "A trim isn't a cut").

A point or an area is matched as a whole (Dec 3 2026), so it gets:
- around a point, a ring colored by its status, as far as it looks (the largest `sameDist`, the
  result's `queryRadius`). Nothing is drawn on the point itself: a dot there covered the point's own
  marker, which matters more. Rings are lines 3 pixels wide at 0.9 opacity, like the line across a
  sample (a `LineMesh` of a unit circle, scaled), not scaled sprites: an address dataset's 50 m rings
  overlap everywhere, and filled circles, or a ring whose edge grew with it, hid the map at zoom 19.
  Points in one place (an address's units) get one ring;
- inside an area (at its pole of inaccessibility), a square colored by its status, and beside it
  how much of it OSM's areas cover together (its `covered`), as a number: "92%", rounded down so
  "50%" passes a `minOverlap` of 0.5. Nothing is written for 0%, most new buildings, so a near miss
  ("31%", red) stands out. The number is a `BitmapText` in a tiny bold monospace font of its own,
  in the result's color with a black outline, so it doesn't read as a label (Bryan, Dec 4 2026).
  Until then an area had a dot, a bar for its score, and a line to each OSM area it nearly matched;
  where a dataset splits one OSM building in 22 (Lansdale), the lines made a fan that said little.
  the percentage replaced both (the code for them went on Dec 5);
- a line from a point to each OSM feature that it matched, to `ConflationCandidate.coord`: the
  place on the feature that the distance is measured to (no line when that's the point itself,
  inside an area), with no dot at its end, which would cover what it matched.

**It shows what's left to decide.** A feature that the user accepted or ignored has nothing drawn
for it, and a line that they acted on part of has nothing drawn along that part: its samples are
marked `SampleMatch.acted` (the ones that no remaining run covers, which takes in a sliver left beside
an acted stretch). Before Dec 1 2026 an accepted line kept its samples, now green because they
matched the way that the accept had just made.

So the picture is the two questions the matcher asks: "what's beside the line here?" all along it,
and "what can this end connect to?" at its ends. (Until Dec 1 2026 every sample had a circle, which
was what the test did then, and hid the map under a dense line.)

The lines and circles are sprites of a 100 px filled square and circle (`filled-square` and
`filled-circle` in `PixiTextures`) scaled to size, not features. A line across a sample is 3 pixels
wide at every zoom. The dots draw in a new `debug-over` scene group, above the basemap, so lines
don't hide them.

The layer is on while the `conflation` debug flag is (`context.setDebug('conflation')`). The
Debugging card (`UiDebuggingCard`, ⌘⇧D, or "Show Debugging Panel" in the Map Data pane) turns on one
debug view at a time, conflation or label placement, and shows a legend for it. The conflation
legend is in three parts (Bryan, Dec 3 2026): **Match tests**, the shape of the test each kind of
feature gets (a point's ring, a line's lines across it, an area's square and percentage); **Match results**,
the colors those shapes take (matched, unmatched, too short to count as new, untested); and
**Other details** (joins, cuts, where a cut looks to join, what a point matched). The
shapes and the colors are explained once each, not once for every combination.

## Prior art: JOSM's Conflation plugin

Some power users know the [Conflation plugin](https://wiki.openstreetmap.org/wiki/JOSM/Plugins/Conflation)
for JOSM, so it shapes what they expect. Notes from reading its source
([github.com/JOSM/conflation](https://github.com/JOSM/conflation), plus the utilsplugin2 and jts
plugins it uses) in October 2026. Its README still calls it experimental; since 2024 it has only had
translation and build changes. The wiki is out of date in places.

**How it works.** The user selects objects and "freezes" them as the *reference* (the better data)
and the *subject* (usually OSM), then runs matching once over those selections. Results are three
lists: **Matches** (with distance, score and a green/orange/red tag-conflict cell), **Reference only**
and **Subject only**, with arrows drawn between matched pairs. **Conflate** acts on the selected rows
in one undo step: for a match it merges tags and, by default, replaces the subject's geometry with the
reference's (utilsplugin2's Replace Geometry, which keeps the OSM way's ID and history); for a
reference-only object it copies it in as is.

**Matching** comes from JCS/OpenJUMP and is built for whole features, mostly polygons. Each pair gets
a score from distance (centroid, minimum or Hausdorff) plus optional tag similarity, and one-to-one
pairs are picked greedily or as mutual best matches. Some things a user may not realize:
- Distances are in the projection's units (Web Mercator by default), not meters.
- Any closed way counts as a polygon, whatever its tags.
- There's no angle test and no partial matching: a short sidewalk beside a long road scores as a
  match, and a line is matched or not as a whole.
- New features are never connected to the network. Replace Geometry drops junction nodes shared with
  other ways (the code has a TODO about it), and its node-reuse limit is in degrees, so in practice
  unlimited.

| | JOSM Conflation | Rapid |
|---|---|---|
| What gets compared | A hand-picked selection, any two layers | A dataset's rules, always against OSM |
| When | One batch run; results go stale after edits | Live, for what's in view; re-matched after every edit |
| Geometry | Points, areas; lines only as whole features | Points, areas, and lines, including partly mapped ones |
| Limits | Distance in projected units, tag similarity as a score, optional exact-tag filter | Distance in meters, angle, `sameKeys`, per-side conditions |
| Matched pairs | A list of one-to-one pairs, with scores | Hidden or muted, no pair list |
| New features | Copied as they are | Joined to the network at their ends |
| Matched features | Merge tags, replace geometry | Nothing yet |
| Ignoring | Remove a match (or send both sides back to unmatched) | Ignore, remembered across restarts |

**What JOSM users will likely expect:**
- **A list of what's left, with counts,** that they can step through. Our in-view model makes "what's
  left" hard to see. A count per status for the dataset, with next/previous, would cover it.
- **Merging tags into features that are already mapped,** e.g. adding `surface` to an existing
  sidewalk. Many use the plugin for this alone, with Replace Geometry off. It's the most likely next
  request; per-key policies (fill in missing, overwrite, keep existing) beat a conflict dialog per pair.
- **Accepting many at once,** in one undo step.
- **Seeing why something matched,** like the plugin's distance and score columns: "within 2.1 m and
  12° of w123".

**Where we should explain the difference, not copy it:** decisions are per sample, not per pair, so
there's no pair list or single score; part of a line can be new; and results follow the live map.
We don't replace OSM geometry, and shouldn't until it can keep junctions and tagged nodes.

**Worth borrowing later:** an "OSM only" view (in OSM but not in the dataset: maybe gone or
mis-tagged); a no conflict / difference / conflict badge on matched features, as a first step toward
tag merging; normalizing values before comparing `sameKeys` (case, accents, `yes`/`true`/`1`);
mutual-best pairing for points and areas.

## Rollout Plan

Lines come first throughout. Points and polygons follow the same pipeline at a lower priority.

1. **Coverage.** `GeometryPart.computeCoverage(radius)` + `geoMetersToWorld`. ✅ Done.
2. **Design.** This document. ✅ Done.
3. **Core, lines.** `ConflationSystem` with the rules model, the line matcher, measures, scoring, statuses,
   runs and join points. Add segment `index`/`t` to `CoverageBox`. Unit tests against a real
   `EditSystem`. ✅ Done. Only GeoJSON-backed datasets for now: OSM-backed ones (MapWithAI,
   MapWithAI's) keep their geometry in a separate graph and will follow.
4. **Drawing.** `PixiLayerRapid` hides matched lines and draws partial lines as runs. Replace the `PixiLayerDebug` prototype with the debug overlay. ✅ Done, and
   checked in the browser against real OSM sidewalks with a generated in-memory dataset.
5. **Accepting and joining.** Accept with a run, plus joins for partial runs and for line ends. Test
   the guiding use case from start to finish on the synthetic street-grid fixture. ✅ Done.
6. **Settings UI.** In the Conflation Settings section, add the stage-word definition and replace the
   `conflated` checkbox with the rule fields. First version ✅ done: the definition, the "Match against
   OpenStreetMap" and "Show features that are already mapped" switches, and a rules table. Still to do:
   editing each side's `props`, live counts, and live tuning.
7. ~~**Review queue.**~~ Dropped after the first demo (see Resolved Decisions).
8. **Points and polygons.** ✅ Areas (buildings, see [Areas](#areas-buildings)) and points (addresses
   and things of a kind, see [Points](#points)), Dec 3 2026.
9. **Pre-scored input, and measuring.** Use external scores. Profiled on Albany, Dec 1 2026 ("What
   matching costs"): the results near a change are the only ones computed again ✅. Still to decide,
   if it shows: idle precompute, and moving work to a worker.

## Testing

- `geomCoverageBoxes` / `computeCoverage`: covered (Step 1).
- **All test data is synthetic.** A small street-grid fixture, generated in code, reproduces the
  real-world patterns above: a sidewalk offset 1–2 m from an OSM sidewalk (matched at 3 m, not at
  1 m), a perpendicular crossing (rejected by the angle test), a sidewalk that is partly mapped (one
  matched run, one unmatched run, and a `JoinPoint` on the OSM way), and crossings whose ends meet
  sidewalks. No real agency data goes in the repo.
- Rules: the three requests the shape was designed around (any tagging; both have `highway`; same
  `highway` value), several `sameKeys`, OR across rules, source conditions that fail (New, not "no
  result"), target exclusions, and source conditions checked after the data mapping.
- Triage: a 1.5 m offset is already mapped at `sameDist` 3 and new at `sameDist` 1. A line leaving
  at 40° is new at `sameAngle` 30, and partly mapped at 60. Short overshoots at the end of a match
  are absorbed.
- Drawing: no automated tests (Pixi needs WebGL). Checked in headless Chromium against live OSM data,
  with an in-memory dataset generated from the OSM sidewalks in view. Nothing was committed.
- Invalidation: `stablechange` and `merge` flush results, and a rule change flushes one dataset.
- `unknown`: no result says `unmatched` or `matched` where OSM data isn't loaded.
- Accepting, through the real accept action and a real `EditSystem`: a partial run's data carries its
  joins; accepting the missing part of a sidewalk reuses the existing sidewalk's end node and leaves
  the whole line already mapped; a detour's run adds two nodes to the existing way (both ends on the
  same segment); a crossing joins the sidewalks at both ends; line ends only join allowed targets;
  and a join that no longer fits the graph is skipped. Runs disappear after recompute, and undo
  brings them back.
- Piece IDs and acted ranges: a run's id is the same each time it's computed; an accepted run stays
  out after the line matches the new way; the rest of a partly ignored line is its own run, which
  joins nothing where it was cut; a line acted on in full has no runs; slivers are dropped.
  `RapidSystem.actedRanges` and the feature ids from `RapidDataset` have their own tests.
- Real-data cases, rebuilt synthetically: a run whose join snapped to a node behind a corner is
  trimmed to end beside that node; a 1 cm stub at a junction is already mapped (distance only), and
  a stub with nothing nearby is still new.
- **Accepting lines one after another, in a real browser: `bun run accept-chain`**
  (`scripts/accept_chain.ts`, Dec 1 2026). It takes the lines that are entirely new around a place,
  accepts them as the inspector does, in two orders (walking the network, and shuffled), and counts
  what earlier accepts left of each line when its turn came (whole, eaten, vanished) and what the
  accepts made (ways with nothing in them, loops, whether lines that touch share a node, and whether
  a line that left no way leaves a hole). Then it undoes everything. Unit tests can't find these:
  one line looks fine on its own, and the damage shows a few accepts later. Run it before and after
  any change to matching or joining, with the same `--map`, saving the first run with `--out` and
  giving it to the second with `--lines-from`, so both accept the same lines in the same order
  (which lines are entirely new depends on the build, and on how much the tab has loaded). It also
  counts a way that a later accept removes (`gone`), and a way made along a segment that another
  way already has (`doubled`). And, since Dec 2 2026, the issues that the validators report on
  those edits, by kind (it validates before it undoes): what a user would find under "My Edits"
  after the same accepts. The tables above came from
  `--map 17.5/44.62544/-123.09912` with the ODOT sidewalk and crossing datasets on. No dataset or
  result goes in the repo.
- Joins, from accepting lines one after another in Albany: an end joins the node it's heading for
  before a junction off to the side, and isn't bent to a vertex when it's on the way already; a line
  whose ends would join the two nodes of one segment is that segment; an end joins the end of a way it touches
  before a junction further on; a short line with one junction in reach of both ends joins it once;
  a line whose far end is the nearest thing to its near end joins at the far end only; a line of a
  few centimeters at an existing node is that node; a short connector that passes a junction with
  both ends in reach of it is that junction, and a longer loop there is not; what a join trims off
  is kept on the run, with its samples marked.

## Resolved Decisions (from review)

- **Vocabulary.** The stages are Match → Score → Triage → Act. In the UI, "conflation" appears only as
  the **Conflation Settings** heading, followed immediately by a definition in stage words. Everything
  else says "Already mapped", "New", or uses the stage verbs. Code keeps "conflation".
- **Test data is synthetic,** generated in code. No real agency data goes in the repo.
- **The scoring formula follows the server-side tools,** once we have their definition. That work
  doesn't block anything; the provisional formula is in one function that can be replaced.
- **Lines come first.** Points and polygons follow the same pipeline later.
- **Triage uses limits per box, not thresholds on a score** (decided during Step 3, see [Scoring](#scoring)).
- **Minimum run length.** A run that isn't matched, is shorter than the sample spacing, and sits next
  to a matched run is treated as matched. Measured between its boundaries since Nov 30 2026.
- **No minimum line length; stubs are judged by distance only.** Short source lines are kept (some
  are real, like curb-ramp connectors), but a line under 1 m skips the angle test (Nov 30 2026: it
  was any line under `sameDist`).
- **A way doesn't reach past its own end** (Nov 30 2026): `sameDist` is to the side. See above.
- **A sample looks straight across the segment it's on, with twice the angle where the line is
  bendy** (Dec 1 2026, measured on the Albany data; before that a direction averaged over 3 m, with
  the line's own segments at a sharp turn). See "A sample looks across the segment it's on" above.
- **Runs are trimmed to their joins,** so an accepted run ends where it connects.
- **Join points are the most useful part of the visual feedback** (from live testing, and again at
  the first demo, where the debug view is what made the feature click for people).
- **No "near" band** (removed after the first demo, Oct 26). Rules used to have a second, looser
  distance and angle (`nearDist`, `nearAngle`): a box beyond "same" but within "near" needed review.
  In practice it caused more trouble than it caught. Loosening the angle sent every corner to review
  (the crossing and the next sidewalk are 3–4 m away at 30–40°), so `nearAngle` had to default to
  `sameAngle`; and for the demo the band was turned off entirely to keep attention on "same". One
  distance and one angle are easier to explain.
- **No "needs review" status and no review queue** (dropped with the "near" band, Oct 26). Triage is
  just already mapped or new. They can come back if something turns out to need a person, such as a
  target that is the same by distance and angle but disagrees on `sameKeys`. The design they had: an
  `uncertain` status with an amber casing, and a queue of the uncertain features in view, with
  next/previous and "Accept as new" / "Same as existing" actions.
- **`sameKeys` applies to joining as well as matching** (found on real data, Oct 26: a new sidewalk
  joined a stream it ended beside). A line end only joins a target that some rule would call the
  same kind of thing. *Replaced Dec 2 2026*: a line's kind (a path, a road) says what its end may connect to,
  without saying it's the same thing. See [Joining](#joining).
- **Rule shape: source and target, and "same"** (decided after testing on real data). Rules
  name conditions for each side, `sameKeys` for values that must agree, and a distance and angle
  limit. Every source feature is tested; rules combine with OR. This replaced an earlier
  `match` block that also acted as a filter on the source, which left features that failed it with no
  result at all.
- **"The same kind of thing" comes from the presets** (`samePreset`, Dec 1 2026), and forms of the
  same preset are the same kind: a sidewalk is a crossing is a footway. The stricter reading (a
  sidewalk only matches a sidewalk or a plain footway) was built and measured first, and offered 172
  stretches along crossings that OSM already has. It's for matching only (joining kept `sameKeys`
  for a day, and has rules of its own since Dec 2).
  The default line rule has both. See "What kind of thing a feature is".
- **The default line rule needs the same `highway`** (`sameKeys: ['highway']`, Nov 30 2026). It began
  with no tag condition, on the reasoning that only the user can say which OSM features are "the same
  kind of thing". But then a line matched, and its ends joined, fences, streams, power lines and
  boundaries (the November 2026 bug hunt), which makes bad edits. The cost: a dataset without a data
  mapping, or one whose mapping gives no `highway`, matches nothing until its rules are changed.
  `samePreset` now says "the same kind" for matching, and its kind of line (a path, a road) says what a line end may
  join. `sameKeys: ['highway']` stays in the default rule: it's what keeps a source without a
  `highway` from matching anything, schema or no schema.
- **Joining is a question of its own, apart from matching** (Dec 2 2026, Bryan: "joining is sort
  of a separate step"). See [Joining](#joining), and `dataset-flow.md` for the reasoning and the
  numbers. Considered and ruled out: "the same defining key, any value" (69 ends onto roads for 8
  onto paths, around Albany), and a column for it in the matching rules table (three of a matching
  rule's four "same" fields are ignored or wrong for joining).
- **A join mustn't leave a warning that it could have settled, or make one** (Dec 2 2026, Bryan:
  a user shouldn't accept a way, have joins happen, and then see a list of validation warnings
  about them). So a join where two lines cross is made by the validator's own fix, the kinds of
  line for ends are the same lists of the schema that the validators read, and what Rapid doesn't know
  it doesn't join. `accept-chain` counts the issues that a run of accepts leaves, to hold this to
  numbers. See ["Where a line crosses"](#where-a-line-crosses).
- **A dataset doesn't say what may connect to what; the validators do** (Dec 2 2026, Bryan: the
  validators aren't tunable, they do what they do from their code and the schema, and they're
  very nearly the thing to run on data as it's accepted). The table of join rules went the day it
  was built, for two switches. Crossings are the crossing ways validator's alone. Ends are still
  found by `ConflationSystem`, with what the table's defaults said as constants, until the
  almost-junction validator can do what that finder does (see "Joining, what's next").
- **Conflation runs even without a data mapping, for now.** Without a mapping, the new features' tags
  are their raw properties, and rules with no tag conditions match everything nearby. That makes the
  difference a mapping makes easy to show. Whether to require a mapping or only warn is open.
- **OSM targets are resolved to the feature they represent.** An untagged way in a multipolygon is
  really the relation (an area, with the relation's tags). See [Target features](#target-features).

## Open Questions (for review)

- **Scoring details** (being gathered): is the buffer drawn around the source or the target? Is
  overlap measured one way or both ways? How are the parameters combined into a score?
- **`sidewalk=*` on roads.** Should a sidewalk rule also match roads tagged `sidewalk=*`? Those
  features would be `matched` without anything to join to.
- **Data mapping: require or warn?** Should conflation refuse to run without a data mapping, or run
  and show a warning in the settings UI?
- **Stubs next to a matching line.** Stubs are judged by distance only, so one within `sameDist` of an
  allowed target counts as already mapped. Since Nov 30 2026 that's only lines under 1 m (a 2 m
  curb-ramp connector off the side of a sidewalk has a heading, and is new). Left: the ones under a
  meter, which could be told apart by tags with `sameKeys` or `target.props`.
- **Accepting line after line: what's left.** Of 349 lines accepted in turn (see "Measured by
  accepting lines one after another"), 9 of a meter or more arrived eaten or gone on the walk, and 14
  shuffled (Dec 1 2026); 3 and 10 since the first cause below was fixed. None leaves a hole (the
  lines around each are connected), so this is about geometry that's lost or simplified. There were
  three causes, told apart on Dec 1 by replaying the chain with `poweruser.autoConnect` off, and by
  accepting pairs of lines alone:
  - *The accept action's autoconnect* (walk: 5 of the 7 eaten and 1 of the 2 gone; shuffled: 4 of
    the 6 eaten). **Fixed Dec 1 2026.** After a way was accepted, `actionRapidAcceptFeature` ran the
    almost-junction fix on it, which moves a free end up to 5 m onto whatever highway it points at.
    That isn't a conflation join, and it knew nothing then of which kinds of line may join. Of the 349 lines, each
    accepted alone, it moved 33 ends: 26 onto a service road, 6 onto a street's centerline, 1 onto
    a sidewalk. The service roads were mostly harmless: a sidewalk that the dataset splits at a
    driveway's edge was pulled to the driveway's centerline, over the first meters of the piece
    that goes on across it, and that piece was then cut to begin there. The streets were not: at
    13th Avenue SE and Jackson Street SE the end of a sidewalk at the corner was pulled into the
    roadway, and the pieces around the corner were absorbed. Two things were wrong. The fix ran
    for datasets whose ends the conflation joins: it's left out for those now, and the node that
    autoconnect adds where an accepted way crosses a road is kept (68 of them over the 349 lines).
    And autoconnect is a poweruser feature that was running with poweruser mode off (see
    `RapidSystem.isPoweruserFeatureEnabled`, and "Poweruser features" in `design/rapid-system.md`).
  - *A stub bridged by an end join* (shuffled: at least 4 of the 8 gone, the four that were traced;
    none on the walk). A piece of 1.6 to 2.7 m between two longer lines. When both neighbors are
    accepted before it, the second one's end finds the first one's end node within `sameDist` and
    joins it, across the stub. The stub then lies along that stretched segment, and is already
    mapped. Walking the network accepts the stub before its second neighbor, so it doesn't happen
    there. Idea: pull an end less far when a piece of the same dataset begins there.
  - *The other dataset* (3 on the walk): a crossing's end beside a sidewalk just accepted, or the
    reverse, where both cover the same pavement (see "Not done, and why: counting a sibling kind
    only where the two cover most of each other").
  - Until Dec 1 these notes put the first group down to joins ("a join moved the neighbor's end").
    The ends that moved further than `sameDist` were the sign that it wasn't.
  - Considered, not done: never matching a line against ways accepted from its own dataset in this
    session. It would cover the second group, but only until the session ends (tomorrow the same ways
    are plain OSM data), and where a join has bridged the gap that a stub fills, the stub would stay
    new and be accepted as a spur along the bridge.
  - To measure a change against these: `bun run accept-chain` (below, under Testing).
- **A line around the outside of a mapped corner.** A sample looks straight across its own segment,
  so on a line that wraps a corner further out than the OSM way does, the samples within that offset
  of the corner look past the OSM corner on both legs, and find nothing. The gap is twice the offset:
  absorbed up to 1.5 m out, and a new piece of 3 to 6 m at the corner beyond that (measured with a
  synthetic corner; the same since Dec 1, when samples began to look across the line and not all
  around). It hasn't shown in Albany, where lines end at corners. If it does: a gap at a bend, with
  mapped stretches on both sides of it, could be absorbed up to twice `sameDist`.
- **Merging short edges.** Network data split at every node loses context when matched edge by edge.
  Matching chains of consecutive edges with the same tags might be more robust.
- **Joining, what's next.** Where it's heading (Bryan, Dec 2 2026): the validators are very nearly
  the thing to run on data as it's accepted, so put the effort into them, and let a dataset say
  less. In order:
  1. ✅ Crossings are the crossing ways validator's, with no rules (Dec 2).
  2. ✅ The table of join rules is gone. Ends are still found here, by constants (Dec 2).
  3. ✅ The almost-junction validator joins the ends of an accepted line (Dec 2). It finds what
     an end connects to with the function that the conflation used (`findEndJoin`, in
     `lib/end_join.ts`), for mappers' own lines too: looking straight ahead is gone.
  4. ✅ The conflation's own way of joining ends is gone (Dec 2): the switch that kept it
     (`endJoinsBy`), the end joins on runs, and the trimming of a whole line to them. **The
     conflation keeps calling `findEndJoin` for one thing** (below), so the kinds of line
     (`END_JOIN_KINDS`) stay too, as a matching rule. (Since Dec 5 they're `mayJoinEnd` in
     `lib/end_join.ts`, which the validator reads too.) Its tests that ask what an end joins now accept the line on a scratch graph
     and look at what its ends got connected to (`withEndJoins` in the test file).

  **What changed for someone accepting lines** (Dec 2, with step 3):
  - A line's ends are connected when it's accepted, by the validator's fix, with
    `{ sameKind: true }` and its default reach of 3 m. Then the same fix runs for the ways around
    the new one, for the ends of theirs that stop at it.
  - Before it's accepted, a whole new line is drawn and selected as it is in the dataset: it isn't
    trimmed to what its ends will join (a meter at most, where it goes past a way), and the debug
    view has no circle or dot at its ends. Cuts are as they were. Showing what an accept will do
    is the dry run's job, which isn't built (below, "A dry run is cheap, and is the preview";
    deferred, with its design in `knowledge/backlog/conflation.md`).

  **What "the conflation keeps the finder" means.** `findEndJoin` answers "what is within reach
  of this end?". Two different things ask that:
  - *Joining*: "connect this end to it." That's the validator's now.
  - *Matching*: "is this whole line just a node, or a segment, that's already there?" Where OSM
    has a corner as one node, this dataset draws it as a few connectors of a meter or two, and
    has segments of a few centimeters where lines meet. Such a line has both its ends in reach
    of the same node (or of the two nodes of one segment), so it adds nothing, and it's shown as
    already mapped, not offered: 15 of the 349 lines. That has to be known when the line is
    drawn, before anyone accepts it, so the conflation still calls `findEndJoin` for it.
    Without it those 15 are offered and accepted as ways of a few centimeters ("+ the probe" in
    the table is this check, kept on).
  - (Bryan, Dec 2, not decided: maybe lines of a few centimeters should just be thrown out as bad
    input. A user can hardly select one, and the joining closes the gap it leaves. That would
    cover the segments, not the connectors of a meter or two.)

  **Step 3, as measured.** The 349 lines, with the conflation joining the ends ("as built"),
  and with the validator joining them, each piece added to the ones before it (walk / shuffled).
  (The switch that this was measured with, `endJoinsBy`, went with step 4.)

  | | As built | Validator, no options | + same kind | + both sides, no doubling | + the probe | + look around | and no looking ahead | + trim | + one end per spot (the default now) |
  |---|---|---|---|---|---|---|---|---|---|
  | whole | 331 / 328 | 339 / 336 | 344 / 341 | 344 / 339 | 331 / 332 | 330 / 328 | 331 / 328 | 331 / 329 | 331 / 328 |
  | eaten or vanished (1 m or more) | 3 / 10 | 8 / 11 | 3 / 6 | 3 / 8 | 3 / 8 | 4 / 10 | 3 / 10 | 3 / 9 | 3 / 10 |
  | under 1 m, already mapped | 15 / 11 | 2 / 2 | 2 / 2 | 2 / 2 | 15 / 9 | 15 / 11 | 15 / 11 | 15 / 11 | 15 / 11 |
  | touching pairs with two nodes | 3 / 7 | 16 / 11 | 14 / 8 | 12 / 8 | 8 / 7 | 7 / 5 | 7 / 5 | 5 / 7 | 3 / 7 |
  | gaps in what was accepted | 0 / 0 | 1 / 1 | 1 / 0 | 1 / 0 | 8 / 3 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
  | loops, doubled, added nothing | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 2 / 1 | 2 / 1 | 0 / 0 | 0 / 0 |
  | issues after | 103 / 101 | 92 / 96 | 109 / 112 | 103 / 104 | 108 / 106 | 105 / 102 | 107 / 104 | 100 / 95 | 98 / 95 |
  | almost junction | 16 / 16 | 6 / 7 | 19 / 19 | 14 / 15 | 15 / 15 | 13 / 14 | 14 / 15 | 8 / 9 | 9 / 9 |
  | crossing ways, highway × highway | 1 / 0 | 2 / 3 | 2 / 3 | 0 / 1 | 0 / 1 | 3 / 2 | 3 / 2 | 1 / 0 | 1 / 0 |
  | duplicate segments | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 4 / 0 | 4 / 0 | 4 / 0 | 0 / 0 |

  - *Same kind* (`sameKind`) takes the ends off the roads: no more lines eaten by a
    neighbor that was pulled onto a driveway. The almost junctions that are left are the ends that
    stop short of a road, as built.
  - *Both sides* joins the end of an older way that stops at the new one (no almost junction
    between two new ways is left). It made 3 doubled segments, which is why the fix now refuses a
    connection that would lay an end's own segment along one that's there, or fold a way of two
    or three nodes onto itself. That guard is in the validator for everyone: such an end isn't
    reported either.
  - *The probe* is the conflation still asking what's in reach of a short line's ends. Alone it
    opens gaps: a line that's "that node" is gone, and its neighbors' ends don't reach each other
    by looking straight ahead.
  - *Look around* is the validator calling the same `findEndJoin` that the
    conflation calls. The gaps close, and the chain is the built one within a line or two.
  - *No looking ahead*: the old `canConnectByExtend` isn't run as well. The lines of the walk
    arrive exactly as built: what the extension added beyond 3 m was one more line eaten. It's
    deleted now, with its options.
  - *Trim*: where a way goes a little past what its end connects to, the fix drops the nodes in
    the stretch that's past it (if nothing else uses them and they say nothing; otherwise it's
    no almost junction, and a mapper's call). Before this, the end was moved back onto the way
    it joins and the stretch before it still crossed that way, and the crossing ways fix then
    merged its new node with the end's: the loops, the accept that added nothing, and two of
    the crossings.
  - *One end per spot* (Dec 2, from ODOT sidewalk `7860_1`, which Bryan accepted though it's
    already mapped: 2.3 m, running 0.4 m past the end of an OSM sidewalk and beside its first
    step). Its far end, 1.9 m from that way's end node, was connected there, and the way turned
    around; its near end found nothing, since the way runs along it. Three rules, in
    `findEndJoin` and the validator:
    - A way whose own end is within snapping distance (1 m) of the line's end doesn't "run
      along" the line there: that's where the two meet. So the near end connects, and the step
      past the way's end is trimmed.
    - The two ends of a way don't both connect at one spot (the same node, or two points of one
      way closer together than an end reaches): only the nearer one does.
    - An end doesn't connect to a spot that the way's other end is nearer to, whether or not
      that end connects.

    With these the chain is the built one line for line, and the duplicate segments are gone:
    the crossing fix made them when a short way had been folded this way first. So nothing
    is left that the old way did better, on these 349 lines.
  - *For mappers*: on the 762 highways loaded around the test area, the old validator reported
    nothing, and the new one reports 2 ends: a sidewalk that stops 1.6 m from a crossing, and
    one that stops 2.4 m from another sidewalk. Neither was straight ahead of its end.

  The validator side of this (options, a contract for validators that others register, workers) is
  in [`validation-system.md`](validation-system.md), under "Where this is heading".
  - *Measured, validators against conflation's ends* (Dec 2 2026). The 349-line chain, with each
    accept done four ways (walk / shuffled). "Validators only" has no end joins from conflation
    (cuts still join the way that matched), then the almost-junction fix and the crossing ways fix
    on the new way. "As built, then the end fix" is conflation's end joins with the almost-junction
    fix after them.

    | | No joins | As built | Validators only | As built, then the end fix |
    |---|---|---|---|---|
    | issues after | 1307 / 1311 | 103 / 101 | 92 / 96 | 83 / 83 |
    | almost junction | 549 / 551 | 16 / 16 | 6 / 7 | 1 / 2 |
    | crossing ways, highway × highway | 359 / 360 | 1 / 0 | 2 / 3 | 1 / 0 |
    | lines eaten or vanished (1 m or more) | 2 / 1 | 3 / 10 | 8 / 11 | 9 / 14 |
    | lines under 1 m taken as already mapped | 2 / 2 | 15 / 11 | 2 / 2 | 15 / 11 |
    | touching pairs that don't share a node | 300 / 301 | 3 / 7 | 16 / 11 | 4 / 8 |

    - *Crossings need no rules.* With the crossing ways fix unfiltered, every number and every
      listed line is the same as with the default crossing rule that there was.
    - *Most end joins are the same either way.* Of the 305 ends that the almost-junction fix
      changed, 258 were welds of two ends at the same point. The rest: 24 ends moved onto a service
      road (median 2.5 m, up to 4.6 m), 5 onto a street's centerline (1.8 to 4.2 m), 18 onto a path.
    - *The last column isn't the answer*: it clears 15 more warnings, loses 6 more lines to their
      neighbors, and still puts 3 ends on a street's centerline.
    - To run these again: `join-modes.patch` (in the scratch area of the session that measured
      them, so it may be gone) added a `globalThis.__joinMode` switch to the accept action. It's
      a dozen lines: skip the ends' joins, run the two fixes unfiltered, log where each end went.
  - *What the almost-junction validator would have to do*, from that table (each with what Bryan
    said of it, Dec 2):
    - *Leave an end alone where another line of the dataset begins.* Of the 29 ends that the fix
      moved onto a road, 19 (16 of the 24 on a service road, 3 of the 5 on a street) have another
      line of the two datasets starting at that very point: the dataset says what the end
      connects to, and the fix moved it before that line was accepted. The same holds for 14 of
      the 18 ends moved onto a path. Only Rapid knows this, so it's an option handed to the
      validator on accept (the ends to skip), not something the validator works out.
    - *The 10 ends that are left* (8 at a service road, 2 at a street, in 349 lines) really stop
      short of a road. Open (Bryan: "the main one where I'm unsure what to do"). Suggested: leave
      them to the Issues pane, which offers to connect the end or to mark it `noexit`. Both can
      be right, which is why it shouldn't be automatic.
    - *Lines under 1 m.* 13 of them (8 under 5 cm) are accepted as spurs when conflation doesn't
      know their joins. Bryan: they're known to be short ahead of time, so don't run the validator
      on them. That alone leaves a free 3 cm spur: the validator isn't what makes them, they're
      ways because nothing says they're already mapped. They need to not be offered, by a rule at
      match time that needs no joins: a line under 1 m that lies entirely within 1 m of a node
      of a way it could join is that node.
    - *Look around, not only ahead, and trim what overshoots* (Bryan: that it only looks ahead is
      a problem in the validator that should be fixed). 13 more touching pairs ended up with two
      nodes: an end that an earlier join moved is no longer straight ahead. What `endJoinAt` does
      here is the list to bring over: an existing node before a new one, by distance and heading;
      a junction before a plain vertex; trimming the stretch past the join.
    - *Run it from both sides.* 6 almost junctions were left between two new ways: the end of the
      older one points at the newer one, and the fix runs for the new way only. That's a change
      to the targets handed to `actionAutofix` (the ways near the new one too), not to the
      validator.
    - *Two cautions.* An end that reaches all around is what made the special cases that
      `ConflationSystem` handles now, and they come along: both ends joining one node (13 of 350
      accepts were a loop or nothing), a line that doubles a segment (`segmentBetween`), an end
      joining the way it runs along (203 joins, 48 with `waysAlongEnd`). The accept chain is the
      harness. And a change to the validator's defaults changes what every mapper sees in the
      Issues pane, which is what the options are for: the instance that the accept action makes
      can be bolder than the registered one.
    - *Levels come with it.* The end joins don't look at them today: an end under a footbridge
      can join it (not seen around Albany; no join in the chain was to a way with `bridge` or
      `layer`). The almost-junction validator has the test (`canConnectWays`: bridge, tunnel,
      layer, level). If step 3 takes a while, share that function first.
  - *Cuts stay a hint from the matcher.* A scratch entity isn't what's missing (a dry run makes
    one already: the run becomes a way in a scratch graph). At a cut, the run's end sits beside
    the matched way and runs parallel to it, so looking ahead never finds it, and only the matcher
    knows which way matched there. So the cut joins are still handed to the accept action (in the
    piece's props, since Dec 5), and applied before the validators run.
  - *A dry run is cheap, and is the preview.* The accept action on a scratch graph
    (`new Graph(stable)`, as `EditSystem.changes(action)` does) took 0.1 ms a line (median; 30 ms
    for 358 runs), and running every validator on what it changed 0.2 ms. Stable isn't touched; it
    uses up entity IDs. So what an accept will do, crossings included, can be shown before it's
    done, and a join that would leave a warning can be found before it's made. Matching costs about
    0.05 ms a line, so run it for the run that's selected or hovered, not for every line in view.
    That's also the limit on step 4: what `ConflationSystem` takes from the joins of every line
    (the trim that's drawn, a short line that is a node) has to come from rules at match time.
  - ✅ *The poweruser autoconnect is retired* (Dec 2; Bryan: it was a tech preview). It wasn't
    waiting on matching: joining doesn't need it, except where a run was cut from a longer line.
    So the accept action applies the dataset's two switches whether the dataset is matched or
    not, and every dataset gets the validator joins, MapWithAI's and unmatched files' included.
    What autoconnect did besides (copying the tags of other dataset nodes at the same place as the
    accepted way's nodes) was dropped: around Albany those nodes carry only `conn` and `dupe`,
    which are stripped as metadata anyway. Its `poweruser.autoConnect` setting is unregistered.
    Matching the MapWithAI datasets is a separate job (`knowledge/backlog/conflation.md`).
  - *The end of a mapped way that stops on the new line*, in the middle of it, isn't joined: ends
    are joined for the new line only. One of 349 lines in the walk (see "Where a line crosses").
    "Run it from both sides" above would cover it.
  - *A shallow merge isn't joined.* A line that meets a path at under `sameAngle`, and ends on it,
    runs along it by the test above.
  - *A dataset with no matching rules* gets no results at all, so no end joins.
  - *A line that isn't a highway* (a stream) is of no kind that joins, so its ends join nothing, and the
    almost-junction validator is about highways only. Nobody has asked yet.
- **A short hook that fails the angle by a little.** Where a line's last few meters turn towards
  a way that's mapped, and miss `sameAngle` by a few degrees, the hook is a new run of its own
  with a join at each end, both on that way: a sliver along what's there (ODOT
  `sdot_Pedestrian_Sidewalks_893_1`, 4.2 m, in a car park). The joins-on-one-segment rule doesn't
  see it, because the way bends between them.
- **Kinds for areas and points.** `Preset.isSameKindAs` is right for footways and untested for the
  rest. A building is the hard case: `building=yes` only matches the generic `building` preset, so
  under `samePreset` it's no kind, and a house and an apartment block only share that generic
  preset. And an OSM cafe drawn as a building matches the cafe preset, so a source building
  footprint is another kind. So the buildings rule asks for `building` on both sides (`props`)
  instead, since Dec 3 2026. A dataset's own schema (above) can list what it stands for.
- **Places with addresses.** The default address rules look at the address only, so a place (a
  cafe at 11 Main Street) is "already mapped" when OSM has 11 Main Street on its building, without
  the cafe. Right for address datasets, wrong for places. No dataset of places has addresses in
  its data mapping yet (Overture's are JSON in a string). When one does, its rules will want the
  address rules dropped, or a condition on the source that it's an address only.
- **Address spelling.** `sameKeys` compares exactly (besides lists). Street names matched as they
  are in every city measured; a dataset that writes `Main St` would need its data mapping to spell
  it out, or `sameKeys` to normalize. Ranges (`717-719`) aren't read.
- **Which graph.** Stable is used. Is there a case where conflation must reflect edits still in
  progress (staging)? Since graph-geometry step 9, searching staging instead is a one-argument change.

## Known bugs

Found in the second bug hunt (November 4, 2026). Items 6, 8, 9, 23, 24 and 25 were fixed on
November 30; what's left is below. Numbers are the hunt's, so they match its notes.

- **9, what's left of it. A sliver that touches no run is still a gap.** A run now takes the dropped
  slivers next to it into its range (`absorbSlivers`), so acting on every run covers the line: in a
  fuzz of 600 lines that accepts runs in random order (already-mapped ones too), 282 were left with a
  gap before, and 1 after. That one is a sliver at the line's end, next to a stretch already acted on:
  the status boundary moved after the accept. Nothing is drawn for it, but the line never counts as
  acted on, so it's gathered and triaged again on each pass.
