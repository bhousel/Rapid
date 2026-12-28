# Conflation System Design

`ConflationSystem` compares features from a third-party dataset with the OSM data loaded in the
editor, and says which are already mapped and which are new: a point or an area as a whole, and a
line stretch by stretch. Each new stretch of a line becomes a data element of its own, so it can be
drawn, selected, accepted and ignored on its own.

Conflation runs entirely in the browser, on top of [`SpatialSystem`](./spatial-system.md). This is
Step 3d of the spatial design, which said the match semantics would live in a dedicated module. This
doc is that module's design.

> **Status:** Built (October to December 2026). Lines, areas (buildings) and points (addresses,
> things of a kind) from GeoJSON-backed datasets are matched against the stable graph, with rules
> that each dataset's settings edit. Accepting a new stretch of a line joins it to the way it was
> cut from, and the validators join its ends and where it crosses (see [Joining](#joining)). It
> builds on `SpatialSystem` box queries and the `editor_*` caches with their `segments` index.
> What's left is under [Open Questions](#open-questions-for-review) and in
> `knowledge/backlog/conflation.md`.
>
> This doc says how it works now. How it got here (the measurements, the accept chains, what was
> tried and dropped, the order it was built in) is in
> [`conflation-system-log.md`](conflation-system-log.md). When a change makes this doc wrong, fix it
> here, and put what you measured in the log.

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

**Words in the UI.** "Conflation" appears in one place: the Match step's switch, **Enable matching
(conflation)** (see [Settings UI](#settings-ui-uirapiddatasetsettings)), and the name of the debug
view. Every other user-facing string uses the stage words, and the statuses appear as **Already
mapped** and **New**. In code, "conflation" is fine (`ConflationSystem`, `ds.conflation`), since
it matches the existing spatial design.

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
source line → samples → a status for each → runs, with a cut between two → joins at the cuts → a piece for each run → accepted, and trimmed to its joins
```

| Word | Meaning |
|---|---|
| **source / candidate** | The dataset's feature / an OSM feature it's compared with, its **match candidate** (`CandidateFeature`: a way, a multipolygon, or a node with tags of its own). A rule's formula reads the candidate's tags as `candidate`. For a point or an area, `ConflationResult.candidates` lists the candidates that some rule allows, with how they measured (`ConflationCandidate`). Until Dec 12 2026 the candidate was the **target**, as the log and Rapid 3.0.0-pre.5's saved rules still say. |
| **rule** | One row of a dataset's settings, saying when a source and a candidate are the same thing (`ConflationRule`). Its two **sides** are the source and the candidate (`ConflationSide`): a geometry each. Its **formula** (`formula`) is about both features' tags. |
| **same** | A rule says the source and a candidate are one thing: all of its conditions hold (its geometries, its condition, `sameDist`, `sameAngle`, `minOverlap`). |
| **sample** | A point along a source line where it's tested (`SampleMatch`, `ConflationResult.samples`). A **query box** is only the box searched in the spatial index. |
| **status** | What triage says about a sample or a feature: `matched` (already mapped), `unmatched` (new), or `unknown` (OSM isn't loaded there, or the feature isn't complete yet). The UI says Already mapped and New. |
| **run** | A longest stretch of a line whose samples share a status (`LineRun`). |
| **cut** | Where one run ends and the next begins. Only that. |
| **join** | Where an accepted line connects to an existing way (`JoinPoint`). At a cut, the matcher knows it (`startJoin`, `endJoin`). At the line's own ends and where it crosses a way, the validators find it when the line is accepted. The UI says "connect". |
| **trim** | What's left out of a piece when it's accepted: what it has past the ways that it joins (`trimToJoins`). |
| **piece** | The data element made for a run, which is drawn, selected, accepted and ignored on its own (`ConflationPieceProps`, `pieceID`, the `.pieces` cache). |
| **span** | What's left of a range once the acted ranges are taken out (`subtractRanges`). |
| **sliver** | A stretch too short to be a run, absorbed into the run beside it (`absorbSlivers`, `SampleMatch.absorbed`). |
| **acted** | Accepted or ignored by the user (`RapidSystem.actedRanges`, `SampleMatch.acted`). |
| **kind** | What the presets say a feature is (`sameKind()` in a rule's condition, `_sourceKind`, `sameKindOf`). The almost junction validator's `sameKind` option and `endJoinKind` in `lib/end_join.ts` still use the word for the highway class (path or road) that an end may join: not settled yet. |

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
- Exact buffer polygons. A query box at each sample of a line (or around a point or an area) and a
  precise test after it are enough (see [spatial-system.md §5](./spatial-system.md)).
- Multi-part features. `actionRapidAcceptFeature` only handles `parts[0]` today, and conflation
  will do the same at first.
- Converting schemas. Data reaches OSM tagging through the existing data dictionary. Conflation
  compares **after** that mapping (see [Rules](#rules)).

## Design

### Ownership and lifecycle

`ConflationSystem` is a core system (`modules/core/ConflationSystem.ts`, id `conflation`).
- **Required dependencies:** `editor` (the OSM caches and events), `rapid` (the dataset catalog and
  rules), `spatial` (queries).
- **Optional dependencies:** `scheduler`, to compute the results that a view asks for a slice of a
  tick at a time (see "A frame doesn't wait for matching"). Without it, every result is computed
  when it's asked for. And `schema`, for the rules that ask what kind of thing a feature is.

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
(`EditSystem.mergeAsync`). The editor records a tile in the `editor_base-tiles` spatial cache when
the last slice of it is merged, and that's what's asked.
What the user already accepted or ignored of a line still drops out, though: what's left is drawn as
`unknown` runs, each with its own data, so Add doesn't create the accepted stretches again (bug hunt 2,
item 6; most likely right after a session is restored, before the tiles load).

**Nor is a feature that isn't complete** (Dec 10 2026). A feature from vector tiles is cut at tile
edges and put back together as its tiles arrive ([`vector-tiles.md`](vector-tiles.md)). Until every
tile it goes on into is loaded (`isComplete()`), it's `unknown` too: a line's runs are
fractions of the whole line, and they'd cover a different stretch once it grows. When the rest
arrives, the service replaces the datum, so the result is computed again. Meanwhile it asks the
service that made the feature for the rest of it (`VectorTileService.loadMissingTiles`), as it asks
`OsmService` for OSM tiles, again now and then while the feature is drawn. Two exceptions:
- A feature that no rule could say is mapped (and a line whose ends join nothing) is new however much
  of it there is: it doesn't wait, and nothing is loaded for it.
- The rest isn't asked for when what's here of the feature already needs more OSM tiles than
  `_isLoaded` would ask for (`_tooManyMissing`): it couldn't be tested anyway, until the user looks
  along it.

**Untested features are drawn gray** (Dec 7 2026). An untested line still has its samples, all
`unknown`, and an untested point its `queryRadius`, so the debug layer shows where they would be
tested, and that they aren't yet, rather than nothing (an untested area already had its gray marker).

**So is a feature that no rule applies to** (Dec 22 2026). A new dataset's data mapping often doesn't
set the tags that its rules read (TIGER roads with a `name` and no `highway`). Then no rule applies to
any feature, and nothing is compared. The debug layer drew nothing for them, which looked broken.
They still count as new (`unmatched`), but the result says `noRule`, and its `queryRadius` is the
largest `sameDist` of all the rules for its geometry, so the debug layer draws where the feature
would be tested, in gray. The legend names both reasons: no tags to match, or OSM data not all loaded.
`same(tags.name, candidate.name)` needs a `name` of the source, whatever the candidate is, so a
feature without one is known not to apply before anything is searched (`sourceConditionOf`). A point
with no address looks 3 m around for its own kind of thing, not 50 m for an address.

**Untested features load what they need** (Dec 7 2026). The view's tiles alone left some features
untested for good: a 3 km trail that clipped 2 m into a tile the user never looked at stayed
`unknown`, and its Add would have added all of it, unchecked. So a result that isn't tested for want
of data notes the tiles it's missing, and asks `OsmService` for them (`_loadMissing`), as the
operations' "not downloaded" checks do. `OsmService` keeps a wanted list: it loads those tiles after
the view's own, four at a time, nearest the view first, retries one that fails after a while, and
doesn't abort them when the view moves (`loadTileAtLoc`). A tile on the list that nothing asks for
again in 30 s is dropped, so a cached result asks again about once a second while it's asked for
(`_stillHolds`, from `getResult` or `resultSoon`) and still untested; that way a feature's tiles
get loaded even when nothing else is merging.
- Only while OSM data loads for the view (`Context.canLoadOsmData`, z15 and in).
- A feature that needs more tiles than the list holds (`OsmService.maxWantedTiles`, 50, a line of
  20 km or so) asks for none, and is tested once the user has looked along it. Of the 1,939
  Montgomery County trails, none needs that many (the longest crosses 49 tiles, 99% cross 16 or fewer).
  Some of TIGER's highways do: it has each one once per name, and in Winona the lines named "US Hwy 51" (32 km,
  79 tiles) and "US Hwy 82" (38 km, 91 tiles) stay gray, on top of shorter ones that match.
  The limit stays at 50 for now (Bryan, Dec 2026): few lines need more, and one that does would load
  a lot of OSM data that the user isn't looking at.
- Before the wanted list, these tiles went into `NetworkSystem`'s queue with the view's, so they held
  up the view (it loaded in 2.4–3.2 s at z15 instead of 1.1–2.4 s), and `loadTileAtLoc` dropped
  requests once more than 50 were queued, an old guard from iD (iD#6417). The list replaces both.

### Candidate features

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
  rules: ConflationRule[];        // when a source feature is the same thing as a candidate
  joinEnds: boolean;              // an end of a new line connects to a line of its own kind (see "Joining")
  joinCrossings: boolean;         // a new line connects to the ways that it crosses (see "Joining")
}

// A ConflationRule defines the conditions under which a source feature (from the dataset)
// and a candidate feature (from OSM) are considered the same thing.
interface ConflationRule {
  source: { geometry: 'point' | 'line' | 'area' };
  candidate: { geometry: 'point' | 'line' | 'area' };
  formula?: string;      // whether the two can be the same thing, in CEL: `same(tags.highway, candidate.highway)`
  sameDist: number;      // "same": candidate within this many meters of the source (0 = touching or inside)
  sameAngle?: number;    // "same", lines only: heading difference in degrees (default 30)
  minOverlap?: number;   // "same", areas only: the candidates cover this share of the source, 0–1 (default 0)
}
```

The words **source** and **candidate** say what each feature is to the matcher: the source is the
dataset's feature, and a match candidate is a feature already in the basemap (OSM today) that it's
compared with. ("Target" was the word until Dec 12 2026: it also means the tags a data mapping
gives, and more.) Keeping the rule in these terms, rather than OSM's, leaves room to match one
dataset against another later.

**A rule's condition is one CEL formula about both features** (Dec 11 2026), the language of the
data mapping's rows (see [`transform.md`](transform.md)). `tags` is the source's tags (after its data
mapping), `source` its source fields (before it), and `candidate` the candidate's tags; it gives `true` or
`false`:

```
tags.highway in lists.path_highway_values && candidate.foot != "no" && same(tags.highway, candidate.highway) && sameKind(tags, candidate)
```

(From Dec 11 to 12 the rule's formula was `when`, with `source` for the source's tags, and couldn't
read its fields. Since Dec 12 it's `formula`; see step 7 in [`transform.md`](transform.md).)

- A tag the feature doesn't have is `null`, so `candidate.tunnel == null` says there's no `tunnel`, and
  `candidate.foot != "no"` holds without one. The schema's lists (the rulesets' variables) are in
  the map `lists`: `candidate.highway in lists.path_highway_values` (since Dec 21). A condition that can't be parsed, fails (`double(candidate.width) > 2.0` with no
  `width`), or gives anything but `true` doesn't hold.
- **`same(a, b)`**: both values are there, and the same; a list (`9;11;13`) is the same as any of its
  items. It's there because `tags.surface == candidate.surface` is also true when neither has a
  `surface` (`null == null`).
- **`sameKind(tags, candidate)`**: the two are the same kind of thing, as the presets say (see below).
  Each side's tags know how to find their feature's kind (a symbol key that CEL doesn't see), so the
  function can ask for it only when a rule gets that far.
- **It's checked in three parts**, split at its top-level `&&`s (`Expression.conjuncts`): the parts
  that read only the source feature (`tags`, `source`) are checked once for each source feature (a rule they fail can't say "same"
  for it), the parts that read only `candidate` once for each candidate, and the parts that read both for
  each pair (`ConflationSystem._testOf`). So a rule costs what the side conditions and `sameKeys` did.
- **Geometries and distances stay numbers.** They aren't a test of a pair: they say which OSM features
  are looked at at all, how far to look, and how far apart to sample a line.

In Rapid 3.0.0-pre.5 a rule had `PropMatcher` conditions on each side (`props`), `sameKeys` and
`samePreset`, and called the candidate's side `target`. `conflationSettings`, which every dataset's
settings go through when they're loaded, brings a rule like that up to date, so nothing else has to
know the old form: a side's conditions are written in CEL about that side's map
(`PropMatcher.conditionsToCEL`, `tags` or `candidate`), a key becomes `same()`, and `samePreset`
becomes `sameKind()`. It's saved in the new form when its dataset's settings are saved. (CEL side conditions, `when`, came and went between pre.5 and Dec 12:
nobody but Bryan had saved one, so they aren't read.)
On 984 ODOT sidewalks in view, matching them all takes 71 ms with CEL against 65–72 ms before
`PropMatcher`'s conditions became CEL.

**How the fields combine:**
1. **Within a rule, every condition must hold (AND)** for "same": the geometry on each side, the
   condition on their tags, and the distance and angle limits.
2. **Across rules, any one rule saying "same" is enough (OR).** Rules are alternative definitions of
   "the same thing". A dataset with sidewalks and crossings can have a rule for each, and one rule can
   say that the source's `living_street` counts as the candidate's `path`.
3. **Every source feature is tested**, if some rule covers its geometry. Failing the part of a rule's
   condition about the source alone means that rule can't say "same" for it; it doesn't mean "no result". A feature no
   rule could call "same" comes out New. Only a feature whose geometry no rule covers gets no result.
4. **The source's tags are the ones after the data mapping.** The data mapping translates source attributes
   into OSM's vocabulary, the same way it does when a feature is accepted. Vocabulary fixes can
   go there, or in a second rule. A dataset without a mapping uses its raw properties.
5. **Distances are measured from the source to the candidate.** Lines are sampled along their length, so
   this measures how much of the source is already mapped. For an area candidate, the distance is to its
   edge, and 0 if the source is inside. So `sameDist: 0` means "touching or inside".
6. **Geometry has to agree with `candidate.geometry`.** OSM represents both lines and areas as ways; the
   candidate's geometry comes from `OsmWay.asFeature`, so a building edge (even an untagged multipolygon
   outer) is an area, and a `line` candidate never matches it. `point` candidates match OSM points and vertices
   that have tags of their own (not the bare nodes of ways).

**What rules can express**, from least to most specific (columns show what differs from a plain
line-to-line rule with `sameDist: 3, sameAngle: 30`):

| Request | Formula (`formula`) | Distances |
|---|---|---|
| A nearby line counts, regardless of tagging | (none) | |
| Both have `highway`, any value | `tags.highway != null && candidate.highway != null` | |
| Both have the same `highway` value | `same(tags.highway, candidate.highway)` | |
| Both are footways | `tags.highway == "footway" && candidate.highway == "footway"` | |
| Same `highway`, but never match private OSM ways | `same(tags.highway, candidate.highway) && candidate.access != "private"` | |
| A crossing never matches a sidewalk | `same(tags.highway, candidate.highway) && same(tags.footway, candidate.footway)` | |
| Both are the same kind of thing, whatever that is | `sameKind(tags, candidate)` | |
| Source `living_street` counts as candidate `path` or `footway` | `tags.highway == "living_street" && candidate.highway in ["path", "footway"]` (a second rule) | |
| An address counts if OSM has it on an area within 50 m (its building) | `same(tags["addr:housenumber"], candidate["addr:housenumber"]) && same(tags["addr:street"], candidate["addr:street"])`, candidate `area` | `sameDist: 50` |
| A POI counts if it's within 25 m of the same kind of POI | `same(tags.amenity, candidate.amenity)`, point to point | `sameDist: 25` |

Points, lines and areas are all matched.

`minOverlap` is percent overlap, from the external tools' list: for areas, the share of the source
that the candidates cover (see [Areas](#areas-buildings)). **Room to grow** without changing this shape:
more functions, like a fuzzy `similar(tags.name, candidate.name, 0.8)` for POI names.

The candidate's condition is also how a user answers questions like "does a road tagged `sidewalk=both` count as a
sidewalk?" That kind of match can't be joined to, because there is no sidewalk geometry to connect to
(see Open Questions).

**Defaults** (`conflationDefaults()`): no rules, since Dec 21 2026. Conflation starts disabled, and when
the user turns it on nothing matches until the dataset has a rule. A new line joins what's there by
default (see "Joining" below). `conflationSettings(partial)` fills in whatever settings leave out with
the defaults: a dataset's definition can leave any of it out, and settings saved before a setting
existed have none for it. Datasets saved with the default rules of before keep them.

**Rules that are ready to use** (`matchRulesFor(id)`): the Match step has a link that adds each.

| Link | Source → candidate | Formula | Limits |
|---|---|---|---|
| addresses | point → point, point → area | the same `addr:housenumber` and `addr:street` (`same()`) | 50 m |
| footways | line → line | `highway` in `lists.path_highway_values` on both sides, and the candidate isn't `foot=no`, or has the same `highway` | 4 m, 30° |
| roads | line → line | `highway` in `lists.major_highway_values` or `lists.minor_highway_values`, on both sides | 10 m, 30° |
| buildings | area → area | `building` on both sides, and not `no` | 0 m, 50% overlap |

There's one more without a link, `things`: points of the same kind (`sameKind()`), within 3 m of a node or
inside an area.

**The services give these to their datasets**, by what each has:
- Overture (matched from the start): `buildings`; `roads` and `footways` for TomTom Roads, which come with
  sidewalks and paths; and `things` for Places, whose data mapping gives no house number or street for the
  addresses rules to compare.
- Esri (matching off until the user turns it on): by the dataset's category, and `things` for trees. The
  survey points have no rules.
- MapWithAI: `roads` and `buildings`. They have no effect yet: its data arrives as OSM entities, which
  aren't matched.

A dataset keeps the settings it came with in `RapidDataset.defaultConflation`, apart from the current
ones in `conflation`. The Match step has a link that returns to those rules, shown while the rules differ.
A custom dataset came with none.

**Measured** Dec 21 2026, lines fully mapped, by the old default line rule (the same `highway` and kind, 3 m)
and by the rules above:

| Data | Lines | Old rule | 3 m | 4 m | 6 m | 10 m |
|---|---|---|---|---|---|---|
| Esri Roads Sample, Prescott AZ | 364 | 187 | 303 | 323 | 352 | 360 |
| Esri footways, Boston | 1,498 | 569 | 585 | 602 | 630 | 680 |
| Overture roads and paths, Albany OR | 1,062 | 1,049 | 1,049 | 1,049 | 1,049 | 1,049 |

**How far off a road may be** (Dec 21 2026). Paths stay at 4 m, and roads get 10 m. Measured with the
Census Bureau's current TIGER roads (TIGERweb), clipped to the view in seven places (Prescott AZ, DeKalb
IL, Albany OR, Spencer WV, Hazard KY, Winona MS, Lewistown MT): 781 lines. Street names, which the rule
doesn't look at, say whether a stretch matched the right road. The last row is the risk on the other side:
of 1,632 OSM roads in those places and downtown Seattle, how many run along another road that would hide them if
OSM didn't have them. Most of those are drive-throughs and driveways.

| | 3 m | 4 m | 6 m | 8 m | 10 m | 12 m | 15 m |
|---|---|---|---|---|---|---|---|
| TIGER lines fully mapped, of 781 | 406 | 476 | 563 | 621 | 656 | 670 | 680 |
| Matched a road of the same name (km) | 187.8 | 196.0 | 202.4 | 204.6 | 204.7 | 204.6 | 203.8 |
| Matched a road of another name (km) | 8.6 | 8.9 | 9.5 | 9.7 | 9.8 | 9.8 | 9.9 |
| OSM roads that another would hide, of 1,632 | | 38 | 47 | 64 | 78 | 103 | 143 |

Most of the "other names" are the same road: a route number and a street name, or another spelling. Up to
10 m, each step matches more lines than it hides roads; past it, the other way around. The rural places need
it most (Winona: 29 of 121 lines at 4 m, 89 at 10 m). Accepting roads one after another
(`accept-chain`) hasn't been tried at 10 m.

Overture's lines mostly are OSM's, so the distance doesn't matter there. Without "or has the same
`highway`", its cycleways that OSM has as `foot=no` were new (one around Albany).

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
  `findEndJoin` (`lib/end_join.ts`). `ConflationSystem` asks the same function one thing: whether a
  short line is a node or a segment that's already there (see ["When a short line adds
  nothing"](#when-a-short-line-adds-nothing)). Both read the rules below from `lib/end_join.ts`, so
  they can't disagree: the reach (`END_JOIN_METERS`), which ways an end may join (`mayJoinEnd`)
  and what's at an end (`END_AT_METERS`). The validator goes by them with `sameKind`:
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
  that way's nodes count as junctions there (see `cutJoinAt`). Whether cut joins should follow
  `joinEnds`, and the rest of the join logic that's still in this system, is open
  (`knowledge/backlog/conflation.md`).

**A dataset doesn't say what may connect to what.** What it can't do, then: narrow what its lines
connect to, or give a line that isn't a highway (a stream) ends that join. If that's needed, the
place for it is probably the validator that makes the join. (A table of join rules for each
dataset lived for a few hours on Dec 2 2026, and was measured: see the log.)

### What kind of thing a feature is (`sameKind()`)

`same()` compares tags one key at a time, and someone has to know which keys say what a feature
*is*. The presets already know that. So a rule can ask for the same **kind** of thing, where a
feature's kind is the preset that its tags match:

1. **The source's kind** is the preset it would match if it were accepted: the data mapping turns
   its attributes into tags (as for `source.props` and `sameKeys`), and `SchemaSystem.matchTags`
   finds the preset. It's worked out once per feature (`_sourceKind`).
2. **The candidate's kind** is the preset that the OSM feature matches (`SchemaSystem.match`, which is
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
mapped whatever the way's kind, as long as its tags pass a rule's candidate conditions and `sameKeys`.
That's the rule against a second way between the same two nodes, under "When a short line adds nothing".)

**Without a schema** (tests, a build without one) there are no kinds to compare, and `samePreset`
isn't applied. Presets change when the schema does, so every `schemachange` flushes the results.

**Why a sidewalk and a crossing are the same kind.** The two datasets agree about where the path
is, and not about where a sidewalk stops being a sidewalk. A sidewalk line carries on across a
driveway, an alley or a side street, where OSM has the same path as a `crossing=unmarked` way of 4
to 20 m; or a crossing line lies along an OSM sidewalk that carries on across the street. With a
sidewalk and a crossing as different kinds, accepting those stretches would draw a second way along
each one (measured Dec 1 2026: see the log). So today `samePreset` does for these footways what
`sameKeys: ['highway']` did, without anyone having to name the key.

**Where this is heading: a dataset with a schema of its own.** `_sourceKind` is the one place
that says what a source feature is in OSM's terms, and there are two ways to answer it:

- **Today:** data mapping → OSM tags → the preset of OSM's schema. It needs nothing but the
  mapping, which accepting needs anyway.
- **Later:** the dataset names a schema scope of its own (the "Schema" field of the Bring Your Own
  Data proposal). The feature is matched to a preset there, by its own attributes, and that preset
  lists the OSM presets it stands for. The list is what `samePreset` compares, so it can say
  what the ID rule above can't: a vague source kind that covers several OSM kinds, or a schema
  whose IDs aren't a hierarchy. It also gives the tags on accept (a source preset with its OSM
  presets is a row of the lookup table the data mapping doesn't have yet), and a name and an icon
  for the feature before it's accepted.

`SchemaSystem` scopes already do the matching part. Tried in the browser (Dec 1 2026): three presets
merged into an `overture` scope, and `matchTags({ basic_category: 'coffee_shop' }, 'point',
undefined, 'overture')` returns its coffee shop, with the `osm` scope untouched.

What Overture Places would need from this is in the log (Dec 1 2026).

### Stage 1: candidates and measures

Each source line is sampled with `geomSamplesAlong(coords, dist, spacing)`, where the spacing is the
smallest `sameDist` among the line rules (at least 1 m). Each sample's query box
reaches out to the largest `sameDist`, so every rule's candidates are found.

**Samples are evenly spaced along the whole line**, at most `spacing` apart and
including both ends, however many vertices the line has. (An earlier version sampled each segment
separately, with a sample at every vertex, so curves drawn with many short segments were sampled two
or three times as densely as straight stretches, and counted for more in the measures.) Each sample's
direction is that of the segment it's on (both segments', on a vertex): see "A sample looks across
the segment it's on" below.
The query has two phases: a quick bounding-box search over the RBush index (`SpatialSystem`), then
a precise test in `ConflationSystem` (a plain filter), using `vec*` and `geom*` helpers from
`modules/geo`. Each segment's distance and angle are computed once, then checked against every
rule whose condition about the source alone the feature passes, and the candidate's geometry and the
rest of the rule's condition are checked per rule (cached per candidate feature).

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

**A candidate is the same where it's beside the line, not anywhere near it** (Dec 1 2026). The distance
to a candidate is measured across the line: along the perpendicular through the sample, to where the
candidate crosses it (`distanceBeside`). A candidate that doesn't cross that perpendicular within
`sameDist` isn't there, however close its nearest point is. (Until Dec 1 2026 it was the distance to
the candidate's nearest point, in any direction: a circle of `sameDist` around each sample, which also
reached ahead of the line's end, so a way that the line was about to meet counted as the line
itself. See the log.)

- "The line" at a sample is the segment it's on (see "A sample looks across the segment it's on",
  below). On a vertex it looks across both segments.
- A candidate at an angle to the line is a little further off this way than its nearest point is
  (by 1 / cos of the angle: 15% at 30°).
- More short tails are offered: a line that runs on a few meters past the end of what's mapped
  was sometimes hidden only because a circle still reached back to it (`10636_1`, 3.3 m).
- It costs the same: the work is the index query around each sample, which both need.

**Very short lines get the same test** (Dec 23 2026). Until then a source line under 1 m was judged by
distance only, in any direction, because a 1 cm line has a meaningless heading. The Clean step now leaves
out lines under 20 cm (`minLineMeters`), and a line longer than that has a heading worth comparing: ODOT's
coordinates are good to about 1 cm. Network datasets like OSW split lines into an edge at every junction,
curb ramp and crossing node, so lines of 20 cm to 1 m are common (5% of ODOT's sidewalks). They aren't
thrown away, since some are real, like a connector to a curb ramp. If a dataset's `minLineMeters` is set
to 0, its lines of a few centimeters are matched by headings that mean nothing. See section 18 of the log
for what changed. The search for what a line's end joins goes by the heading of a short line too, since
Dec 24 (section 20).

**A sample looks across the segment it's on, and where the line is bendy the angle counts for
less** (Dec 1 2026). The line's direction at a sample is the direction of the segment the sample is
on: what's drawn there. The sample looks to each side, perpendicular to that segment, and a candidate
it finds is compared with that segment's direction. On a vertex (within 10 cm) it's both segments:
the debug layer draws an X there. A segment of 10 cm or less doesn't count while there's another
(Dec 3 2026): its direction is noise. An ODOT sidewalk in Albany (`17173_1`) heading southwest ends
in an 8 mm segment due east, and its last sample looked north and south across that.

One segment can say little about where the line is going: at a corner, in a curve drawn with a few
long segments, or on a 38 cm segment at a right angle where the line begins. A candidate that follows
the same bend can't be within `sameAngle` of it. So where the line is **bendy**, a candidate may be
`BENDY_ANGLE_FACTOR` (2) times `sameAngle` off: 60° for the default. Bendy means that the directions
of two of the line's segments differ by more than `sameAngle`, among the segments within half a
sample spacing either side of the sample (`bendAt`). The distance, across the line, is what's left
to tell a candidate apart there, and it's a strict test: a way that crosses the line, or meets it
head-on, doesn't cross the perpendicular within `sameDist` at all.

Until Dec 1 2026 the direction was measured over a window (from 1.5 m behind the sample to 1.5 m
ahead), with patches for turns and ends. Why it changed, and how the limits were chosen, are in the
log.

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

**A line's end that's on a way may only touch it** (Dec 23 2026). The rule above is about the way's own
ends, and a loop has none. Nor does it help where a line ends on a road's bend. There the way goes on to
both sides of the line's end, and if it's within `sameAngle`, that last sample matched. For a line shorter
than `sameDist`, that was enough: the rest was a leftover beside a match, so all of it was already
mapped. In Winona, a 16 m road between a street and a loop disappeared when the loop was accepted. So
where an end of a line is on a way (within 10 cm), the way counts there only if it also counts 1 m
further in (`TOUCH_METERS`). A line that runs along the loop still matches it.
- A way that ends before that 1 m counts if it counts halfway to where it ends (Bryan, Dec 24 2026). It's
  an accepted line's first bit, joined a little past where the bit ended, and the next piece begins
  on top of it (ODOT `3272_1` and `12127_1`). The piece is cut at the way's end, and joins there. Without this
  its end joined the bit's other end, and a second way lay on top of the bit.

Since samples look across the line (above, Dec 1 2026), most of what's past a way's end isn't found
in the first place. The rule stays for what still is: a line that meets the end of a way at a slant
crosses the way's last segment there, and a line that begins on a way's end node touches it. (With
the "further past than to the side" part turned off, the accept chain's numbers were the same on
two sets of 350 lines, so that part may be removable. The "only touches" part is needed.)

Distances are converted from meters to world units with `geoMetersToWorld` at the feature's latitude,
the same conversion for every distance in a feature's matching.

### Areas (buildings)

`_conflateArea` matches a source polygon as a whole: it's already mapped or it's new, with no runs.
The OSM entities in the polygon's extent (grown by the largest `sameDist`) are resolved to their
features (`OsmWay.asFeature`, so a multipolygon building is one candidate, its relation, with its
holes). A rule says "already mapped" when the candidates that it allows, together, cover at least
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

**The threshold.** `minOverlap` 0.5 ("most of it") isn't sensitive: buildings are mostly either
covered by 80% or more, or not touched at all, and anywhere from 0.3 to 0.6 calls nearly the same
ones mapped. The ones in between are mostly OSM's buildings from Microsoft's footprints, which are
smaller than Esri's or a little off. (Measured on City of Bellevue buildings, Dec 3 2026: see the log.)

**Same kind.** The buildings rule asks for `building` on both sides, not `samePreset`: most buildings
are `building=yes`, which is no kind (see "Kinds for areas and points" in Open Questions). A building
part (`building:part`) is a thing of its own and doesn't match a building, and an area that isn't a
building (a school's grounds) doesn't match at all.

**What makes a result stale.** An area depends on everything inside it, not only what's near its
edge, so its result follows every cell of the change grid in its extent (see `_cellsOf`).

### Points

`_conflatePoint` matches a source point as a whole, like an area. A rule says "already mapped" when
an OSM feature that it allows is within `sameDist` of the point. The candidates are the OSM nodes that
have tags of their own (the bare nodes of ways are no candidates), and the features that ways and
multipolygons stand for (`OsmWay.asFeature`). The distance is to a node, to a line, or to an area's
edge, and 0 inside an area. The candidates are those within some allowing rule's `sameDist`, nearest
first. The point is `unknown` until OSM data
is merged at it and at the corners of the box that its rules look in: an address's building may
be over a tile's edge.

**What the point datasets are.** Of the catalog's datasets of points, 33 are addresses, one is
trees (Esri Community Trees), one is survey markers, and Overture Places is the last one. So the
rules that are ready to use for points are for addresses.

**Addresses.** A dataset's address is mapped if OSM has the same `addr:housenumber` and
`addr:street` within 50 m, on a node or on an area. The same number on the same street is that
address, so the distance only has to be big enough: most are on the building the point is in
(distance 0), and the others on a node or a building a few meters off, where the dataset's point is
at the door, on the lot, or in a garage.
- The street is compared too: the same number on another street is another address (a corner
  building).
- Street names are compared as they are, with no normalizing yet.
- A `sameKeys` value that's a list (`9;11;13;15;17`, common in Boston) agrees with any of its items,
  for every key. Ranges (`717-719`) aren't read: in some places `12-34` is one house number.
- A dataset's address with a unit (`addr:unit`) is mapped if OSM has the building's address. OSM
  rarely maps units.

Measured on 2,191 addresses in five US cities, Dec 3 2026: see the log.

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

| Sample status | Condition (some rule whose other conditions hold, for the closest segment of a candidate) |
|---|---|
| `matched` | distance ≤ `sameDist` **and** heading difference ≤ `sameAngle` |
| `unmatched` | otherwise |

There used to be a "near" band too (`nearDist`, `nearAngle`), for samples a little beyond "same" that
needed review. It was removed after the first demo; see Resolved Decisions.

Points and areas are triaged the same way, by limits: a point is matched if a candidate is within
`sameDist`, and an area if the candidates within `sameDist` cover at least `minOverlap` of it together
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
| `unknown` | — | OSM data isn't loaded at one of the samples, or the feature isn't complete | shown as today (less what the user acted on), and not cached |

**Partial lines are about geometry, not confidence.** Consecutive samples with the same status form
**runs**. A line with matched runs and unmatched runs is **partial**: its status is `unmatched` (there is
new data to offer), its unmatched runs are offered as new, and its matched runs are treated like an
already-mapped feature.

**Short runs are absorbed.** A run that isn't matched, is shorter than the sample spacing, and sits next to a
matched run is treated as matched. These are almost always misalignment at the ends of a match,
such as a new sidewalk that overshoots the OSM one by a meter or two. But a matched run at an end of the
line that's under 1 m (`MIN_ABSORB_METERS`) doesn't take in a longer one (Dec 24 2026): there the match is the
small part, and 0.4 m of it hid 3.7 m of new sidewalk (`12127_1`).

**A gap between two matched runs must be twice that long to be new** (Bryan, Dec 22 2026;
`MIN_GAP_FACTOR`), so a line isn't cut in the middle for a short stretch. Two reasons:
- *Every place in a shorter gap is within `sameDist` of where the line matched,* on one side or the
  other. In image processing this is a "morphological closing": grow the matches by `sameDist`, and the
  gaps that fill up weren't gaps. At an end of the line there's a match on one side only, so the same
  reasoning gives one `sameDist` there, and that limit stays.
- *A gap that long always has two samples or more.*

It was measured on roads and sidewalks: see "A gap is twice as long as an end" in the log.

The run is measured between its boundaries (found to 10 cm, see below), not between its samples:
a 20 cm tail is absorbed, and 4.7 m of sidewalk past the end of an OSM way is offered (Nov 30 2026:
see the log).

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
  startJoin?: JoinPoint;              // set when this end meets a matched run (a cut)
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

**No cut within reach of a line's end** (Bryan, Dec 7 2026). An already-mapped stretch at an end of
the line, shorter than an end reaches (`END_JOIN_METERS`) or the sample spacing, whichever is longer,
isn't a run of its own when the run beside it is new. That run takes it in: it's still cut and joined
where the stretch begins, as before (`startCut` and `endCut` say where), and accepting the run leaves
the stretch out. So the way that's added is the same, and acting on the run settles the line to its end. As a run of its own, the stretch was left over
once the run beside it was acted on: too short to offer, with no run left to take it in, so the line
never counted as acted on (bug hunt item 9, what was left of it).

*Unless what it joins there is further off than an end reaches* (`keepsEnd`, Dec 23 2026). Trimming the
line back to its join is for a line that goes on a little past the way it joins. Where `sameDist` is
large, a line can begin off to the side of a way's end, and its first meters count as mapped (Wymawar
Dr, Winona: OSM's road ends 15 m to the side). Then the run goes on to the line's own end, and nothing
is trimmed for the cut. That end joins an end or a junction of the way in reach of it, if there is one.
Otherwise it has no join until it's accepted, like any other end of a line.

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

**Runs are trimmed to their joins, when they're accepted** (`trimToJoins`). Each end of a run is cut near its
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
  feature (a new object with the same ID) is computed again. Compiled property matchers are cached
  per rule side, and dropped by `invalidate()`, so a rule edited in place is picked up.
- **`stablechange` and `merge`** from `EditSystem` make the results near the change stale, and no
  others (since Dec 1 2026; before, they flushed everything, which was the main cost: see "What
  matching costs" below). How:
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
  - **Checked against the old way** in the unit tests: a seeded run of random edits, arrivals,
    undos and ignores, after each of which every line's result must equal one computed from scratch.
- **What kind of thing a source feature is** (`_kinds`, for `samePreset`) is kept when an edit or
  arriving data makes results stale: it depends on the feature, the data mapping and the schema,
  not on OSM data. `invalidate()` drops it (a rule or mapping change, a schema change).
- **A rule change** flushes that dataset's results, and its pieces (cached under the spatial ID of its
  data, `spatialID`, which is usually its ID).
- **A schema change** (`schemachange`) flushes everything: whether an OSM way is a line to match or
  an area's edge depends on the schema, and so does the preset that each feature matches
  (`samePreset`).
- **Compute lazily:** `getResult(ds, datum)` computes when first asked. The drawing code asks only
  for the features it gathers, with `resultSoon()`, which doesn't make a frame wait for them all
  (see "A frame doesn't wait for matching").
- The system emits **`conflationchange`** when results are flushed or may have become stale, and
  when results that waited have been computed, so the drawing code can ask again.

### What matching costs

Measured Dec 1 2026 on Albany, with the two ODOT datasets (the tables are in the log):
- **A line costs about 3 µs a sample on an M4**, and 17 µs on a Microsoft Surface (Intel HD
  Graphics 515), which is 4 to 5 times slower at the same work. A third of it is the index search
  around each sample (`segmentsInBox`); the rest is the test at each sample, and making the runs,
  joins and pieces. Asking the index once for a line's whole extent, and testing its samples against
  that answer, would replace thousands of searches with one. Not tried.
- **What costs is how often lines are matched again, more than the matching.** Every edit and every
  tile that arrived used to flush every result, and the next draw matched every line in view again:
  83 ms at zoom 16.6 on the M4, a third of a second on the Surface. Since only the results near a
  change are worked out again (see "Caching and invalidation"), an edit that changes no OSM data
  costs 3 ms of matching, and accepting a line works out about 8 results again.
- **A tile that arrived matched every line on it at once**, in long tasks shared with validation
  and drawing. It showed with Overture's datasets, and the matching is spread over ticks now
  (Dec 18 2026, next section).
- **The source's kind** (the preset lookup for `samePreset`) is worked out when a candidate first needs
  it, and kept per feature: it was a quarter of a pass when every line paid it on every pass.
- **At the zooms where lines are accepted (19 and up), an edit costs nothing to speak of**, on
  either machine. At zoom 16 to 17 a pass is long on the Surface, but nothing is accepted there.
- Which of two ways is named at a shared node (a hub connector's way, or the way of a join on a
  junction node) depends on the order the data loaded in. The results mean the same; 80 to 90 of
  2,370 lines differ this way between two loads of one build.

### A frame doesn't wait for matching

`getResult()` computes a result in the call that asks for it. The Rapid layer asked that way for
every feature it gathered, so a pass waited for all of them. With Overture's three datasets on in
downtown Seattle (18,000 features to match), one frame spent 3.6 s matching, and the page didn't
answer for 4.2 s ("What completing features costs" in [`vector-tiles.md`](vector-tiles.md)).

So what draws asks with `resultSoon(ds, datum, asker)` (Dec 18 2026):

- **A result that's there and still holds** is returned, as before.
- **What the user made stale is computed at once**: an edit or an undo near the feature, an accept
  or ignore of some of it. That's a handful of results (accepting a line works out about 8 again),
  and the next frame has to show what they did. To tell an edit from data that arrived, the cells
  that an edit changed are noted a second time (`_cellEdits`), and `_staleBy()` answers `user` or
  `arrival`.
- **A tick's first 4 ms of matching are done at once** (`NOW_MS`), whatever it's for. A few new
  features (a pan at zoom 19, a tile of buildings in a suburb) are drawn right the first time, as
  they were before.
- **The rest waits** (`_wanted`), and the caller gets what's known: the stale result, or `undefined`
  for a feature that has none yet.
- **What waits is computed a slice at a time** (`_workSlice`): a scheduler task in each tick, which
  computes results in the order they were asked for, for what's left of the tick: 4 ms at least
  and 12 at most (`SLICE_MIN_MS`, `SLICE_MAX_MS`, the numbers that `EditSystem.mergeAsync` has for
  arriving data).
- **`conflationchange` says when there's something to draw**: after the first slice, every 250 ms
  while more wait (`ANNOUNCE_MS`), and when the last one is done. Not after every slice, because
  each is a pass of the Rapid layer, which walks everything in its box.
- **A pass forgets what it asked for before** (`forgetWanted(asker)`), then asks again for all it
  gathers. So what the view left behind isn't computed, and what the view came to doesn't wait
  behind it. A pass that gathers only a part of the box (where data arrived, or the strip that the
  box moved over) forgets nothing. Each result that waits remembers who asked for it last: the
  debug layer asks under its own name, so the two layers don't forget each other's.
- **Without a scheduler** (the unit tests, a CLI), `resultSoon()` is `getResult()`.

`getResult()` still computes at once, for what needs one result now (the scripts and tests that
ask what a line is).

**A feature with no result yet is drawn**, like one whose OSM data isn't loaded (`unknown`): as new,
until the layer knows better. So a view of new data shows all of it, and what's already mapped goes
away over the next seconds. Hiding it until it's known would show less that goes away again, and
make fewer Pixi features. But then a place where matching is slow looks like a place with nothing
to add, and a feature that's shown too long does less harm than one that's missing. On a first
load it makes no difference: the features were `unknown` first, and drawn, before this too.

Measured Dec 18 2026 in downtown Seattle at map zoom 16.6 with Overture's three datasets on (the
default rules, from a reload, OSM answers from a tape). On the M4, and on the M4 with Chrome's CPU
slowed to a quarter (a stand-in for a weak laptop, not a measurement of one):

| | M4, before | M4, after | Quarter speed, before | Quarter speed, after |
|---|---|---|---|---|
| Matching, in all | 10.5 s | 7.8 s | 75.6 s | 35.8 s |
| Results computed | 77,147 | 43,123 | 210,283 | 39,165 |
| Most matching in one tick | 3.6 s | 20 ms | 17.7 s | 66 ms |
| Longest task | 4.2 s | 0.65 s | 20.8 s | 3.4 s |
| Tasks over 50 ms, in all | 14.4 s | 3.3 s | 102 s | 48 s |
| Ticks over 250 ms | 11 | 4 | 43 | 18 |
| Ticks over 100 ms | 18 | 11 | 68 | 224 |
| Last result computed, after | 23.7 s | 19.7 s | 126 s | 122 s |
| Settled, after | 39 s | 33 s | 199 s | 184 s |
| Passes of the Rapid layer | 27 | 58 | 31 | 253 |

- **The results are the same at the end**, in all four (places: 255 mapped already, 10,073 new;
  buildings: 1,762 and 172; roads: 5,959 and 51).
- **The long tasks that are left aren't matching.** With conflation off, the M4's longest is 0.6 s.
- **It's less matching, as well as shorter pieces of it.** A result that waits for OSM data used to
  be computed again in every pass after a tile arrived; now several tiles arrive while it waits its
  turn.
- **When the last result is there depends on the OSM data**, not on the matching: roads ask for the
  tiles along their whole length (104 more requests here), and both ways finish when those have
  arrived.
- **There are more passes**, because none of them waits for the matching, and at quarter speed a
  pass of this view takes over 100 ms (the three datasets have 66,000 features loaded around it). `FramePacer` spaces
  them: about 2 a second there, 3 on the M4.

What it doesn't do yet:
- **What's in view isn't first.** Results are computed in the order a pass asks for them: dataset
  by dataset, points and areas before lines, the padding around the view with the view.
- **A line's pieces can be a pass behind.** A slice that computes a line's result again replaces
  its pieces in the spatial cache at once, and the layer draws the old ones until its next pass
  (250 ms at most). Before, both happened in one pass.
- **A layer that's turned off doesn't forget.** What it had asked for is still computed (once).

### API sketch

```ts
class ConflationSystem extends AbstractSystem {
  // results
  getResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined;      // computed now
  resultSoon(ds: RapidDataset, datum: AbstractData, asker: string): ConflationResult | undefined;   // as known now
  cachedResult(ds: RapidDataset, datum: AbstractData): ConflationResult | undefined;   // as last computed
  forgetWanted(asker: string): void;
  numWaiting: number;
  isEnabled(ds: RapidDataset): boolean;

  // invalidation
  invalidate(datasetID?: DatasetID): void;          // flush one dataset, or all

  // events: 'conflationchange'
}
```

`getResult` returns `undefined` when conflation is off for the dataset, so callers fall back to
today's behavior. `resultSoon` returns it too for a feature whose first result is still waiting.

### Drawing (`PixiLayerRapid`)

When conflation is on for a dataset:
- `matched` features are skipped, or drawn if `showMatched` is on. (A muted style for them, 35%
  opacity and no casing, is turned off for now, so they look like any other feature.)
- `unmatched` and `unknown` features are drawn as they are today, and so is a feature whose result
  isn't computed yet (see "A frame doesn't wait for matching").
- A line is drawn as its `runs` unless its one run is the source line itself: one Pixi feature per
  run, with IDs like `rapid-${datasetID}-${dataID}-run${i}`. That covers partly mapped lines, lines
  that join something at a cut, and lines the user acted on part of; a line with no runs left isn't drawn.
  Each run is styled by its own status, and bound to its own data (`LineRun.datum`), so it can be
  selected, accepted and ignored on its own. That includes an already-mapped run (when `showMatched`
  is on), so Add and Ignore act on that stretch, not the whole line.
- A new run is drawn as far as the cuts at its ends, with what accepting it will leave out (see "What's
  past a join at a cut"). So with `showMatched` on, all of a line can be seen, with no gaps.
- Already-mapped areas and points are hidden the same way (each is matched as a whole).

The layer remembers, for each Pixi feature, which result (or run) it was last drawn from, and rebuilds
the feature when that changes. It redraws on `conflationchange`. The `isAcceptedOrIgnored` filter
still applies to features accepted or ignored as a whole, or in pieces that cover all of it (so a line
accepted as trimmed doesn't come back with conflation off); other pieces are left out by conflation itself.

Styles are constants in `PixiLayerRapid` for now, like the rest of the Rapid layer's styles. Moving
them into style data is in the backlog, with the other external-data styling ideas.

### Accepting and joining

Accepting a feature is `actionRapidAcceptFeature(datum)`, which `UiRapidInspector` runs when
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

**An end or a junction of the matched way comes before a new node** (`cutJoinAt`, `joinNodeNear`; Dec 1
2026, and since Dec 23 also an end, and as far as matching reaches). If the point straight across
would make a new node, and the matched way has one of these within reach of the cut, the run joins the
nearest.
- *In reach* is the sample spacing (the smallest `sameDist` of the rules that apply to the line), or
  the 3 m that an end reaches (`END_JOIN_METERS`) if that's more. A dataset whose roads may be 20 m to
  the side can't be held to 3 m when it joins them. It's measured from the cut, all around.
- *A junction* is a node that another way the run could join shares (another footway). Not
  the node where a crossing meets the street it crosses: that's a node of two ways too, and joining
  a sidewalk to it would connect the sidewalk to the street.
- *An end* is the way's first or last node. If other lines are on it, they end there too: a road ends
  where a path begins (Herring St, Winona), and that's a place to join. A crossing that ends in the
  middle of a street isn't.
- *Not a node that the run's other end is nearer to.* A short run would be folded onto its own far
  end (ODOT `893_1`). Until Dec 23 the rule was "not behind the cut" (more than 90° off the way the run
  is heading there). With a reach of 20 m, that kept a road from the very end it carries on from, where
  TIGER's road turns off a few meters before OSM's stops (Pecan St, Winona).

A join can move the end of a road some meters sideways: 17 m, for Pecan St. That's fine (Bryan, Dec
23): data like TIGER's doesn't line up perfectly, and a user can clean up a shape after accepting it.
Two nodes close together that should be one are harder to notice.

This is what the hooked ends needed. A sidewalk line that turns a corner runs beside the first
meters of the crossing there, and those meters are already mapped, as the crossing: rightly, since
it's the same stretch of pavement (the kerb ramp), which OSM gives to the crossing and the dataset
to the sidewalk. What was wrong was where the rest joined: straight across from the cut, at a new
node on the crossing 1.1 m from the junction where the crossing meets the mapped sidewalk (ODOT
`sdot_Pedestrian_Sidewalks_5995_1`, Hill Street). Now it joins that junction.

**What's past a join at a cut is left out on accept, and not before** (Bryan, Dec 23 2026). Accepting a
run moves its end onto what it joins. The other points of the line stay where they are, so what the
line does before it gets there has to go, or it would go past the join and hook back to it. That's the
trim. It's made when the run is accepted (`trimPiece` in `actionRapidAcceptFeature`), as the almost
junction validator does at a line's own ends. Until then the run is all of its stretch of the line, up to
the cut: that's what is drawn, highlighted, selected and settled, and its samples are red, because they
belong to a new piece.

From October to Dec 23 the trim was made when the line was matched, so the run's shape already ended
short of the cut. At 3 m the gap was a few decimeters. At 20 m, on Pecan St in Winona, it was 7.4 m: with
"show already mapped" off nothing was drawn there, and with it on, that stretch was drawn as already
mapped, and selecting either side didn't highlight it. A user would wonder what it was.

*What goes, and what stays:* walking in from the cut, everything up to where the line stops getting
closer to the join. The next point of the line is then joined to it directly. A stretch that first turns
away from the join, and comes nearer to it later, stays: a detour that leaves a node and comes back to it
would otherwise be cut down to a stub.

*Then the points before the first new sample go too* (`startTrim`, `endTrim`; Bryan, Dec 24 2026). The cut is
somewhere between the last sample that matched and the first that didn't, and it doesn't matter much
where. If the line bends between the cut and that first new sample, and the bend is further from the join
than the cut is, the rule above kept it, and the way went from the join out to the bend and turned back
(Devine St, Winona: a 98° corner, 3 m from the junction). So those points are left out, and the way goes
from the join straight to where the first new sample is, and on along the line. If the line has no point there, nothing
changes, and the way goes from the join to the line's next point. Where a run is so short that the
two ends' trims would meet, only the first rule applies. Two other versions were measured, and were worse
(section 19 of the log).

*A trim isn't a cut.* A cut is where a line is divided into runs: the match changes there, or the user
acted on a stretch. The two runs at a cut share it, so the debug view draws one square.

#### What the end of a line joins

An end of a line that isn't at a cut joins a line of its own kind (see ["Joining"](#joining))
within 3 m of it, at any angle, unless the dataset's `joinEnds` is off. It's the almost junction
validator's fix that makes the join, with `{ sameKind: true }`, and `findEndJoin` that chooses what
to join. This is how an accepted crossing connects to the sidewalks at its ends, including
sidewalks accepted a moment ago. The same rules apply to a way that a mapper draws: the Issues
pane's "connect" fix is the same code.

What may be joined:
- *A line of the same kind* (`mayJoinEnd`, with `sameKind`): a path joins paths, and a road joins
  roads. So a sidewalk doesn't join a stream it ends beside, or a road it stops short of.
- *On the same level*: the validator leaves bridges, tunnels and other layers alone.
- *Not a way that the line runs along* (`waysAlongEnd`, Dec 2 2026). A line may end at something
  that it isn't, and a line can also run beside something like that. Around Albany the sidewalk
  dataset has lines drawn along shared paths that OSM has as `highway=cycleway` with
  `foot=designated`. No rule says such a sidewalk is the cycleway, so it's new, and every piece of
  it has both ends within reach of the cycleway. So an end doesn't join a way that's beside it,
  within reach, and heading the same way (within 30°, however short the line is). A way that the line arrives at across its direction, or goes on from
  the end of, is joined: including a way whose own end is within 1 m of the line's end, which is
  where the two meet. It holds for a way of the same kind too: the sidewalk across the verge isn't
  something to join.

  Whether a sidewalk drawn along a shared path *is* that path is a matching question, for the
  dataset's rules. A second rule says so: source `highway == "footway"`, candidate
  `highway in lists.path_highway_values && foot != "no"`, 3 m and 30°, no same tags or kind. It's on the ODOT
  sidewalks since Dec 3 2026. No dataset has it from the start: whether a sidewalk beside a shared path
  is that path is the dataset's call. The Match step's footways link adds a rule like it. (The numbers
  are in the log, Dec 2.)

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

*Ends join what's behind them too.* Where OSM has a corner as one node and the dataset has a small
hub of connectors a meter or two away, a line arriving at the hub runs over or beside the OSM
junction just before it ends, and joining there (and trimming the last meter) is what connects it.
Ends that only join what's ahead of them were considered and dropped (Nov 30 2026: see the log).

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

Whether this check, and the choice of a junction at a cut, should be in this system at all is open:
see `knowledge/backlog/conflation.md`.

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

**The dataset's switch is the only say, matched or not.** The poweruser autoconnect used to run
the same fix after this one, whatever the dataset said. It was retired on Dec 2 2026, and the
switches apply to every dataset now, whether it's matched against the map or not.

**It makes the order of accepts matter less.** At the junction of ODOT `3341_1` (a sidewalk that
goes 0.43 m past the cycleway it ends at), accepting `3341_1` first trims it onto the cycleway, and the two sidewalks then join its end. Accepting the sidewalks first, the
end of `3341_1` joins their end node instead, 0.43 m short of the cycleway that it then crosses
with no node: a crossing ways warning, and the three new ways an island (a disconnected way
warning each). With the crossing join, the validator's fix reuses the end node (it's within
0.75 m) and moves it onto the cycleway: the same junction either way.

**What the crossing fix does for an accepted line,** besides finding the crossings. Each was found
by accepting the crossings dataset around Albany (the counts are in the log):
- *A path mapped as a crossing gets a crossing node on a service road too*, so
  `ambiguous_crossing_tags` doesn't report an untagged node there.
- *A reused crossing node keeps its tags.* They go from whichever of the two says something to the
  one that doesn't, and when both do, neither is overwritten (`ambiguous_crossing_tags` reports a
  difference). An ODOT crossing says nothing about the crossing (`footway=crossing` only), and used
  to delete `crossing=marked` from the OSM node.
- *A crossing mapped as a node of the street, with no path through it, is reused from up to 3 m*,
  and slides along the street to where the line crosses. A node that a path already goes through
  isn't moved.
- *Reusing nodes mustn't make two ways share a segment.* The fix tries the merge on a copy of the
  graph first, and if two ways would share a segment it reuses one node, or none.

On the 349 lines of the accept chain, the crossing joins take the issues that the accepts leave
from about 200 to about 100 (the table, and what's left, are in the log).

#### Not shown before accepting

Neither what an end joins nor where a line gets a crossing node is shown before the line is
accepted: both are found by the validators on the way that the accept makes. (Until Dec 2 2026 an
end's join was on the run, which was drawn trimmed to it, with a dot in the debug view.) A dry run
of the accept on a scratch graph would show both, and the warnings an accept would leave, for about
0.1 ms a line: deferred, with its design in `knowledge/backlog/conflation.md`.

#### Plumbing and bookkeeping

**Plumbing.** A run's data carries its joins in its props (`startJoin`, `endJoin`), only for its
ends that are cuts (a source line has none), and `actionRapidAcceptFeature(datum)` reads them there.
Without `ConflationSystem` there are no pieces, so features are accepted the same way, with no joins at cuts.

**Bookkeeping.** The run's id goes into `acceptIDs` (as with any accepted feature); the source
feature's own id goes in only when it is accepted whole. `RapidSystem` turns these into acted ranges,
and conflation leaves those stretches out of the line, so the run disappears right away. After a run
is accepted, the new OSM way is also in stable's index, so the rest of the line is matched against it,
and the run next to it joins it. Undo needs nothing special: undoing removes the way and the
annotation, `stablechange` fires, and the run reappears. **Ignore** works on a run's data the same way.

Since the acted range hides the accepted run, it stays hidden even if the accepted way doesn't satisfy
any rule's candidate conditions or `sameKeys`. But then the rest of the line won't join it, and the run
next to it is drawn as new right up to it. The `UiRapidDatasetSettings` page should warn when a
dataset's mapped tags don't satisfy its own rules.

Acted ranges only apply while conflation is on for the dataset. With it off, a line the user accepted
part of is drawn whole again.

### Settings UI (`UiRapidDatasetSettings`)

Since Dec 2 2026 the Dataset Settings screen is a flow chart of the dataset's stages, with a panel
for each (see ["The settings screen follows the flow"](dataset-flow.md#the-settings-screen-follows-the-flow)
in `dataset-flow.md`). The word "conflation" is only in the Match step's switch: it means more than
matching, and the steps have a verb each. What this system's settings are, and where they are on the screen:

- **Match** (`UiRapidDatasetMatch`): the "Enable matching (conflation)" switch
  (`ds.conflated`), and the table of rules, one row per rule: source → candidate geometry, an f(x)
  button for its condition, and the "same" distance, angle and overlap. "Add Rule" and "Restore
  Defaults" below it. The f(x) opens the condition in an editor of its own
  (`UiRapidMatchRuleEditor`, since Dec 11 2026, the Formula Editor like the Transform step's): it's tested on a feature
  of the dataset's (its fields, `source`, and its tags after the data mapping, `tags`, with buttons
  to step through them) and a candidate's tags that the user types (`candidate`). Both can be typed over (the candidate's tags stay as the
  buttons step through the features, and for the next rule). Until Dec 15 2026 the candidate was the
  OSM feature near the source that a rule said was the same thing, but without the map it was hard to
  know what would be there, and for most features there was none, so the box went blank. It
  says whether the condition holds, part by part (`ConflationSystem.testRule`), or that it fails, or gives something other than true or false. Invalid fields are outlined, the step's box in the chart is
  marked, and OK stays disabled until they're fixed.
- **Filter** (`UiRapidDatasetFilter`): "Show features that are already mapped" (`showMatched`).
- **Accept** (`UiRapidDatasetAccept`): two switches, "Connect the ends of a new line" (`joinEnds`)
  and "Connect a new line where it crosses another line" (`joinCrossings`), each with what it does
  under it, and then what happens whatever they say (a cut joins the way that matched; an end
  short of a road is left for the Almost Junction issue). It had a Joining table for its first
  hours (see ["Joining"](#joining)).
- Under each side's geometry, in the Match table (`UiRapidRulesTable`), its condition in CEL:
  `highway in ["footway", "path"] && foot != "no" && tunnel == null`. One that can't be parsed is
  outlined in red, and OK waits. (Until Dec 10 2026 it was a short form of `PropMatcher` conditions,
  `highway=footway,path & foot!=no & !tunnel`.)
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
  centerline, and that line is matched against candidate lines.

## Debug overlay

`PixiLayerDebug`'s Microsoft-buildings check is gone; the area matcher (Step 8) replaces it. The
debug layer now shows how conflation sees each enabled dataset that has conflation on:
- across each sample, a line colored by status (green matched, red unmatched, gray untested, which is
  `unknown` or `noRule`, and yellow for a sample that didn't match but isn't offered as new: absorbed
  into a matched run, `SampleMatch.absorbed`), as far as it
  looks for OSM features to each side (the largest `sameDist`, the result's `queryRadius`, so with
  one rule it's exactly the test). Its
  direction comes from `SampleMatch.headings`: straight across the segment the sample is on, across
  both segments for a sample on a vertex. There's no
  dot at the sample itself (Dec 3 2026): the sample is where its line crosses the source line, and a dot
  there covered the line;
- a translucent blue circle at each cut where a new run meets a mapped way: how far it looks for something to
  join there (`ConflationResult.joinSearches`), whatever it finds. That's simple to explain: a cut
  looks for a join (Bryan, Dec 24 2026; until then a cut with a node straight across had none, since it takes
  that node without looking further). A cut has none where nothing is joined: beside a stretch the user
  acted on, or an area's edge. Where a line isn't cut because that's too near its end (`keepsEnd`), the
  end looks instead, so the circle is there, with no magenta square. The two ends of a short line that's
  already mapped because of what they found have one too. Each circle has its own radius (`JoinSearch`),
  since a cut looks further than an end;
- a larger blue dot at every join;
- a magenta square at every cut, where the line is divided into runs (a change of status, or a
  stretch the user acted on; never at the line's own ends).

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

It asks for results as the Rapid layer does (`resultSoon()`, under its own name), so a feature
gets its shapes when its result is computed. That includes the points and areas of a dataset that
shows what's already mapped, which the Rapid layer doesn't ask about.

The layer is on while the `conflation` debug flag is (`context.setDebug('conflation')`). The
Debugging card (`UiDebuggingCard`, ⌘⇧D, or "Show Debugging Panel" in the Layers pane) turns on one
debug view at a time, conflation or label placement, and shows a legend for it. The conflation
legend is in three parts (Bryan, Dec 3 2026): **Match tests**, the shape of the test each kind of
feature gets (a point's ring, a line's lines across it, an area's square and percentage); **Match results**,
the colors those shapes take (matched, unmatched, too short to count as new, untested); and
**Other details** (joins, cuts, where a cut looks to join, what a point matched). The
shapes and the colors are explained once each, not once for every combination.

## Prior art: JOSM's Conflation plugin

Some power users know JOSM's [Conflation plugin](https://wiki.openstreetmap.org/wiki/JOSM/Plugins/Conflation),
so it shapes what they expect. It matches a hand-picked selection once, as whole features, in
one-to-one pairs with a score, then merges tags and replaces geometry. Rapid matches live against
OSM, sample by sample along a line, and joins what's new to the network. How the plugin works, how
it compares, and what its users will likely ask for are in the log (October 2026); the requests are
in `knowledge/backlog/conflation.md`, "Conflation: what JOSM users will ask for".

## Testing

- **All test data is synthetic.** A small street-grid fixture, generated in code, reproduces the
  real-world patterns above: a sidewalk offset 1–2 m from an OSM sidewalk (matched at 3 m, not at
  1 m), a perpendicular crossing (rejected by the angle test), a sidewalk that is partly mapped (one
  matched run, one unmatched run, and a `JoinPoint` on the OSM way), and crossings whose ends meet
  sidewalks. No real agency data goes in the repo.
- Rules: the three requests the shape was designed around (any tagging; both have `highway`; same
  `highway` value), several `sameKeys`, OR across rules, source conditions that fail (New, not "no
  result"), candidate exclusions, and source conditions checked after the data mapping.
- Triage: a 1.5 m offset is already mapped at `sameDist` 3 and new at `sameDist` 1. A line leaving
  at 40° is new at `sameAngle` 30, and partly mapped at 60. Short overshoots at the end of a match
  are absorbed.
- Drawing: no automated tests (Pixi needs WebGL). Checked in headless Chromium against live OSM data,
  with an in-memory dataset generated from the OSM sidewalks in view. Nothing was committed.
- Invalidation: `stablechange` and `merge` flush results, and a rule change flushes one dataset.
- `unknown`: no result says `unmatched` or `matched` where OSM data isn't loaded.
- Results that wait (`resultSoon()`), with a scheduler that runs a slice when the test says so and
  a clock that moves 5 ms each time it's read: a tick's first result is computed at once and the
  rest wait; a slice computes what fits and schedules another; `conflationchange` after the first
  slice and the last, and not between; a stale result is returned while the new one waits; what an
  edit, an undo, an accept or an ignore made stale is computed at once; `forgetWanted()` forgets
  one asker's; `invalidate()`, a reset, and turning conflation off forget what waits.
- Accepting, through the real accept action and a real `EditSystem`: a partial run's data carries its
  joins; accepting the missing part of a sidewalk reuses the existing sidewalk's end node and leaves
  the whole line already mapped; a detour's run adds two nodes to the existing way (both ends on the
  same segment); a crossing joins the sidewalks at both ends; line ends only join allowed candidates;
  and a join that no longer fits the graph is skipped. Runs disappear after recompute, and undo
  brings them back.
- Piece IDs and acted ranges: a run's id is the same each time it's computed; an accepted run stays
  out after the line matches the new way; the rest of a partly ignored line is its own run, which
  joins nothing where it was cut; a line acted on in full has no runs; slivers are dropped.
  `RapidSystem.actedRanges` and the feature ids from `RapidDataset` have their own tests.
- Real-data cases, rebuilt synthetically: a run whose join snapped to a node behind a corner is
  trimmed to that node when it's accepted; a line of 0.5 m is matched by its heading, like any other.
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
  after the same accepts. The tables in the log came from
  `--map 17.5/44.62544/-123.09912` with the ODOT sidewalk and crossing datasets on. No dataset or
  result goes in the repo.
- Joins, from accepting lines one after another in Albany: an end joins the node it's heading for
  before a junction off to the side, and isn't bent to a vertex when it's on the way already; a line
  whose ends would join the two nodes of one segment is that segment; an end joins the end of a way it touches
  before a junction further on; a short line with one junction in reach of both ends joins it once;
  a line whose far end is the nearest thing to its near end joins at the far end only; a line of a
  few centimeters at an existing node is that node; a short connector that passes a junction with
  both ends in reach of it is that junction, and a longer loop there is not; a run reaches
  to its cuts, and what it has past its joins is left out when it's accepted.

## Resolved Decisions (from review)

- **Vocabulary.** The stages are Match → Score → Triage → Act. In the UI, "conflation" appears only in
  the Match step's switch, **Enable matching (conflation)**. Everything else says "Already mapped",
  "New", or uses the stage verbs. Code keeps "conflation".
- **Test data is synthetic,** generated in code. No real agency data goes in the repo.
- **No score** (Dec 5 2026). It was to follow the server-side tools' formula, once we had it; it
  decided nothing, so it went. An external tool's score would come in as an input (see [Scoring](#scoring)).
- **Lines come first.** Points and polygons follow the same pipeline later.
- **Triage uses limits per sample, not thresholds on a score** (decided during Step 3, see [Scoring](#scoring)).
- **Minimum run length.** A run that isn't matched, is shorter than the sample spacing, and sits next
  to a matched run is treated as matched. Measured between its boundaries since Nov 30 2026. Between
  two matched runs, the limit is twice the sample spacing (Dec 22 2026). Not beside a match under 1 m
  that's the shorter of the two (Dec 24 2026).
- **No minimum line length in matching, and no test of their own for short lines** (Dec 23 2026), nor in
  joining (Dec 24). What's too short to be real is for the Clean step to leave out. (Before that a line
  under 1 m skipped the angle test, and until Nov 30 2026 any line under `sameDist` did when it was matched.)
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
  candidate that is the same by distance and angle but disagrees on `sameKeys`. The design they had: an
  `uncertain` status with an amber casing, and a queue of the uncertain features in view, with
  next/previous and "Accept as new" / "Same as existing" actions.
- **`sameKeys` applies to joining as well as matching** (found on real data, Oct 26: a new sidewalk
  joined a stream it ended beside). A line end only joins a candidate that some rule would call the
  same kind of thing. *Replaced Dec 2 2026*: a line's kind (a path, a road) says what its end may connect to,
  without saying it's the same thing. See [Joining](#joining).
- **Rule shape: source and candidate, and "same"** (decided after testing on real data). Rules
  name conditions for each side, `sameKeys` for values that must agree, and a distance and angle
  limit. Every source feature is tested; rules combine with OR. This replaced an earlier
  `match` block that also acted as a filter on the source, which left features that failed it with no
  result at all.
- **A rule's condition is one CEL expression about both features** (Dec 11 2026, Bryan's call):
  `same(tags.highway, candidate.highway) && sameKind(tags, candidate)` (as written since Dec 12), behind an f(x) button
  in the Match step, as the Transform step's rules are. It took the place of a condition on each side,
  `sameKeys` and `samePreset`: one way of saying what makes two features the same, and a rule reads
  as one sentence. The geometries and limits stayed numbers, since they say where to look, not
  whether a pair agrees. The table no longer shows the conditions at a glance; that's on purpose, as
  with the Transform step. Rules of before are brought up to date when they're loaded (see "Rules"). The earlier
  entries below use the names of before (`sameKeys` is `same()`, `samePreset` is `sameKind()`).
- **"The same kind of thing" comes from the presets** (`samePreset`, Dec 1 2026), and forms of the
  same preset are the same kind: a sidewalk is a crossing is a footway. The stricter reading (a
  sidewalk only matches a sidewalk or a plain footway) was built and measured first, and offered 172
  stretches along crossings that OSM already has. It's for matching only (joining kept `sameKeys`
  for a day, and has rules of its own since Dec 2).
  The default line rule had both. See "What kind of thing a feature is".
- **A dataset starts with no rules, and links add the common ones** (Dec 21 2026, Bryan's call). Every
  dataset used to start with six rules, for lines, buildings, addresses and things of a kind. Most
  datasets need one of them, and the line rule was too strict for sidewalks: it wanted the same
  `highway`, so a sidewalk drawn along a `highway=path` was new. Links add the common ones instead
  (addresses, footways, roads, buildings), and a service's datasets come with theirs. "Restore defaults"
  became a link back to those. The cost: for a dataset of the user's own, turning matching on isn't
  enough by itself, and the step says so while there are no rules.
- **The default line rule needs the same `highway`** (until there were no default rules; `sameKeys: ['highway']`, Nov 30 2026). It began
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
  was built, for two switches. Crossings are the crossing ways validator's alone, and ends the
  almost-junction validator's (since Dec 2), with the rules for them in `lib/end_join.ts`.
- **Conflation runs even without a data mapping, for now.** Without a mapping, the new features' tags
  are their raw properties, and rules with no tag conditions match everything nearby. That makes the
  difference a mapping makes easy to show. Whether to require a mapping or only warn is open.
- **OSM candidates are resolved to the feature they represent.** An untagged way in a multipolygon is
  really the relation (an area, with the relation's tags). See [Candidate features](#candidate-features).

## Open Questions (for review)

- **`sidewalk=*` on roads.** Should a sidewalk rule also match roads tagged `sidewalk=*`? Those
  features would be `matched` without anything to join to.
- **Data mapping: require or warn?** Should conflation refuse to run without a data mapping, or run
  and show a warning in the settings UI?
- **Accepting line after line: what's left.** Of the 349 lines of the accept chain, 3 of a meter or
  more arrive eaten or gone on the walk, and 10 shuffled; none leaves a hole (the lines around each
  are connected). Two causes are left (the analysis is in the log, Dec 1):
  - *A stub bridged by an end join*: a piece of 1.6 to 2.7 m between two longer lines. When both
    neighbors are accepted before it, the second one's end joins the first one's end across it, and
    the stub then lies along that segment, already mapped. Idea: pull an end less far when a piece of
    the same dataset begins there.
  - *The other dataset*: a crossing's end beside a sidewalk just accepted, or the reverse, where both
    cover the same pavement.
- **A line around the outside of a mapped corner.** A sample looks straight across its own segment,
  so on a line that wraps a corner further out than the OSM way does, the samples within that offset
  of the corner look past the OSM corner on both legs, and find nothing. The gap is twice the offset:
  absorbed up to 1.5 m out, and a new piece of 3 to 6 m at the corner beyond that (measured with a
  synthetic corner; the same since Dec 1, when samples began to look across the line and not all
  around). It hasn't shown in Albany, where lines end at corners. If it does: a gap at a bend, with
  mapped stretches on both sides of it, could be absorbed up to twice `sameDist`.
- **Merging short edges.** Network data split at every node loses context when matched edge by edge.
  Matching chains of consecutive edges with the same tags might be more robust.
- **Joining: what's open.** (How joining got to the validators, and the measurements, are in the
  log, Dec 2.)
  - *The join logic that's still in this system*: the joins at a cut, and the short-line check
    (`knowledge/backlog/conflation.md`).
  - *Ends that really stop short of a road* (a sidewalk at a driveway, 10 ends in 349 lines). Left
    to the Issues pane, which offers to connect the end or to mark it `noexit`. Both can be right,
    which is why it isn't automatic (Bryan: "the main one where I'm unsure what to do").
  - *Leave an end alone where another line of the dataset begins.* Most ends that a fix moved onto a
    road had another line of the datasets starting at that very point. Only Rapid knows this, so it
    would be an option handed to the validator on accept (the ends to skip).
  - *Lines of a few centimeters* could be thrown out as bad input (Bryan, Dec 2, not decided).
  - *The end of a mapped way that stops on the new line*, in the middle of it, isn't joined. One of
    349 lines in the walk (see "Where a line crosses" in the log, Dec 2).
  - *A shallow merge isn't joined.* A line that meets a path at under `sameAngle`, and ends on it,
    runs along it by the test above.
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
- **Places with addresses.** The address rules look at the address only, so a place (a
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

- None left. The last, what was left of item 9 (a sliver at a line's end that no run could take in),
  was fixed on Dec 7 2026: see "No cut within reach of a line's end" and the log's section 15.
