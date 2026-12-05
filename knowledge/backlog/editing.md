# Backlog: Editing and the UI

What the user does on the map and in the sidebar, and the services they do it with. Items planned but not yet started.

## Editing a multiselection
Designed in `design/multiselection.md` (proposed Oct 2026): a selection pane (the list plus commands)
that slides to a command pane, like `UiInspector`; replace geometry first. It follows the data IDs work,
which made any mix of data selectable. Bryan wants to land the current branch for testers first.

## Remappable keyboard shortcuts (KeyboardSystem phases 2 & 3)
Phase 1 (the `KeyboardSystem` conversion + command scaffolding) is done — see
[`design/keyboard-system.md`](../design/keyboard-system.md) and
[facebook/Rapid#1076](https://github.com/facebook/Rapid/issues/1076). Remaining phases:

- **Phase 2 — persistence via SettingsSystem.** Make `settings` an optional dependency of
  `KeyboardSystem`. On start, hydrate a user overrides map (e.g. under a `keyboard.bindings`
  settings path: `{ [commandID]: combo }`) by calling `keyboard.rebind(commandID, combo)`; persist
  back on change. Resolution order is `userOverride ?? default`. Absent `SettingsSystem`
  (CLI/tests), fall back to defaults. Then start migrating existing `keyboard.global.on('⌘Z', …)`
  call sites to pass a `commandID` so their combos become remappable/persistable (incremental).
- **Phase 3 — UI.** Extend `UiShortcuts` (and/or a preferences pane) to capture a new combo,
  detect conflicts, reset-to-default, and call `keyboard.rebind(commandID, combo)`. Reflect changes
  live via the `bindingschange` event `KeyboardSystem` already emits.
- **Possible enhancement:** layout-independent matching via `KeyboardEvent.code` (physical key),
  for non-Latin keyboard layouts — the `event.key`-only matching dropped the old `keyCode`
  physical-key fallback.

## MapRoulette authentication
- Rapid read the user's MapRoulette API key from the `maproulette_apikey_v2` OSM user preference.
  After a security incident (October 2026:
  https://community.openstreetmap.org/t/maproulette-security-incident-october-2026)
  MapRoulette stopped storing keys there and expired all the existing keys, so that can't work.
- **All MapRoulette auth is commented out (Nov 10 2026)**, marked "MapRoulette auth is turned off":
  the key fields and fetches in `UiMapRouletteEditor` and `UiMapRouletteMenu` (the menu's
  `_getApiKey` never worked anyway: it called `osm.loadMapRouletteKey`, which doesn't exist), the
  `mapRouletteApiKey` task prop, and the `apiKey` headers in `MapRouletteService.postUpdate`.
  The editor's action buttons still need the user to be logged in to OSM.
- Assumptions for now: MapRoulette works unauthenticated, and will soon give Rapid users a proper way
  to log in. When it does, wire that in (auth should probably move from the UI into
  `MapRouletteService`) and take out the commented-out code.
