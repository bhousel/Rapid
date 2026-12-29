# Core

Core contains the fundamental systems that power Rapid. These are singleton components owned by the `Context` that manage different aspects of the application.

## Overview

All systems extend `AbstractSystem` and follow a standard lifecycle:
1. `constructor()` - Called once, systems should not interact with each other yet
2. `initAsync()` - Called after all systems are constructed, set up dependencies
3. `startAsync()` - Called after initialization, start doing work
4. `resetAsync()` - Called to reset state (e.g., after completing an edit session)
5. `pause()` - Temporarily pause system activity; returns a release token, and the system resumes once all outstanding pauses are released

Systems declare `requiredDependencies` and `optionalDependencies`; an optional system (e.g. `DatabaseSystem`, `DragAndDropSystem`) may be absent, so callers should branch on its presence and keep a working fallback.

## Scoped Architecture

Three major systems — `SchemaSystem`, `StyleSystem`, and `ImagerySystem` — share a
**scoped architecture** that supports customizable, layered data loading:

- Data is organized into **scopes** identified by a `ScopeID` string (e.g. `'osm'`, `'*'`).
- The `'*'` common scope holds fallback items that are always available.
- Each scope has its own Maps of domain objects (e.g. `Preset`, `Style`, `ImagerySource`).
- The `getScope(scopeID)` method auto-creates a scope if it doesn't exist.
- Data is loaded via `merge()`, which accepts scoped input in a common format.

### Variables and `var()` References

**Variables** (`Variable` class) are named values stored per scope: often lists, but any JSON. They decouple
shared domain strings from the rules that reference them:

```json5
// In osm_rulesets.json5
variables: {
  lifecycle_prefixes: ["abandoned", "construction", "demolished", "disused", "proposed"],
  major_highway_values: ["motorway", "trunk", "primary", "secondary", "tertiary"],
}
```

Variables can be referenced from `PropMatcher` rules and `Style` properties using `var()` syntax:

```json5
{ key: "highway", op: "in", value: "var(major_highway_values)" }
```

Multiple variable references produce a flat union:

```json5
{ key: "highway", op: "in", value: "var(major_highway_values, minor_highway_values)" }
```

When data is merged, variables are processed first (since rulesets and selectors may reference them).
After merging, `_schemaChanged()` / `_styleChanged()` resolves `var()` references in all rulesets/selectors. In a style,
`var()` can also read the schema's variables; the style's own counts over one with the same name.

### Rulesets (SchemaSystem)

**Rulesets** (`Ruleset` class) are named collections of `PropMatcher` rules with include/exclude
semantics, used for tag classification:

```json5
// In osm_rulesets.json5
rulesets: {
  surface_paved: {
    include: [
      { key: "surface", value: "asphalt" },
      { key: "surface", value: "concrete" },
    ]
  },
  sided_right: {
    include: [
      { key: "natural", op: "in", value: ["cliff", "coastline"] },
    ],
    exclude: [
      { key: "two_sided", value: "yes" }
    ]
  }
}
```

Matching logic: ANY include matches AND NO exclude matches.
Consumers access rulesets via: `schema.getScope('osm')?.rulesets.get('surface_paved')?.match(tags)`

### Filters (SchemaSystem)

What each map filter matches is a formula in CEL about a feature's `tags` and `geometry`, which can
read the variables, as `vars`:

```json5
// In osm_rulesets.json5
filters: {
  paths: {
    formula: 'geometry != "vertex" && tags.highway in vars.path_highway_values'
  }
}
```

`FilterSystem` reads them from `schema.getScope('osm').filters`, and `FormulaSystem` says what they can read. See [`design/filter-system.md`](../../design/filter-system.md).

### Style Selectors (StyleSystem)

**StyleSelectors** (`StyleSelector` class) map tag conditions to visual styles:

