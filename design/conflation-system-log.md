# ConflationSystem: the log

How conflation got to where it is, from October 2026: what was measured, what was tried, what was
built in which order, and why. How it works now is in [`conflation-system.md`](conflation-system.md),
with the words used here ("Words").

This file is a record, and isn't kept up to date. What it says about the code was true on the date
it gives, and "today" means the day it was written. Names changed since: until Dec 5 2026 a sample
was a "coverage box" (`BoxMatch`, `ConflationResult.boxes`), what a join takes off a run was "cut
off" (`cutOffStart`), and a piece's props were `ConflationRunProps`. The sections were moved here
from the design doc on Dec 5 2026, so "above" and "below" in them mean the design doc's sections.
The lines in the measurements are ODOT's sidewalk and crossing datasets around Albany, Oregon,
unless they say otherwise, and "the accept chain" is `bun run accept-chain --map
17.5/44.62544/-123.09912` (see "Testing" in the design doc).

**Add to it** when you measure or try something: a dated section at the end, with what you did,
the numbers, and what they say. Then change `conflation-system.md` to say what's true now.

| Section | What it is |
|---|---|
| 1 | The problem it started from (October 2026) |
| 2 | The rollout plan, as it was built (October to December 2026) |
| 3 | Prior art: JOSM's Conflation plugin (October 2026) |
| 4 | A way doesn't reach past its own end, and short stretches (Nov 30) |
| 5 | Data that's merged, not downloaded (Dec 1) |
| 6 | A target is the same where it's beside the line (Dec 1) |
| 7 | A sample looks across the segment it's on (Dec 1) |
| 8 | A sidewalk and a crossing are the same kind, and Overture Places (Dec 1) |
| 9 | Junctions, at a cut and at a line's end (Dec 1) |
| 10 | What matching costs (Dec 1) |
| 11 | Accepting line after line: what was left (Dec 1) |
| 12 | Joining moves to the validators (Dec 2) |
| 13 | Buildings and addresses (Dec 3) |
| 14 | The sharpen pass (Dec 5) |
| 15 | No cut within reach of a line's end (Dec 7) |
| 16 | A gap is twice as long as an end (Dec 22) |
| 17 | Joins, with roads up to 20 m apart (Dec 23) |

## 1. The problem it started from (October 2026)

Before `ConflationSystem` existed:

- Every visible feature in a Rapid dataset is drawn, whether or not OSM already has it. For datasets
  that mostly overlap OSM, the user has to sort out duplicates by eye.
- `RapidDataset.conflated` is a boolean saved in settings and shown as a checkbox in
  `UiRapidDatasetSettings`, but nothing reads it. It was originally a flag for server-conflated data.
- The only conflation logic so far is a prototype in `PixiLayerDebug` (a Microsoft-buildings check).
- Accepting a feature is all-or-nothing: `actionRapidAcceptFeature` copies the whole geometry and
  joins only through the optional autoconnect step.

