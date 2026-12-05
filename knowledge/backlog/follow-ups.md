# Backlog: Smaller follow-ups

Small items that don't belong to a bigger topic yet, and what the pre.4 release check left. Items planned but not yet started.

## Smaller follow-ups (moved from `current.md`, Nov 2026)
- **Validator tests:** one `it.skip` is left in `almost_junction.test.js` ("horizontal and tilted road").
  See `design/validation-system.md` for the rest.
- **Stored-files management UI** (`DatabaseSystem` Phase 4 design): list stored files with sizes so users
  can free space when `canStoreAsync()` says no. Only `UiRapidAddDataset` calls `canStoreAsync` today.
- **Custom-data consumer ownership**: move the `DragAndDropSystem` consumer registration out of
  `PixiLayerCustomData` (rendering layer, mild smell) into a proper system.
- **Stretch: images → EXIF → photo markers** (future local-photos consumer, wires into `PhotoSystem`).
- Open questions in `design/database-system.md` (DB name/scoping, graceful-degradation doc).
- **agent-practices:** consider adding the "folder-specific `AGENTS.md`" convention to the shared template.
- **Report upstream to Bun:** the transpiler cache key ignores whether a file was compiled as a test (see `quirks.md`).
- **`CycleHighwayTagOperation`'s module-level `_lastSelectedIDs`.** The one remaining module-level
  mutable global in `operations/`. Consider moving it onto a system per the system-ownership rule.
- **Imagery customizations, like the dataset ones.** The imagery offset is for the session only (Nov 9).
  Some sources always need the same offset, so Bryan could see saving an offset per source in a synced
  setting, the way `RapidSystem` keeps the user's changes to each dataset.
- **Open question:** delete the quarantined `sections/*.jsx` React demo files + `section.ts`/`uiSection`?
- **`design/network-system.md` has its original pre-implementation design appended** after "Implementation
  Status" (a second "Problem", "Goals", "Design", about half the 38 KB), some of it stale (`fetchFn` for
  OAuth, where interceptors are used now). Fold what's still true into the first half and delete the rest.

## From the pre.4 release check (Nov 2026)
Not covered by the check: the QA and photo layers.
- **Startup can't survive a slow CDN.** An asset fetch that hits `NetworkSystem`'s 30 s timeout rejects
  `l10n.initAsync()`, that rejects the rest of startup, and the user gets a blank grey page with no message
  and no retry. Seen when the debug Chrome was worn out; a slow connection would do the same. This used to
  happen with the big NSI files until their fetch was deferred. Known weakness, not fixing now; ideas: retry
  the core asset fetches, show an error with a reload button when `startAsync()` rejects, keep startup going
  without optional assets.
- **Overture IDs aren't stable across loads** (`overture-places:geojson-3159` is numbered as it loads), so
  accept/ignore records and `id=` links to Overture features don't survive a reload. Open question 3 in
  `design/data-ids.md`; the GERS ID is already kept as `props.stableID`, so the local ID could be built
  from it. `API.md` carries a caveat until then.
- **Overture place viewer shows `names:[object Object]`** for nested values (e.g. Brand). Render nested
  objects as their own rows, or JSON.
- **Saved conflation rules still carry `nearDist`/`nearAngle`**, which nothing reads any more. Drop them on
  load (and on save) so old settings stop carrying them around.
