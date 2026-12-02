# Current Work

## `main`
`conflation-system` merged into `main` (PR #7, Nov 16), for testers, before the multiselection design
(`backlog.md`). The version is 3.0.0-pre.4 (Nov 18, `package.json` and `Context.ts`); no tag yet.
Since Nov 30, pre.4 (with PR #15) is on TDEI's dev and stage environments, where testers use it.
Follow-ups from the release check are in `backlog.md`.

## Active: dependency upgrades (from the Nov 18 and Nov 20 checkups)
Landed (see `completed.md`): the first batch, CDN pins from `package.json`, maplibre-gl 6, the e2e tests,
pixi.js 8.23, Bryan's own packages (country-coder 6, location-conflation 4, osm-community-index 7,
node-diff3 4, osm-auth 4), and id-tagging-schema 7.3 with name-suggestion-index 9 (Bryan, Nov 22;
pinhead stays at 15). Careful with `cloc`: its real versions end in `-cloc`, so `bun update`
"upgrades" `2.12.0-cloc` to a 2022 `2.11.0`.

Still to do:
- **`bunfig.toml`'s `minimumReleaseAgeExcludes`**: country-coder, location-conflation and
  name-suggestion-index (9, Nov 22) are past the 3-day window now and can come off the list; check
  the `@rapid-sdk` packages too.
- **Road fields dropped since the CDN pins: left as is on purpose** (Bryan, Nov 30; `decisions/tooling.md`,
  "id-tagging-schema at the minimum"). Tagging schema 6.19.2's `sidewalk`, `cycleway`,
  `parking/side/parking` and `parking/side/orientation` are `directionalCombo`, which Rapid doesn't
  support (Rapid's `UiFieldCycleway` is the old one). `SchemaSystem` drops them, with an "Unable to
  resolve referenced fieldID" warning. Also unsupported in 6.19: `date` (5 fields) and `colour` (3).
- **Hold:** cldr 49 (drops 109 locales, e.g. `dv`, `nv`, `pap`, `skr` lose native names in `languages.json`).
- **Left in `bun audit`:** postcss 5 via `postcss-selector-prepend` (2 high, 4 moderate; build-only, and
  it reads only our own CSS). That package hasn't changed since 2022; `postcss-prefix-selector` (postcss 8)
  or a few lines of our own in `scripts/build_css.ts` would replace it. Dependabot alerts are off for the repo.
- **CI:** `build` and `e2e` run on pushes and PRs to `main`. `deploy` and `pages` are disabled by hand in
  the Actions UI; `deploy.yml` still has Bun 1.3.6, a plain `bun install`, and Facebook's AWS role and S3
  bucket. Left as is on purpose (Bryan, Nov 18): it won't work, and that's fine for now.
- **Old branches:** `overture_sidebar` (Dec 2024, unmerged), `release` (2.5.x) and `upstream` (Jul 2025)
  on the fork are left to look at. `esm-deps` (local) is merged.
- **`RELEASE.md`** still describes Facebook's release flow (`deploy.yml`, facebook/Rapid links).

## Rendering: what's next
`pixi-8.23` (PR #10), `label-avoids` (PR #11), `linebuilder_refactor` (PR #12), `graphics-sharpen`
(PR #13, Nov 25) and `weak-hardware` (PR #15, Nov 28) are merged (`completed.md`). What's left from
the weak-hardware work is under "Weak hardware: what's left" in `backlog.md`; startup time is first. How the renderer works is in
[`design/graphics-system.md`](../design/graphics-system.md), and the measurements and plans behind it in
[`design/graphics-system-log.md`](../design/graphics-system-log.md). What's left is under "Pixi rendering
follow-ups" in `backlog.md`, for Bryan to pick. Nothing is active.
- **Planned, for later** (Bryan, Nov 25): a scene per view, with the minimap as one and the turn
  restriction editor back, then the main map off `multiView` ([`design/scene.md`](../design/scene.md)
  section 4).
- **On hold** (Bryan, Nov 24): how many hidden features are kept (147 MB after 50 pans in Bellevue).
  Making features makes more garbage than destroying them (the log's section 20).
- **Waiting on Pixi:** pixijs#12437 (every `LineMesh` is always batched until it's fixed).
- `renderer=canvas` is blank since the lines became meshes, and stays that way (`quirks.md`).

## Active: matching third-party data against OSM (`ConflationSystem`)
Top priority, picked up again Nov 30 after the rendering work, starting with the known bugs. Design:
[`design/conflation-system.md`](../design/conflation-system.md) (Steps 1–6 first version done; the doc
awaits Bryan's final review). Guiding use case: *accept the part of the sidewalk
that is missing, and join it to the part that exists.*
- **Step 6, Conflation Settings UI, still to do:** per-side `props` editing, live counts, live tuning
  (see "Rapid dataset UI: live tuning" in `backlog.md`), and even column widths in the rules table.
- **Known bugs:** all six from the second bug hunt are fixed on `conflation-followups` (items 6, 8, 9,
  23, 24, 25). A rare remnant of 9 is left, under "Known bugs" in the design doc.
- **Default rule needs the same `highway`** (Nov 30, `conflation-followups`), and the same kind of
  thing (next item). What a line end may join has rules of its own since Dec 2 (below).
- **The angle test at corners** (Nov 30, `conflation-followups`): where a line turns by more than
  `sameAngle`, targets are compared with its own segments, not its blurred heading; ends keep the
  heading. Measured on 4,633 Albany lines (design doc, "Where the line turns a corner").
- **A line end joins a junction in reach before a closer way** (Nov 30, `conflation-followups`).
- **A way doesn't reach past its own end, and stubs are under 1 m** (Nov 30, `conflation-followups`).
  Accepting 350 new lines one after another, 95% now arrive whole (42% before). What's left is in the
  design doc's Open Questions ("Accepting line after line: what's left"). The stress test that measured
  it is `bun run accept-chain` (Dec 1): run it before and after any change to matching or joining
  (`--out` the first run, `--lines-from` it in the second, so both accept the same lines).
- **Joins and absorbing, from the same stress test** (Nov 30, `conflation-followups`): a short new
  stretch is measured between its boundaries, not its samples; the two joins of a line can't use up
  the line between them (13 of 350 accepts had added nothing); a way's end within 1 m counts like a
  junction. "Ends only join what's ahead" was measured and not done (design doc, "Accepting and
  joining").
- **A hub connector is its junction, and what a join cuts off is shown** (Dec 1,
  `conflation-followups`): a short line that passes one junction with both ends in reach of it is
  already mapped (ODOT `6000_1`). A run carries the stretches its joins cut off; with "show already
  mapped" on they're drawn, so all of every line is visible, and the debug view marks the cut.
- **A target is the same where it's beside the line** (Dec 1, `conflation-followups`): each sample
  looks across the line (a perpendicular, `sameDist` to each side), not all around it. A circle
  reached ahead of a line's end, so a way the line was about to meet cut its last meters off as
  already mapped (Marion Street, Albany). Accept chain, same 349 lines: whole 318 → 325, eaten
  12 → 7 (design doc, "beside the line").
- **A line end joins the node it's heading for** (Dec 1, `conflation-followups`): of the nodes in
  reach, the nearest, counted further the more it's off the end's heading. A junction no longer wins
  outright (ODOT `6011_1` joined a kerb past the corner vertex it ends at). A plain vertex still has
  to be about as near as the point straight across. And two joins on one segment of a way, with the
  line beside it, don't both stand: that was accepted as a second way along the segment (design doc,
  "Accepting and joining"; the accept chain counts these as `doubled`).
- **Autoconnect leaves the ends of a conflated dataset's lines alone, and poweruser features need
  poweruser mode** (Dec 1, `conflation-followups`): most of what accepting line after line still
  got wrong was the accept action's almost-junction fix, not a join (it moves a free end up to 5 m
  onto any highway: a sidewalk's end into the street at 13th Avenue SE and Jackson Street SE).
  It's left out when conflation is on for the dataset; the crossing nodes are kept. It was also
  running with poweruser mode off: nothing moved the `poweruser.*` settings away any more. Code
  now asks `rapid.isPoweruserFeatureEnabled()` (design docs: conflation "Accepting line after
  line", rapid-system "Decisions").
- **At a cut, a junction of the matched way comes before a new node** (Dec 1,
  `conflation-followups`): this is what the hooked ends needed. A sidewalk that turns a corner
  beside a crossing's first meters is cut there (those meters are the crossing's, rightly), and
  the rest joined a new node on the crossing 1.1 m from where the crossing meets the mapped
  sidewalk (ODOT `5995_1`). Now it joins that junction: 7 joins of 571 around Albany. The other
  idea, counting a sibling kind only where the two cover most of each other, was measured and not
  done (design doc, "Accepting and joining").
- **A sample looks straight across the segment it's on** (Dec 1, `conflation-followups`), and where
  the line is bendy (its segments' directions differ by more than `sameAngle` within 1.5 m) a target
  may be twice `sameAngle` off. No more direction averaged over a window, which made a line that
  ends in a short hook look across a diagonal. Measured against four other variants (design doc,
  "A sample looks across the segment it's on"). Open: a line around the outside of a mapped corner,
  more than 1.5 m out, gets a new piece at the corner (Open Questions).
- **The same kind of thing, from the presets** (Dec 1, `conflation-followups`): a rule's
  `samePreset` compares the preset the source would match once accepted (data mapping, then
  `matchTags`) with the target's. Forms of the same preset are the same kind, so a sidewalk, a
  crossing and a plain footway all are, and a path isn't; a feature that only a generic preset
  matches is no kind. Matching only, not joining. On by default, and a "Same Kind" checkbox in the
  rules table (rules saved before this don't have it: tick it, or Restore Defaults). **It changes
  nothing in Albany**: the stricter reading (a sidewalk isn't a crossing) was measured first, and
  offered 172 stretches along crossings that OSM has. Where it's heading is a dataset with a schema
  of its own, with Overture Places as the test (design doc, "What kind of thing a feature is").
- **What matching costs** (Dec 1, `conflation-followups`, profiled on the M4 and a Surface, which
  is 4 to 5 times slower at the same work): every edit and every arriving OSM tile flushed every
  result, and the lines in view were all matched again. An edit at zoom 16.6 stopped the Surface
  for 0.3 s, and panning to an unloaded area matched each line 5 times. A pass is also quicker
  than it was (96 → 56 ms, same results). Numbers: design doc, "What matching costs".
- **Only the results near a change are worked out again** (Dec 1, `conflation-followups`): changes
  are noted on a grid of 27 m cells, all along each way that changed or arrived, and a result is
  stale if a cell it depends on changed since (design doc, "Caching and invalidation"). And a line
  isn't matched until its tiles' data is merged into the editor, not only downloaded: the editor
  records each tile in the spatial system when its merge is done (`editor_base-tiles`,
  `EditSystem.isDataMergedAt`, which the operations ask too before they're enabled). After: an edit at zoom 16.6 costs the Surface 4 ms of matching
  (was 283), an accept works 5 results out again (was 1,100), and a line is matched once while
  its area loads. Left: a tile's lines are all matched in the frame it arrives.
- **Seeing what conflation does** (Nov 30, redrawn Dec 1): the debug layer shows a line across each
  sample as far as it looks, a circle at each line end that looks for a join, cuts and joins; the
  Debugging card (⌘⇧D) turns it on, with a legend. Nothing is drawn for what the user accepted or
  ignored. For tuning rules
  in the browser, and for showing the team and stakeholders how matching works.
- **Joining** (Dec 2, `conflation-followups`; `design/dataset-flow.md` draws the whole flow of a
  dataset through Rapid, with Join as a stage of its own). A dataset has two switches,
  `conflation.joinEnds` and `joinCrossings`, both on by default, and doesn't say what may connect
  to what. Ends: a line that's walked on joins lines that are walked on, a road joins roads,
  within 3 m (constants in `ConflationSystem`, lists from `osm_rulesets.json5`, so nothing joins
  without a schema); an end doesn't join a way that the line runs along (`waysAlong`). Crossings:
  the crossing ways validator's own fix, on accept, for every crossing it can fix. `accept-chain`
  counts the issues that the accepts leave: 197 → 103 on the 349 lines (crossing ways 71 → 1).
  A table of join rules per dataset was built and removed the same day: its crossing rows filtered
  nothing, and only its default end rules worked (design doc, "Joining"). The Match table edits a
  side's conditions as text (`PropMatcher.conditionsToText` / `conditionsFromText`).
  **The Dataset Settings screen is a flow chart** (Dec 2, from Bryan's mockup; "The settings screen
  follows the flow" in `design/dataset-flow.md`): boxes Source → Transform → Match → Filter →
  Accept, one panel at a time under them, each with help text. One component per part
  (`UiRapidDatasetSettings`, `…Flow`, `…Step` and the five steps, `UiRapidRulesTable`). The UI says
  Transform for the data mapping and Match for conflation; the code keeps its names. Bryan
  approved it as built (Dec 2), with Source as a box (his mockup had the details above the chart,
  too tall for a 720 px window). Accept is the two switches. Still open: what else Filter filters.
  **Validators take options** (Dec 2): `validateX(context, options)`, plain numbers, fixed when
  the validator is made (`design/validation-system.md`, "Options"). `ValidationSystem` makes
  `unsquare_way` with the user's threshold, and again when the setting changes.
  **The almost-junction validator joins the ends of an accepted line** (Dec 2; step 3 of
  "Joining, what's next" in the conflation doc, with a table of each piece measured). It finds
  what an end connects to with the conflation's finder, now shared (`lib/end_join.ts`,
  `findEndJoin`), for mappers' own lines too: 3 m all around, a node before a new one, a trim of
  what's past the join, and no more looking straight ahead. Accepting passes `sameKind` (a path
  joins paths, a road joins roads) and runs it for the ways around the new one too. The chain is
  the built one line for line (331/2/1 walk, 328/2/8 shuffled), with fewer issues left (98/95
  for 103/101; almost junctions 16 → 9). Only the nearer end of a short way connects to a spot
  that both its ends reach (ODOT `7860_1`).
  Not shown before accepting anymore: the trim at a line's ends, and the debug view's dots there.
  **Next (step 4):** take out the conflation's own end joins, which are still there behind
  `ConflationSystem.endJoinsBy = 'conflation'` (and most of its tests ask about joins that way).
  The conflation keeps calling the finder to tell that a short line is a node already there.
  Open: lines of a few centimeters as bad input to throw out (Bryan, not decided); the 10 ends
  in 349 lines that stop short of a road (left to the Issues pane); a dry run to show what an
  accept will do.
- **Open questions** (in the doc): require a data mapping or only warn; lock `isID` once the user has
  acted on a dataset (`design/rapid-system.md`).
- Stable IDs and acted ranges haven't been tried in the browser yet.
- A real short stub next to a matching sidewalk now counts as already mapped (side effect of Step 5b).
- More demo feedback expected as people use it; likely requests are in `backlog.md` ("Conflation: what
  JOSM users will ask for").

## Active: what an edit records (`EditSystem`)
Design: [`design/edit-system.md`](../design/edit-system.md). Steps 2–5 done. Next: step 6 (edits that use
external data on OSM features), after the conflation bugs. PR #5's `EditSystem.dataVersion` fits here
(the "did data change?" question); not landed. Its author is trying pre.4 against PR #5 first (Nov 30).