```json5
// In rapid_style.json5
selectors: {
  "highway-motorway": {
    styleIDs: ["motorway"],
    match: { tags: [{ key: "highway", value: "motorway" }] }
  }
}
```

Matching logic: ALL tag conditions must match (AND semantics). Multiple matching selectors are
collected, sorted by specificity, and their referenced styles are deep-merged.

## Key Files

| File | Description |
|------|-------------|
| `AbstractSystem.ts` | Base class for all systems with lifecycle management |
| `AssetSystem.ts` | Manages loading and caching of assets (images, data files), trying a lost request again |
| `ConflationSystem.ts` | Matches Rapid dataset features against OSM and triages them (already mapped or new) |
| `DatabaseSystem.ts` | Durable storage wrapping IndexedDB (stores for sessions, files, datasets, lookup tables and filters), with an in-memory fallback |
| `DragAndDropSystem.ts` | Owns file drag-and-drop and routes dropped files to registered consumers |
| `EditSystem.ts` | Manages edit history, undo/redo, and staging changes; owns the OSM spatial indexes, and searches them for any graph (`entitiesInBox`, `segmentsInBox`) |
| `FilterSystem.ts` | Controls visibility filtering of map features |
| `FormulaSystem.ts` | What formulas (CEL) can read: the environment of each kind, the variables, and the functions Rapid adds (see [`design/formula-system.md`](../../design/formula-system.md)) |
| `GraphicsSystem.ts` | Manages Pixi.js rendering pipeline |
| `ImagerySystem.ts` | Manages background imagery layers |
| `KeyboardSystem.ts` | Keyboard shortcuts, dispatched through enable/disable-able binding scopes |
| `LocalizationSystem.ts` | Handles internationalization (i18n) and translations |
| `LocationSystem.ts` | Resolves locationSets and tracks blocked regions (wraps location-conflation) |
| `Map3dSystem.ts` | Manages the 3D map view (MapLibre) |
| `MapSystem.ts` | Core map state (zoom, pan, projection) |
| `NetworkSystem.ts` | Central fetch lifecycle — inflight tracking, dedup, timeout, concurrency, worker dispatch |
| `NetworkSystem.worker.ts` | Worker-side listener for `network:fetchAndParse` and related messages |
| `PhotoSystem.ts` | Manages street-level photo integration |
| `RapidSystem.ts` | Manages Rapid AI features and datasets |
| `SchedulerSystem.ts` | Game-loop, task queues, timers, and backpressure for deferred work |
| `SchemaSystem.ts` | Loads and provides access to presets, fields, rulesets, and variables |
| `SettingsSystem.ts` | Durable user preferences, stored as a tree of string settings |
| `SpatialSystem.ts` | Data-agnostic spatial caches (RBush) for fast geographic queries |
| `StorageSystem.ts` | Small synchronous storage (localStorage wrapper) |
| `StyleSystem.ts` | Manages feature styling, selectors, and variables |
| `UiSystem.ts` | Manages the user interface components |
| `UploaderSystem.ts` | Handles uploading changes to OSM, and checking and resolving conflicts (see [`design/uploader-system.md`](../../design/uploader-system.md)) |
| `UrlHashSystem.ts` | Manages URL hash state (bookmarkable URLs) |
| `ValidationSystem.ts` | Runs validation checks on map data |
| `WorkerSystem.ts` | Worker pool (lazy spawn, round-robin), task dispatch, and listener registry |
| `index.ts` | Barrel export and the `systems.available` registry |
| `index.worker.ts` | Barrel that collects core worker listeners for bundling into `worker.ts` |
| `types.ts` | TypeScript type definitions for core systems |

Design notes for most core systems are in [`design/`](../../design/); [`design/README.md`](../../design/README.md) lists them with their status.

## Accessing Systems

Systems are accessed through the application context:

```typescript
const editor = context.systems.editor;
const l10n = context.systems.l10n;
const gfx = context.systems.gfx;
```