## 2. The rollout plan, as it was built (October to December 2026)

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
8. **Points and polygons.** ✅ Areas (buildings, see [Areas](conflation-system.md#areas-buildings)) and points (addresses
   and things of a kind, see [Points](conflation-system.md#points)), Dec 3 2026.
9. **Pre-scored input, and measuring.** Use external scores. Profiled on Albany, Dec 1 2026 ("What
   matching costs"): the results near a change are the only ones computed again ✅. Still to decide,
   if it shows: idle precompute, and moving work to a worker.

**Persistence** (Step 6): the settings store only holds string leaves, so `toJSON()`/`fromJSON()`
need to encode the rules. Custom datasets will save `conflation` with everything else. Service-provided
datasets save a subset that the user can customize, which gains `conflation` and loses `conflated`.
The old `conflated` value is dropped when settings load. It never had any effect, so there is
nothing to migrate.
(Done: see "Feature IDs" and the `datasets` store in `rapid-system.md`.)

## 3. Prior art: JOSM's Conflation plugin (October 2026)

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

## 4. A way doesn't reach past its own end, and short stretches (Nov 30)

Found by accepting the pieces of an ODOT sidewalk around a cul-de-sac in Albany one after another
(Nov 30 2026): each piece just accepted is an OSM way that ends where the next piece begins. A first
version of the rule applied only at dead ends, to leave corners alone; then a piece vanished after
its neighbor was snapped onto a junction. The corner case never needed the exception.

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

**Short stretches, measured between their boundaries.**

Until Nov 30 2026 it was the distance between the first and last sample that didn't match, so one
sample counted as 0 m and two as their spacing, whatever they stood for: a 20 cm tail and 4.7 m of
sidewalk past the end of an OSM way were both absorbed. Around Albany (1,840 lines, before any
accept), the stretches left over at the ends of matches come in two groups with nothing in between:
23 under 2 m, which stay absorbed, and 7 of 3 to 5 m, which are now offered. Tried first, and
dropped: absorbing a stretch only into a matched one several times its length. A ratio counted in
samples un-hides the 20 cm tails of short lines before it shows a 4.7 m stretch beside a long match.

## 5. Data that's merged, not downloaded (Dec 1)

"In the editor" is later than "downloaded": a tile's request completes, then its data is parsed,
then merged a slice at a time over several frames (`EditSystem.mergeAsync`).
Until Dec 1 2026 a line counted as loaded from the first of those, was
matched against a tile with little or none of its data there, came out new, and was matched again
as each slice arrived (and shown as new meanwhile). Now the editor records a tile in the
`editor_base-tiles` spatial cache when the last slice of it is merged, and that's what's asked.
(For a day it was a set of "tiles still merging" in `OsmService`, fed by a promise that the
tile's callback returned. Recording what's done, where the data goes, needs neither.)

## 6. A target is the same where it's beside the line (Dec 1)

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

## 7. A sample looks across the segment it's on (Dec 1)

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

## 8. A sidewalk and a crossing are the same kind, and Overture Places (Dec 1)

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

## 9. Junctions, at a cut and at a line's end (Dec 1)

**A junction of the matched way at a cut.** Measured over 8,633 lines around Albany (571 joins of
new runs, about 190 of them at cuts): 7 joins moved from a new node to a junction 1.1 to 2.4 m away,
and nothing else changed.

**At a line's end, the best node, not the nearest junction.**
Until Dec 1 the nearest junction won outright. ODOT sidewalk `6011_1` showed what's wrong with that:
it arrives heading west and ends 1.2 m short of the corner vertex of an OSM sidewalk, which turns
there to the kerb, 2.6 m from the line's end and 41° off its heading. The kerb is a junction (two
crossings start there), so the line joined it, on a diagonal past the corner. Now it joins the
corner vertex. (Bryan: pick the best existing node by closeness and heading, and make a new one
only if there's none.)

*Considered, not done: ends that only join what's ahead of them* (Nov 30 2026). It reads well (an
end shouldn't reach back along its own line). But against OSM data the target is behind the end as
often as not, and rightly: where OSM has a corner as one node and the dataset has a small hub of
connectors a meter or two away, a line arriving at the hub runs over or beside the OSM junction just
before it ends, and joining there (and trimming the last meter) is what connects it. Around Albany,
21 of 76 end joins were to something more than 1 m away and behind the end. In accept chains it made
no difference either way. (iD's almost junction looked only straight ahead; the validator doesn't
anymore.)

*Not done, and why: counting a sibling kind only where the two cover most of each other* (Dec 1
2026). That was the idea for the hooked ends (a hook is beside 3 m of an 18 m crossing, and is 4% of
its own line). Measured on 8,633 lines, there are 989 pairs of a line and a way of a sibling kind
that is the only thing matched somewhere along it. For 878 the rest of the line is mapped too, so
nothing shows. Of the 36 where the rest is new, 33 are a straight overlap, not a hook: the dataset's
sidewalk ends a meter or two into what OSM has as a crossing or a parking aisle, on the same line.
Those cover little of either, and they *are* already mapped. A coverage rule would add them again
as a second way along the first. The hooks are 3 of the 8,633 (`5995_1`, `11065_1`, `11069_1`),
and the junction rule at a cut (above) is what they needed.

## 10. What matching costs (Dec 1)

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

**Caching, checked against the old way in the browser** on Albany: 59 accepts, ignores and undos
and 137 arrivals, 1.5 million comparisons, no difference but the order-of-loading tie above.

## 11. Accepting line after line: what was left (Dec 1)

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

## 12. Joining moves to the validators (Dec 2)

**How it got here, briefly.** Until Dec 2 2026 `ConflationSystem` found what the ends of a line
join, put those joins on its runs, and drew a run trimmed to them; and the poweruser autoconnect ran
the two validators' fixes for the datasets that weren't matched. Now the almost junction validator
finds what an end joins with the function that the conflation used (`findEndJoin` in
`lib/end_join.ts`), for every dataset and for mappers' own lines in the Issues pane too, and
autoconnect is gone.

**What an end could join, before.** Until Dec 2 2026 it was the matching rules that said what an end
may join (their target conditions and `sameKeys`, within `sameDist`): that kept a sidewalk from
joining a stream it ended beside (found on real data), and also from joining a path, a cycleway or
steps, and a rule with `sameKeys` of `['highway', 'footway']` kept a crossing from joining the
sidewalks at its ends.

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

**The crossing rules, for their first hours.**
For its first hours a dataset's join rules picked which of those to make (`at: 'crossing'`, and
`ConflationSystem.joinsAtCrossing` as the filter). The default rule was "any highway with any
highway", and filtered nothing: with the fix unfiltered, the accept chain below came out the same
line for line. A second say in "may these connect" could only drift from the validator's, so it's
gone (see ["Joining"](conflation-system.md#joining)).

**Not a way that the line runs along.** Measured on 4,614 lines around Albany, without the test
the two kinds of line made 203 joins to ways with another `highway` value, 160 of them at under 30°
to the way, and 75 lines were joined at both ends to the cycleway they lie along. With it there are
48 (44 to a `cycleway`, 4 to a `path`), and 3 lines with both ends. (Whether those sidewalks *are*
the shared paths is a matching question, for the dataset's rules. Bryan, Dec 2: they should match.
A second row in the dataset's rules table does it: source `highway=footway`, target
`highway=var(path_highway_values) & foot!=no`, 3 m and 30°, no same tags or kind. Saved to the ODOT
sidewalks on Dec 3 (it came up in a demo that day). Measured on the 2,907 sidewalk lines around
`3341_1`, 2,285 of them with OSM loaded: 53 lines change, 45 to already mapped, 6 to mapped in part,
and 2 from in part to already mapped. `highway=cycleway,path & foot=designated,yes`, as first tried,
changes 47: it misses 5 lines beside a `cycleway` or a `path` with no `foot` tag, which may be walked
on. The list also takes in steps: 1 sidewalk (`3318_1`) is mapped in part beside steps.)

**A trim isn't a cut.** For a day the debug view marked a trim as a cut, and Bryan read it as a line
cut in two where nothing about the match changes (ODOT `3341_1`).

**The crossing fix, as it was found.**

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

**Joining, what's next** (as it was planned and done on Dec 2).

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

## 13. Buildings and addresses (Dec 3)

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

## 14. The sharpen pass (Dec 5)

A pass over the conflation code for what could be simpler (one job per class, one meaning per
word). Each change was checked with the accept chain on 336 lines around Albany against the build
before the pass: every count, every line's status and every join came out the same.

- **Coverage boxes are gone.** `GeometryPart.computeCoverage` and `geomCoverageBoxes` covered a
  line with square boxes, a point with one, and an area with its extent grown. Matching only ever
  read a box's position along the line: each sample made its own query box, and took its heading
  from the segment. A line is sampled with `geomSamplesAlong`, with the same positions, and nothing
  is cached on the part.
- **A line has no candidates.** Every line tallied a candidate for each OSM way that matched it, with
  a `geomPathIntersections` for each, and the short-line check made one up. Only tests read them:
  the samples already say what matched where.
- **No score.** It was provisional until it was aligned with the external tools' formula: the share
  of a line's samples that matched, an area's most coverage, 1 or 0 for a point, and a score for each
  candidate. Triage went by each rule's limits, and only the debug layer's percentage for an area
  read it. An area has `covered` now, and a candidate is `{ entityID, distance, overlap, coord }`.
  The questions that were open about the external formula (is the buffer around the source or the
  target, is overlap measured one way or both, how are the parameters combined) are moot until a
  score comes back as an input.
- **The end-join rules are written once**, in `lib/end_join.ts` (`END_JOIN_METERS`, `mayJoinEnd`,
  `STUB_METERS`, `END_AT_METERS`), for the conflation's short-line check and the almost junction
  validator. The conflation's copy had no level test, so it could call a short line on a bridge the
  node of a way below it, which the validator would never join. No line around Albany is like that.
- **The accept action reads a piece's joins from its props.** The inspector used to ask
  `ConflationSystem.getJoins` for them, which read the same props.
- **Words settled** ("Words" in the design doc): sample, not box; a trim is what a join takes off
  a run, and a cut only where one run ends and the next begins; a piece is the data element of a
  run (`ConflationPieceProps`); `_meetsSide` and `_tagsAgree` for the target tests. Left for later:
  `matched` / `unmatched` → `mapped` / `new`, and "class" for the path/road sense of "kind".
- **Also gone:** compatibility code for the join rules table, the debug layer's coverage bar and
  area links (the percentage replaced them on Dec 4), and a few duplicates (`lineLength`,
  `geomTurnAlong`, a lazy wrapper written out three times).
- **Still open:** the join logic left in this system (the joins at a cut, and the short-line check),
  in `knowledge/backlog/conflation.md`.

## 15. No cut within reach of a line's end (Dec 7)

What was left of bug hunt item 9: a line that the user had acted on in full could still keep a
stretch at one end that was never offered. A seeded test that makes random lines beside one or two
OSM sidewalks, and acts on whatever runs are left in random order until there are none (accepting
some, ignoring the rest, already-mapped ones too), left 8 or 9 of every 600 lines like that (three
seeds). Every one was at an end of the line, and under 3 m: an already-mapped end, short, beside a
new run. It was a run of its own until the new run was acted on. Then the line matched the new way
along that run too, and what was left of the end was a sliver: too short to offer, and with no run
beside it to take it in (`absorbSlivers`).

Bryan's rule, from being puzzled by cuts near a line's end before: nothing should be cut within an
end's reach. Now the new run takes such an end in. It's cut and joined at the same place as before,
and the end is the first or last part of what that join trims off, so the way that's added doesn't
change. A first try extended the run to the line's end and let the join trim it: that put the trim
at the point of the run nearest the join, which at the hooked corner of section 9 (the test "a run
joins a junction of the way it was cut at") added a dog-leg back toward the junction.

- The seeded test: 0 of 600 lines left with a gap, on each of the three seeds. It's in the suite
  with 300 lines ("acting on every run of a line"), and fails on the code before (6 lines).
- On the agency sidewalk and crossing data: none of the 810 lines with OSM loaded has such an end before anything is
  accepted. Accepting 336 lines one after another (`bun run accept-chain`, the same lines on both
  builds), 3 lines that an earlier accept had eaten 0.5 to 2.7 m of now arrive whole (walk: 330 →
  331 whole; shuffled: 320 → 322). Every other number, and the issues afterward, are the same.

## 16. A gap is twice as long as an end (Dec 22)

TIGER's Lamar St in Winona, Mississippi, with roads matched at 20 m, was cut 29 m from its end. OSM has
that street, but its last 24 m turn toward the junction, 42° off the TIGER line, and the rule allows 30°. The
stretch that didn't match was 24.2 m long, over the limit of 20 m, with one sample in it. Accepting the
piece would have added a second road beside the one that's there.

Bryan's idea: a stretch should have room for two samples before a line is cut for it, so twice
`sameDist`. Tried on TIGER roads at 10 m and at 20 m (Winona MS, DeKalb IL, Spencer WV, Albany OR: 299
lines), and on 799 ODOT sidewalks around Albany at 4 m. These are the stretches that would no
longer be offered. "Far" ones have a place farther than `sameDist` from any OSM road (or path), in any
direction:

| | No longer offered | Far |
|---|---|---|
| Between two matched runs | 4 | 1, by 0.3 m |
| At an end of a line | 37 | 28 |

The ends are mostly roads and sidewalks that go on past where OSM's stop, which is what the user is looking for. So
the limit is twice as long between two matched runs, and the same as before at an end.

Also tried, for Lamar St: allowing twice the angle in a gap, for the ways that matched on either side of
it. It fixed that line and changed no other. The limit does the same with less.

The accept chain (the 350 new sidewalks nearest the middle of that view of Albany, at 4 m) gave the same
numbers before and after, in both orders.

It was run on TIGER roads too (Dec 23), with the catalog's rules, with the limit at one and at two
sample spacings. (The roads rule is 20 m, but the spacing was 10 m, by the bug in section 17. So the
limits compared here were 10 m and 20 m.) The numbers and the issues were the same with both, in both orders:

| Entirely new roads | Accepted | Whole (walk / shuffled) | Eaten | Vanished | Pairs with a shared node |
|---|---|---|---|---|---|
| Winona MS | 69 | 69 / 68 | 0 / 1 | 0 / 0 | 15 of 16 / 11 of 15 |
| Spencer WV | 46 | 43 / 43 | 1 / 1 | 2 / 2 | 9 of 11 / 9 of 11 |

- *The chain only accepts lines that are entirely new,* and the limit is about lines that match in part.
  So this says that the limit did no harm, not that it helps. Of the lines in view, 4 in Winona and
  2 in Spencer aren't cut any more.
- *The two that vanished are right.* TIGER has those roads twice, with the same shape and two names
  (Batton Dr and Batten Dr, Camelot Dr and Camelot Ln). `gap` counts one of them, but it isn't a hole.
- *The two that were eaten look like the join at a cut* (see section 17): the line lost 13.7 m and 19.3 m next to
  a road accepted earlier, and joined a new node along it, not the end that they share.

## 17. Joins, with roads up to 20 m apart (Dec 23)

Conflation was built on sidewalks matched at 3 or 4 m. TIGER's roads are matched at 20 m, and three
things that were too small to notice at 3 m weren't at 20:

1. **The sample spacing came from all of a dataset's rules,** not the ones that apply to the line. The
   catalog's TIGER Roads has a 20 m rule for roads and a 10 m rule for paths, so its roads were sampled,
   and cut, as if they were paths. (Lamar St was still cut there after section 16.)
2. **A cut joined a new node a few meters from the end of the road** that it should have joined. It only
   looked 3 m around, only for junctions, and only ahead of it.
3. **A short line was already mapped if its end touched a loop** that had just been accepted.

What the first one did, on the 577 TIGER roads in view in Winona MS and Spencer WV:

| Roads cut into pieces | Before | After |
|---|---|---|
| Winona (328) | 58 | 38 |
| Spencer (249) | 68 | 44 |

The accept chain, on entirely new lines, before and after all three:

| | Whole (walk / shuffled) | Eaten | Pairs with a shared node |
|---|---|---|---|
| Winona, before | 69 / 68 of 69 | 0 / 1 | 15 of 16 / 11 of 15 |
| Winona, after | 68 / 68 of 68 | 0 / 0 | 15 of 15 / 14 of 14 |
| Spencer, before | 43 / 43 of 46 | 1 / 1 | 9 of 11 / 9 of 11 |
| Spencer, after | 43 / 42 of 45 | 0 / 1 | 9 of 11 / 9 of 11 |
| ODOT, before | 333 / 331 of 350 | 1 / 2 | 270 of 277 / 269 of 277 |
| ODOT, after | 333 / 331 of 350 | 1 / 2 | 271 of 277 / 269 of 277 |

- *One line fewer in each place* is one that's already mapped now, by the first fix.
- *What got worse:* in Spencer, two roads that touch, 17 m and 34 m long, are accepted 6.9 m apart, from
  the first fix. Charleston Rd still loses the stretch next to a road accepted earlier when they're shuffled,
  24.8 m of it. In ODOT's walk, one 10.6 m sidewalk that was already hidden (`12338_1`) is now a gap: its
  neighbors no longer connect another way.
- *The first fix needs the third.* With only the first, a 16 m road in Winona vanished in the walk.
- *Measured from the cut, or from the point straight across on the way:* first tried from the point
  across. From the cut is simpler to explain and to draw, and changed 1 of the 577 roads (Cemetery Ln, whose
  junction is more than 20 m from the cut).

**The trim moved to when a piece is accepted.** With the cut drawn once, there was still a gap on Pecan
St: 7.4 m between the cut and where the new piece began, that belonged to neither side (see "What's past a join at
a cut" in the design doc for why, and what it does now). To check that only the drawing changed, every new
piece in view was accepted, each on a graph of its own, with the build before and the build after:

| | New pieces | That join at a cut | Drawn longer now | Accepted ways that differ |
|---|---|---|---|---|
| Winona | 94 | 49 | 10, by up to 8.0 m | 0 |
| Spencer | 95 | 63 | 7, by up to 7.2 m | 0 |
| ODOT | 538 | 25 | 11, by up to 4.0 m | 0 |

## 18. No test of their own for lines under 1 m (Dec 23)

A source line under 1 m was matched by distance only, all around, since Oct 19: the ODOT data has lines of
a centimeter, whose heading means nothing. The Clean step has left out lines under 20 cm since Dec 3, so the
rule was only about lines of 20 cm to 1 m (860 of ODOT's 16,451 sidewalks), which do have a heading.

Without it, on ODOT's sidewalks and crossings in four parts of Albany (sidewalks only in one of them):

| | Lines |
|---|---|
| In view | 3,384 |
| Under 1 m | 315 |
| The same result | 287 |
| Already mapped before, new now | 23 |
| Already mapped before, partly now | 5 |

- *About half of the 28* touch a new line that goes on from them: they're the first bit of a new sidewalk
  that branches off a mapped one (`3272_1`, `4376_1`), and the branch now begins where the data does.
- *Most of the others* are scraps between mapped lines (`17192_1`, `11968_1`), now offered as new. There
  were about 1,780 new lines in those views.
- *The accept chain* (350 lines): 333 / 332 whole (333 / 331 before), nothing gone and no gaps in either;
  pairs that share a node 268 of 274 / 267 of 275 (271 of 277 / 269 of 277 before).

## 19. A bend just past the cut (Dec 24)

Devine St in Winona is cut 0.6 m before a bend, 2.7 m from the junction it joins. The bend is further
from the junction than the cut is, so the trim kept it, and the accepted road went from the junction out to the
bend and turned 98° there. Three ways to leave it out were compared with the trim before, on every new
piece in view, each accepted on a graph of its own. *Turns* are the ways' corners of over 60° near a cut, and
*off* is how many ends have a way more than 3 m from the data, past the first new sample.

| | Winona (57 ends at a cut) | Spencer (78) | ODOT (25) |
|---|---|---|---|
| Before | 6 turns, 24 off | 10 turns, 16 off | 1 turn, 0 off |
| From the join to the line's next point after the first new sample | 0 turns, 29 off | 2 turns, 33 off | 0 turns, 0 off |
| From the join to that sample, always | 16 turns, 10 off | 16 turns, 15 off | 4 turns, 0 off |
| From the join to that sample, if a point was left out (built) | 3 turns, 24 off | 7 turns, 16 off | 0 turns, 0 off |

- *The next point* lost real bends: Burton Dr's corner, 16 m of it.
- *Always* put a new corner in roads that had none: 85° on Pecan Ln, whose join is 19 m to the side.
- *What was built* changes 21, 39 and 7 ends. None is further from the data than before. The corners that are left
  are where the join is well to the side of the line (11 m on Williams Dr, 19 m on Burton Dr).

## 20. No rule of its own for the joins of lines under 1 m (Dec 24)

An end doesn't join a way that runs along the line. For a line under 1 m the angle wasn't checked, so any way
in reach counted as running along it, also one straight ahead. Of 318 ODOT lines under 1 m in four views of
Albany, 18 come out differently without that rule: 7 join something that they didn't, 8 are already mapped,
and 3 join at another place (one of them, `8524_1`, no longer moves the end of an OSM sidewalk by 1.4 m). Of
79,222 highways in OSM data from about 20 places, 5 are under 1 m with a loose end, and none has a warning
with or without the rule.

On its own that made something else worse. When a line's first bit was accepted before the next piece of it,
the bit now reached past the start of that piece, to the sidewalk that it joined. In 4 of 7 such places the piece
joined the bit's far end, and lay on top of it. Bryan saw why: the piece's end is on the bit, so its sample
should have matched, and the piece should have been cut there. The sample didn't match, because the bit
ended before the 1 m where `TOUCH_METERS` looks. Two changes: look halfway to the way's end if it's nearer than
that, and don't let a match under 1 m take in a longer leftover.

The accept chains, with the same lines (walk / shuffled):

| | Whole, before | Whole, after | Pairs sharing a node, before | After | Issues, before | After |
|---|---|---|---|---|---|---|
| Albany, west (210 lines) | 198 / 203 | 200 / 205 | 126 of 129 / 134 of 136 | 128 of 131 / 136 of 138 | 48 / 51 | 46 / 49 |
| Albany, round (348) | 311 / 305 | 312 / 306 | 233 of 240 / 216 of 224 | 236 of 243 / 217 of 225 | 51 / 54 | 51 / 53 |
| Albany (350) | 333 / 331 | 333 / 331 | 271 of 277 / 269 of 277 | the same | 82 / 81 | 82 / 81 |
| Winona (68) and Spencer (45) | 68 / 68, 43 / 42 | the same | the same | the same | 30, 14 | the same |

- *Nothing gone, doubled or looped* in any of them.
- *Before anything is accepted*, no line of the 577 in Winona and Spencer comes out differently. Of the 3,450
  in the four Albany views, 30 do: 8 are already mapped (above), 10 match at an end sample that didn't, with the
  same result, and 12 short ones (0.5 to 3.4 m) that were hidden are offered. Those 12 are the second change: less
  than 1 m of them is mapped, and the rest goes on past the end of an OSM sidewalk.
- *One of the 12* (`8023_1`) was accepted with its first node twice: its only new sample is its first point, and
  the trim added a point there. Fixed in `trimToJoins`.
