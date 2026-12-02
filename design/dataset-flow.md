# Dataset Flow

How a third-party dataset moves through Rapid, from a file or a service to an edit in OSM. Each box
below belongs to a system with a design doc of its own; this doc is the one picture of all of them,
in the order the data meets them, the way an ETL tool draws a job.

> **Status:** The flow as built (Dec 2026). [Join](#join-is-a-stage-of-its-own) has rules of its
> own since Dec 2, for a line's ends and for where it crosses. The
> [Dataset Settings screen](#the-settings-screen-follows-the-flow) is a flow chart of these stages
> since Dec 3, with one panel for each.

## The flow

```
  ┌──────────┐   ┌──────────┐   ┌───────────┐  ┌─────────────────────────┐   ┌──────────┐
  │ 1 Source │──▶│ 2 Load   │──▶│3 Transform│─▶│ 4 Match ▶ Score ▶ Triage│──▶│ 5 Join   │
  │ a file,  │   │ parse,   │   │ source    │  │ is it the same thing as │   │ what the │
  │ a URL, a │   │ give IDs,│   │ fields →  │  │ something in OSM?       │   │ new part │
  │ service  │   │ index    │   │ OSM tags  │  │ already mapped / new    │   │ connects │
  └──────────┘   └──────────┘   └───────────┘  └─────────────────────────┘   │ to       │
                                                    ▲                        └────┬─────┘
                                                    │ the accepted way is         │
                                                    │ OSM data now: match again   ▼
  ┌──────────┐   ┌──────────────────────────────┐   │                        ┌──────────┐
  │ 8 Upload │◀──│ 7 Accept                     │───┘                        │ 6 Filter │
  │ changeset│   │ accept (an edit) or ignore;  │◀───────────────────────────│ what's   │
  │ + sources│   │ undo puts it back            │                            │ shown    │
  └──────────┘   └──────────────────────────────┘                            └──────────┘
```

The stages are named as the Dataset Settings screen names them (Bryan, Dec 3 2026: one simple verb
each). Until then this doc called stage 3 "Map", stage 6 "Review" and stage 7 "Act", and the screen
called stage 3 "Data Mapping" and stage 4 "Conflation" (which means more than matching). The code
keeps its names: the transforms are a dataset's `dictionary` (`RapidDataDictionary`), and matching
is done by `ConflationSystem`.

| # | Stage | The question it answers | Done by | Set up in |
|---|---|---|---|---|
| 1 | **Source** | Where does the data come from, and who may change its definition? | `RapidSystem` (the catalog), `RapidDataset` | Add Dataset, the catalog, `datasets=` assets; Dataset Settings: Source |
| 2 | **Load** | What are the features, what is each one called, where is it? | `RapidDataset.setupCustomDatasetAsync()` or the dataset's service; `SpatialSystem` holds the result | (nothing to set, except the ID field) |
| 3 | **Transform** | What would this feature's tags be in OSM? | `RapidDataDictionary.applyTransforms()` | Dataset Settings: Transform |
| 4 | **Match → Score → Triage** | Is it the same thing as something that's mapped? All of it, or only stretches? | `ConflationSystem` | Dataset Settings: Match |
| 5 | **Join** | Where does a new piece connect to what's mapped? | `ConflationSystem` finds the joins of its ends, `actionRapidAcceptFeature` makes them, and connects it where it crosses (with the crossing ways validator's fix) | Dataset Settings: Accept, the Joining table (`conflation.joins`) |
| 6 | **Filter** | What does the mapper see and select? | `PixiLayerRapid`, `UiRapidInspector` | Dataset Settings: Filter ("Show features that are already mapped") |
| 7 | **Accept** | Add it or skip it? | `UiRapidInspector`: accepting is `actionRapidAcceptFeature`, ignoring is an edit that only says so (`rapid_ignore_feature`). `EditSystem` keeps both in the history, and `RapidSystem` reads what was acted on from there | Dataset Settings: Accept. Poweruser: autoconnect (to be retired: the join rules replace it) |
| 8 | **Upload** | What goes to OSM, and what does the changeset say about where it came from? | `UploaderSystem` | |

The details of each stage are in [`rapid-system.md`](rapid-system.md) (1, 2, the acted-on records of
7), [`data-ids.md`](data-ids.md) (the IDs of 2), [`conflation-system.md`](conflation-system.md) (4, 5,
and what 6 draws), [`edit-system.md`](edit-system.md) (7) and
[`uploader-system.md`](uploader-system.md) (8).

## What the picture leaves out

**It's a loop, not a pipeline.** A batch ETL job runs each stage once over all the data. Here stages
4 to 7 run again for a feature whenever the OSM data near it changes: an accepted way is OSM data from
that moment, so its neighbors are matched against it and join it. Undo takes the way out, and they
come back as they were. Nothing after stage 3 is kept with the dataset; it's computed from the
dataset and the graph, and thrown away when either changes.

**Nothing is transformed in place.** Stage 3 doesn't rewrite the loaded features. The transform is
applied when a stage needs the tags: at stage 4 (the rules' source conditions, `sameKeys` and the
preset are all about the transformed tags) and again at stage 7 (the tags the new way gets). So changing
the transform changes what matches, without loading the data again. (What that does to features that
were already accepted is an open question in `rapid-system.md`.)

**Stages 4 and 5 are computed in one pass, and stage 5 is carried out at stage 7.** Where a line is
cut depends on what matched, and where the cut joins depends on the way that matched there, so
`ConflationSystem` works both out together and puts the joins on each new piece (`LineRun.startJoin`,
`endJoin`). They become nodes only when the piece is accepted. (Where a piece crosses a way is the
exception: that's found when it's accepted, by the validator that would report the crossing.)

**Not every dataset takes every box.** Stages 4 and 5 work on lines whose features are
`GeoJSONData`, which is how files load. The MapWithAI datasets arrive as OSM entities in a graph of
their own, already matched on a server, and go from 2 straight to 6. Points and polygons skip 4 and 5
for now.

## Join is a stage of its own

Matching and joining ask different questions:

- **Matching is about identity:** is this sidewalk the *same thing* as that way? If so, don't add it.
- **Joining is about the network:** this sidewalk is new. What that's already mapped may it *connect
  to*? A sidewalk is not a crossing, a path or a flight of steps, and it connects to all three.

Until Dec 2 2026 joining had no settings. A line's end joined a target that a *matching* rule would
allow, within that rule's `sameDist`. Of a matching rule's conditions, joining already ignored two
(`samePreset`, `sameAngle`), and a third gave wrong answers for it:

- `sameKeys: ['highway']` means the same `highway` *value*, so a footway never joins a `path`, a
  `cycleway` or `steps` that it ends at.
- A rule that says "a crossing is never the same as a sidewalk" (`sameKeys: ['highway', 'footway']`)
  also stops the crossing joining the sidewalks at its ends.

**Measured before the change** (Albany, Dec 2 2026, the ODOT sidewalks and crossings, 937 lines
where OSM was loaded). Of 1,067 line ends that aren't on an already-mapped stretch:

| Within 3 m of the end | Ends | |
|---|---|---|
| Nothing | 853 | |
| A way with the same `highway` value | 136 | could join |
| Only another path-like way | 8 | 4 `cycleway`, 4 `path` (two OSM ways); never joined |
| Only a road | 69 | 40 `service`, 16 `tertiary`, 7 `residential`, 6 `secondary`; over half of them more than 2 m away |
| Only something else | 1 | a canal |

So "the same key, any value" is the wrong fix: it would join about nine times as many ends to roads
as to paths, mostly sidewalks that stop beside a driveway or run along a street. Joining wants a list of
what the source's network is.

### Join rules

Built Dec 2 2026. The details, and what's measured since, are under "Join rules" and "Accepting and
joining" in [`conflation-system.md`](conflation-system.md).

```ts
interface ConflationSettings {
  showMatched: boolean;
  rules: ConflationRule[];   // matching: when a source feature is the same thing as a target
  joins: JoinRule[];         // joining: what a new source feature may connect to
}

// A JoinRule says what a new source line may connect to, and where.
interface JoinRule {
  source: ConflationSide;    // which of the dataset's features it's about (after the data mapping)
  target: ConflationSide;    // what they may connect to
  at: 'end' | 'crossing';    // an end that stops at the target, or where the two cross
  joinDist: number;          // `end`: how far an end reaches for it, in meters
}
```

- **Any one join rule allowing it is enough**, as with matching rules.
- **Defaults for ends: one rule per network**, from the highway classes in `osm_rulesets.json5`: a
  path-like line joins path-like lines (`highway` in `var(path_highway_values)`), and a road joins
  roads (the major and minor values). A source that's neither (a stream, a power line, a line with
  no mapping yet) joins nothing until its dataset says what it may join.
