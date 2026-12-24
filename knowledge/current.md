# Current Work

## Fotoshi preview branch
Native photo-provider work for [Fotoshi integration #14](https://github.com/bhousel/Rapid/issues/14).
The [integration design](../design/fotoshi-integration.md) compares Mapillary's iD/Rapid boundaries,
records the feature inventory and the native host adapters. The viewer now reuses
the hosted iD presentation for photos, OCR, and review-only suggestions.
The hosted preview is available for integration review before merge or release.
The editor uses the stable Fotoshi-owned gateway at `editors.fotoshi.com`;
gateway source and tests live in the Fotoshi API repository, not this branch.
Read/OCR quotas and credentials remain server-side. The viewer bridge is type
checked and translations use one normal namespace. Lifecycle tests cover Escape,
independent map selection, and relocalization while preserving OCR text.

## Panoramax
Panoramax is a photo layer (`design/panoramax.md`, PR #20, merged Dec 9): sequences and
photos from its catalog's vector tiles, a viewer for flat and 360° photos, stepping along a
sequence. To adjust once the ticket in Azure DevOps can be read.

## Active: vector tiles and Overture (`vt_and_overture_fixes`)
Started Dec 9, for conflation: Overture data that can be matched and accepted. It grew into the
data mapping's redesign, which Overture needed. In PR #21 (opened Dec 24), not merged.
- **Vector tiles** ([`design/vector-tiles.md`](../design/vector-tiles.md), steps 1 to 6 and 8, Dec 10–11):
  pieces that tile edges cut are merged, Overture's features are assembled and named by GERS ID, a
  feature knows when it's complete (conflation waits, and loads the tiles it's missing), and tiles
  are fetched, decoded and prepared in a worker. Left: an ID field and a top zoom for a user's own
  source (steps 7 and 9), and stitching lines for sources without stable IDs (the `it.failing` test).
- **The data mapping** ([`design/transform.md`](../design/transform.md), Dec 10–12): rules are CEL
  formulas (`Expression`, `@marcbachmann/cel-js`) over named maps (`source`, `tags`, `candidate`),
  lookup tables that datasets share (`RapidLookupTable`, owned by `RapidSystem`), Match rules as one
  formula, Clean rows that leave features out, and Overture's own mappings.
- **The Formula Editor** (Dec 13–18): one editor for every formula (`UiRapidFormulaEditor`), with
  Environment, a Test Result, and Formula Help made from cel.dev's docs (`data/formula_help.json5`).
- **Dec 18:** `Expression.conjuncts()` keeps each part's brackets; a saved lookup table can be
  renamed across the user's datasets, and one another dataset uses can't be deleted; Overture's
  datasets are matched against OSM by default; and a frame no longer waits for matching
  (`conflation.resultSoon()`, "A frame doesn't wait for matching" in `conflation-system.md`).
- **Dec 19–21:** Test Result counts what a formula hits in every loaded feature; Line Splitting is
  one switch for every field with values for stretches (not `sources`); the Clean step keeps the
  features its saved rules excluded, without their shapes, so an exclude rule's count doesn't drop
  to 0 when the screen is opened again; each card of rules says how its rules run; and a lookup
  table's value is written as a JSON map, `{ "key": "value" }`, so it plainly gives several tags.
  A new dataset has no Match rules: links add the ones for addresses, footways, roads
  and buildings, and the services' datasets come with theirs (`matchRulesFor`).
- **Dec 22:** the user can add layers of any public ArcGIS server as a dataset ("The user's own ArcGIS
  server" in `design/rapid-system.md`). Tried with the Census Bureau's TIGER roads, for a demo.
  The Rapid inspector shows a feature's `source` and `tags` as the Formula Editor's Environment does.
- **Dec 22:** the catalog has datasets of Rapid's own: TIGER Roads, NHD (two) and NAD+ ("The datasets that
  Rapid ships" in `design/rapid-system.md`). PMTiles archives can be datasets, from an asset file only.
  More candidates are in `backlog/datasets.md`.
- **Dec 23:** the Clean step works for data from ArcGIS servers, and `RapidDataset.managedBy` says which
  datasets have locked parts ("What the user can change" in `design/rapid-system.md`).
- **Dec 23:** joins for roads matched at 20 m, and a piece is trimmed to its joins when it's accepted, not
  when it's matched; lines under 1 m are matched and joined like any other (sections 17 to 20 of
  `design/conflation-system-log.md`).
- **Open:** review the place category table (a first pass by Claude), access and oneway, street
  addresses, a limit on `matches()`. Roads load the OSM data along each whole road, and places
  rarely match ("What completing features costs" in `vector-tiles.md`).
- **Next, on `cel_filters`** (branched from this one before Dec 18's work, so it needs a rebase,
  and its note in `backlog/editing.md` still calls the `conjuncts()` bug open): filters written as
  formulas, so users can write their own. Evaluated and measured, not built (section 7 of
  `design/filter-system.md`, on that branch).

## `main`
`conflation-system` merged into `main` (PR #7, Nov 16), for testers. The version is 3.0.0-pre.5
(Dec 7, `package.json` and `Context.ts`); no tag yet. pre.4 is on TDEI's dev and stage environments;
pre.5 is to go there next. After pre.5 (Dec 7): the data mapping, tuning the conflation rules, and
more kinds of source data. Photo providers (Panoramax, Fotoshi) are for pre.6. Follow-ups from the
release check are in `backlog/follow-ups.md`.

## Conflation (`ConflationSystem`)
Top priority. Design: [`design/conflation-system.md`](../design/conflation-system.md), with
[`design/dataset-flow.md`](../design/dataset-flow.md) for the whole flow of a dataset. Guiding use
case: *accept the part of the sidewalk that is missing, and join it to the part that exists.* What's
done is in `completed.md` (December 2026). Measure a change to matching or joining with
`bun run accept-chain` (AGENTS.md).
- **Deferred** (Bryan, Dec 2): a preview of what an accept will do ("Conflation: preview what an
  accept will do" in `backlog/conflation.md`). Other "bring your own data" features first.
- **Open, for Bryan:** the 10 ends in 349 lines that stop short of a road (left to the Issues pane
  for now); what else Filter filters; require a data mapping or only warn.
- **Settings UI, still to do:** live tuning ("Rapid dataset UI: live tuning" in `backlog/conflation.md`).
  No counts in the flow chart's boxes (Bryan, Dec 3).
- **Points:** places with addresses, and address spelling (Open Questions in the design doc).
- More demo feedback is expected; likely requests are in `backlog/conflation.md`
  ("Conflation: what JOSM users will ask for"). Known bugs: none.

## What an edit records (`EditSystem`)
Design: [`design/edit-system.md`](../design/edit-system.md). Steps 2–5 done. Step 6 (edits that use
external data on OSM features) is in `backlog/editing.md`. PR #5's `EditSystem.dataVersion` fits here; not landed. Its author
is trying pre.4 against PR #5 first (Nov 30).

## Rendering
Nothing is active. How the renderer works is in [`design/graphics-system.md`](../design/graphics-system.md);
what's left is under "Weak hardware: what's left" and "Pixi rendering follow-ups" in
`backlog/rendering.md` (startup time first: "Startup" in `backlog/architecture.md`).
- **Planned** (Bryan, Nov 25): a scene per view, with the minimap as one and the turn restriction
  editor back ([`design/scene.md`](../design/scene.md) section 4).
- **On hold** (Bryan, Nov 24): how many hidden features are kept (147 MB after 50 pans in Bellevue).
- **Waiting on Pixi:** pixijs#12437 (every `LineMesh` is always batched until it's fixed).

## Dependencies, still to do (from the Nov checkups)
- **`bunfig.toml`'s `minimumReleaseAgeExcludes`**: country-coder, location-conflation and
  name-suggestion-index are past the 3-day window and can come off the list; check `@rapid-sdk` too.
- **Road fields that are `directionalCombo`** in tagging schema 6.19 (`sidewalk`, `cycleway`,
  parking) are dropped, on purpose (`decisions/tooling.md`, "id-tagging-schema at the minimum").
- **Hold:** cldr 49 (drops 109 locales' native names in `languages.json`).
- **`bun audit`:** postcss 5 via `postcss-selector-prepend` (build-only, reads only our CSS);
  `postcss-prefix-selector` or a few lines in `scripts/build_css.ts` would replace it.
- **CI:** `build` and `e2e` run on pushes and PRs to `main`; `deploy` and `pages` are disabled by
  hand and left so (Bryan, Nov 18). `RELEASE.md` still describes Facebook's release flow.
- **Old branches** on the fork to look at: `overture_sidebar`, `release` (2.5.x), `upstream`.
