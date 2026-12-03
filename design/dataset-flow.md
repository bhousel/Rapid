# Dataset Flow

How a third-party dataset moves through Rapid, from a file or a service to an edit in OSM. Each box
below belongs to a system with a design doc of its own; this doc is the one picture of all of them,
in the order the data meets them, the way an ETL tool draws a job.

> **Status:** The flow as built (Dec 2026). [Join](#join-is-a-stage-of-its-own) is apart from
> matching since Dec 2: a line joins at its ends and where it crosses, each by a switch. The
> [Dataset Settings screen](#the-settings-screen-follows-the-flow) is a flow chart of these stages
> since Dec 2, with one panel for each.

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

The stages are named as the Dataset Settings screen names them (Bryan, Dec 2 2026: one simple verb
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
| 5 | **Join** | Where does a new piece connect to what's mapped? | `actionRapidAcceptFeature`, with the fixes of two validators: almost junction for its ends, crossing ways for where it crosses. `ConflationSystem` says what a run joins where it was cut from a longer line | Dataset Settings: Accept, a switch for each (`conflation.joinEnds`, `joinCrossings`) |
| 6 | **Filter** | What does the mapper see and select? | `PixiLayerRapid`, `UiRapidInspector` | Dataset Settings: Filter ("Show features that are already mapped") |
| 7 | **Accept** | Add it or skip it? | `UiRapidInspector`: accepting is `actionRapidAcceptFeature`, ignoring is an edit that only says so (`rapid_ignore_feature`). `EditSystem` keeps both in the history, and `RapidSystem` reads what was acted on from there | Dataset Settings: Accept (its two switches apply whether or not the dataset is matched) |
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

**Not every dataset takes every box.** Stage 4 works on features that are `GeoJSONData`, which is
how files and Esri's datasets load. The MapWithAI datasets arrive as OSM entities in a graph of
their own, already matched on a server, and go from 2 straight to 6. Lines, polygons (buildings)
and points (addresses, things of a kind) are matched. Only lines are joined (stage 5): a polygon or a
point is new or already mapped as a whole.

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

### What joins what

Built Dec 2 2026, as a table of join rules per dataset; the same day the table became two switches,
and what may connect to what stopped being a dataset's to say. The details, the reasons and what's
measured are under "Joining" and "Accepting and joining" in
[`conflation-system.md`](conflation-system.md).

```ts
interface ConflationSettings {
  showMatched: boolean;
  rules: ConflationRule[];   // matching: when a source feature is the same thing as a target
  joinEnds: boolean;         // joining: an end of a new line connects to a line of its own network
  joinCrossings: boolean;    // joining: a new line connects to the ways that it crosses
}
```

- **Ends join their own network**, from the highway classes in `osm_rulesets.json5`: a path-like
  line joins path-like lines (`highway` in `var(path_highway_values)`), and a road joins roads (the
  major and minor values), within 3 m. A source that's neither (a stream, a power line, a line with
  no mapping yet) joins nothing. The almost junction validator's fix makes these when the line is
  accepted (since Dec 2; `ConflationSystem` found them before).
- **Crossings are the crossing ways validator's.** Its own fix makes the node where a new line
  crosses a way, for every crossing it can fix, so a join and the validator can't disagree about
  it. This is the join that connects a crossing to the street it crosses, and a sidewalk to the
  driveways along it. Only the poweruser autoconnect used to add it.
- **How far an end reaches is separate from `sameDist`.** They were both 3 m because they were the
  same field. One is how far to the side a way may be and still be the same sidewalk; the other is
  how far a mapper would drag an end to connect it.
- **`sameKeys` means only "the same thing" again.**
- **An end joins what the line arrives at, not what it runs along.** This wasn't in the proposal:
  the first build showed it. With a wider list of what may be joined, a line can lie beside
  something it may join and isn't (around Albany, sidewalks drawn along shared paths that OSM has
  as cycleways), and each piece was tied to it at both ends: 203 joins to ways with another
  `highway` value on 4,614 lines, 160 of them along the way. With the test there are 48, to ways
  the lines arrive at.
- **Where a new piece meets an already-mapped stretch (a cut) needs neither switch:** it joins the
  way that matched there.
- **The validators make the joins** (Bryan, Dec 2): crossing ways where a line crosses, almost
  junction at its ends, with the finder that was the conflation's (see "Joining, what's next" in
  `conflation-system.md`, and "Where this is heading" in [`validation-system.md`](validation-system.md)).
- **Later, a point that belongs on a line** (a kerb or a crossing node joins the way it's on) is a
  join too. It has no home yet.

### The settings screen follows the flow

Built Dec 2 2026, from Bryan's mockup: the screen had become one long page (details, conflation
switches, two tables of rules, the data mapping table), in an order that wasn't the flow's.

```
  Dataset Settings   ODOT Sidewalks                                          ✕
  ───────────────────────────────────────────────────────────────────────────
  Data Flow
  ┌────────┐   ┌───────────┐   ┌────────┐   ┌──────────┐   ┌──────────────┐
  │ Source │──▶│ Transform │──▶│ Match  │──▶│ Filter   │──▶│ Accept       │
  │ a URL  │   │ 3 rows    │   │ 1 rule │   │ New only │   │ Ends, cross. │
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
- **Each panel has room to explain itself**: what the step is for, under a table what its
  columns and choices mean, and under a switch what it does. That was the point of breaking the screen up.
- **The steps know about each other only through the screen.** Filter and Accept say so when Match
  is turned off (there's nothing known to be mapped, and nothing is joined), and Accept when there
  is no Transform (nothing can be accepted).
- **Nothing is saved until OK**, for every step at once. Each step keeps a working copy.

The code is one component for each part: the screen (`UiRapidDatasetSettings`), the chart, a base
class for a step (`UiRapidDatasetStep`) and the five steps (`UiRapidDatasetSource`, `…Transform`,
`…Match`, `…Filter`, `…Accept`), and Match's table of rules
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
- *Accept has two switches*, for a new line's ends and for where it crosses. It had the Joining
  table for a few hours (Bryan had wondered about "checkboxes for which validators to run when
  data is accepted", which is where this is heading: see `validation-system.md`).

## Open questions

- **Should a sidewalk's crossings of roads be on by default?** Bryan, Dec 2: a path that joins a
  road is a per-dataset choice, and for the ODOT data it's off for the sidewalks and on for the
  crossings. For *ends* that's how it is: no default rule joins an end to a road (tried around
  Albany with "an end joins a road within 3 m": 140 sidewalk ends join a road, 103 of them a
  `service` road, and 33 of 402 crossing ends are pulled a median 2.4 m onto a road beside them).
  For *crossings* the default is on for both datasets, because of what the validator says
  otherwise: of 349 accepted lines, 44 sidewalks cross a road with no node (41 a driveway), each
  one a warning. A dataset turns all of its crossing joins off with the Accept step's switch; it
  can't say "crossings of paths only" anymore. (Bryan, Dec 2, on the default: sidewalks should join
  only paths at their ends, and every highway that they cross.)
- **Does every stage want a count?** An ETL tool shows how many rows left each box. Here: features
  loaded, features with tags after the mapping, already mapped, new, new with a join. The same
  numbers would tell a user which table to fix.
- **Where a schema of the dataset's own fits.** A dataset that isn't in OSM's vocabulary (Overture
  places) wants stage 3 to say what kind of thing a feature is, not only its tags. See "What kind
  of thing a feature is" in `conflation-system.md`.
