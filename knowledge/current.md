# Current Work

## Panoramax
Panoramax is a photo layer (`design/panoramax.md`, PR #20, merged Dec 9): sequences and
photos from its catalog's vector tiles, a viewer for flat and 360° photos, stepping along a
sequence. To adjust once the ticket in Azure DevOps can be read.

## Active: vector tiles and Overture (`vt_and_overture_fixes`)
Started Dec 9, for conflation: Overture data that can be matched and accepted. It grew into the
data mapping's redesign, which Overture needed. Not merged yet; no pull request yet.
- **Vector tiles** ([`design/vector-tiles.md`](../design/vector-tiles.md), steps 1 to 6 and 8, Dec 10–11):
  pieces that tile edges cut are merged (three bugs fixed), Overture's features are assembled and
  named by GERS ID, one cache for a source with an ID field and a top zoom, a feature knows when
  it's complete (conflation waits, and loads the tiles it's missing), and tiles are fetched, decoded
  and prepared in a worker. Left: an ID field and a top zoom for a user's own source (steps 7 and
  9), and stitching lines for sources without stable IDs (the `it.failing` test).
- **The data mapping** ([`design/transform.md`](../design/transform.md), all seven steps, Dec 10–12):
  rules are CEL formulas (`Expression`, `@marcbachmann/cel-js`) that read named maps (`source`,
  `tags`, `candidate`), lookup tables that datasets share (`RapidLookupTable`, owned by
  `RapidSystem`), Match rules as one formula, Clean rows that leave features out and cut lines by
  stretch, and Overture's own mappings, shown in the Rapid inspector with accept.
- **The Formula Editor** (Dec 13–18): every formula is written in one editor
  (`UiRapidFormulaEditor`), with Source Data beside it, a Test Result, and Formula Help made from
  cel.dev's docs (`data/formula_help.json5`). `has()` means "there, and not null".
- **Dec 18, before the pull request:** `Expression.conjuncts()` gives each part with its brackets
  (a Match rule with a `!(…)` part matched nothing); a saved lookup table can be renamed, in every
  dataset of the user's that uses it, and one that another dataset uses can't be deleted; Overture's
  datasets are matched against OSM by default; and a frame no longer waits for matching. The Rapid
  layer asks with `conflation.resultSoon()`: a few results are computed at once, the rest a slice
  of a tick at a time (all three Overture datasets in downtown Seattle: the most matching in one
  tick went from 3.6 s to 20 ms; "A frame doesn't wait for matching" in `conflation-system.md`).
- **Open:** review the place category table (a first pass by Claude), access and oneway, street
  addresses, a limit on `matches()`. Roads load the OSM data along each whole road, and places
  rarely match ("What completing features costs" in `vector-tiles.md`).
- **Next, on `cel_filters`** (branched from this one): filters written as formulas, so users can
  write their own. Evaluated and measured, not built (section 7 of `design/filter-system.md`, on
  that branch).

