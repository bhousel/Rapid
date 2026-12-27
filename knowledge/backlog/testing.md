# Backlog: Testing

Tests to add, flaky tests, and test cleanup. Items planned but not yet started.

## More end-to-end tests
`test/e2e` landed Nov 18 and has 45 tests now (`test/e2e/README.md`). Next, each its own PR:
- **Saving**, with the upload stubbed (tests never log in to OSM).
- **The issues panel** showing a validation warning for an edit.
- **Startup with the OSM API unreachable.** Rapid can't start today (see "Startup can't survive a slow
  CDN" below); a test would show it, then confirm the fix.
- **The modal stack and Esc/Backspace routing** (`UiSystem`, `KeyboardSystem` document listeners), which
  happy-dom can't cover: the nested Rapid dataset modals (catalog, add custom data, color picker).
- **The QA and photo layers**, which the pre.4 release check didn't cover either.
- **A test that presses a shortcut has to ask the page which key is bound.** Headless Chromium doesn't
  say it's a Mac, so `utilCmd()` binds `⌃Z` where Playwright's `ControlOrMeta` presses `⌘` on a Mac
  (`draw.test.js` does it right). Left over: `UiPresetList`'s own undo handler, which the binding's
  `inEmptyFields` now covers, could go.
- **CI speed matters now:** the e2e job took 11 to 19 minutes in late December (it was 95 s with
  the first tests), against 2.3 minutes on the M4. It also builds Rapid again after `build.yml` did (not measured apart). Caching Playwright's Chromium would save only 10–15 s, and Playwright advises
  against it.

## Flaky tests
- **Two e2e tests that reload the page fail in CI** (`rapid.test.js`): `remembers the pieces that were
  accepted and ignored, after a reload`, and `adds layers of an ArcGIS server as a dataset, and loads them
  again after a reload`. Both failed at least once in each of the five failed runs from Dec 24 to 26, and
  usually one or both failed their retry too. They pass on the M4. Some hit the 60 s test timeout, so slow
  CI is the likely cause, but it isn't proven.
- `rapid.test.js` › `remembers the pieces that were accepted and ignored, after a reload` (e2e). Run 24 times
  at once, the lines are sometimes still whole 5 s after the reload (3 and 6 of 24, on two builds). Once,
  its last check found that loading `roads.geojson` had been aborted. Neither is explained.
- `EditSystem` › `toBackup returns the structured object that toJSON stringifies`: builds two backups
  and expects them to be identical, so it fails when the clock ticks between the two calls.
- `DatabaseSystem` blob tests fail when that file runs alone (Blob through the in-memory clone),
  but pass in the full suite.

## Deferred test cleanup
- Replace non-assertive smoke tests like `assert.isTrue(true)` / bare rejection catches with stronger state or error assertions where practical
