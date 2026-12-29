# Backlog: Smaller follow-ups

Small items that don't belong to a bigger topic yet, and what the pre.4 release check left. Items planned but not yet started.

## Smaller follow-ups (moved from `current.md`, Nov 2026)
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
- **The style schema rejects `var()`.** `data/schema/style.schema.json` only takes an integer for a color, but `Style` also resolves
  `'var(road_casing_color)'`, and `API.md` shows it. So a valid style file fails validation. Allow it wherever `Style` does.
- **A filter's strings are named oddly** in `core.yaml`: its name is under `description`, and its description under `tooltip`. A rename
  loses the translations unless they're moved too.
- **`filters.rangeMode`** is the saved setting for what the code now calls `levelMode`. Renaming it needs a settings upgrade.
- **`bun run accept-chain`** doesn't notice when the tab has a backup to restore. It should stop and say so.
- **agent-practices:** its `/sync` skill still forbids `sed` and scripts for editing, which its `AGENTS.md` allows now.

## From the pre.4 release check (Nov 2026)
Not covered by the check: the QA and photo layers.
- **Startup can't survive a slow CDN** (mostly fixed Dec 4: assets are tried again, and a failed startup
  says so; see "Startup" in `backlog/architecture.md` for what's left). An asset fetch that hits `NetworkSystem`'s 30 s timeout rejects
  `l10n.initAsync()`, that rejects the rest of startup, and the user gets a blank grey page with no message
  and no retry. Seen when the debug Chrome was worn out; a slow connection would do the same. This used to
  happen with the big NSI files until their fetch was deferred. Known weakness, not fixing now; ideas: retry
  the core asset fetches, show an error with a reload button when `startAsync()` rejects, keep startup going
  without optional assets.