- **Default for crossings: one rule for both.** A path or a road shares a node with any path or
  road that it crosses, which is what the crossing ways validator asks of them. The validator's own
  fix makes the node, so a join and the validator can't disagree about it.
- **`joinDist` is separate from `sameDist`.** They were both 3 m because they were the same field.
  One is how far to the side a way may be and still be the same sidewalk; the other is how far a
  mapper would drag an end to connect it.
- **`sameKeys` means only "the same thing" again.**
- **An end joins what the line arrives at, not what it runs along.** This wasn't in the proposal:
  the first build showed it. With a wider list of what may be joined, a line can lie beside
  something it may join and isn't (around Albany, sidewalks drawn along shared paths that OSM has
  as cycleways), and each piece was tied to it at both ends: 203 joins to ways with another
  `highway` value on 4,614 lines, 160 of them along the way. With the test there are 48, to ways
  the lines arrive at.
- **Where a new piece meets an already-mapped stretch (a cut) doesn't need a rule:** it joins the way
  that matched there. The join rules decide which of that way's junctions count as junctions (see
  `cutJoinAt`).
- **Later, the same shape covers a point that belongs on a line** (a kerb or a crossing node joins
  the way it's on: `source.geometry: 'point'`, `target.geometry: 'line'`).
- **The node where a new line crosses a way is a join too** (`at: 'crossing'`), and it's the one
  that connects a crossing to the street it crosses, and a sidewalk to the driveways along it. Only
  the poweruser autoconnect used to add it, knowing none of the dataset's rules.

### The settings screen follows the flow

Built Dec 3 2026, from Bryan's mockup: the screen had become one long page (details, conflation
switches, two tables of rules, the data mapping table), in an order that wasn't the flow's.

