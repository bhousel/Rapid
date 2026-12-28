# Current Work

## Panoramax
Merged (PR #20, `design/panoramax.md`). To adjust once the ticket in Azure DevOps can be read.

## Vector tiles, Overture and the data mapping: what's left
Merged Dec 24 (PR #21; summary in `completed.md`). Designs: [`design/vector-tiles.md`](../design/vector-tiles.md),
[`design/transform.md`](../design/transform.md) and [`design/rapid-system.md`](../design/rapid-system.md).
- **Vector tiles:** an ID field and a top zoom for a user's own source (steps 7 and 9), and stitching
  lines for sources without stable IDs (the `it.failing` test).
- **More datasets for the catalog:** candidates are in `backlog/datasets.md`.
- **Open:** review the place category table (a first pass by Claude), access and oneway, street
  addresses, a limit on `matches()`. Roads load the OSM data along each whole road, and places
  rarely match ("What completing features costs" in `vector-tiles.md`).

## Active: custom filters, written as formulas (`cel_filters`)
Every map filter is a formula that users can change or delete, and they can add their own, in the Formula Editor.
"Restore defaults" brings Rapid's 16 back. A filter that's off hides everything it matches. Design and what's decided:
[`design/filter-system.md`](../design/filter-system.md) section 7. It's all built (Dec 27).
Measured in dense cities (Dec 27, "Measured again, as built" there): the formulas cost about what the matchers did.
Changing a filter no longer draws the whole OSM layer again (Dec 28), so it costs what a redraw does.
Also a range of levels and layers to show, in a section of its own (Dec 28, section 8 there). Next, in the same PR: a
range of dates (`start_date`, `end_date`), designed for OpenHistoricalMap's needs too.
Maybe: a "show only this" action (`backlog/editing.md`).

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
  name-suggestion-index are past the 3-day window and can come off the list.
- **Road fields that are `directionalCombo`** in tagging schema 6.19 (`sidewalk`, `cycleway`,
  parking) are dropped, on purpose (`decisions/tooling.md`, "id-tagging-schema at the minimum").
- **Hold:** cldr 49 (drops 109 locales' native names in `languages.json`).
- **`bun audit`:** postcss 5 via `postcss-selector-prepend` (build-only, reads only our CSS);
  `postcss-prefix-selector` or a few lines in `scripts/build_css.ts` would replace it.
- **CI:** `build` and `e2e` run on pushes and PRs to `main`; `deploy` and `pages` are disabled by
  hand and left so (Bryan, Nov 18). `RELEASE.md` still describes Facebook's release flow.
- **Old branches** on the fork to look at: `overture_sidebar`, `release` (2.5.x), `upstream`.