## `main`
`conflation-system` merged into `main` (PR #7, Nov 16), for testers, before the multiselection design
(`backlog/editing.md`). The version is 3.0.0-pre.5 (Dec 7, `package.json` and `Context.ts`); no tag yet.
Since Nov 30, pre.4 (with PR #15) is on TDEI's dev and stage environments, where testers use it; pre.5
(with PR #19) is to go there next. What comes after pre.5 (Dec 7): the
data mapping, tuning the conflation rules (step 6 below), and more kinds of source data. Photo providers
(Panoramax, Fotoshi) are for pre.6. Counts with next/previous, and batch accept, aren't asked for yet.
Follow-ups from the release check are in `backlog/follow-ups.md`.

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
the weak-hardware work is under "Weak hardware: what's left" in `backlog/rendering.md`; startup time is first
(measured again Dec 4: "Startup" in `backlog/architecture.md`). How the renderer works is in
[`design/graphics-system.md`](../design/graphics-system.md), and the measurements and plans behind it in
[`design/graphics-system-log.md`](../design/graphics-system-log.md). What's left is under "Pixi rendering
follow-ups" in `backlog/rendering.md`, for Bryan to pick. Nothing is active.
- **Planned, for later** (Bryan, Nov 25): a scene per view, with the minimap as one and the turn
  restriction editor back, then the main map off `multiView` ([`design/scene.md`](../design/scene.md)
  section 4).
- **On hold** (Bryan, Nov 24): how many hidden features are kept (147 MB after 50 pans in Bellevue).
  Making features makes more garbage than destroying them (the log's section 20).
- **Waiting on Pixi:** pixijs#12437 (every `LineMesh` is always batched until it's fixed).
- `renderer=canvas` is blank since the lines became meshes, and stays that way (`quirks.md`).

## Active: matching third-party data against OSM (`ConflationSystem`)
Top priority. Design: [`design/conflation-system.md`](../design/conflation-system.md), with
[`design/dataset-flow.md`](../design/dataset-flow.md) for the whole flow of a dataset. Guiding use
case: *accept the part of the sidewalk that is missing, and join it to the part that exists.*
Everything from Nov 30 to Dec 5 was PR #19 (`conflation-followups`, 82 commits, merged Dec 5). Dec 4
went to big datasets and startup: streaming a file in a worker, memory, loading only where the map
is, NSI in idle tasks, and retrying a lost startup request. Dec 5: a sharpen pass made it simpler
and settled its words ("Words" in the design doc). What's done is in `completed.md` (December 2026).
- **Where it is:** the validators join an accepted line (almost junction at its ends, crossing
  ways where it crosses), for every dataset, matched or not, by its two switches. The conflation
  only matches, and says what a run joins at a cut. The poweruser autoconnect is retired (Dec 2).
  Buildings and points are matched too (Dec 3). Left open for points: places with addresses, and
  address spelling (Open Questions in `design/conflation-system.md`).
  A Clean step comes before Transform (Dec 3, `design/dataset-flow.md` "Clean"): by default points
  closer than 10 cm are merged, and lines under 20 cm and areas under 400 cm² are left out.
  The measurement card measures features of datasets and custom data layers too (Dec 3).
  Decided Dec 3: accepting an already-mapped line (a duplicate) is allowed; the ODOT sidewalks have
  the shared-path rule (`highway=var(path_highway_values) & foot!=no`, 53 of 2,285 lines change).
  The debug view was reworked the same day: rings for points, no dots at line samples or on points.
  Matching MapWithAI's datasets is in `backlog/conflation.md`, not to chase (Meta may shut the roads service).
  Measure any change to matching or joining with `bun run accept-chain` (AGENTS.md; `--out` the
  first run, `--lines-from` it in the second).
- **Deferred** (Bryan, Dec 2): a preview of what an accept will do, built as a dry run of the
  accept itself. Other "bring your own data" features first. Design in `backlog/conflation.md`, "Conflation:
  preview what an accept will do".
- **Open, for Bryan:** the 10 ends in 349 lines that stop short of a road (the accept doesn't join
  a path to a road, `sameKind`; left to the Issues pane for now); what else Filter filters.
- **Step 6, settings UI, still to do:** live tuning (see "Rapid dataset UI: live tuning" in
  `backlog/conflation.md`). No counts in the flow chart's boxes (Bryan, Dec 3: they'd change with
  what OSM data is loaded; `design/dataset-flow.md`).
- **Known bugs:** none (the last, a sliver at a line's end, was fixed Dec 7: "No cut within reach of a line's end").
- **Open questions** (in the doc): require a data mapping or only warn. (The ID field is settled:
  picked when a dataset is added, then read-only; `design/rapid-system.md`.) Acted ranges survive a reload and
  a restored session (Bryan by hand, and an e2e test, Dec 7). More demo feedback is expected; likely requests are in `backlog/conflation.md`
  ("Conflation: what JOSM users will ask for").

## Active: what an edit records (`EditSystem`)
Design: [`design/edit-system.md`](../design/edit-system.md). Steps 2–5 done. Next: step 6 (edits that use
external data on OSM features), after the conflation bugs. PR #5's `EditSystem.dataVersion` fits here
(the "did data change?" question); not landed. Its author is trying pre.4 against PR #5 first (Nov 30).