```
  Dataset Settings   ODOT Sidewalks                                          ✕
  ───────────────────────────────────────────────────────────────────────────
  Data Flow
  ┌────────┐   ┌───────────┐   ┌────────┐   ┌──────────┐   ┌──────────────┐
  │ Source │──▶│ Transform │──▶│ Match  │──▶│ Filter   │──▶│ Accept       │
  │ a URL  │   │ 3 rows    │   │ 1 rule │   │ New only │   │ 3 join rules │
  └────────┘   └─────▽─────┘   └────────┘   └──────────┘   └──────────────┘
  ───────────────────────────────────────────────────────────────────────────
  Transform                                    (the chosen step's panel:
  what the step is for, its settings,           only this part scrolls)
  and what each column means
  ───────────────────────────────────────────────────────────────────────────
                    [ OK ]   [ Cancel ]            [ Delete Dataset ]
```

- **A box for each stage that a user sets up**, with an arrow from each to the next
  (`UiRapidDatasetFlow`). Load and Upload have nothing to set per dataset, and Join is set up in
  Accept: to a user it's part of what adding a feature does, though it's computed with the match.
- **Choosing a box shows that step's panel under the chart.** There's one panel at a time, and only
  it scrolls. The boxes are a tab list (arrow keys, Home and End), and the panel a tab panel.
- **Each box says how its step is set up** in a few words ("3 rows", "Off", "New only"), is drawn
  dashed when the step does nothing as it's set up (Match turned off, nothing filtered out), and
  gets a warning mark when something typed into it can't be saved. OK is disabled then; pressing it
  anyway goes to the step that needs fixing, since that panel may not be the one showing.
- **Each panel has room to explain itself**: what the step is for, and under each table what its
  columns and choices mean. That was the point of breaking the screen up.
- **The steps know about each other only through the screen.** Filter and Accept say so when Match
  is turned off (there's nothing known to be mapped, and nothing is joined), and Accept when there
  is no Transform (nothing can be accepted).
- **Nothing is saved until OK**, for every step at once. Each step keeps a working copy.

The code is one component for each part: the screen (`UiRapidDatasetSettings`), the chart, a base
class for a step (`UiRapidDatasetStep`) and the five steps (`UiRapidDatasetSource`, `…Transform`,
`…Match`, `…Filter`, `…Accept`), and the table of rules that Match and Accept share
(`UiRapidRulesTable`). Each of a rule's sides is a geometry and a list of conditions, typed as one
line of text (`highway=footway,path,steps & foot!=no`).

**Where the build differs from the mockup:**
- *Source is the first box.* The mockup kept the dataset's details above the chart, always in view.
  They are about 220 px tall, and with the heading, the chart and the buttons that left 157 px for
  the step's panel in a window 720 px tall (the e2e test's, and close to a 13-inch laptop's): less
  than the panel's minimum, so the whole screen scrolled. As a step, the details cost nothing while
  another step is open, and the flow starts where the data does. The dataset's name is in the
  heading, so it's always in view.
- *Filter has one switch for now*, "show features that are already mapped". Filtering on tags
  (only the sidewalks of a dataset, say) would go here.
- *Accept has the Joining table as it was built on Dec 2.* Whether crossings need rows of their
  own, or one switch, or just the validator, is an open question in `conflation-system.md`.

## Open questions

- **Should a sidewalk's crossings of roads be on by default?** Bryan, Dec 2: a path that joins a
  road is a per-dataset choice, and for the ODOT data it's off for the sidewalks and on for the
  crossings. For *ends* that's how it is: no default rule joins an end to a road (tried around
  Albany with "an end joins a road within 3 m": 140 sidewalk ends join a road, 103 of them a
  `service` road, and 33 of 402 crossing ends are pulled a median 2.4 m onto a road beside them).
  For *crossings* the default is on for both datasets, because of what the validator says
  otherwise: of 349 accepted lines, 44 sidewalks cross a road with no node (41 a driveway), each
  one a warning. A dataset turns it off by narrowing that row of its Joining table.
- **Does every stage want a count?** An ETL tool shows how many rows left each box. Here: features
  loaded, features with tags after the mapping, already mapped, new, new with a join. The same
  numbers would tell a user which table to fix.
- **Where a schema of the dataset's own fits.** A dataset that isn't in OSM's vocabulary (Overture
  places) wants stage 3 to say what kind of thing a feature is, not only its tags. See "What kind
  of thing a feature is" in `conflation-system.md`.
