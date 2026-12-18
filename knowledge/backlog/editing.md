# Backlog: Editing and the UI

What the user does on the map and in the sidebar, and the services they do it with. Items planned but not yet started.

## Editing a multiselection
Designed in `design/multiselection.md` (proposed Oct 2026): a selection pane (the list plus commands)
that slides to a command pane, like `UiInspector`; replace geometry first. It follows the data IDs work,
which made any mix of data selectable. Bryan wants to land the current branch for testers first.

## Edits that touch both OSM and external data
Step 6 of the rollout in `design/edit-system.md`: edits that copy from external data onto OSM features, and
undoing what they do to both as one edit. Not started. Bryan likes it, and put it in the backlog (Dec 23).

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

## Simplify way and improve way ([iD#3116](https://github.com/openstreetmap/iD/issues/3116))
Discussed Dec 8 2026. Two operations, Simplify first:

- **Simplify** removes nodes that add nothing, as the issue first asks (nodes on a straight run).
  Douglas-Peucker measured to the segment (as in `simplifyRing` in `modules/geo/band.ts`; measuring
  to the infinite line drops spikes, as Clipper2's simplifiers do). Tolerance in metres, by feature
  type, with a preview slider, one undo step. Tagged nodes, nodes shared with other ways, relation
  members and the way's ends stay put and split the way into stretches. Reject a result that makes a
  way cross itself or another way (`editor.intersects`).
- **Improve** changes the shape toward what was meant. The target case is a way drawn from raw GPS:
  wobbly, and overnoded. Douglas-Peucker and Visvalingam only choose which nodes to keep, so they
  keep the noise (Douglas-Peucker keeps the farthest point, which is often the worst outlier).
  Improving has to fit a shape and move nodes. Candidates to test against each other:
  - Split into straight stretches and circular arcs (roads and railways are designed that way),
    fit each to all its nodes by least squares, write back two nodes per straight stretch and nodes
    at a fixed angle step along an arc. It amounts to Straighten and Circularize, chosen per stretch.
  - Approximating smoothers: a smoothing spline (P-spline, one stiffness parameter), or Gaussian or
    Savitzky-Golay smoothing along arc length, then Simplify. Centripetal Catmull-Rom (mourner's
    suggestion in the issue) passes through every node, so it smooths between the noisy nodes but
    keeps them; it suits making new nodes along a cleaned curve more than removing noise.
  - For natural features (rivers, coastlines, forest edges), smoothing and Visvalingam, not arcs.

  To compare them: take well-mapped ways, add GPS-like noise and extra nodes, and measure how close
  each method gets back to the original (mean and largest distance) and with how many nodes.
  Move existing nodes rather than delete and add, so the history stays readable.
- **When to offer it** has no single answer: mappers disagree on what's too many nodes, and it
  depends on scale (163 nodes over a kilometre of stream is fine, 163 over a metre is not). Rugkrog's
  forest (r9152605, traced tree by tree) shows how far the data can go.

## Custom filters, written as formulas
- Bryan's idea (Dec 18 2026): write the Map Features filters in CEL, so a user can write their own in
  the Formula Editor. Evaluated and measured, not built: `design/filter-system.md` section 7.
- It's feasible and speed isn't the problem (an entity is matched once; a user's formula costs 0.2 to
  0.7 µs a feature). To decide first: how a custom filter hides (today's rule, "hidden when every
  matched filter is hidden", would make it nearly useless), and whether formulas can ask about vertices.
- Found on the way: `Expression.conjuncts()` cuts a part that's `!(…)` or `(a) || (b)` wrong, so a
  Match rule with such a part matches nothing. To fix whether or not the filters happen.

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
